import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { backupManagedReceiptBundle, restoreManagedReceiptBundle } from '../dedicated/backup.mjs';
import { openManagedReceiptRuntime } from '../dedicated/receipt-runtime.mjs';
import { openSquadAuthority, squadCheckpointSeal } from '../src/squad-authority.mjs';
import { openSquadSeedFence } from '../src/squad-seed-store.mjs';
import { openStore } from '../src/store.mjs';

const cordon = 'l01_escape', garbage = 'l02_garbage';
const tag = value => value.repeat(32);
const epoch = value => String(value).padStart(29,'0');
const digest = data => createHash('sha256').update(data).digest('hex');
const first = {id:tag('1'),commander:tag('2'),members:[tag('2'),tag('3')]};
const second = {id:tag('4'),commander:tag('5'),members:[tag('5'),tag('6')]};
const outsider = {id:tag('7'),commander:tag('8'),members:[tag('8'),tag('9')]};

function write(root, name, data) {
  const path = join(root,name);
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,data);
}

function withDb(path, action) {
  const db = new DatabaseSync(path);
  try { return action(db); }
  finally { db.close(); }
}

function generation(level, label) {
  const native = Buffer.from(`ALife ${label}`), marshal = Buffer.from(`Marshal ${label}`);
  const stem = `zonem_${level}_${digest(label).slice(0,32)}`;
  return {native,marshal,proof:{stem,native:digest(native),marshal:digest(marshal)}};
}

function stage(root, worker, boot, save) {
  const { stem, native, marshal } = save.proof, {level} = worker;
  const io = join(root,'appdata','zonem');
  const saves = join(root,'appdata','zonem_saves');
  write(saves,`${stem}.scop`,save.native);
  write(saves,`${stem}.scoc`,save.marshal);
  write(saves,`zonem-${level}.json`,JSON.stringify({version:1,level,stem,size:save.native.length,sha256:native,
    companion:{size:save.marshal.length,sha256:marshal}}));
  for (const [file,value] of Object.entries({'worker-level.txt':level,'worker-epoch.txt':boot,'squad-epoch.txt':boot,
    'quit.txt':`save ${stem}`,'worker-saved.txt':`${stem} marshal`})) write(io,file,value+'\n');
  return io;
}

