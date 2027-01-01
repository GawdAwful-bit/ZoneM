import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { setInterval } from 'node:timers';
import { test } from 'node:test';
import { createWorkerCrashProof,durableWorkerCheckpoint,levels,stageMixedWorkerRoster } from '../harness/mixed-worker-crash-proof.mjs';
import { exerciseMixedWorkerCrash,runMixedWorkerCrash,verifyMixedWorkerWelcome } from '../harness/mixed-worker-crash.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const saveDir = record => join(record.path,'appdata','zonem_saves');
const checkpointName = record => join(saveDir(record),`zonem-${record.level}.json`);
const saveStem = record => `zonem_${record.level}_${'a'.repeat(32)}`;

function publishCheckpoint(record) {
  const stem = saveStem(record);
  const save = 'native checkpoint';
  const companion = 'serialized native squad tag';
  mkdirSync(saveDir(record),{ recursive:true });
  writeFileSync(join(saveDir(record),stem+'.scop'),save);
  writeFileSync(join(saveDir(record),stem+'.scoc'),companion);
  writeFileSync(checkpointName(record),JSON.stringify({ version:1,level:record.level,stem,size:save.length,sha256:hash(save),
    companion:{ size:companion.length,sha256:hash(companion) } }));
  writeFileSync(join(record.worker.dir,'worker-snapshot-saved.txt'),stem+' marshal\n');
  return { stem };
}

function fixture(t) {
  const temp = resolve('.local','temp98');
  mkdirSync(temp,{ recursive:true });
  const root = mkdtempSync(join(temp,'mixed-worker-crash-test-'));
  const abort = new AbortController();
  const report = {};
  const audit = [];
  const proof = createWorkerCrashProof({ signal:abort.signal,evidence:report,checkStorage() {},timeout:1500 });
  const timers = [];
  t.after(() => {
    abort.abort();
    timers.forEach(clearInterval);
    rmSync(root,{ recursive:true,force:true });
  });
  const paths = levels.map(level => {
    const path = join(root,level);
    mkdirSync(path);
    return path;
  });

  function native(record,index,expected,{ wrongRoster=false,wrongStem=false }={}) {
    const { path,level } = record;
    const lock = join(path,'.zonem-host.lock');
    const dir = join(path,'appdata','zonem');
    const out = join(dir,'squad-world-out.txt');
    if (expected) assert(!existsSync(out),'Prior generation roster mailbox was not cleared');
    const [,tag] = readFileSync(join(dir,'squad-world-control.txt'),'utf8').split(' ');
    const rosterTag = tag.trim();
    if (expected && report.native[level]) assert.equal(readFileSync(join(dir,'squad-world-control.txt'),'utf8'),
      `restore ${report.native[level].selected.tag} ${20+index}\n`);
    writeFileSync(lock,'fixture');
    const child = new EventEmitter();
    const epoch = String(100+index+(expected?10:0)).padStart(29,'0');
    writeFileSync(join(dir,'worker-epoch.txt'),epoch+'\n');
    child.pid = Number(epoch);
    child.exitCode = child.signalCode = null;
    child.spawnfile = join(path,'bin','AnomalyDX11.exe');
    child.spawnargs = [wrongStem ? 'server(all/single/alife/new)' : `server(${expected?.stem}/single/alife/load)`];
    let seq = 0;
    const publish = () => {
      seq++;
      const squadId = 20+index;
      const name = wrongRoster ? 'different_member' : 'stock_member';
      writeFileSync(out,`squad-world-v1 ${rosterTag} ${seq} ${expected?'restored':'selected'} ${level}\n`+
        `s ${squadId} stock_squad stalker_sim_squad_novice 1000 1 1 ${level} 1 2\n`+
        `m 1000 ${name} sim_default_stalker_0 1 1\nEND\n`);
      writeFileSync(join(dir,'population-out.txt'),`${seq}\nn 1000 0 0 0 0 1 s sim_default_stalker_0 actors/stock -\nEND\n`);
    };
    publish();
    const timer = setInterval(publish,35);
    timers.push(timer);
    child.kill = cut => {
      audit.push({ action:'kill',index,cut });
      clearInterval(timer);
      child.signalCode = cut;
      queueMicrotask(() => child.emit('close',null,cut));
      return true;
    };
    record.worker = { dir,child,
      async snapshot() {
        audit.push({ action:'snapshot',index });
        return publishCheckpoint(record);
      },
      async stop() {
        if (expected && child.signalCode === null) {
          audit.push({ action:'cleanup',index });
          clearInterval(timer);
          rmSync(lock);
          child.exitCode = 0;
          child.emit('close',0,null);
          return;
        }
        assert.equal(child.signalCode,'SIGKILL','Production stop API must only reap the original after its hard exit');
        audit.push({ action:'reap',index });
        rmSync(lock);
        throw Error(`The ${level} worker exited before a save could be requested. The previous save was preserved.`);
      },
    };
    return epoch;
  }
  async function boot(index,expected,options) {
    const record = { path:paths[index],level:levels[index] };
    await proof.beforeBoot(record,expected);
    const epoch = native(record,index,expected,options);
    await proof.afterBoot(record,epoch,expected);
    return record;
  }
  return { root,paths,boot,proof,report,audit,native,signal:abort.signal };
}

