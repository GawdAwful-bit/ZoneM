import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPopulation } from '../src/population.mjs';
import { openSquadAuthority } from '../src/squad-authority.mjs';
import { createSquadPublication } from '../src/squad-publication.mjs';

export function attachSquadPopulation(publication, worker) {
  const binding = publication.forWorker(worker);
  const { registry } = binding;
  const handle = registry.attach(worker.level);
  const population = createPopulation(worker.level, {
    project: (rows) => registry.project(handle, rows),
    isCurrent: (row) => registry.isCurrent(handle, row),
  });
  return {
    get: population.get, view: population.view,
    ingest: (raw, now) => binding.ingest(population, raw, now),
    close: () => registry.detach(handle),
  };
}

export function runSquadPublicationFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-squad-publication-'));
  const origin = { level: 'l01_escape', world: '1'.repeat(32), epoch: '1'.padStart(29, '0') };
  const clone = { ...origin, world: '2'.repeat(32), epoch: '2'.padStart(29, '0') };
  const squad = { id: 'a'.repeat(32), commander: 'b'.repeat(32), members: ['b', 'c', 'd'].map((tag) => tag.repeat(32)) };
  const authority = openSquadAuthority(join(dir, 'authority.sqlite'));
  try {
    authority.register(squad, origin);
    const gate = createSquadPublication({ authority });
    const sourceView = attachSquadPopulation(gate, origin), cloneView = attachSquadPopulation(gate, clone);
    const frame = (worker, sequence) => `${sequence} squad-v1 ${worker.epoch}\n` +
      squad.members.map((member, index) =>
        `n native${index} 0 0 ${index + 1} 0 1 s stock actors/model - squad=${squad.id}:${member}:${squad.commander}:${squad.members.join(',')}\n`).join('') +
      'n local 0 0 8 0 1 s stock actors/model native0 squad=-\nEND\n';
    assert.equal(sourceView.ingest(frame(origin, 1), 10), true);
    assert.equal(cloneView.ingest(frame(clone, 1), 10), true);
    const pose = { level: origin.level, x: 0, y: 0, z: 0 };
    const ids = (view) => view.view(pose, 10).map(({ id }) => id);
    const before = { source: ids(sourceView), clone: ids(cloneView) };
    assert.deepEqual(before, { source: ['native0', 'native1', 'native2', 'local'], clone: ['local'] });
    assert.equal(cloneView.get('local', 10).target, '-');
    const destination = { level: 'l02_garbage', world: '3'.repeat(32) };
    assert.ok(authority.begin(squad.id, { source: origin, expectedRevision: 1, destination, checkpoint: 'e'.repeat(64) }));
    const during = { source: ids(sourceView), clone: ids(cloneView) };
    assert.deepEqual(during, { source: ['local'], clone: ['local'] });
    assert.equal(sourceView.view(pose, 10)[0].target, '-');
    sourceView.close();
    cloneView.close();
    return { before, during };
  } finally {
    authority.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length === 3 && process.argv[2] === '--run') {
    console.log(JSON.stringify(runSquadPublicationFixture(), null, 2));
  } else {
    console.error('Usage: node harness/squad-publication.mjs --run');
    process.exitCode = 1;
  }
}
