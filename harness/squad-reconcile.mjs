import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { openSquadAuthority } from '../src/squad-authority.mjs';

const filename = fileURLToPath(import.meta.url);
const checkpoint = (squad) => createHash('sha256').update(JSON.stringify(squad)).digest('hex');
const newTag = () => randomBytes(16).toString('hex');
const interrupted = 23;

function listenFixtureWorker(squadPath, authorityPath, worker) {
  const authority = openSquadAuthority(authorityPath);
  const db = new DatabaseSync(squadPath);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS fixture_squad (slot INTEGER PRIMARY KEY CHECK (slot = 1), record TEXT)`);
  const read = () => JSON.parse(db.prepare('SELECT record FROM fixture_squad WHERE slot = 1').get()?.record ?? 'null');
  const save = (record) => {
    db.prepare('INSERT OR REPLACE INTO fixture_squad VALUES (1, ?)').run(JSON.stringify(record));
    return record;
  };

  process.on('message', ({ operation, squad, lease }) => {
    try {
      if (operation === 'stop') {
        db.close();
        authority.close();
        process.disconnect();
        return;
      }
      const local = read();
      const current = authority.inspect(squad.id);
      const revision = authority.revision(squad.id, worker);
      const base = { squad, worker, checkpoint: checkpoint(squad) };
      let result;
      switch (operation) {
        case 'seed':
          assert.equal(local, null);
          assert.equal(revision, 1);
          result = save({ ...base, state: 'active', localIds: [120, 121, 122] });
          break;
        case 'observe':
          result = { local, visibleRevision: local?.state === 'active' ? revision ?? null : null };
          break;
        case 'stage-and-exit':
          assert.equal(current.transfer.lease, lease);
          assert.equal(current.transfer.checkpoint, base.checkpoint);
          assert.deepEqual(current.transfer.destination, worker);
          if (local) {
            assert.equal(local.state, 'staged');
            assert.equal(local.lease, lease);
          } else save({ ...base, lease, state: 'staged', localIds: [504, 505, 506] });
          process.exit(interrupted);
          break;
        case 'retire':
          assert.equal(current.transfer.lease, lease);
          assert.equal(current.transfer.checkpoint, local.checkpoint);
          assert.deepEqual(current.owner, worker);
          if (local.state === 'retired') {
            assert.equal(local.lease, lease);
            result = local;
          } else {
            assert.equal(local.state, 'active');
            result = save({ ...local, lease, state: 'retired' });
          }
          break;
        case 'activate':
          assert.equal(local.lease, lease);
          assert.equal(revision, 2);
          if (local.state === 'active') result = local;
          else {
            assert.equal(local.state, 'staged');
            result = save({ ...local, state: 'active' });
          }
          break;
        default:
          throw Error('Unknown squad fixture operation');
      }
      process.send({ result });
    } catch (error) {
      process.send({ error: error.message });
    }
  });
}

function startFixtureWorker(path, authorityPath, worker) {
  const child = fork(filename, ['--fixture-worker', path, authorityPath, JSON.stringify(worker)], {
    execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true,
  });
  let pending;
  const exited = new Promise((done) => {
    child.once('exit', (code) => {
      pending?.({ error: `Squad fixture worker exited (${code})` });
      done(code);
    });
    child.once('error', (error) => {
      pending?.({ error: error.message });
      done(null);
    });
  });
  child.on('message', (reply) => pending?.(reply));
  const send = (operation, squad, lease) => new Promise((done, fail) => {
    child.send({ operation, squad, lease }, (error) => error ? fail(error) : done());
  });
  return {
    ask(operation, squad, lease) {
      return new Promise((done, fail) => {
        assert.equal(pending, undefined);
        const timer = setTimeout(() => pending?.({ error: 'Squad fixture worker timed out' }), 5000);
        pending = ({ error, result }) => {
          clearTimeout(timer);
          pending = undefined;
          if (error) fail(Error(error));
          else done(result);
        };
        send(operation, squad, lease).catch((error) => pending?.({ error: error.message }));
      });
    },
    async stageAndExit(squad, lease) {
      // A mismatch returns an error over IPC instead of exiting. The normal
      // child exit completes this request before its timeout.
      await assert.rejects(this.ask('stage-and-exit', squad, lease), /exited \(23\)/);
      assert.equal(await exited, interrupted);
    },
    async close() {
      const timer = setTimeout(() => child.kill(), 5000);
      try {
        if (child.connected) await send('stop').catch(() => {});
        await exited;
      } finally { clearTimeout(timer); }
    },
  };
}

function commitAndExit(path, squad, lease, proofs) {
  const module = new URL('../src/squad-authority.mjs', import.meta.url).href;
  const program = `
    import { openSquadAuthority } from ${JSON.stringify(module)};
    const { path, id, lease, proofs } = JSON.parse(process.argv[1]);
    const journal = openSquadAuthority(path);
    if (!journal.reconcile(id, lease, proofs)) process.exit(24);
    process.exit(${interrupted});`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', program,
    JSON.stringify({ path, id: squad.id, lease, proofs })], { encoding: 'utf8', timeout: 5000, windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, interrupted, result.stderr);
}

export async function runSquadReconciliation() {
  const root = mkdtempSync(join(tmpdir(), 'zonem-squad-reconcile-'));
  const path = join(root, 'authority.sqlite');
  const workers = [];
  let authority;
  try {
    authority = openSquadAuthority(path);
    const source = { level: 'l01_escape', world: newTag() }, destination = { level: 'l02_garbage', world: newTag() };
    const members = [newTag(), newTag(), newTag()].sort();
    const squad = { id: newTag(), commander: members[0], members };
    const start = (name, identity) => {
      const worker = startFixtureWorker(join(root, name + '.sqlite'), path, identity);
      workers.push(worker);
      return worker;
    };
    let origin = start('source', source), target = start('destination', destination);
    const observe = () => Promise.all([origin.ask('observe', squad), target.ask('observe', squad)]);
    const visible = (sample) => sample.flatMap((entry) => entry.visibleRevision === null ? [] : [entry.local.worker.level]);
    const samples = [];
    async function measure(phase, expected) {
      const snapshot = await observe();
      assert.deepEqual(visible(snapshot), expected);
      samples.push({ phase, visible: expected });
      return snapshot;
    }

    authority.register(squad, source);
    await origin.ask('seed', squad);
    const [baseline] = await measure('source owner', [source.level]);
    const lease = authority.begin(squad.id, { source, destination, expectedRevision: 1,
      checkpoint: checkpoint(squad) });
    assert.ok(lease);
    assert.equal(authority.begin(squad.id, { source, destination, expectedRevision: 1,
      checkpoint: checkpoint(squad) }), undefined);
    await measure('leased', []);

    await target.stageAndExit(squad, lease);
    authority.close();
    authority = undefined;
    target = start('destination', destination);
    authority = openSquadAuthority(path);
    const [stillAlive, staged] = await measure('destination restarted after staging', []);
    assert.equal(stillAlive.local.state, 'active');
    assert.equal(staged.local.state, 'staged');
    assert.equal(authority.reconcile(squad.id, lease, { source: stillAlive.local, destination: staged.local }), false);

    await origin.ask('retire', squad, lease);
    await origin.close();
    origin = start('source', source);
    const [retired, prepared] = await measure('source restarted after retirement', []);
    assert.equal(retired.local.state, 'retired');
    assert.deepEqual(await origin.ask('retire', squad, lease), retired.local);
    authority.close();
    authority = undefined;
    const proofs = { source: retired.local, destination: prepared.local };
    commitAndExit(path, squad, lease, proofs);

    authority = openSquadAuthority(path);
    assert.deepEqual(authority.inspect(squad.id), { squad, owner: destination, revision: 2, transfer: null });
    assert.equal(authority.reconcile(squad.id, lease, proofs), false);
    await measure('authority committed before destination activation', []);
    await target.ask('activate', squad, lease);
    const [former, current] = await measure('destination owner', [destination.level]);
    assert.deepEqual(await target.ask('activate', squad, lease), current.local);
    assert.equal(former.local.state, 'retired');
    assert.deepEqual(current.local.squad, baseline.local.squad);
    assert.equal(current.local.checkpoint, baseline.local.checkpoint);
    assert.notDeepEqual(current.local.localIds, baseline.local.localIds);
    return { samples, revision: current.visibleRevision, members: current.local.squad.members.length };
  } finally {
    await Promise.all(workers.map((worker) => worker.close()));
    authority?.close();
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === filename) {
  if (process.argv[2] === '--fixture-worker' && process.send) {
    const [, , , squadPath, authorityPath, identity] = process.argv;
    listenFixtureWorker(squadPath, authorityPath, JSON.parse(identity));
  } else if (process.argv.length === 3 && process.argv[2] === '--run') {
    console.log(JSON.stringify(await runSquadReconciliation(), null, 2));
  } else {
    console.error('Usage: node harness/squad-reconcile.mjs --run');
    process.exitCode = 1;
  }
}
