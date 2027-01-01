import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createPopulation } from '../src/population.mjs';
import { openSquadAuthority } from '../src/squad-authority.mjs';
import { createSquadCopyFence } from '../src/squad-copy-fence.mjs';

const key = ch => ch.repeat(32);
const lifetime = (id, stamp) => `e${id}_${stamp.repeat(53)}`;
const section = 'sim_default_stalker_0';
const members = (group, start, tags) => ({ group, roster: tags.map((tag, i) => ({
  member: key(tag), engineId: start + i, section, ...(i === 0 && { lifetime: lifetime(start, '1') }),
})) });
const ordinary = (id, stamp, overrides) => ({ id: lifetime(id, stamp), kind: 's', section, ...overrides });
const claim = (cohort, index) => ({ group: cohort.group, member: cohort.roster[index].member });

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-squad-copy-fence-'));
  const path = join(root, 'squad.sqlite');
  const authority = openSquadAuthority(path);
  t.after(() => { authority.close(); rmSync(root, { recursive: true, force: true }); });
  const worker = (level, name) => {
    const home = join(root, name);
    mkdirSync(home);
    return authority.worker(level, home);
  };
  const source = worker('l01_escape', 'source');
  const clone = worker('l02_garbage', 'independent-branch');
  const receiver = worker('l02_garbage', 'receiver');
  const unrelated = worker('l02_garbage', 'different-seed');
  const groups = [members(key('a'), 102, ['b', 'c', 'd']), members(key('e'), 230, ['f', '1', '2'])];
  for (const { group, roster } of groups)
    authority.register({ id: group, commander: roster[0].member, members: roster.map(row => row.member) }, source);
  const catalogue = { authority, branches: [source, clone, receiver], cohorts: groups };
  return { authority, source, clone, receiver, unrelated, groups, catalogue, fence: createSquadCopyFence(catalogue) };
}

test('known common-root copies need the canonical member claim and current authority', t => {
  const { fence, authority, groups, source, clone, unrelated } = fixture(t);
  const [casualty, intact] = groups;
  const inherited = ordinary(102, '1');
  const reminted = ordinary(102, '2');
  const other = ordinary(231, '3');
  const canonical = claim(casualty, 0);
  const intactClaim = claim(intact, 1);
  // Separate enrollment can give the same seed member a new valid group and member tag.
  const conflicting = { group: key('7'), member: key('8') };
  authority.register({ id: conflicting.group, commander: conflicting.member, members: [conflicting.member] }, clone);
  assert.equal(authority.revision(conflicting.group, clone), 1);
  for (const proof of [undefined, { untracked: true }, conflicting, claim(casualty, 1), canonical]) {
    assert.equal(fence.permits(clone, inherited, proof), false);
    assert.equal(fence.permits(clone, reminted, proof), false);
  }
  assert.equal(fence.permits(clone, other, intactClaim), false);
  assert.equal(fence.permits(source, inherited, canonical), true);
  assert.equal(fence.permits(source, other, intactClaim), true);
  assert.equal(fence.permits(source, inherited, { untracked: true }), false);
  assert.equal(fence.permits(source, ordinary(103, '2'), canonical), false);
  assert.equal(fence.permits(source, ordinary(881, '2'), canonical), false);
  assert.equal(fence.permits(source, { ...inherited, nativeStoryId: 42 }, canonical), false);
  assert.equal(fence.permits(unrelated, inherited, { untracked: true }), false);
  assert.equal(fence.permits(unrelated, reminted, { untracked: true }), true);
  assert.equal(fence.permits(clone, ordinary(102, '3', { section: 'sim_default_bandit_0' }), { untracked: true }), true);
});

