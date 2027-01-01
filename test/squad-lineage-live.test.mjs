import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { openSquadAuthority } from '../src/squad-authority.mjs';
import { prepareLineageFork } from '../harness/squad-lineage-live.mjs';
import { committedPair, hash, loadLineageArchive, stagePair } from '../harness/squad-lineage-live-archive.mjs';
import { darkscape, garbage, inLineageWorker, renderBridge, renderStop, takeObservation } from '../harness/squad-lineage-live-worker.mjs';
import { lineageControls } from '../harness/squad-lineage-observation.mjs';
import { serializedCorpseAmmo, verifySerializedCorpseAmmo } from '../harness/squad-lineage-serialized.mjs';

const archived = '.local/cohort330';
const run = 'a'.repeat(32), epoch = '8'.repeat(29);

function temporary(t, parent = tmpdir()) {
  const container = realpathSync(parent), path = mkdtempSync(join(container, 'zonem-lineage-live-test-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(path)), container);
    rmSync(path, { recursive: true, force: true });
  });
  return path;
}

test('production reservation is bound to an empty receiver before any staging or boot', { skip: !existsSync(join(archived, 'report.json')) }, t => {
  const archive = loadLineageArchive(realpathSync(archived));
  const work = temporary(t, '.local');
  const calls = [];
  const { databasePath, dirs, reserved } = prepareLineageFork(archive, work, directory => {
    calls.push(directory);
    mkdirSync(directory);
    writeFileSync(join(directory, '.zonem-host'), 'ZoneM host worker\n');
  });
  assert.deepEqual(calls, [dirs.owner, dirs.bridge, dirs.receiver]);
  assert.ok(calls.every(directory => !existsSync(join(directory, 'appdata'))));
  assert.ok(existsSync(join(dirs.retired, '.zonem-host.lock')));
  assert.equal(reserved.level, darkscape);
  const read = new DatabaseSync(databasePath, { readOnly: true });
  const authority = openSquadAuthority(databasePath);
  try {
    const reservation = read.prepare('SELECT * FROM squad_world_checkpoint_targets WHERE world=?').get(reserved.world);
    assert.equal(reservation.source_world, archive.baseline.adopted.world);
    assert.equal(reservation.stem, archive.baseline.origin.stem);
    assert.equal(read.prepare('SELECT count(*) AS count FROM squad_world_checkpoint_moves').get().count, 1);
    assert.ok(archive.baseline.cohorts.every(({ squad, revision }) => authority.revision(squad.id, archive.baseline.adopted) === revision &&
      authority.revision(squad.id, reserved) === undefined));
    assert.ok(JSON.parse(read.prepare('SELECT catalogue FROM squad_seed_fence').get().catalogue).branches.some(row => row.world === reserved.world));
  } finally { authority.close(); read.close(); }
  archive.guard();
});

const failedMail = '.local/lineage396/owner/appdata/zonem';
test('the exact failed Garbage save contains an unwatched six-round box on the detached corpse',
  { skip: !existsSync(join(failedMail, 'squad-reconcile-items.txt')) }, () => {
    const { baseline, ownerPair } = loadLineageArchive(realpathSync(archived));
    const dir = realpathSync(failedMail);
    const matched = committedPair(realpathSync(join(dir, '..', '..')), garbage, baseline.origin);
    assert.ok(matched.native.equals(ownerPair.native));
    const old = readFileSync(join(dir, 'squad-reconcile-items.txt'), 'utf8');
    assert.equal(lineageControls({ ...baseline, corpseAmmo: [] })['squad-reconcile-items.txt'], old);
    assert.deepEqual(serializedCorpseAmmo(matched.native, baseline), [
      { id: 1362, parentId: baseline.deadId, name: 'ammo_11.43x23_hydro1362', section: 'ammo_11.43x23_hydro', kind: 'box', rounds: 6 },
    ]);
    assert.equal(lineageControls(baseline)['squad-reconcile-items.txt'], '1362\n' + old);
    const boot = readFileSync(join(dir, 'worker-epoch.txt'), 'utf8').trim();
    assert.throws(() => takeObservation(dir, baseline, { level: garbage, epoch: boot }), /squad-reconcile-items-out\.txt$/);
  });

const priorDarkscape = '.local/seed376/bridge/appdata/zonem_saves/zonem_k01_darkscape_a8cb0df3ba945a047727cb2c50f1e694.scop';
test('the earlier Darkscape observation export fails the corpse ammo continuity requirement',
  { skip: !existsSync(priorDarkscape) }, () => {
    const { baseline, ownerPair } = loadLineageArchive(realpathSync(archived));
    verifySerializedCorpseAmmo(ownerPair.native, baseline);
    const exported = readFileSync(priorDarkscape);
    assert.deepEqual(serializedCorpseAmmo(exported, baseline), []);
    assert.throws(() => verifySerializedCorpseAmmo(exported, baseline), /changed serialized corpse ammo/);
  });

