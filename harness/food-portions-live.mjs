import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { startBridge } from '../client/bridge.mjs';
import { createCertificate } from '../dedicated/certificate.mjs';
import { provisionWorker } from '../dedicated/worker.mjs';
import { prepareGame } from '../launcher/controller.mjs';
import { openFoodPortions, portionFood } from '../src/food-portions.mjs';
import { openWorld } from '../src/persistence.mjs';
import { startServer } from '../src/server.mjs';
import { PLAYTEST } from '../src/world.mjs';
import { backgroundGame } from './background-client.mjs';
import { foodPortionRegistry } from './food-portions-registry.mjs';
import { verifyPortionFood } from './food-portions-stock.mjs';

const host = '127.0.0.1', id = 'alpha';
const usage = 'Use Windows and --live --source STOPPED_DISPOSABLE_GAME --root NEW_DIRECTORY [--background SERVER_PACKAGE]';
const entry = path => lstatSync(path,{throwIfNoEntry:false});
const scriptRoot = new URL('../client/gamedata/scripts/',import.meta.url);

function readReply(path, nonce) {
  let bytes;
  try {
    const info = entry(path);
    if (!info) return;
    assert.ok(info.isFile() && info.nlink === 1 && info.size <= 512,'Unexpected native portion reply file');
    bytes = readFileSync(path,'utf8');
  } catch (error) {
    if (['ENOENT','EACCES','EPERM','EBUSY'].includes(error.code)) return;
    throw error;
  }
  return parseFoodPortionReply(bytes,nonce);
}

export function parseFoodPortionReply(bytes, nonce) {
  if (typeof bytes !== 'string' || bytes.length > 512 || !/^[a-f0-9]{32}$/.test(nonce)) return;
  const prefix = 'FOOD_PORTION_1 ' + nonce + '\n';
  if (!bytes.startsWith(prefix) || !bytes.endsWith('\nEND\n')) return;
  const row = bytes.slice(prefix.length,-5);
  const denial = /^DENIED(?: ([a-z_]{1,40}))?$/.exec(row);
  if (denial) {
    const reason = denial[1] ?? 'legacy_denial';
    throw Object.assign(Error('Native MRE probe denied the operation (' + reason + ')'),{nativeReason:reason});
  }
  if (row === 'GATED') return { gated:true };
  if (row === 'SAMPLE 0 0 - -') return { count:0, uses:0 };
  const sample = /^SAMPLE 1 ([1-3]) (\d{1,5}) ([A-Za-z0-9_.-]{1,96})$/.exec(row);
  if (sample && Number(sample[2]) <= 65534)
    return { count:1,uses:Number(sample[1]),nativeId:Number(sample[2]),nativeName:sample[3] };
  const used = /^USED ([a-f0-9]{32}) (\d{1,5}) ([A-Za-z0-9_.-]{1,96}) ([1-3]) ([0-2]) 1$/.exec(row);
  if (used && Number(used[2]) <= 65534 && Number(used[4]) === Number(used[5])+1) {
    const uses = Number(used[5]);
    return { token:used[1],nativeId:Number(used[2]),nativeName:used[3],before:Number(used[4]),
      uses,count:uses ? 1 : 0,callbacks:1,...(!uses && {onlineAbsent:true,alifeAbsent:true}) };
  }
  throw Error('Malformed native MRE evidence');
}

function cleanPaths(options) {
  assert.ok(process.platform === 'win32' && options.live === true && options.source && options.root,usage);
  const source = realpathSync(options.source);
  const requested = resolve(options.root);
  const root = join(realpathSync(dirname(requested)),basename(requested));
  const inside = (parent,path) => {
    const suffix = relative(parent,path);
    return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..'+sep);
  };
  assert.ok(!inside(root,source) && !inside(source,root) && !entry(root),'Use a fresh output outside the base Game');
  for (const name of ['.zonem-host','.zonem-host.lock','appdata/zonem','gamedata/configs/axr_options.ltx.zonem-backup'])
    assert.ok(!entry(join(source,name)),'Use a clean, stopped disposable base Game');
  const helper = options.background && resolve(options.background,'WorkerWindow.exe');
  if (helper) assert.ok(entry(helper)?.isFile(),'Expected WorkerWindow.exe in the disposable server package');
  return { source,root,helper };
}

