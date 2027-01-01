import assert from 'node:assert/strict';
import { randomBytes,randomUUID } from 'node:crypto';
import { lstatSync,mkdirSync,mkdtempSync,realpathSync,statfsSync,statSync,writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname,isAbsolute,join,relative,resolve,sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { connect } from '../client/session.mjs';
import { createCertificate } from '../dedicated/certificate.mjs';
import { provisionWorker,startWorker } from '../dedicated/worker.mjs';
import { openWorld } from '../src/persistence.mjs';
import { destination } from '../src/travel.mjs';
import { PLAYTEST } from '../src/world.mjs';
import { createMixedHardStop } from './mixed-hard-stop.mjs';
import { createWorkerCrashProof,levels,stageMixedWorkerRoster } from './mixed-worker-crash-proof.mjs';
import { watchSoakStorage } from './soak-storage.mjs';

const workspace = dirname(dirname(fileURLToPath(import.meta.url)));
const local = join(workspace,'.local');
const scratch = join(local,'temp98');
const loopback = '127.0.0.1';
const entry = path => lstatSync(path,{ throwIfNoEntry:false });
const pose = ({ level,x,y,z,yaw }) => ({ level,x,y,z,yaw });
const GiB = 1024n**3n;

function inside(parent,path) {
  const diff = relative(parent,path);
  return diff && !isAbsolute(diff) && diff !== '..' && !diff.startsWith('..'+sep);
}

export function requirePrivateSources(cordon,garbage) {
  assert(process.platform === 'win32','Native mixed worker crash is a Windows-only fixture');
  assert(realpathSync(local) === local && realpathSync(scratch) === scratch &&
    [process.env.TEMP,process.env.TMP].every(value => value && resolve(value) === scratch),
  'Set TEMP and TMP to the physical workspace .local/temp98 directory');
  const sources = [cordon,garbage].map(source => {
    assert(typeof source === 'string' && source.length,'Two disposable source directories are required');
    const path = resolve(source);
    assert(inside(local,path) && realpathSync(path) === path && entry(path)?.isDirectory() &&
      !inside(path,scratch) && path !== scratch && !/[\r\n]/.test(path) &&
      !entry(join(path,'.zonem-host.lock')) && statSync(path).dev === statSync(scratch).dev,
    'Use closed, physical, same-volume disposable game sources under .local');
    return path;
  });
  assert(sources[0] !== sources[1] && !inside(sources[0],sources[1]) && !inside(sources[1],sources[0]),
    'Use two separate disposable game sources');
  return sources;
}

function checkDisk(path,min,name,stat=statfsSync) {
  assert(path,'Cannot verify '+name+' disk capacity');
  const { bsize,bavail } = stat(path,{ bigint:true });
  assert(bsize > 0n && bavail >= 0n,'Cannot verify '+name+' disk capacity');
  assert(bsize*bavail > min,'Mixed worker crash stopped to preserve '+name+' disk space');
}

async function portNumber() {
  const server = createServer();
  await new Promise((done,fail) => server.once('error',fail).listen(0,loopback,done));
  const { port } = server.address();
  await new Promise((done,fail) => server.close(error => error ? fail(error) : done()));
  return port;
}

function configure(root,workers,port,ids) {
  const { cert,key } = createCertificate(loopback);
  const accounts = Object.fromEntries(ids.map(id => [id,randomBytes(32).toString('hex')]));
  for (const [file,data] of Object.entries({
    'accounts.json':JSON.stringify(accounts),'server-cert.pem':cert,'server-key.pem':key,
    'server.cfg':[
      'name=ZoneM private two-worker crash','host='+loopback,'port='+port,'maxPlayers='+ids.length,
      'tlsKey=server-key.pem','tlsCert=server-cert.pem','public=false','allowProfiles=false','persistCharacters=true',
      'persistSimulation=true','npcCombat=false','snapshotSeconds=3600',
      'simulationGame='+workers[levels[0]],'garbageGame='+workers[levels[1]],'',
    ].join('\n'),
  })) writeFileSync(join(root,file),data,{ flag:'wx',mode:0o600 });
  return ids.map(id => ({ id,token:accounts[id],host:loopback,port,secure:true,caPem:cert,build:PLAYTEST }));
}

function seed(database,ids) {
  const cordon = { level:levels[0],x:28.68,y:16.52,z:680,yaw:1.57 };
  const garbage = destination(cordon,levels[1]);
  assert(garbage,'Missing stock Garbage arrival');
  const db = new DatabaseSync(database);
  try {
    const world = openWorld(db);
    const rows = ids.map((id,index) => {
      const base = index%2 ? garbage : cordon;
      return { id,characterId:world.character(id).id,pose:{ ...base,yaw:base.yaw+index/128 } };
    });
    world.checkpoint(rows.map(row => ({ characterId:row.characterId,pose:{ ...row.pose,id:row.id } })));
    return { worldId:world.worldId,rows };
  } finally { db.close(); }
}

function readPlayers(database,worldId,ids) {
  const db = new DatabaseSync(database,{ readOnly:true });
  try {
    assert.equal(db.prepare("SELECT value FROM world_meta WHERE key='world_id'").get()?.value,worldId);
    const rows = db.prepare('SELECT player AS id,character_id AS characterId,level,x,y,z,yaw FROM characters ORDER BY player').all();
    assert.deepEqual(rows.map(row => row.id),ids,'Durable participant roster changed');
    assert.equal(new Set(rows.map(row => row.characterId)).size,ids.length);
    return rows.map(row => ({ id:row.id,characterId:row.characterId,pose:pose(row) }));
  } finally { db.close(); }
}

export function verifyMixedWorkerWelcome(frame,worldId,row) {
  assert(frame.restored && frame.id === row.id,'Expected the same restored private account');
  assert.equal(frame.worldId,worldId,'Replacement presented another world');
  assert.equal(frame.characterId,row.characterId,'Replacement changed character identity');
  assert.deepEqual(pose(frame.spawn),row.pose,'Replacement did not admit the exact committed pose');
}

// Private transport driver reused by the lightweight worker fixtures.
export async function exerciseMixedWorkerCrash({ root,workers,players,report,signal:active,checkStorage,nativeStart }) {
  const database = join(root,'data','world.sqlite');
  const peers = [];
  let server;

  async function wait(label,poll,timeout=150_000) {
    const end = performance.now()+timeout;
    do {
      checkStorage();
      const fault = peers.find(peer => peer.error);
      if (fault) throw Error(fault.id+': '+fault.error.message,{ cause:fault.error });
      if (poll()) return;
      const now = performance.now();
      for (const peer of peers) {
        if (!peer.welcome || peer.expectCut || now < (peer.nextPing ?? 0)) continue;
        peer.link.send({ type:'ping' });
        peer.nextPing = now + 2000;
      }
      await sleep(100,undefined,{ signal:active });
    } while (performance.now() < end);
    throw Error('Timed out waiting for '+label);
  }

  function admit(profiles,worldId,rows,afterCut=false) {
    return profiles.map((profile,index) => {
      const row = rows[index];
      const peer = { id:profile.id };
      const offered = { ...row.pose,yaw:row.pose.yaw+0.5 };
      peer.link = connect({ ...profile,run:randomUUID(),liveWorld:true },offered,frame => {
        if (frame.type === 'welcome') {
          assert(!peer.welcome,'Duplicate welcome');
          verifyMixedWorkerWelcome(frame,worldId,row);
          if (afterCut) server.verifyWelcome(frame);
          peer.welcome = frame;
        } else if (frame.type === 'state') {
          if (peer.welcome) peer.state = frame;
        } else if (frame.type === 'error' || frame.type === 'correction') {
          throw Error('Peer request refused ('+(frame.code ?? frame.type)+')');
        }
      },error => {
        peer.state = peer.welcome = undefined;
        peer.disconnected = error.message === 'Server disconnected' || ['ECONNRESET','ECONNABORTED','EPIPE'].includes(error.code);
        if (!peer.expectCut || !peer.disconnected) peer.error = error;
      });
      peers.push(peer);
      return peer;
    });
  }

  async function move(cohort,rows,seq) {
    for (const [index,peer] of cohort.entries()) {
      const { x,y,z,yaw } = rows[index].pose;
      assert(peer.link.send({ type:'move',seq,x,y,z,yaw }));
    }
    await wait('acknowledged movements across both maps',() => cohort.every((peer,index) => {
      const state = peer.state;
      const row = rows[index];
      const own = state?.players.find(({ id }) => id === peer.id);
      return state?.ack === seq && own?.level === row.pose.level && Math.abs(own.x-row.pose.x) < 0.001;
    }),8_000);
  }

  function live(roster,controller,expected) {
    if (!roster.every(peer => peer.welcome && peer.state) || !server.workersReady() || controller.stats().online !== players)
      return false;
    const admitted = controller.getPlayers();
    if (admitted.length !== players) return false;
    return expected.every((row,index) => admitted.filter(player => player.id === row.id).length === 1 &&
      roster[index].state.players.some(player => player.id === row.id && player.level === row.pose.level));
  }

  try {
    mkdirSync(dirname(database),{ recursive:true });
    checkStorage();
    const ids = Array.from({ length:players },(_,i) => 'trial-'+String(i+1).padStart(2,'0'));
    const port = await portNumber();
    const profiles = configure(root,workers,port,ids);
    const { worldId,rows } = seed(database,ids);
    const workerCrash = createWorkerCrashProof({ signal:active,evidence:report,checkStorage });
    server = createMixedHardStop({ disposable:true,root,workers,database,port,ids,observerIds:[],signal:active,
      nativeStart,evidence:report.controller={},workerCrash });
    const first = await server.start();
    const initial = admit(profiles,worldId,rows);
    await wait('authenticated participants and both native maps',() => live(initial,first,rows));
    await server.checkpointWorkers();
    const shifted = (from,offset) => from.map(row => ({ ...row,pose:{ ...row.pose,x:row.pose.x+offset } }));
    let committed = rows;
    for (let seq=1;seq<=4;seq++) {
      committed = shifted(rows,seq/64);
      await move(initial,committed,seq);
    }
    await wait('the acknowledged player poses in SQLite',() =>
      JSON.stringify(readPlayers(database,worldId,ids)) === JSON.stringify(committed),8_000);
    report.committedPlayers = { worldId,rows:committed };
    initial.forEach(peer => { peer.expectCut = true; });
    const second = await server.restart({ worldId,signal:active });
    assert.deepEqual(readPlayers(database,worldId,ids),committed,'Player checkpoint changed across the hard cut');
    await wait('all original TLS sockets to disconnect',() => initial.every(peer => peer.disconnected && !peer.state && !peer.welcome),8_000);
    report.disconnected = initial.length;
    const restored = admit(profiles,worldId,committed,true);
    await wait('exact restored admissions and both recovered stock rosters',() => live(restored,second,committed) &&
      levels.every(level => report.native[level].recovered));
    await move(restored,shifted(committed,-1/32),1);
    assert.equal(Object.keys(report.controller.verifiedWelcomes).length,players);
    assert.equal(report.controller.workerBoots.length,4,'Expected one replacement per native map');
    report.freshSequenceAccepted = restored.length;
    restored.forEach(peer => peer.link.close());
    await server.close();
    report.passed = true;
    return report;
  } finally {
    for (const peer of peers) peer.link.close();
    try { await server?.close(); }
    catch (error) { report.cleanupError = error.message; }
  }
}

export async function runMixedWorkerCrash({ disposable,cordon,garbage,players=8,signal }={}) {
  assert(disposable === true && Number.isSafeInteger(players) && players >= 2 && players <= 32,
    'Explicitly opt in to a private trial with 2 to 32 synthetic participants');
  signal?.throwIfAborted();
  const sources = requirePrivateSources(cordon,garbage);
  checkDisk(process.env.SystemRoot,8n*GiB,'system');
  const trial = mkdtempSync(join(scratch,'mixed-worker-crash-'));
  const root = join(trial,'private-server');
  const report = { passed:false,players,trial };
  const control = new AbortController();
  const deadline = AbortSignal.timeout(20*60_000);
  const active = AbortSignal.any([control.signal,deadline,...(signal ? [signal] : [])]);

  function checkStorage() {
    active.throwIfAborted();
    checkDisk(process.env.SystemRoot,8n*GiB,'system');
    checkDisk(trial,2n*GiB,'workspace');
  }

  try {
    report.storage = watchSoakStorage(control,trial,{ temp:scratch });
    const workers = {};
    for (const [index,level] of levels.entries()) {
      checkStorage();
      const path = workers[level] = provisionWorker(sources[index],join(trial,'mixed-crash-workers',level));
      stageMixedWorkerRoster(path,level);
    }
    return await exerciseMixedWorkerCrash({ root,workers,players,report,signal:active,checkStorage,nativeStart:startWorker });
  } catch (error) {
    report.refusal = { message:error.message,...(error.errors && { causes:error.errors.map(cause => cause.message) }) };
    throw error;
  } finally {
    control.abort();
    writeFileSync(join(trial,'report.json'),JSON.stringify(report,null,2)+'\n',{ flag:'wx' });
    console.log('Private worker crash report '+join(trial,'report.json'));
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options:{ live:{type:'boolean'},cordon:{type:'string'},garbage:{type:'string'},players:{type:'string'} } });
  assert(values.live,'Use --live --cordon .local/<closed-source> --garbage .local/<closed-source>');
  const control = new AbortController();
  process.once('SIGINT',() => control.abort(Error('Interrupted')));
  process.once('SIGTERM',() => control.abort(Error('Interrupted')));
  await runMixedWorkerCrash({ disposable:values.live,cordon:values.cordon,garbage:values.garbage,
    players:Number(values.players ?? 8),signal:control.signal });
}