test('scoped stop overlay cannot quit a different epoch or assigned worker', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.source = renderStop(run);
    lua.ctx.scope = `${run} ${epoch} ${garbage}`;
    lua.ctx.epoch = epoch;
    await lua.doString(String.raw`
      local files, callback, quits = {}, nil, 0
      function getFS() return {update_path=function(_,_,leaf) return leaf:match('/([^/]+)%.txt$') end} end
      function io.open(name, access)
        if access=='rb' and not files[name] then return end
        return {read=function() return files[name] end, write=function(_,bytes) files[name]=bytes; return true end, close=function() return true end}
      end
      function RegisterScriptCallback(_, fn) callback=fn end
      function get_console() return {execute=function(_, command) assert(command=='quit'); quits=quits+1 end} end
      level={present=function()return true end,name=function()return 'k01_darkscape' end}
      assert(loadstring(source))(); on_game_start()
      files['worker-level']='l02_garbage\n'; files['worker-epoch']=string.rep('0',29)..'\n'
      files['squad-lineage-close-arm']=scope..'\n'; files['squad-lineage-close']=scope..'\n'; callback()
      assert(quits==0 and not files['squad-lineage-closed'])
      files['worker-epoch']=epoch..'\n'; files['worker-level']='k01_darkscape\n'; callback(); assert(quits==0)
      files['worker-level']='l02_garbage\n'; callback(); callback()
      assert(quits==1 and files['squad-lineage-closed']==scope..' k01_darkscape\n')
    `);
  } finally { lua.global.close(); }
});

test('private bridge requires restored cohort tags before native export', async () => {
  const lua = await Lua.create();
  try {
    const bridge = renderBridge({ groups: [] }, run);
    assert.match(bridge, /command == 'restore' and spec.mode == 'bridge'/);
    assert.match(bridge, /command == 'export' and spec.mode == 'bridge' and active == target and #missing == 0/);
    lua.ctx.source = bridge;
    await lua.doString('assert(loadstring(source))');
  } finally { lua.global.close(); }
});

test('cold observer waits for native close receipt and preserves its loaded generation', async t => {
  const root = temporary(t), dir = join(root, 'appdata', 'zonem');
  const native = Buffer.from('fixture-native'), marshal = Buffer.from('fixture-marshal');
  const generation = { stem: `zonem_${garbage}_${'1'.repeat(32)}`, native: hash(native), marshal: hash(marshal) };
  const stock = { tag: 'b'.repeat(32), squad: { id: 200 }, members: [{ id: 201, items: [{ id: 211 }] }] };
  const baseline = { auxiliary: stock, primary: { tag: 'c'.repeat(32), squad: { id: 100 }, members: [
    { id: 101, items: [{ id: 111 }] }, { id: 102, items: [] }, { id: 103, items: [] },
  ] } };
  stagePair(root, garbage, { generation, native, marshal });
  mkdirSync(dir);
  let stopped = false;
  async function start(directory, options) {
    assert.equal(directory, root);
    assert.equal(options.authorizeBoot({ level: garbage, epoch }), true);
    writeFileSync(join(dir, 'worker-epoch.txt'), epoch + '\n');
    const lock = join(root, '.zonem-host.lock');
    writeFileSync(lock, 'private child fixture\n');
    const child = { exitCode: null, signalCode: null };
    const timer = setInterval(() => {
      const path = join(dir, 'squad-lineage-close.txt');
      if (!existsSync(path)) return;
      clearInterval(timer);
      assert.equal(readFileSync(path, 'utf8'), `${run} ${epoch} ${garbage}\n`);
      writeFileSync(join(dir, 'squad-lineage-closed.txt'), `${run} ${epoch} ${garbage} ${garbage}\n`);
      child.exitCode = 0;
    }, 10);
    t.after(() => clearInterval(timer));
    return { child, dir, squadEpoch: epoch, stop() {
      assert.equal(child.exitCode, 0);
      assert.ok(!existsSync(join(dir, 'quit.txt')));
      unlinkSync(lock);
      stopped = true;
      throw Error('The l02_garbage worker exited before a save could be requested. The previous save was preserved.');
    } };
  }
  const result = await inLineageWorker({ root, level: garbage, role: 'owner', run, generation, baseline,
    timeout: 1000, signal: new AbortController().signal, start }, async node => node.epoch);
  assert.deepEqual(result, { epoch, result: epoch });
  assert.ok(stopped);
  assert.deepEqual(committedPair(root, garbage, generation).generation, generation);
});
