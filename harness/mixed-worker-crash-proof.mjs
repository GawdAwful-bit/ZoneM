import assert from 'node:assert/strict';
import { createHash,randomBytes } from 'node:crypto';
import { createReadStream,lstatSync,mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPopulation } from '../src/population.mjs';
import { inspectMixedWorkerCheckpoint } from './mixed-hard-stop.mjs';
import { parseSquadFrame,sameSquad } from './squad-world.mjs';

export const levels = Object.freeze(['l01_escape','l02_garbage']);
const probe = new URL('./squad-world.script',import.meta.url);
const entry = path => lstatSync(path,{ throwIfNoEntry: false });
const inbox = 'squad-world-control.txt';
const outbox = 'squad-world-out.txt';
const lock = '.zonem-host.lock';
const mailbox = path => join(path,'appdata','zonem');
const saves = path => join(path,'appdata','zonem_saves');
const manifest = (path,level) => join(saves(path),`zonem-${level}.json`);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function read(path,limit) {
  try {
    const info = entry(path);
    if (!info) return;
    assert(info.isFile() && info.size <= limit,'Invalid private evidence file '+path);
    const raw = readFileSync(path,'utf8');
    assert(raw.length <= limit,'Private evidence file exceeds its limit');
    return raw;
  } catch (error) {
    if (!['ENOENT','EBUSY','EPERM','EACCES'].includes(error.code)) throw error;
  }
}

export function stageMixedWorkerRoster(path,level) {
  assert(levels.includes(level));
  let script = readFileSync(probe,'utf8');
  const start = script.indexOf('local function read_control()');
  const end = script.indexOf('local function ordinary(se)',start);
  assert(start > 0 && end > start && script.includes("local level_name = 'l01_escape'"),'Stock roster probe contract changed');
  // Keep only selection and read-only restoration. The route probe's Garbage
  // command can relocate a delivered group and is unsuitable here.
  script = (script.slice(0,start) + `local function read_control()
    if read('worker-level.txt', 32) ~= level_name .. '\\n' then return end
    local request = read('squad-world-control.txt', 80)
    if not request then return end
    local tag = request:match('^select ([a-f0-9]+)\\n$')
    if tag and #tag == 32 then return { mode = 'selected', tag = tag } end
    local id
    tag, id = request:match('^restore ([a-f0-9]+) ([1-9]%d*)\\n$')
    id = tonumber(id)
    if tag and #tag == 32 and engine_id(id) then return { mode = 'restored', tag = tag, id = id } end
end

` + script.slice(end)).replace("local level_name = 'l01_escape'",`local level_name = '${level}'`);
  const dir = join(path,'gamedata','scripts');
  mkdirSync(dir,{ recursive: true });
  writeFileSync(join(dir,'zonem_mixed_worker_crash_probe.script'),script,{ flag:'wx' });
}

function idle(record) {
  const { path,level } = record;
  const dir = mailbox(path);
  const pending = ['snapshot.txt','quit.txt','worker-saved.txt','worker-error.txt'].map(name => join(dir,name));
  pending.push(manifest(path,level)+'.tmp',...['','.tmp'].map(ext => join(saves(path),`.zonem-${level}-cleanup.json${ext}`)));
  if (pending.some(entry)) throw Error('MIXED_WORKER_CRASH_PENDING_SAVE '+level);
}

export async function durableWorkerCheckpoint(record,stem) {
  const { path,level } = record;
  idle(record);
  const info = inspectMixedWorkerCheckpoint(path,level);
  assert(info.status === 'present' && info.companion && (!stem || info.stem === stem),
    'MIXED_WORKER_CRASH_MISSING_CHECKPOINT '+JSON.stringify(info));
  const file = manifest(path,level);
  const raw = read(file,2048);
  assert(raw,'Missing committed manifest '+level);
  const value = JSON.parse(raw);
  assert.equal(value.stem,info.stem,'Manifest changed while being read');
  assert.equal(value.sha256,info.sha256,'Manifest changed while being read');
  assert.equal(value.companion?.sha256,info.companion,'Manifest changed while being read');
  for (const [extension,hash] of [['.scop',info.sha256],['.scoc',info.companion]]) {
    const filename = join(saves(path),info.stem+extension);
    const before = lstatSync(filename,{ bigint: true });
    assert(before.isFile() && before.size <= 512n*1024n*1024n,'Invalid native checkpoint file '+level+extension);
    const fingerprint = createHash('sha256');
    for await (const chunk of createReadStream(filename)) fingerprint.update(chunk);
    const after = lstatSync(filename,{ bigint: true });
    assert(before.isFile() && after.isFile() && before.ino === after.ino && before.size === after.size &&
      before.mtimeNs === after.mtimeNs,'Checkpoint changed while hashing '+level+extension);
    assert.equal(fingerprint.digest('hex'),hash,'MIXED_WORKER_CRASH_CORRUPT_CHECKPOINT '+level+extension);
  }
  assert.equal(read(file,2048),raw,'Manifest changed while hashing '+level);
  idle(record);
  return { ...info,manifestSha256: digest(raw) };
}