test('population view and lookup fence stale rows through a handoff while keeping the owned body', t => {
  const { fence, authority, groups: [group, intactGroup], source, clone, receiver } = fixture(t);
  const member = ordinary(102, '1');
  const mover = ordinary(230, '1');
  const local = ordinary(901, '2');
  const canonical = { ...claim(group, 0), dead: true };
  const evidence = new Map([[member.id, canonical], [mover.id, claim(intactGroup, 0)], [local.id, { untracked: true }]]);
  assert.equal(authority.observeRoster(group.group, source, [canonical.member]).revision, 2);
  const scene = worker => createPopulation(worker.level, {
    project(rows) {
      const visible = rows.filter(row => fence.permits(worker, row, evidence.get(row.id)));
      const ids = new Set(visible.map(row => row.id));
      return visible.map(row => ({ ...row, target: ids.has(row.target) ? row.target : '-' }));
    },
    isCurrent: row => fence.permits(worker, row, evidence.get(row.id)),
  });
  const from = scene(source), copy = scene(clone), to = scene(receiver);
  const view = (population, worker, now) => population.view({ level: worker.level, x: 0, y: 0, z: 0 }, now);
  const frame = seq => `${seq}\nn ${member.id} 0 0 1 0 0 s ${section} actors/model -\n` +
    `n ${mover.id} 0 0 2 0 1 s ${section} actors/model -\n` +
    `n ${local.id} 0 0 3 0 1 s ${section} actors/model ${mover.id}\nEND\n`;
  assert.ok(from.ingest(frame(1), 1));
  assert.ok(copy.ingest(frame(1), 1));
  assert.ok(to.ingest(frame(1), 1));
  assert.equal(from.get(member.id, 1).hp, 0);
  assert.equal(copy.get(member.id, 1), undefined);
  assert.equal(copy.get(local.id, 1).target, '-');
  assert.deepEqual(view(from, source, 1).map(row => row.id), [member.id, mover.id, local.id]);

  // The cohort adapter uses a separate sealed checkpoint transfer when there are
  // deaths. Exercise live revision invalidation with a lease on the intact squad.
  const intact = authority.inspect(intactGroup.group).squad;
  const checkpoint = '1'.repeat(64);
  const lease = authority.begin(intact.id, { source, destination: receiver, expectedRevision: 1, checkpoint });
  assert.ok(lease);
  assert.equal(from.get(mover.id, 2), undefined);
  assert.equal(view(from, source, 2).find(row => row.id === local.id).target, '-');
  assert.deepEqual(view(from, source, 2).map(row => row.id), [member.id, local.id]);
  assert.equal(authority.reconcile(intact.id, lease, {
    source: { worker: source, lease, checkpoint, squad: intact, state: 'retired' },
    destination: { worker: receiver, lease, checkpoint, squad: intact, state: 'staged' },
  }), true);
  assert.equal(from.get(mover.id, 2), undefined);
  assert.equal(copy.get(mover.id, 2), undefined);
  assert.equal(to.get(mover.id, 2), undefined);
  assert.ok(to.ingest(frame(2), 3));
  assert.equal(to.get(mover.id, 3).hp, 1);
  assert.equal(to.get(member.id, 3), undefined);
});

test('invalid catalogue or unavailable authority fails closed for a known copy', t => {
  const { authority, source, clone, groups, catalogue } = fixture(t);
  const [cohort, other] = groups;
  assert.throws(() => createSquadCopyFence({ ...catalogue, branches: [clone] }), /current owner/);
  assert.throws(() => createSquadCopyFence({ ...catalogue, cohorts: [{ ...cohort, roster: cohort.roster.slice(1) }] }), /roster/);
  const overlapping = { ...other, roster: [{ ...other.roster[0], engineId: 102, lifetime: undefined }, ...other.roster.slice(1)] };
  assert.throws(() => createSquadCopyFence({ ...catalogue, cohorts: [cohort, overlapping] }), /member binding/);
  const unavailable = createSquadCopyFence({ ...catalogue, authority: { inspect: authority.inspect, revision() { throw Error('offline'); } } });
  assert.equal(unavailable.permits(source, ordinary(102, '1'), claim(cohort, 0)), false);
  assert.equal(unavailable.permits(source, ordinary(902, '1'), { untracked: true }), true);
});