async function fixture(t,{pending=false,legacy=false}={}) {
  const root = mkdtempSync(join(process.cwd(),'.managed-squad-backup-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const server = join(root,'server'), game = join(root,'stock'), sourceRoot = join(server,'old'), receiverRoot = join(server,'worker');
  const world = join(server,'world.sqlite'), bundle = join(root,'bundle'), restored = join(root,'restored');
  const config = 'database=world.sqlite\nsimulationGame=worker\nnativeLootReceipts=true\nsquadTracking=true\n';
  write(game,'bin/AnomalyDX11.exe','fixture');
  write(game,'db/base.db0','fixture');
  write(game,'fsgame.ltx','$app_data_root$ = true | false | $fs_root$ | appdata\\\n'+
    '$game_saves$ = true | false | $app_data_root$ | savedgames\\ | *.scop\n');
  write(server,'server.cfg',config);
  for (const path of [sourceRoot,receiverRoot]) write(path,'.zonem-host','ZoneM host worker\n');
  const store = openStore(world,[],true), runtime = openManagedReceiptRuntime(world), authority = openSquadAuthority(world);
  const receiverEpoch = epoch(2), receiverSave = generation(cordon,'receiver');
  const sourceSave = generation(garbage,'source');
  let source, destination;
  try {
    const receipt = runtime.forWorker(cordon,receiverRoot);
    const io = join(receiverRoot,'appdata','zonem');
    assert(receipt.workerOptions.recoverReceipts({dir:io,level:cordon}));
    assert(receipt.workerOptions.authorizeBoot({level:cordon,epoch:receiverEpoch}));
    if (legacy) {
      const worker = authority.worker(cordon,receiverRoot);
      authority.register(first,worker);
      stage(receiverRoot,worker,receiverEpoch,receiverSave);
    } else {
      const from = authority.worker(garbage,sourceRoot);
      authority.register(first,from);
      authority.register(second,from);
      authority.observeRoster(second.id,from,[second.commander]);
      source = {state:'retired',worker:from,root:sourceRoot,epoch:epoch(1),generation:sourceSave.proof,squads:[
        {squad:first,revision:1,dead:[],evidence:digest('first outcome')},
        {squad:second,revision:2,dead:[second.commander],evidence:digest('second outcome')},
      ]};
      const to = authority.reserveCheckpointDestination({source,level:cordon,root:receiverRoot});
      assert.equal(to?.level,cordon);
      stage(sourceRoot,from,source.epoch,sourceSave);
      stage(receiverRoot,to,receiverEpoch,receiverSave);
      const cold = sequence => ({epoch:receiverEpoch,sequence,squads:source.squads.map(({squad,dead,evidence})=>({squad,dead,evidence}))});
      destination = {state:'verified-cold',worker:to,root:receiverRoot,epoch:receiverEpoch,generation:receiverSave.proof,
        origin:sourceSave.proof,first:cold(8),last:cold(9)};
      write(sourceRoot,'.zonem-host.lock',squadCheckpointSeal(source));
      write(receiverRoot,'.zonem-host.lock',squadCheckpointSeal(destination));
      if (!pending) assert(await authority.adoptWorldCheckpoint({source,destination}));
      // Exercise the database and receipt checks even if an operator removed a cold seal.
      unlinkSync(join(receiverRoot,'.zonem-host.lock'));
    }
    receipt.sealShutdown({dir:io,receiptEpoch:receiverEpoch,child:{exitCode:0,signalCode:null}});
  } finally { authority.close(); runtime.close(); store.close(); }
  if (legacy) withDb(world,db=>db.exec(`DROP VIEW squad_world_checkpoint_blocked;
    DROP TABLE squad_world_checkpoint_squads; DROP TABLE squad_world_checkpoint_moves; DROP TABLE squad_world_checkpoint_targets;`));
  return {server,game,sourceRoot,receiverRoot,world,bundle,restored,config,source,destination,receiverSave};
}

function snapshot(db) {
  return Object.fromEntries(['squad_workers','squad_world_checkpoint_targets','squad_world_checkpoint_moves',
    'squad_world_checkpoint_squads','squad_authority','squad_deaths'].map(table=>
    [table,db.prepare(`SELECT * FROM ${table} ORDER BY 1,2`).all()]));
}

function changeBundleWorld(bundle, mutate) {
  const path = join(bundle,'world.sqlite'), manifestPath = join(bundle,'bundle.json');
  withDb(path,mutate);
  const data = readFileSync(path), manifest = JSON.parse(readFileSync(manifestPath,'utf8'));
  manifest.sqlite[0] = {size:data.length,sha256:digest(data)};
  writeFileSync(manifestPath,JSON.stringify(manifest));
}

test('settled whole-world adoption rebinds only the active worker and preserves historical identities', async t => {
  const f = await fixture(t);
  const section = 'sim_default_stalker_0';
  const seed = { branches: [f.source.worker,f.destination.worker], cohorts:[first,second].map((squad,index)=>({
    group:squad.id, roster:squad.members.map((member,slot)=>({member,engineId:100+index*2+slot,section})),
  })) };
  const originalAuthority = openSquadAuthority(f.world);
  let catalogue;
  try {
    catalogue = withDb(f.world,db=>{
      openSquadSeedFence(db,originalAuthority,seed);
      return db.prepare('SELECT catalogue FROM squad_seed_fence').get().catalogue;
    });
  } finally { originalAuthority.close(); }
  const before = withDb(f.world,snapshot);
  await backupManagedReceiptBundle(f.server,f.bundle);
  await restoreManagedReceiptBundle(f.server,f.bundle,f.restored,f.game);
  const path = join(f.restored,'world.sqlite'), restoredRoot = join(f.restored,'workers',cordon);
  const after = withDb(path,snapshot);
  assert.deepEqual(withDb(f.world,snapshot),before);
  for (const key of Object.keys(before).filter(key=>key!=='squad_workers')) assert.deepEqual(after[key],before[key]);
  const original = before.squad_workers.find(row=>row.world===f.source.worker.world);
  assert.deepEqual(after.squad_workers.find(row=>row.world===original.world),original);
  const active = before.squad_workers.find(row=>row.world===f.destination.worker.world);
  assert.notEqual(after.squad_workers.find(row=>row.world===active.world).directory,active.directory);
  assert.equal(readFileSync(join(f.sourceRoot,'.zonem-host.lock'),'utf8'),squadCheckpointSeal(f.source));
  assert.deepEqual(readFileSync(join(restoredRoot,'appdata','zonem_saves',f.receiverSave.proof.stem+'.scop')),f.receiverSave.native);
  assert.deepEqual(readFileSync(join(restoredRoot,'appdata','zonem_saves',f.receiverSave.proof.stem+'.scoc')),f.receiverSave.marshal);
  const authority = openSquadAuthority(path);
  try {
    assert.deepEqual(authority.worker(cordon,restoredRoot),f.destination.worker);
    assert.equal(authority.revision(first.id,f.destination.worker),2);
    assert.deepEqual([...authority.observeRoster(second.id,f.destination.worker,[]).dead],[second.commander]);
    assert.throws(()=>authority.register(outsider,f.source.worker),/reserved or retired/);
    withDb(path,db=>{
      const reopened = openSquadSeedFence(db,authority);
      const row = { id:'e100_9', kind:'s', section };
      const proof = { group:first.id, member:first.commander };
      assert.equal(reopened.permits(f.source.worker,row,proof),false);
      assert.equal(reopened.permits(f.source.worker,row,{untracked:true}),false,
        'the retired native slot must stay fenced even after losing its lifetime and tags');
      assert.equal(reopened.permits(f.destination.worker,row,proof),true);
      assert.equal(db.prepare('SELECT catalogue FROM squad_seed_fence').get().catalogue,catalogue);
    });
  } finally { authority.close(); }
});

test('uncommitted checkpoint reservation blocks backup even with a managed shutdown seal', async t => {
  const f = await fixture(t,{pending:true});
  const before = withDb(f.world,snapshot);
  await assert.rejects(backupManagedReceiptBundle(f.server,f.bundle),/reservation is still in flight/);
  assert(!existsSync(f.bundle));
  assert.deepEqual(withDb(f.world,snapshot),before);
  assert.equal(readFileSync(join(f.sourceRoot,'.zonem-host.lock'),'utf8'),squadCheckpointSeal(f.source));
});

test('configured retired directory and copied cold seal are refused without clearing either fence', async t => {
  const f = await fixture(t);
  const oldLock = join(f.sourceRoot,'.zonem-host.lock');
  write(f.server,'server.cfg',f.config+'garbageGame=old\n');
  await assert.rejects(backupManagedReceiptBundle(f.server,f.bundle),/worker is locked/);
  assert.equal(readFileSync(oldLock,'utf8'),squadCheckpointSeal(f.source));
  unlinkSync(oldLock);
  await assert.rejects(backupManagedReceiptBundle(f.server,f.bundle),/retired managed squad identity/);
  write(f.server,'server.cfg',f.config);
  await backupManagedReceiptBundle(f.server,f.bundle);
  const lock = join(f.bundle,'workers',cordon,'.zonem-host.lock');
  writeFileSync(lock,squadCheckpointSeal(f.destination));
  await assert.rejects(restoreManagedReceiptBundle(f.server,f.bundle,f.restored,f.game),/checkpoint seal/);
  assert.equal(readFileSync(lock,'utf8'),squadCheckpointSeal(f.destination));
  assert(!existsSync(f.restored));
});

test('restore refuses an incomplete adoption and a mismatched receiver generation with valid bundle digests', async t => {
  const f = await fixture(t);
  await backupManagedReceiptBundle(f.server,f.bundle);
  const worldFile = join(f.bundle,'world.sqlite'), bundleFile = join(f.bundle,'bundle.json');
  const pristine = readFileSync(worldFile), manifest = readFileSync(bundleFile);
  changeBundleWorld(f.bundle,db=>db.exec('DELETE FROM squad_world_checkpoint_squads'));
  await assert.rejects(restoreManagedReceiptBundle(f.server,f.bundle,f.restored,f.game),/Incomplete managed squad checkpoint cohort/);
  assert(!existsSync(f.restored));
  writeFileSync(worldFile,pristine);
  writeFileSync(bundleFile,manifest);
  changeBundleWorld(f.bundle,db=>db.prepare('UPDATE squad_world_checkpoint_moves SET destination_native=?').run(digest('unrelated save')));
  await assert.rejects(restoreManagedReceiptBundle(f.server,f.bundle,f.restored,f.game),/does not match the adopted checkpoint/);
  assert(!existsSync(f.restored));
  writeFileSync(worldFile,pristine);
  writeFileSync(bundleFile,manifest);
  changeBundleWorld(f.bundle,db=>db.exec(`DELETE FROM squad_world_checkpoint_squads; DELETE FROM squad_world_checkpoint_moves;`));
  await assert.rejects(restoreManagedReceiptBundle(f.server,f.bundle,f.restored,f.game),/reservation is still in flight/);
  assert(!existsSync(f.restored));
});

test('settled bundles from before whole-world checkpoint adoption still restore', async t => {
  const f = await fixture(t,{legacy:true});
  await backupManagedReceiptBundle(f.server,f.bundle);
  await restoreManagedReceiptBundle(f.server,f.bundle,f.restored,f.game);
  withDb(join(f.restored,'world.sqlite'),db=>{
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM squad_authority').get().count,1);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='squad_world_checkpoint_targets'").get(),undefined);
  });
});

test('the active receiver can seal and restore a later managed boot without rewriting adoption history', async t => {
  const f = await fixture(t);
  const runtime = openManagedReceiptRuntime(f.world);
  const boot = epoch(3), saved = generation(cordon,'later managed epoch');
  try {
    const binding = runtime.forWorker(cordon,f.receiverRoot), io = join(f.receiverRoot,'appdata','zonem');
    assert(binding.workerOptions.recoverReceipts({dir:io,level:cordon,checkpoint:{stem:f.receiverSave.proof.stem,marshaled:true}}));
    assert(binding.workerOptions.authorizeBoot({level:cordon,epoch:boot}));
    stage(f.receiverRoot,f.destination.worker,boot,saved);
    binding.sealShutdown({dir:io,receiptEpoch:boot,child:{exitCode:0,signalCode:null}});
  } finally { runtime.close(); }
  await backupManagedReceiptBundle(f.server,f.bundle);
  await restoreManagedReceiptBundle(f.server,f.bundle,f.restored,f.game);
  const adopted = withDb(join(f.restored,'world.sqlite'),db=>db.prepare('SELECT destination_stem FROM squad_world_checkpoint_moves').get());
  assert.equal(adopted.destination_stem,f.receiverSave.proof.stem);
  const saves = join(f.restored,'workers',cordon,'appdata','zonem_saves');
  assert.deepEqual(readFileSync(join(saves,saved.proof.stem+'.scop')),saved.native);
});