export function createWorkerCrashProof({ signal,evidence,checkStorage,timeout = 120_000 }) {
  const boots = new Map();
  const proofs = new Map();
  const killed = new Map();
  let capturing = false;
  evidence.native = {};

  async function wait(label,record,observer) {
    const end = performance.now()+timeout;
    do {
      signal.throwIfAborted();
      assert(record.worker.child.exitCode === null && record.worker.child.signalCode === null,'Worker exited during '+label);
      const value = observer();
      if (value) return value;
      assert(!entry(join(record.worker.dir,'worker-error.txt')),'Native fixture reported an error during '+label);
      await sleep(100,undefined,{ signal });
    } while (performance.now() < end);
    throw Error('Timed out waiting for '+label+' in '+record.level);
  }

  function roster(record,tag,status,after = 0) {
    return wait('stock squad '+status,record,() => {
      const frame = parseSquadFrame(read(join(record.worker.dir,outbox),8192),tag);
      if (frame?.status === status && frame.sequence > after && frame.actorLevel === record.level && frame.level === record.level)
        return frame;
    });
  }

  async function population(record) {
    const parser = createPopulation(record.level);
    const sample = () => {
      const raw = read(join(record.worker.dir,'population-out.txt'),4*1024*1024);
      if (parser.ingest(raw,performance.now()) && raw.split('\n').slice(1,-1).some(line => Number(line.split(/[ \t]+/)[6]) > 0))
        return Number(raw.split('\n',1)[0]);
    };
    const first = await wait('native population',record,sample);
    const next = await wait('advancing native population',record,sample);
    assert(next > first);
    return [first,next];
  }

  function owned(record) {
    const { path,level,worker } = record;
    const child = worker?.child;
    assert(boots.get(level)?.record === record && worker.dir === mailbox(path) && realpathSync(path) === path &&
      realpathSync(worker.dir) === worker.dir && child.spawnfile === join(path,'bin','AnomalyDX11.exe') &&
      entry(join(path,lock))?.isFile() && child.pid && child.exitCode === null && child.signalCode === null,
    'MIXED_WORKER_CRASH_NOT_OWNED '+level);
    return child;
  }

  async function beforeBoot(record,expected) {
    signal.throwIfAborted();
    checkStorage();
    const { path,level } = record;
    const dir = mailbox(path);
    const proof = proofs.get(level);
    assert(!entry(join(path,lock)),'Worker lock remained before launch '+level);
    if (expected) {
      assert(proof && killed.has(proof.record),'Missing prior worker proof '+level);
      assert.deepEqual(await durableWorkerCheckpoint(record,expected.stem),proof.checkpoint);
      rmSync(join(dir,outbox),{ force: true });
      // Reuse the original tag and squad ID. No selection or tagging on recovery.
      writeFileSync(join(dir,inbox),`restore ${proof.selected.tag} ${proof.selected.id}\n`);
    } else {
      assert(!proof && !boots.has(level),'Unexpected extra native generation '+level);
      mkdirSync(dir,{ recursive: true });
      writeFileSync(join(dir,inbox),`select ${randomBytes(16).toString('hex')}\n`,{ flag:'wx' });
    }
  }

  async function afterBoot(record,epoch,expected) {
    const { level,worker } = record;
    const prior = boots.get(level);
    boots.set(level,{ record,epoch });
    owned(record);
    if (!expected) return;
    assert.notEqual(epoch,prior.epoch,'Native epoch did not advance '+level);
    const launch = `server(${expected.stem}/single/alife/load)`;
    assert(worker.child.spawnargs.includes(launch),'Worker did not load the exact committed stem '+level);
    const proof = proofs.get(level);
    const restored = await roster(record,proof.selected.tag,'restored');
    assert(sameSquad(proof.selected,restored),'MIXED_WORKER_CRASH_ROSTER_MISMATCH '+level);
    const next = await roster(record,proof.selected.tag,'restored',restored.sequence);
    assert(sameSquad(proof.selected,next),'Recovered stock roster did not remain stable '+level);
    evidence.native[level].recovered = { epoch,launch,roster: next,population: await population(record) };
  }

  function pair(records) {
    assert(records.length === levels.length && levels.every(level => records.some(r => r.level === level)),
      'MIXED_WORKER_CRASH_EXPECTED_BOTH_WORKERS');
    return records;
  }

  async function capture(records) {
    assert(!capturing && !proofs.size,'Worker crash checkpoint already attempted');
    capturing = true;
    const results = await Promise.allSettled(pair(records).map(async record => {
      const { path,level,worker } = record;
      owned(record);
      const tag = /^select ([a-f0-9]{32})\n$/.exec(read(join(worker.dir,inbox),80))?.[1];
      assert(tag,'Missing private stock roster tag '+level);
      const selected = await roster(record,tag,'selected');
      idle(record);
      checkStorage();
      const { stem } = await worker.snapshot();
      assert.equal(read(join(mailbox(path),'worker-snapshot-saved.txt'),128),stem+' marshal\n');
      const checkpoint = await durableWorkerCheckpoint(record,stem);
      const after = await roster(record,tag,'selected',selected.sequence);
      assert(sameSquad(selected,after),'Stock roster changed across its checkpoint '+level);
      const seen = await population(record);
      proofs.set(level,{ record,checkpoint,selected });
      evidence.native[level] = { epoch:boots.get(level).epoch,checkpoint,selected,population: seen };
    }));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    assert.notEqual(proofs.get(levels[0]).selected.tag,proofs.get(levels[1]).selected.tag);
    assert.notEqual(boots.get(levels[0]).epoch,boots.get(levels[1]).epoch);
  }

  async function preflight(records) {
    checkStorage();
    assert.equal(proofs.size,levels.length,'MIXED_WORKER_CRASH_EXPECTED_BOTH_CHECKPOINTS');
    await Promise.all(pair(records).map(async record => {
      owned(record);
      const proof = proofs.get(record.level);
      assert.equal(proof.record,record);
      assert.deepEqual(await durableWorkerCheckpoint(record),proof.checkpoint,'Committed native generation changed');
    }));
    signal.throwIfAborted();
    for (const record of records) { owned(record); idle(record); }
  }

  async function killOwned(record) {
    const { path,level,worker } = record;
    const child = owned(record);
    const exited = Promise.withResolvers();
    const deadline = new AbortController();
    const onClose = (code,signal) => exited.resolve({ code,signal });
    child.once('close',onClose);
    let exit;
    try {
      if (!child.kill('SIGKILL')) assert(owned(record).kill('SIGKILL'),'Could not hard-stop private '+level+' worker');
      exit = await Promise.race([exited.promise,sleep(10_000,undefined,{ signal:deadline.signal })]);
      assert(exit && (exit.signal === 'SIGKILL' || (process.platform === 'win32' && exit.code)),'Expected an abrupt native exit '+level);
    } finally {
      deadline.abort();
      child.removeListener('close',onClose);
    }
    // Stop after close only. The existing worker lifecycle waits for cleanup
    // and reports that it could not issue a final save request.
    await assert.rejects(worker.stop(),{ message:`The ${level} worker exited before a save could be requested. The previous save was preserved.` });
    assert(!entry(join(path,lock)),'Native process ownership lock remained '+level);
    return { pid:child.pid,...exit };
  }

  async function cut(records) {
    for (const record of pair(records)) {
      const done = (async () => {
        const exit = await killOwned(record);
        const { level } = record;
        const checkpoint = await durableWorkerCheckpoint(record);
        assert.deepEqual(checkpoint,proofs.get(level).checkpoint,'Checkpoint changed across hard exit '+level);
        evidence.native[level].hardExit = { ...exit,checkpointUnchanged:true };
        const { manifestSha256,...summary } = checkpoint;
        return { before:summary,after:summary };
      })();
      killed.set(record,done);
    }
    const results = await Promise.allSettled(records.map(record => killed.get(record)));
    const failures = results.filter(result => result.status === 'rejected');
    if (failures.length) throw new AggregateError(failures.map(result => result.reason),'MIXED_WORKER_CRASH_CUT_REFUSED');
    return results.map(result => result.value);
  }

  function cleanup(record,graceful) {
    if (killed.has(record)) return killed.get(record);
    const proof = proofs.get(record.level);
    if (proof && proof.record !== record && !evidence.native[record.level].recovered) {
      const child = record.worker.child;
      // Never replace the trusted checkpoint with a save from an unverified boot.
      if (child.exitCode === null && child.signalCode === null) return killOwned(record);
      return;
    }
    return graceful();
  }

  return { beforeBoot,afterBoot,capture,preflight,cut,cleanup };
}