export async function runFoodPortionLive(options, parent) {
  const {source,root,helper} = cleanPaths(options);
  const stockAudit = await verifyPortionFood();
  const control = new AbortController();
  const signal = AbortSignal.any([control.signal,AbortSignal.timeout(360000),...(parent ? [parent] : [])]);
  signal.throwIfAborted();
  mkdirSync(root);
  const report = { passed:false,stockAudit,portions:[],projections:[] };
  const path = join(root,'food-portions.sqlite');
  const db = new DatabaseSync(path);
  const token = randomBytes(32).toString('hex');
  let server, current, failure, caPem;

  async function until(label, test, ms=60000) {
    const deadline = performance.now()+ms;
    do {
      signal.throwIfAborted();
      if (current?.error) throw current.error;
      const value = test();
      if (value) return value;
      await delay(65,undefined,{signal});
    } while (performance.now() < deadline);
    throw Error('Timed out waiting for ' + label);
  }

  async function boot(name) {
    const game = provisionWorker(source,join(root,name));
    const scripts = join(game,'gamedata','scripts');
    mkdirSync(scripts,{recursive:true});
    for (const name of ['zonem.script','zonem_render.script','zonem_loot.script','zonem_loadout.script'])
      copyFileSync(new URL(name,scriptRoot),join(scripts,name),constants.COPYFILE_EXCL);
    copyFileSync(new URL('./food-portions-native.script',import.meta.url),join(scripts,'zonem_food_portions_probe.script'),
      constants.COPYFILE_EXCL);
    const dir = join(game,'appdata','zonem');
    mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,'test.flag'),'',{flag:'wx'});
    writeFileSync(join(dir,'replica.txt'),'client',{flag:'wx'});

    const run = randomUUID(), results = new Map();
    const session = current = { name,dir,run,results,boot:prepareGame(game) };
    session.bridge = startBridge(dir,{host,port:server.port,id,token,secure:true,caPem,build:PLAYTEST,run},{
      onError(error) { session.error = error; },
      onEvent(frame) {
        if (frame.type === 'welcome') session.welcome = frame;
        if (frame.type === 'scene') session.active = frame.down === false;
        if (frame.type === 'retry') session.error = Error('Unexpected socket loss in MRE proof');
        if (frame.type === 'result') results.set(frame.request,frame);
      },
    });
    const child = session.child = spawn(join(game,'bin','AnomalyDX11.exe'),session.boot.args,
      {cwd:game,windowsHide:true,stdio:'ignore'});
    session.exited = new Promise(resolve => {
      child.once('exit',(code,signal) => {
        if (!session.stopping) session.error = Error('Native client exited early');
        resolve({code,signal});
      });
      child.once('error',error => { session.error = error; resolve({error}); });
    });
    if (helper) backgroundGame(helper,game,child,control);
    await until('an authenticated native Cordon actor',() => session.welcome && session.active,120000);
    assert.equal(session.welcome.id,id);
    assert.equal(session.welcome.spawn?.level,'l01_escape');
    return session;
  }

  async function stop(session, force=false) {
    if (session.stopped) return;
    session.stopping = true;
    try {
      if (!session.child) return;
      if (session.child.exitCode === null && session.child.signalCode === null) {
        if (force) session.child.kill();
        else session.bridge.issue('quit');
      }
      const status = await Promise.race([session.exited,delay(15000,{timedOut:true},{ref:false})]);
      if (status.timedOut) {
        session.child.kill();
        await session.exited;
        throw Error('Native MRE client did not stop in time');
      }
      if (!force) assert.equal(status.code,0,'Expected a clean native client exit');
    } finally {
      session.stopped = true;
      try { session.bridge?.stop(); } finally { session.boot.restore(); }
    }
  }

  async function native(session, cmd, nonce = randomBytes(16).toString('hex')) {
    const input = join(session.dir,'food-portions.in');
    const output = join(session.dir,'food-portions.out');
    const operation = cmd.split(' ',1)[0];
    writeFileSync(input,'FOOD_PORTION_1 ' + nonce + ' ' + cmd + '\nEND\n',{flag:'wx'});
    try {
      return await until('native MRE ' + operation,() => readReply(output,nonce),25000);
    } catch (error) {
      report.nativeFailure = {game:session.name,operation,reason:error.nativeReason ?? error.message};
      throw error;
    } finally {
      unlinkSync(input);
    }
  }

  async function command(session, action, args={}) {
    const request = session.bridge.command('portions.'+action,args);
    const frame = await until(action+' response from authenticated server',() => session.results.get(request),8500);
    session.results.delete(request);
    assert.equal(frame.code,undefined,action);
    return frame.data;
  }

  async function project(session, uses) {
    const baselineNonce = randomBytes(16).toString('hex');
    const baseline = await native(session,'sample',baselineNonce);
    assert.deepEqual(baseline,{count:0,uses:0},'Expected zero MRE before cold projection');
    const state = await command(session,'state');
    assert.equal(state.uses,uses);
    assert.equal(state.bound,false);
    report.projections.push({game:session.name,baseline,requestedUses:uses});
    const sample = await native(session,'project '+uses+' '+baselineNonce);
    assert.equal(sample.uses,uses);
    assert.equal(sample.count,1);
    assert.deepEqual(await command(session,'bind',{sample}),{...state,bound:true});
    return sample;
  }

  async function eat(session, sample) {
    const offer = await command(session,'offer',{sample});
    assert.equal(offer.before,sample.uses);
    assert.equal(offer.nativeId,sample.nativeId);
    assert.equal(offer.nativeName,sample.nativeName);
    const args = [offer.token,offer.nativeId,offer.nativeName,offer.before].join(' ');
    assert.deepEqual(await native(session,'gate '+args),{gated:true});
    const receipt = await command(session,'approve',{token:offer.token,sample});
    assert.equal(receipt.confirmed,false);
    assert.equal(receipt.replayed,false);
    assert.equal(receipt.token,offer.token);
    assert.equal(receipt.id,offer.id);
    assert.equal(receipt.section,portionFood.section);
    assert.equal(receipt.before,sample.uses);
    assert.equal(receipt.nativeId,sample.nativeId);
    assert.equal(receipt.nativeName,sample.nativeName);
    assert.equal(receipt.after,sample.uses-1);
    const replay = await command(session,'approve',{token:offer.token,sample});
    assert.deepEqual(replay,{...receipt,replayed:true});
    const evidence = await native(session,'eat '+args);
    assert.equal(evidence.uses,receipt.after);
    assert.equal(evidence.token,receipt.token);
    assert.equal(evidence.nativeId,sample.nativeId);
    assert.equal(evidence.nativeName,sample.nativeName);
    assert.deepEqual(await command(session,'confirm',{token:offer.token,evidence}),{...receipt,confirmed:true});
    report.portions.push({run:session.run,receipt,evidence});
    return evidence;
  }

  try {
    const world = openWorld(db);
    const ledger = openFoodPortions(db);
    const transport = createCertificate(host);
    server = await startServer({host,port:0,accounts:{[id]:token},transport,dbPath:path,playtest:true,
      enabled:['portions'],moduleRegistry:foodPortionRegistry(account=>account === id && current)});
    caPem = transport.cert;
    const first = await boot('original');
    assert.equal(first.welcome.worldId,world.worldId);
    const character = first.welcome.characterId;
    report.characterId = character;
    report.worldId = first.welcome.worldId;
    const lot = randomUUID();
    report.lot = ledger.grant(character,lot,{section:portionFood.section,count:1,uses:3});
    report.original = await project(first,3);
    await eat(first,report.original);
    assert.equal((await command(first,'state')).uses,2);
    await stop(first);
    current = undefined;
    await until('previous character connection to close',() => server.stats().online === 0,8500);

    const fresh = await boot('cold');
    assert.equal(fresh.welcome.worldId,world.worldId);
    assert.equal(fresh.welcome.characterId,character);
    report.recovered = await project(fresh,2);
    const last = await eat(fresh,report.recovered);
    await eat(fresh,last);
    assert.equal((await command(fresh,'state')).uses,0);
    assert.deepEqual(await native(fresh,'sample'),{count:0,uses:0});
    assert.equal(db.prepare('SELECT count(*) AS n FROM food_portion_receipts WHERE confirmed=1').get().n,3);
    await stop(fresh);
    current = undefined;
    report.passed = true;
  } catch (error) {
    failure = error;
    report.error = error.message;
  } finally {
    const cleanupErrors = [];
    async function clean(action) {
      try { await action(); } catch (error) { cleanupErrors.push(error.message); }
    }
    await clean(() => current && stop(current,true));
    await clean(() => server?.close());
    await clean(() => db.close());
    if (cleanupErrors.length) {
      report.passed = false;
      report.cleanupErrors = cleanupErrors;
      failure ??= Error(cleanupErrors.join('\n'));
    }
    writeFileSync(join(root,'food-portions-report.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  }
  if (failure) throw failure;
  return report;
}

if (import.meta.main) {
  const {values} = parseArgs({options:{live:{type:'boolean'},source:{type:'string'},root:{type:'string'},background:{type:'string'}}});
  const control = new AbortController();
  const cancel = () => control.abort(Error('Interrupted'));
  process.on('SIGINT',cancel);
  process.on('SIGTERM',cancel);
  try { console.log(await runFoodPortionLive(values,control.signal)); }
  finally {
    process.off('SIGINT',cancel);
    process.off('SIGTERM',cancel);
  }
}