test('both workers hard-exit before reaping and load their own marshaled stock roster',async t => {
  const { boot,proof,report,audit } = fixture(t);
  const original = await Promise.all([boot(0),boot(1)]);
  await proof.capture(original);
  await proof.preflight(original);
  const generations = await proof.cut(original);
  assert.deepEqual(audit.map(row => row.action),['snapshot','snapshot','kill','kill','reap','reap']);
  for (const [i,{ before,after }] of generations.entries()) {
    assert.deepEqual(before,after);
    assert.equal(after.level,levels[i]);
    await proof.cleanup(original[i],() => assert.fail('Original hard-stopped worker cannot save on cleanup'));
  }
  await Promise.all(generations.map(({ after },i) => boot(i,after)));
  for (const level of levels) {
    const result = report.native[level];
    assert.equal(result.hardExit.checkpointUnchanged,true);
    assert.equal(result.recovered.roster.tag,result.selected.tag);
    assert.notEqual(result.recovered.epoch,result.epoch);
    assert(result.recovered.population[1] > result.recovered.population[0]);
  }
});

test('refuses cut for a missing worker, a pending save and same-size save corruption',async t => {
  const { boot,proof,audit } = fixture(t);
  const original = await Promise.all([boot(0),boot(1)]);
  await assert.rejects(proof.preflight(original.slice(1)),/EXPECTED_BOTH_CHECKPOINTS/);
  await proof.capture(original);
  await assert.rejects(proof.preflight(original.slice(1)),/EXPECTED_BOTH_WORKERS/);
  const pending = join(original[0].worker.dir,'snapshot.txt');
  writeFileSync(pending,'request');
  await assert.rejects(proof.preflight(original),/PENDING_SAVE/);
  rmSync(pending);
  const save = join(saveDir(original[1]),saveStem(original[1])+'.scoc');
  const bytes = readFileSync(save);
  bytes[0] ^= 1;
  writeFileSync(save,bytes);
  await assert.rejects(proof.preflight(original),/CORRUPT_CHECKPOINT/);
  assert(audit.every(row => row.action === 'snapshot'));
});

test('a matching saved ID cannot substitute for the tagged roster or a verified load',async t => {
  const { boot,proof,report } = fixture(t);
  const original = await Promise.all([boot(0),boot(1)]);
  await proof.capture(original);
  await proof.preflight(original);
  const generations = await proof.cut(original);
  const originalManifest = readFileSync(checkpointName(original[1]));
  writeFileSync(checkpointName(original[1]),Buffer.concat([originalManifest,Buffer.from('\n')]));
  assert.notEqual((await durableWorkerCheckpoint(original[1])).manifestSha256,report.native[levels[1]].checkpoint.manifestSha256);
  await assert.rejects(boot(1,generations[1].after),/manifestSha256/);
  writeFileSync(checkpointName(original[1]),originalManifest);
  await assert.rejects(boot(1,generations[1].after,{ wrongStem:true }),/exact committed stem/);
  await assert.rejects(boot(0,generations[0].after,{ wrongRoster:true }),/ROSTER_MISMATCH/);
});

test('stages both map-specific stock probes with read-only restoration controls',t => {
  const { paths } = fixture(t);
  for (const [i,path] of paths.entries()) {
    stageMixedWorkerRoster(path,levels[i]);
    const script = readFileSync(join(path,'gamedata','scripts','zonem_mixed_worker_crash_probe.script'),'utf8');
    assert(script.includes(`local level_name = '${levels[i]}'`));
    const controls = script.slice(script.indexOf('local function read_control'),script.indexOf('local function ordinary'));
    assert.match(controls,/mode = 'restored', tag = tag, id = id/);
    assert.doesNotMatch(controls,/travel|relocate|destination|handoff/);
    assert.throws(() => stageMixedWorkerRoster(path,levels[i]),{ code:'EEXIST' });
  }
});

test('requires the live opt-in and rejects stale or wrong-world admissions',async () => {
  await assert.rejects(runMixedWorkerCrash(),/Explicitly opt in/);
  await assert.rejects(runMixedWorkerCrash({ disposable:true,players:33 }),/2 to 32/);
  const row = { id:'trial-01',characterId:'one',pose:{ level:levels[0],x:2,y:0,z:3,yaw:0 } };
  const frame = { id:row.id,worldId:'owned',characterId:row.characterId,spawn:row.pose,restored:true };
  verifyMixedWorkerWelcome(frame,'owned',row);
  assert.throws(() => verifyMixedWorkerWelcome({ ...frame,worldId:'different' },'owned',row),/another world/);
  assert.throws(() => verifyMixedWorkerWelcome({ ...frame,restored:false },'owned',row),/restored private account/);
  assert.throws(() => verifyMixedWorkerWelcome({ ...frame,spawn:{ ...row.pose,yaw:1 } },'owned',row),/exact committed pose/);
});

test('real private controller reconnects TLS peers to both hard-stopped worker fixtures',async t => {
  const fixtureState = fixture(t);
  const { root,native,signal,audit } = fixtureState;
  const workers = Object.fromEntries(levels.map(level => {
    const path = join(root,'mixed-crash-workers',level);
    mkdirSync(path,{ recursive:true });
    writeFileSync(join(path,'.zonem-host'),'fixture');
    return [level,path];
  }));
  const report = {};
  async function nativeStart(path,{ level }) {
    const record = { path,level };
    const expected = existsSync(checkpointName(record)) ? { stem:saveStem(record) } : undefined;
    native(record,levels.indexOf(level),expected);
    return record.worker;
  }
  const bounded = AbortSignal.any([signal,AbortSignal.timeout(18_000)]);
  await exerciseMixedWorkerCrash({ root:join(root,'private-server'),workers,players:2,signal:bounded,report,
    checkStorage:() => bounded.throwIfAborted(),nativeStart });
  assert.equal(report.passed,true);
  assert.equal(report.disconnected,2);
  assert.equal(report.freshSequenceAccepted,2);
  assert.equal(audit.filter(row => row.action === 'snapshot').length,2);
  assert.deepEqual(audit.slice(2,6).map(row => row.action),['kill','kill','reap','reap']);
  assert.equal(audit.filter(row => row.action === 'cleanup').length,2);
});
