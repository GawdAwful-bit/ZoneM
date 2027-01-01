import { backgroundClient } from './background-client.mjs';
// Run against two disposable, fully installed launcher directories and a fresh
// server package. Exercise the same controller and TLS path as the Join button.
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  existsSync,rmSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  copyFileSync,
  mkdirSync,
  statfsSync,
  statSync,
  cpSync,
} from 'node:fs';
import net from 'node:net';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { stageNpcReactionLive, armNpcReactionLive, verifyNpcReactionLive } from './npc-reaction-live.mjs';
import { createMixedNpcWalkTrace, mixedWalkTraceWindowMs, validateMixedNpcWalkTrace } from './npc-walk-trace-mixed.mjs';
import { recoveredFromHit } from './reaction.mjs';
import { observeCreatureShot, creatureHitFxFlag, creatureHitFxFile, validateCreatureHitFxOptions, supportedCreatureHitFx,
  readCreatureHitFxReceipts, readCreatureHitFxCommand, observeCreatureHitFxWorker,
  observeCreatureHitFxMotion, createCreatureHitFxProof } from './creature-hit-fx-live.mjs';
import { matches, readRender } from './pair.mjs';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';

const { values } = parseArgs({
  options: {
    alpha: { type: 'string' },
    bravo: { type: 'string' },
    server: { type: 'string' },
    internet: { type: 'boolean', default: false },
    mutant: { type: 'boolean', default: false },
    bandit: {type:'boolean',default:false},
    stash: {type:'boolean',default:false},
    gear: {type:'boolean',default:false},
    rejoin: {type:'boolean',default:false},
    mixed: {type:'string'},
    'mixed-seconds': {type:'string'},
    'walk-trace': {type:'boolean',default:false},
    loadout: {type:'boolean',default:false},
    'loadout-l85': {type:'boolean',default:false},
    'loadout-shotgun': {type:'boolean',default:false},
    'loadout-aim': {type:'boolean',default:false},
    pacing: {type:'boolean',default:false},
    background: {type:'boolean',default:false},
    'mixed-restart': {type:'boolean',default:false},
    'mixed-crash': {type:'boolean',default:false},
    'mixed-protect': {type:'boolean',default:false},
    'mixed-contacts': {type:'boolean',default:false},
    'mixed-trips': {type:'string'},
    compact: {type:'boolean',default:false},
    lag: {type:'boolean',default:false},
    held: {type:'boolean',default:false},
    dual: {type:'boolean',default:false},
    ballistic: {type:'boolean',default:false},
    incoming: {type:'boolean',default:false},
    joints: {type:'boolean',default:false},
    reactions: {type:'boolean',default:false},
    'creature-hit-fx': {type:'boolean',default:false},
    contest: {type:'boolean',default:false},
    death: {type:'boolean',default:false},
    family: {type:'string'},
    retaliate: {type:'boolean',default:false},
    reload: {type:'boolean',default:false},
    firing: {type:'boolean',default:false},
    combat: { type: 'boolean', default: false },
    'lethal-pair': { type: 'boolean', default: false },
    'shot-revisions': { type: 'boolean', default: false },
    'shot-evaluation': { type: 'boolean', default: false },
    'lethal-actor': { type:'boolean', default:false },
    'hostile-knockout': { type:'boolean', default:false },
    'shot-squads': { type: 'boolean', default: false },
    'shot-render': { type: 'boolean', default: false },
    worker: { type: 'string' },
    darkscape: { type: 'string' },
    'portal-dir': { type: 'string' },
    patrols: { type: 'string' },
    'peer-light': {type:'boolean'},
    'stash-pair': {type:'boolean'},
    'stash-use': {type:'boolean'},
    'stash-take': {type:'boolean'},
    spawn: { type: 'string' },
    garbage: { type: 'string' },
    duplicate: { type: 'boolean', default: false },
    simultaneous: { type: 'boolean', default: false },
    returning: { type: 'boolean', default: false },
    native: { type: 'boolean', default: false },
    geometry: { type: 'string' },
    clearance: {type:'string'},
  },
});
if (!values.alpha || !values.bravo || !values.server)
  throw Error('Provide --alpha, --bravo and --server package directories.');
const hostileKnockout=values['hostile-knockout'] && await import('./hostile-knockout-live.mjs');
hostileKnockout && hostileKnockout.validateHostileKnockoutOptions(values);
const creatureFx = values[creatureHitFxFlag];
if (creatureFx) validateCreatureHitFxOptions(values);
const pairedRoute = values.darkscape !== undefined || values['portal-dir'] !== undefined;
if (pairedRoute) {
  const required=['worker','garbage','darkscape','portal-dir','native','alpha','bravo','server'];
  if (!required.every(key=>values[key]) || Object.keys(values).some(key=>values[key] && !required.includes(key) &&
      !['background','lag'].includes(key)))
    throw Error('Use --darkscape with --worker, --garbage, --portal-dir and two private --native clients');
  const dirs=['worker','garbage','darkscape','portal-dir'].map(key=>realpathSync(values[key]));
  if (dirs.some(d=>/[\r\n]/.test(d)) || new Set(dirs.map(d=>d.toLowerCase())).size!==dirs.length)
    throw Error('Use separate worker and portal directories for Darkscape travel');
}
const windowHelper=resolve(values.server,'WorkerWindow.exe');
if(values.background && (process.platform!=='win32' || values.internet || !values.native || !existsSync(windowHelper)))
  throw Error('Use --background with two private --native games and a Windows server package with WorkerWindow.exe');
if (values.returning && !values.garbage) throw Error('Use --returning with --garbage');
if (values.duplicate && values.internet) throw Error('Use --duplicate with private test identities');
if (values.simultaneous && (!values.garbage || values.returning))
  throw Error('Use --simultaneous with --worker and --garbage for a cold map load');
if (values.garbage && (!values.worker || values.combat || values.mutant || values.internet))
  throw Error('Use --garbage with --worker and private test identities');
if (values['peer-light']) {
  if(!values.patrols) throw Error('Use --peer-light with --patrols and a compatible worker');
}
if (values['lethal-actor']) {
  const allowed=new Set(['alpha','bravo','server','worker','native','background','lethal-actor']);
  if (!values.native || Object.entries(values).some(([key,value])=>value && !allowed.has(key)))
    throw Error('Use --lethal-actor alone with two private --native clients');
}
const lethalPair = values['lethal-pair'];
const shotSquads=values['shot-squads'];
if (values['shot-render'] && !shotSquads) throw Error('Use --shot-render with --shot-squads and --shot-evaluation');
if (shotSquads && !values['shot-evaluation']) throw Error('Use --shot-squads with --shot-evaluation');
if (values['shot-evaluation']) values['shot-revisions'] = true;
if (values['shot-revisions'] && !lethalPair) throw Error('Use --shot-revisions with --lethal-pair');
if (lethalPair) {
  const allowed = new Set(['alpha','bravo','server','worker','geometry','spawn','background','native','lethal-pair','shot-revisions','shot-evaluation','shot-squads','shot-render']);
  if (!values.native || !values.worker || !values.geometry || !values.spawn ||
      Object.entries(values).some(([name,value])=>value && !allowed.has(name)))
    throw Error('Use --lethal-pair alone with private --native clients, --worker, --geometry and --spawn');
  values.combat = true;
}
if (values.spawn && !values.patrols && !lethalPair) throw Error('Use --spawn ALL_SPAWN with --patrols or --lethal-pair');
if (values.patrols) {
  if(!values.dual || !values.native || !values.worker || values.internet || values.mutant || values.ballistic)
    throw Error('Use --patrols STOPPED_CHECKPOINT with private --native --dual --worker GAME --geometry DIR');
}
if(values.dual){
  if(!values.geometry || (values.mutant && values.ballistic) || values.bandit || values.family || values.contest || values.retaliate || values.reactions || values.rejoin || values.death || values.garbage)
    throw Error('Use --dual with --native, --worker and --geometry in Cordon');
  values.incoming=true;
}
if(values.family){
  if(!/^(dog|cat|boar|flesh|tushkano|bloodsucker|snork|pseudodog|chimera|burer|controller|gigant|zombie)$/.test(values.family))throw Error('Invalid mutant family');
  values.mutant=true;
}
const stashPair=values['stash-pair'];
const stashTake=!!values['stash-take'];
if(stashTake && values['stash-use']) throw Error('Use --stash-take without --stash-use');
const stashUse=values['stash-use'] || stashTake;
if((stashPair || stashUse) && (!values.native || !values.worker || values.internet || values.garbage || values.stash ||
    values.mixed || values.combat || values.dual || values.patrols || values.incoming || values.rejoin ||
    values.gear || values.lag || values.mutant || values.bandit || values.contest || values.reactions ||
    values.death || values.duplicate || values.pacing || values.ballistic || values.family ||
    (stashUse && (stashPair || values.joints || values.retaliate))))
  throw Error('Use one of --stash-use or --stash-pair in a private native Cordon test with --worker GAME and two experimental clients');
if(values.stash && (!values.native || values.garbage || values.internet))
  throw Error('Use --stash with a disposable private Cordon game');
if(values.gear && (!values.native || !values.worker || values.garbage || values.internet))
  throw Error('Use --gear with --native and --worker in private Cordon');
if (values.joints && (values.internet || values.rejoin || values.incoming || values.dual || values.garbage ||
    values.mixed || Boolean(values.reactions) === Boolean(values.death)))
  throw Error('Use --joints with either --reactions or --death on two private disposable Cordon clients');
if(values.death)values.combat=true;
if(values.retaliate)values.ballistic=true;
if(values.contest&&(values.rejoin||values.reactions||values.incoming||values.mutant))throw Error('Use contest with a human victim and two looters');
if(values.rejoin||values.contest) values.combat=true;
if(values.loadout && (!values.native || values.internet || values.garbage || values.gear || values.rejoin ||
    values.mixed || values.pacing || values.stash || stashPair || stashUse || values.combat || values.patrols || values.duplicate))
  throw Error('Use --loadout in a disposable private native Cordon game without combat or other inventory trials');
const shotgunLoadout = values['loadout-shotgun'];
const aimProbe = values['loadout-aim'] && await import('./loadout-aim.mjs');
if (aimProbe || shotgunLoadout || values['loadout-l85']) {
  const probe = aimProbe ? 'loadout-aim' : shotgunLoadout ? 'loadout-shotgun' : 'loadout-l85';
  const allowed = new Set(['alpha','bravo','server','worker','native','background',probe]);
  if (!values.native || !values.worker || Object.entries(values).some(([name,value])=>value && !allowed.has(name)))
    throw Error('Use --'+probe+' alone with two disposable private --native Cordon clients and --worker');
}
if(values.pacing && (!values.native || values.internet || values.garbage || values.gear || values.rejoin)) throw Error('Use --pacing in a disposable private native Cordon game without a cold client restart');
if(values.compact && (!values.lag || !values.native)) throw Error('Use --compact with --native --lag');
if(values.lag && (values.internet||(values.garbage && !values.mixed && !pairedRoute))) throw Error('Use --lag with a private Cordon, mixed or Darkscape fixture');
if(values.ballistic) values.incoming=true;
if(values.incoming && !values.mutant) values.bandit=true;
if (values.mutant || values.bandit || values.reactions) values.combat = true;
if (values.combat && (!values.worker || !values.native)) throw Error('Combat requires --worker and --native');
const mixedSeconds=Number(values['mixed-seconds']??60);
const mixedHardStop=values['mixed-crash'];
if(mixedHardStop && (!values.garbage || values['mixed-restart']))
  throw Error('Use --mixed-crash with the private Cordon/Garbage mixed trial and omit --mixed-restart');
if(values.mixed!==undefined || values['mixed-seconds']!==undefined || values['mixed-restart'] || mixedHardStop || values['mixed-protect'] || values['mixed-contacts']) {
  if (!values.mixed || !values.native || !values.lag || values.internet || values.returning || values.simultaneous || (values.garbage && values.geometry) || values.dual ||
      values.gear || values.rejoin || values.duplicate || values.combat || values.stash ||
      !Number.isInteger(mixedSeconds) || mixedSeconds<30 || mixedSeconds>28800)
    throw Error('Use --mixed 8..32 or --mixed 48 with --native --lag in private Cordon and --mixed-seconds 30..28800');
}
const trips=Number(values['mixed-trips']??1);
if(values['mixed-trips']!==undefined && (!values.mixed || !values.garbage || !Number.isInteger(trips) || trips<1 || trips>33))
  throw Error('Use --mixed-trips 1..33 with --mixed and --garbage');
const zoneAtMs=Array.from({length:trips-1},(_,i)=>Math.floor((i+1)*mixedSeconds*1000/trips));
if(zoneAtMs.some(ms=>ms===mixedSeconds*500 || ((values['mixed-restart'] || mixedHardStop) && ms===Math.floor(mixedSeconds*2000/3))))
  throw Error('Travel coincides with an interruption. Choose a different trip count.');
const walkTrace=values['walk-trace'];
if (walkTrace) validateMixedNpcWalkTrace({
  native:values.native,mixed:values.mixed,durationMs:mixedSeconds*1000,zoneAtMs,
  restart:values['mixed-restart'] || mixedHardStop,
});
const mixed=values.mixed && (await import('./mixed-soak.mjs')).planMixedSoak(Number(values.mixed), undefined, {
  allow48Connections: values.mixed === '48',
});
const started = Date.now();
const report = resolve('artifacts', 'playtest-' + started);
const root = join(report, 'private-server');
const clients = ['alpha', 'bravo'].map((id) => ({
  id,
  path: realpathSync(values[id]),
  welcomes: 0,
  retries: 0,
  gaits: new Set(),
}));
if (clients[0].path === clients[1].path) throw Error('Use separate test installations');
const load = (file) => import(pathToFileURL(file).href);
let hostileStage;
if (hostileKnockout) {
  mkdirSync(report,{recursive:true});
  hostileStage=hostileKnockout.stageHostileKnockout({
    disposable:true,alpha:clients[0].path,bravo:clients[1].path,worker:values.worker,report,
  });
  clients.forEach((c,i)=>{c.path=hostileStage.paths[i]});
}
let lethalActor;
if (values['lethal-actor']) {
  mkdirSync(report,{recursive:true});
  const {stageLethalActor}=await import('./lethal-actor.mjs');
  lethalActor=stageLethalActor({disposable:true,source:clients[1].path,report});
  clients[1].path=lethalActor.out;
}
let shotObserver;
if (values['shot-revisions']) {
  mkdirSync(report, { recursive: true });
  const stageShotObserver = values['shot-render']
    ? (await import('./shot-render-observer.mjs')).stageShotRenderObserver
    : (await import('./shot-revision-live.mjs')).stageShotObserver;
  shotObserver = stageShotObserver({ disposable: true, evaluation: values['shot-evaluation'], source: clients[0].path, server: values.server, report });
  clients[0].path = shotObserver.out;
}
for (const c of clients) {
  const game = join(c.path, 'Game');
  c.dir = join(game, 'appdata/zonem');
  if (existsSync(c.dir)) throw Error('Use disposable installations without an appdata/zonem directory');
  c.shots = join(game, 'appdata/screenshots');
  c.controller = await load(join(c.path, 'controller.mjs'));
  c.cli = (...args) => {
    const result = spawnSync(join(c.path, 'node.exe'), [join(c.path, 'controller.mjs'), ...args], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
    });
    if (result.status !== 0) throw Error('Controller failed on ' + args[0] + ' ' + result.stderr);
    return result.stdout;
  };
}
mkdirSync(root, { recursive: true });
for (const path of [
  'server.mjs',
  'worker.mjs',
  'zonem_host.script',
  'zonem_targets.script',
  'packs.mjs',
  'controller.mjs',
  'server.cfg.example',
  'src',
  'modules',
  'master',
  'provision.mjs',
  'certificate.mjs',
])
  cpSync(join(values.server, path), join(root, path), { recursive: true });
shotObserver?.installServer(root);
const receiptRuntime=join(values.server,'receipt-runtime.mjs');
if(stashUse || existsSync(receiptRuntime)) copyFileSync(receiptRuntime,join(root,'receipt-runtime.mjs'));
if (values.background) copyFileSync(windowHelper,join(root,'WorkerWindow.exe'));
copyFileSync(join(root, 'server.cfg.example'), join(root, 'server.cfg'));
const stashUseTools=stashUse && await import('./stash-use-live.mjs');
if(stashUse) stashUseTools.stagePrivateStashScene(root,{disposable:true,take:stashTake});
const { run, loadConfig } = await load(join(root, 'server.mjs'));
const { provision } = await load(join(root, 'provision.mjs'));
const probe = net.createServer().listen(0, '127.0.0.1');
await once(probe, 'listening');
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));
const { local } = provision(root, {
  name: 'ZoneM TLS test',
  host: '127.0.0.1',
  players: mixed?.players??'alpha,bravo',
  port: String(port),
  bind: '127.0.0.1',
});
if(values.clearance && (!values.geometry || !['audit','enforce'].includes(values.clearance)))
  throw Error('Use --clearance audit or enforce with --geometry pointing at Cordon');
if (values.geometry) {
  const cfg = join(root, 'server.cfg');
  const path = realpathSync(values.geometry);
  if (/[\r\n]/.test(path)) throw Error('Invalid geometry path');
  writeFileSync(
    cfg,
    readFileSync(cfg, 'utf8').replace(/^geometryDir=.*$/m, () => 'geometryDir=' + path)
      .replace(/^playerClearance=.*$/m,()=> 'playerClearance='+(values.clearance??'off')),
  );
}
let master, descriptor;
if (values.internet) {
  const { startMaster } = await import('../master/master.mjs');
  const { createCertificate } = await load(join(root, 'certificate.mjs'));
  const host = '127.0.0.1';
  const { cert, key } = createCertificate(host);
  master = await startMaster({ host, publicHost: host, port: 0, cert, key });
  descriptor = { type: 'zonem-directory', v: 1, host, port: master.port, caPem: cert };
  writeFileSync(join(root, 'ZoneM-directory.json'), JSON.stringify(descriptor));
  const cfg = join(root, 'server.cfg');
  writeFileSync(cfg, readFileSync(cfg, 'utf8').replace('public=false', 'public=true'));
}
const control = new AbortController();
const { signal } = control;
const cancel = () => control.abort(Error('Test interrupted'));
process.on('SIGINT', cancel);
process.on('SIGTERM', cancel);
const deadline = setTimeout(() => control.abort(Error('Playtest timed out')), mixed ? mixedSeconds*1000+(values.garbage?850000:420000) : values.gear ? 610000 : values.rejoin || values.simultaneous || pairedRoute || hostileKnockout ? 450000 : 300000);
const checks = [];
const sample = () =>
  clients.map(({ id, pid, actor, render, welcomes, gaits, native, scene, replica }) => ({
    id,
    pid,
    actor,
    render,
    welcomes,
    gaits: [...gaits],
    native,
    scene,
    replica,
  }));
async function check(name, predicate, ms = 16000) {
  const limit = Date.now() + ms;
  for (;;) {
    signal.throwIfAborted();
    if (predicate()) break;
    if (Date.now() > limit) throw Error('Timed out waiting for ' + name);
    await sleep(40);
  }
  console.log('PASS', name);
  if (values.garbage) for (const c of clients) replicas(c);
  checks.push({ name, ms: Date.now() - started, clients: sample() });
}
async function issue(c, cmd) {
  const seq = c.bridge.issue(cmd);
  await check(c.id + ' ' + cmd, () => c.actor.command === seq);
}
const [a, b] = clients;
const mixedLog=join(report,'mixed-soak.ndjson');
const mixedWalk=walkTrace ? createMixedNpcWalkTrace(join(a.path,'Game'),{
  disposable:true,log:mixedLog,output:join(report,'alpha-npc-walk-trace.txt'),signal,
}) : undefined;
let trackedNpc;
const hostFrames = [];
const both = () => matches(a, b) && matches(b, a);
const result = { ok: false, checks, stats: [], ...(mixedWalk && { walkTrace:mixedWalk.report }) };
let compactWatch;
let host, worker, simulation, motionTimer, relay, storyWorld, removeStashWorker;
let crashHost,crashWorkerRoots;
let lethalTools, lethalAudit, managedPair;
let hostilePlan, hostileGraph, hostileWitness, hostileMarker;
let hostileFire=false;
const hostilePoses=new Map();
let stashNetwork, routeTrial;
const stashPlacement=stashUse && stashUseTools.privateStashUsePolicy(clients.map(c=>c.id),()=>stashNetwork,{take:stashTake});
const startPlaytestHost=()=>run(root,{simulation,...(stashUse && {stashPlacement}),
  ...(shotObserver && { shotRevisionProbe: shotObserver.observer.server })});
const hasAidKit=()=>Object.values(a.native.inventory.kits??{}).some(n=>n>0);
async function giveAidFixture() {
  // A disposable starting character has no medkit. Supply the stock test fixture.
  await issue(a,'testkit');
  await check('test actor carries an actual medkit',hasAidKit,5000);
  const {DatabaseSync}=await import('node:sqlite');
  const {openMedical}=await import('../src/medical.mjs');
  const db=new DatabaseSync(join(root,'data/world.sqlite'),{timeout:3000});
  try {
    if(a.native.inventory.kits.medkit!==2)throw Error('Unexpected fixture dose count');
    openMedical(db).grant(a.welcome.characterId,'medkit',2,'paired-harness-kit');
  } finally {db.close()}
}
async function exercisePlayerAid() {
  // The JS callback precedes the next mailbox publish and Lua sample.
  const beforeRevive = a.native.seq;
  await check('rescuer has consumed the downed state', () => a.native.seq > beforeRevive + 1);
  await sleep(2400);
  writeFileSync(join(a.dir,'aid-target.txt'),b.id);
  await issue(a,'aimally');
  await check('rescuer aims at the named wounded skeleton',()=>{
    const read = name => {
      try { return readFileSync(join(a.dir,name),'utf8').slice(0,512); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
    };
    const status = read('aid-test.txt');
    if (!result.aidAim || result.aidAim.status !== status) {
      result.aidAim = { status, hint:read('aid-hint.txt'), animation:read('animations.txt') };
      console.log('Native aid target',JSON.stringify(result.aidAim));
    }
    return status?.startsWith('aim '+b.id+' ');
  },5000);
  await sleep(350);
  const readHint=()=>existsSync(join(a.dir,'aid-hint.txt'))?readFileSync(join(a.dir,'aid-hint.txt'),'utf8'):'';
  if(!hasAidKit()){
    await check('in-range HUD names the wounded player and reports missing medkit',()=>readHint().includes('required to help '+(b.label??b.id)),3500);
    await issue(a,'revive');
    await check('wounded assistance offers no free treatment without a kit',()=>{
      const status=readFileSync(join(a.dir,'aid-test.txt'),'utf8');
      result.aid=status;
      return status==='no medkit' && b.scene.down;
    },3500);
    await giveAidFixture();
  }
  await check('aid prompt names the target and shows the bound Use key',()=>{
    result.aidHint=readHint();
    return result.aidHint.startsWith('Give first aid to '+(b.label??b.id)+' (');
  },4000);
  await issue(a,'turn');
  await check('looking away clears the first aid prompt',()=>readHint()==='hidden',2500);
  await issue(a,'aimally');
  await check('aiming back restores only the chosen player prompt',()=>readHint()===result.aidHint,2500);
  const shotAt=Date.now();
  await issue(a,'screenshot');
  await check('record the in-range first aid hint',()=>{
    const file=readdirSync(a.shots).find(f=>/\.jpg$/i.test(f) && statSync(join(a.shots,f)).mtimeMs>=shotAt);
    if(!file)return false;
    copyFileSync(join(a.shots,file),join(report,'aid.jpg'));
    return true;
  });
  await issue(a, 'revive');
  await check('stock wounded dialogue consumed one medkit use for the chosen player',()=>{
    const value=readFileSync(join(a.dir,'aid-test.txt'),'utf8');
    result.aid=value;
    const [status,id,section,before,after]=value.split(' ');
    return status==='spent' && id===b.id && section.startsWith('medkit') && +before-1===+after;
  },7000);
  await check(
    'revive restores actual actor health',
    () =>
      !b.scene.down &&
      b.native.inventory.hp > 0.95 &&
      a.scene.peers.some((p) => p.id === b.id && p.hp > 0.3),
  );
}
const initialPositions = new Map();
const bodies = (complete=false) => {
  let raw;
  try { raw=readFileSync(join(worker.dir, 'population-out.txt'), 'utf8'); }
  catch (err) {
    if (complete && ['ENOENT','EBUSY','EPERM'].includes(err.code)) return [];
    throw err;
  }
  if (complete && !raw.endsWith('\nEND\n')) return [];
  return raw
    .split('\n')
    .filter((l) => l.startsWith('n '))
    .map((l) => {
      const [, id, x, y, z, yaw, hp, kind, section, model, enemy, events] = l.split(' ');
      return { id, x: +x, y: +y, z: +z, yaw: +yaw, hp: +hp, kind, section, ...(creatureFx && {model}),
        attack:Number(events?.split(':')[1])||0, engaged:!!enemy && enemy!=='-', held:/:wpn_[a-z0-9_]+(?: |$)/i.test(l) };
    });
};

const separation = (p, q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);

// Compare actual attachment transforms on both PCs to one host identity at
// two different locations. Interpolation and asynchronous readback add lag.
function sampleMotion() {
  if (result.motion || !clients.every((c) => c.scene && c.actor)) return;
  const [left, right] = clients.map(replicas);
  if (!left || !right || left.local || right.local || left.creatures || right.creatures) return;
  const rows = simulation.view({ ...a.actor, level: 'l01_escape' }, performance.now());
  for (const row of rows) {
    if (!row.hp) continue;
    const p = left.rows.find((n) => n.id === row.id),
      q = right.rows.find((n) => n.id === row.id);
    if (!p || !q || Math.max(separation(p, q), separation(row, p), separation(row, q)) > 1.5) continue;
    const first = initialPositions.get(row.id);
    const sample = { host: row, alpha: p, bravo: q };
    if (!first) initialPositions.set(row.id, sample);
    else if (
      Math.min(separation(row, first.host), separation(p, first.alpha), separation(q, first.bravo)) > 2
    ) {
      result.motion = { first, last: sample };
      return;
    }
  }
}
async function readyForInterruption() {
  if (!compactWatch) return;
  await check('both current TLS sessions received a complete baseline and a delta before interruption', () =>
    clients.every(c => {
      const frames=result.compact.filter(s=>s.id===c.id);
      const latest=frames.at(-1);
      return frames.length===c.welcomes && latest?.full>0 && latest.deltas>0 && !latest.errors;
    }));
}
async function stop() {
  if (host) {
    result.stats.push(host.server.stats());
    await host.stop();
    host = undefined;
  }
}
function replicas(c) {
  try {
    const frame = readFileSync(join(c.dir, 'replicas.txt'), 'utf8');
    if (!frame.endsWith('END\n')) return;
    const [header, ...lines] = frame.trim().split('\n');
    const [local, registry, creatures, online] = header.split(' ').map(Number);
    return (c.replica = {
      local,
      registry,
      creatures,
      online,
      rows: lines
        .filter((l) => l && l !== 'END')
        .map((line) => {
          const [id, x, y, z, hp, kind, serial, clip, length, peak, samples, phase] = line.split(' ');
          return { id, x: +x, y: +y, z: +z, hp: +hp, kind, ...(clip && {
            reaction:{serial:+serial,clip,length:+length,peak:+peak,samples:+samples,phase}
          }) };
        }),
    });
  } catch (e) {
    if (!['ENOENT', 'EBUSY', 'EPERM'].includes(e.code)) throw e;
  }
}
try {
  if ((mixed || pairedRoute) && process.platform === 'win32') {
    const { watchSoakStorage } = await import('./soak-storage.mjs');
    result.storage = watchSoakStorage(control, report);
    signal.throwIfAborted();
  }
  if(values['mixed-protect']) {
    // Disposable fixture only. No item grants, account changes or production config.
    const cfg=join(root,'server.cfg');
    const contents=readFileSync(cfg,'utf8');
    if(!/^localAdmin=false$/m.test(contents))throw Error('Expected a fresh local test configuration');
    copyFileSync(join(values.server,'admin.mjs'),join(root,'admin.mjs'));
    writeFileSync(join(root,'admin-items.json'),'{}',{flag:'wx'});
    writeFileSync(cfg,contents.replace(/^localAdmin=false$/m,'localAdmin=true'));
  }
  if (values.garbage) {
    if(mixedHardStop) {
      const { provisionWorker,startWorker }=await load(join(root,'worker.mjs'));
      const { createMixedHardStop }=await import('./mixed-hard-stop.mjs');
      const sources=[values.worker,values.garbage].map(path=>realpathSync(path));
      if(new Set(sources.map(path=>path.toLowerCase())).size!==2 ||
          sources.some(path=>existsSync(join(path,'.zonem-host.lock')) || /[\r\n]/.test(path) ||
            statSync(path).dev!==statSync(report).dev))
        throw Error('Use two separate stopped worker sources on the report volume for the private hard-stop trial');
      crashWorkerRoots={};
      for (const [i,level] of ['l01_escape','l02_garbage'].entries()) {
        signal.throwIfAborted();
        if(result.storage) {
          const capacity=statfsSync(report,{bigint:true});
          if(capacity.bsize*capacity.bavail<BigInt(result.storage.reserveBytes.report))
            throw Error('Mixed hard-stop worker staging stopped to preserve report disk space');
        }
        crashWorkerRoots[level]=provisionWorker(sources[i],join(report,'mixed-crash-workers',level));
      }
      signal.throwIfAborted();
      crashHost=createMixedHardStop({disposable:true,root,workers:crashWorkerRoots,database:loadConfig(root).database,
        port,ids:[...mixed.humanIds,...mixed.botIds],observerIds:mixed.humanIds,signal,nativeStart:startWorker,
        evidence:result.mixedCrash={}});
    }
    const cfg = join(root, 'server.cfg');
    writeFileSync(
      cfg,
      readFileSync(cfg, 'utf8')
        .replace(/^simulationGame=.*$/m, () => 'simulationGame=' + (crashWorkerRoots?.l01_escape ?? realpathSync(values.worker)))
        .replace(/^garbageGame=.*$/m, () => 'garbageGame=' + (crashWorkerRoots?.l02_garbage ?? realpathSync(values.garbage))),
    );
    if (pairedRoute) {
      const settings=readFileSync(cfg,'utf8');
      if (!/^darkscapeGame=$/m.test(settings) || !/^portalDir=$/m.test(settings))
        throw Error('Use a fresh server package with stock Darkscape travel settings');
      writeFileSync(cfg,settings.replace(/^darkscapeGame=$/m,()=> 'darkscapeGame='+realpathSync(values.darkscape))
        .replace(/^portalDir=$/m,()=> 'portalDir='+realpathSync(values['portal-dir'])));
    }
  } else if (values.worker) {
    const { startWorker } = await load(join(values.server, 'worker.mjs'));
    const { connectSimulation } = await load(join(root, 'src/simulation.mjs'));
    const { openStoryWorld } = await load(join(root, 'src/migration.mjs'));
    const { database } = loadConfig(root);
    mkdirSync(dirname(database), {recursive:true});
    storyWorld = openStoryWorld(database,{squadTracking:shotSquads});
    let workerGame = hostileStage?.worker ?? values.worker;
    if (values.patrols) {
      const { provisionWorker } = await load(join(values.server,'worker.mjs'));
      const { copyFixture } = await import('./native-duel.mjs');
      workerGame = provisionWorker(values.worker,join(report,'patrol-worker'));
      result.fixture = copyFixture(values.patrols,workerGame);
    }
    if(stashPair || stashUse) {
      const {provisionWorker}=await load(join(values.server,'worker.mjs'));
      const {stageStashPairWorker}=await import('./stash-pair-worker.mjs');
      workerGame=provisionWorker(values.worker,join(report,'stash-worker'));
      removeStashWorker=stageStashPairWorker(workerGame,{disposable:true,take:stashTake});
    }
    if (lethalPair) {
      const {provisionWorker}=await load(join(values.server,'worker.mjs'));
      lethalTools=await import('./lethal-pair.mjs');
      workerGame=provisionWorker(values.worker,join(report,'lethal-worker'));
      lethalTools.stageLethalPairObserver(workerGame,{disposable:true});
    }
    worker = await startWorker(workerGame,{persist:!!(values.patrols || stashPair || stashUse || shotSquads),
      squadTracking:shotSquads,squadEnrollment:shotSquads,spawnPath:values.spawn,peerVision:lethalPair || !!values['peer-light'] || !!hostileKnockout});
    if (shotSquads) {
      const {squadBinding}=storyWorld.forWorker('l01_escape',workerGame,worker.squadEpoch,worker.squadEnrollment);
      managedPair=lethalTools.observeManagedLethalPair(squadBinding);
    }
    simulation = connectSimulation(worker.dir,'l01_escape',{npcCombat:lethalPair || values.incoming || creatureFx || !!hostileKnockout,
      ...(managedPair ? {squadBinding:managedPair.squadBinding} : {registry:storyWorld.registry})});
    if (hostileKnockout) {
      const defend=simulation.defend;
      simulation.defend=(pose,...args)=>{
        if (pose.id!==a.id && pose.id!==b.id) throw Error('Unexpected player in the private hostile trial');
        hostilePoses.set(pose.id,{...pose});
        if (!hostileWitness) return;
        hostileWitness.acceptPose(pose);
        return defend(pose,...args);
      };
    }
    if (lethalPair) {
      lethalAudit=lethalTools.observeLethalPairSimulation(simulation);
      simulation=lethalAudit.simulation;
    }
    console.log('Host simulation PID', worker.child.pid);
    if (values.native)
      motionTimer = setInterval(() => {
        try {
          sampleMotion();
        } catch (err) {
          control.abort(err);
        }
      }, 200);
    await check(
      'host runs native population before player login',
      () => {
        if (worker.child.exitCode !== null) throw Error('Worker exited');
        return (
          simulation.ready() &&
          simulation.view({ level: 'l01_escape', x: -221, y: -20, z: -168 }, performance.now()).length >= 3
        );
      },
      85000,
    );
  }
  if (values.dual && values.ballistic) {
    // Avoid launching both clients into a fresh world with only one bandit camp.
    const {canStageGunmen}=await import('./encounters.mjs');
    await check('separate stock bandit groups available before launching clients',()=>{
      if (worker.child.exitCode!==null) throw Error('Worker exited');
      try {return canStageGunmen(bodies(),true)}
      catch(error){if(!['EBUSY','EPERM','EACCES','ENOENT'].includes(error.code))throw error;return false}
    },20000);
  }
  let travelPlan;
  if(pairedRoute) {
    const {stagePairedRouteLive}=await import('./paired-route-live.mjs');
    routeTrial=await stagePairedRouteLive({
      work:join(report,'paired-route'),disposable:true,portalDir:values['portal-dir'],
      games:Object.fromEntries(clients.map(c=>[c.id,join(c.path,'Game')])),
    });
    const {DatabaseSync}=await import('node:sqlite');
    const {openWorld}=await load(join(root,'src/persistence.mjs'));
    const {database}=loadConfig(root);
    mkdirSync(dirname(database),{recursive:true});
    const db=new DatabaseSync(database);
    try {
      const world=openWorld(db);
      world.checkpoint(clients.map(({id})=>({
        characterId:world.character(id).id,pose:{...routeTrial.startPoses[id],id},
      })));
    } finally { db.close(); }
  }
  if(mixed && values.garbage) {
    const {DatabaseSync}=await import('node:sqlite');
    const {openWorld}=await load(join(root,'src/persistence.mjs'));
    const {checkpointMixedTravel}=await import('./mixed-travel.mjs');
    const {database}=loadConfig(root);
    mkdirSync(dirname(database),{recursive:true});
    const db=new DatabaseSync(database);
    try { travelPlan=checkpointMixedTravel(openWorld(db),mixed); }
    finally { db.close(); }
  }
  if (hostileKnockout) {
    const {loadGeometry}=await import('../src/geometry.mjs');
    const {DatabaseSync}=await import('node:sqlite');
    const {openWorld}=await load(join(root,'src/persistence.mjs'));
    const {database}=loadConfig(root);
    hostileGraph=loadGeometry(values.geometry);
    let nextPlan=0;
    await check('stock armed bandit and two measured Cordon cells with cover for the rescuer',()=>{
      if (worker.child.exitCode!==null) throw Error('Worker exited before the encounter was planned');
      if (performance.now()<nextPlan) return false;
      nextPlan=performance.now()+900;
      hostilePlan=hostileKnockout.planHostileKnockout(bodies(true),hostileGraph);
      return !!hostilePlan;
    },26000);
    result.hostileKnockout={plan:hostilePlan};
    const db=new DatabaseSync(database);
    try {
      const world=openWorld(db);
      world.checkpoint([[a,hostilePlan.helper],[b,hostilePlan.victim]].map(([c,pose])=>({
        characterId:world.character(c.id).id,pose:{...pose,id:c.id},
      })));
    } finally { db.close(); }
  }
  host = crashHost ? {server:await crashHost.start(),stop:crashHost.close} : await startPlaytestHost();
  if (values.lag) {
    const {startNetworkProxy}=await import('./network-proxy.mjs');
    result.relay={latencyMs:60,bytesPerSecond:128*1024};
    relay=await startNetworkProxy({targetPort:port,...result.relay,...mixed?.relayOptions});
    if(values.compact) {
      const {watchCompact}=await import('./compact-watch.mjs');
      compactWatch=watchCompact(relay.port,clients.map(c=>c.id));
      result.compact=compactWatch.sessions;
    }
  }
  if (values.garbage && !mixed && !pairedRoute) {
    const { DatabaseSync } = await import('node:sqlite');
    const { openWorld } = await load(join(root, 'src/persistence.mjs'));
    const db = new DatabaseSync(join(root, 'data/world.sqlite'));
    try {
      const world = openWorld(db);
      world.checkpoint(
        clients.map((c, i) => ({
          characterId: world.character(c.id).id,
          pose:
            values.returning && !i
              ? { id: c.id, level: 'l02_garbage', x: 30.43, y: 0.489, z: -326.7, yaw: 0 }
              : {
                  id: c.id,
                  level: 'l01_escape',
                  x: 28.68,
                  y: 16.52,
                  z: i ? 677.5 : 680,
                  yaw: i ? -1.57 : 1.57,
                },
        })),
      );
    } finally {
      db.close();
    }
  }
  for (const c of clients) {
    let file;
    if (values.internet) {
      const { browser, player } = await load(join(c.path, 'payload/launcher/browser.mjs'));
      c.catalogRoot = join(report, 'browser-' + c.id);
      c.profileDir = join(c.catalogRoot, 'Profile');
      const catalog = browser(c.catalogRoot, c.controller.query, c.profileDir);
      catalog.configure(descriptor);
      const person = player(c.catalogRoot, c.id, c.profileDir);
      c.label = c.id;
      c.id = person.id;
      let listing;
      for (let attempt = 0; attempt < 20 && !listing; attempt++) {
        listing = (await catalog.list('internet')).servers.find((s) => s.joinable);
        if (!listing) await sleep(100);
      }
      if (!listing) throw Error('Packaged server not discovered.');
      file = listing.file;
      c.catalog = catalog;
      await check(
        c.label + ' discovers server with persistent player ID',
        () => player(c.catalogRoot, undefined, c.profileDir).id === c.id,
      );
    } else {
      const invite = join(local, 'player-' + c.id + '.json');
      if (relay) {
        const profile=JSON.parse(readFileSync(invite,'utf8'));
        profile.port=relay.port;
        writeFileSync(invite,JSON.stringify(profile));
      }
      file =
        createHash('sha256')
          .update(JSON.stringify(['127.0.0.1', relay?.port??port, c.id]))
          .digest('hex')
          .slice(0, 24) + '.json';
      if (existsSync(join(c.path, 'Servers', file))) throw Error('Unexpected existing test invite');
      c.cli('import', invite);
      c.file = file;
      // query right here. A synchronous CLI list would block this in-process server.
      const config = c.controller.profile(readFileSync(invite, 'utf8'));
      if (values.duplicate && c === a) c.duplicateInvite = config;
      const info = await c.controller.query(config);
      if (!info.online) throw Error('Server offline');
    }
    mkdirSync(c.dir, { recursive: true });
    c.owned = true;
    if(stashPair) {
      const {stageDisposableStashProjection}=await import('./stash-projection.mjs');
      c.removeProjection=stageDisposableStashProjection(join(c.path,'Game'),{disposable:true});
    }
    if(stashUse) {
      c.removeStashUse=stashUseTools.stageDisposableStashUseProbe(join(c.path,'Game'),{disposable:true});
      c.stashObserved=stashUseTools.observeStashUse();
      if(stashTake) c.claimObserver=(await import('./stash-take-worker.mjs')).observeStashTake();
    }
    if (values.joints)
      c.removeJoints = stageNpcReactionLive(join(c.path,'Game'), {disposable:true});
    if (values['loadout-l85']) {
      const { stageL85Live } = await import('./loadout-live-l85.mjs');
      c.removeLoadout = stageL85Live(join(c.path, 'Game'), { disposable: true });
    }
    if (aimProbe) c.removeLoadout=aimProbe.stageLoadoutAim(join(c.path,'Game'),{disposable:true});
    if(values.loadout || shotgunLoadout) {
      const {stageLoadoutLive}=await import('./loadout-live.mjs');
      c.removeLoadout=stageLoadoutLive(join(c.path,'Game'),{disposable:true,shotgun:shotgunLoadout});
    }
    if(values.pacing) {
      const {stagePacing}=await import('./frame-pacing.mjs');
      c.stopPacing=stagePacing(join(c.path,'Game'));
      writeFileSync(join(c.dir,'pacing.flag'),'',{flag:'wx'});
    }
    if (c===a) mixedWalk?.stage();
    c.launch=()=>c.controller
      .play(file, {
        ...(shotObserver && c === clients[0] && { shotRevisionProbe: shotObserver.observer.client }),
        ...(stashUse && {stashView:{disposable:true,take:stashTake}}),
        profileDir: c.profileDir,
        catalogRoot: c.catalogRoot,
        signal,
        onStart({ bridge, child, dir }) {
          c.pid = child.pid;
          if(values.background) backgroundClient(windowHelper,c.path,child,control);
          c.bridge = bridge;
          writeFileSync(join(dir, 'test.flag'), creatureFx ? creatureHitFxFlag : '', { flag: 'wx' });
        },
        onEvent(m) {
          if (hostileKnockout && m.type==='native' && m.actions?.some(action=>action.type==='shot')) hostileFire=true;
          hostileWitness?.observe(c.id,m);
          routeTrial?.onEvent(c.id,m);
          c.stashObserved?.onEvent(m);
          c.claimObserver?.onEvent(m);
          if(c.takeEvents && ['scene','native','stash-result'].includes(m.type)) c.takeEvents.push(m);
          if (creatureFx) c.creatureFxShot = observeCreatureShot(c.creatureFxShot,m);
          if (m.type === 'retry') c.retries++;
          if (m.type === 'welcome') {
            c.welcomes++;
            if (!c.firstWelcome) c.firstWelcome = m;
            c.welcome = m;
          }
          if (m.type === 'zone') {
            c.arrival = m;
            if (c.loadingProbe) c.loadingProbe.responseAt ??= performance.now();
            c.scene = undefined;
            console.log(c.id, 'transfer', m.accepted, m.spawn.level);
          }
          if (m.type === 'clock') c.clock = m;
          if (m.type === 'native') {
            c.native = m;
            if (values.combat)
              for (const x of m.actions) if (x.type === 'shot') console.log('shot ray', x.ray?.join(','),x.count,m.inventory.loaded);
          }
          if (m.type === 'scene') {
            c.scene = m;
            if (trackedNpc && c === a)
              hostFrames.push(m.rows.filter(row => row.id === trackedNpc));
            if(m.strikes?.length) c.strike=m.strikes.at(-1);
            if(c.hits)for(const hit of m.strikes??[]) c.hits.set(hit.seq,hit);
          }
          if (m.type === 'state') c.state = m;
          if (m.type === 'actor') {
            if (lethalPair) c.actorAt = performance.now();
            c.actor = m;
            if (c.loadingProbe?.level === m.level) c.loadingProbe.enteredAt ??= performance.now();
            try {
              const frame = readRender(readFileSync(join(c.dir, 'rendered.txt'), 'utf8'));
              if (frame) {
                c.render = frame;
                for (const o of frame.objects) c.gaits.add(o.gait);
              }
            } catch (e) {
              if (e.code !== 'ENOENT' && e.code !== 'EBUSY') control.abort(e);
            }
          }
        },
      })
      .then(() => {
        c.exited = true;
        if (!c.quitting) control.abort(Error('Unexpected game exit'));
      })
      .catch((err) => control.abort(err));
    if(values.stash && c===clients[0]){
      const {stageDisposableStashProbe}=await import('./stash-probe.mjs');
      c.removeStash=stageDisposableStashProbe(join(c.path,'Game'),{disposable:true});
    }
    c.task=c.launch();
  }
  if (hostileKnockout) {
    await check('both private games load their measured Cordon encounter positions',()=>
      a.pid && b.pid && a.pid!==b.pid && [[a,hostilePlan.helper],[b,hostilePlan.victim]].every(([c,pose])=>
        c.welcome?.restored && c.welcome.manifest.geometry && c.actor?.level===pose.level &&
        c.actor && separation(c.actor,pose)<0.7 && c.native?.inventory.hp>0.95 &&
        c.scene?.peers.some(peer=>peer.id===(c===a?b:a).id && peer.hp>0.95) &&
        hostilePoses.get(c.id) && separation(hostilePoses.get(c.id),pose)<0.7),135000);
  } else if (pairedRoute) {
    await check('two distinct games join the same Cordon approach',()=>a.pid && b.pid && a.pid!==b.pid &&
      a.actor?.level==='l01_escape' && b.actor?.level==='l01_escape' && both(),150000);
  } else if (values.returning) {
    await check(
      'fresh launch restores a saved Garbage character while Cordon is occupied',
      () =>
        a.welcome?.restored &&
        a.welcome.spawn.level === 'l02_garbage' &&
        a.actor.level === 'l02_garbage' &&
        b.actor?.level === 'l01_escape' &&
        a.scene &&
        b.scene &&
        separation(a.actor, a.welcome.spawn) < 2,
      150000,
    );
  } else
    await check(
      'automatic TLS join and separate Cordon spawns',
      () =>
        a.pid &&
        b.pid &&
        a.pid !== b.pid &&
        both() &&
        Math.hypot(a.actor.x - b.actor.x, a.actor.z - b.actor.z) > 1.65 &&
        Math.abs(a.actor.yaw - b.actor.yaw) > 2.5,
      135000,
    );
  if (values.duplicate) {
    const { connect } = await load(join(a.path, 'payload/client/session.mjs'));
    const original = clients.map((c) => ({ welcome: c.welcome, tick: c.state?.tick }));
    let frame, failure;
    const duplicate = connect(
      { ...a.duplicateInvite, build: a.welcome.build },
      a.actor,
      (m) => { frame ??= m; },
      (err) => { failure = err; },
    );
    try {
      await check('second TLS join for alpha is rejected', () => {
        if (frame && (frame.type !== 'error' || frame.code !== 'ALREADY_ONLINE'))
          throw Error('Expected ALREADY_ONLINE from the duplicate join');
        if (!frame && failure) throw failure;
        return !!frame;
      });
    } finally {
      duplicate.close();
    }
    await check(
      'duplicate join leaves both original sessions active',
      () => host.server.stats().online === 2 && clients.every((c, i) =>
        c.welcomes === 1 && c.welcome === original[i].welcome && c.state?.tick > (original[i].tick ?? -1)),
    );
    result.duplicate = { id: a.id, code: frame.code, online: host.server.stats().online };
  }
  async function exerciseMixed() {
    await check('both live scenes and persistent logins ready for the mixed run',()=>
      clients.every(c=>c.welcome?.worldId && c.welcome?.characterId && Array.isArray(c.scene?.rows) &&
        c.state && c.scene.peers?.some(p=>p.id===clients.find(other=>other!==c).id)));
    const {runMixedSoak}=await import('./mixed-soak.mjs');
    let restarting;
    const restartServer=values['mixed-restart'] || crashHost ? ({signal:restartSignal})=>{
      restarting=(async()=>{
        await readyForInterruption();
        restartSignal.throwIfAborted();
        if(crashHost) {
          result.stats.push(host.server.stats());
          const worldId=clients[0].welcome.worldId;
          if (!clients.every(c=>c.welcome.worldId===worldId)) throw Error('The mixed observers disagree on their current world');
          host.server=await crashHost.restart({worldId,signal:restartSignal});
          return host.server;
        }
        await stop();
        restartSignal.throwIfAborted();
        host=await startPlaytestHost();
        return host.server;
      })();
      return restarting;
    } : undefined;
    let finishUsage;
    if (process.platform === 'win32') {
      const { sampleMixedUsage } = await import('./mixed-usage.mjs');
      finishUsage = sampleMixedUsage({
        roots:[...clients.map(c=>join(c.path,'Game')),
          ...(crashWorkerRoots ? Object.values(crashWorkerRoots) : [values.worker,values.garbage])].filter(Boolean),
        report,seconds:mixedSeconds
      });
    }
    try {
      mixedWalk?.start();
      result.mixed=await runMixedSoak({plan:mixed,relay,server:host.server,localInvites:local,humans:clients,
        ...(values['mixed-contacts'] && { contactOutput:join(report,'mixed-contacts.ndjson') }),
        output:mixedLog,disposable:true,protectObservers:values['mixed-protect'],signal,durationMs:mixedSeconds*1000,restartServer,
        ...(mixedWalk?.report.status==='waiting-for-steady' && {churnEveryMs:mixedWalkTraceWindowMs}),
        ...(crashHost && {verifyRestartWelcome:crashHost.verifyWelcome}),
        ...(travelPlan && {zoneLevels:travelPlan.zoneLevels,zoneAtMs,zoneTimeoutMs:180000,restartTimeoutMs:150000,maxHumanRetries:10})});
    } finally {
      await mixedWalk?.finish();
      // A late start on timeout still belongs to this test. Let outer cleanup see it.
      await restarting?.catch(()=>{});
      if (finishUsage) {
        try { result.nativeUsage = await finishUsage(); }
        catch { result.nativeUsage = { unavailable:true }; }
      }
    }
    await check('both native clients see only each other after synthetic clients leave',()=>
      host.server.stats().online===2 && both() && clients.every(c=>c.render?.objects.length===1));
    if (values['mixed-protect']) {
      const {createMixedProtectionRelease}=await import('./mixed-protection-release.mjs');
      await check('both native clients acknowledged mixed protection off',
        createMixedProtectionRelease({disposable:true,server:host.server,humans:clients}),15000);
    }
  }
  if (hostileKnockout) {
    const {armHostileKnockout,createHostileKnockoutWitness}=await import('./hostile-knockout.mjs');
    // Prepare the same stock fixture as the regular aid probe, before exposure
    // so a player does not have to wait through setup while already wounded.
    if (!hasAidKit()) await giveAidFixture();
    const proof=result.hostileKnockout;
    const sessions=clients.map(c=>({welcome:c.welcome,retries:c.retries}));
    await check('disposable recipient has an armed observer in its current scene generation',()=>{
      try {
        hostileMarker=armHostileKnockout({disposable:true,mailbox:b.dir,report,nonce:hostileStage.nonce});
        return true;
      } catch (err) {
        if (err.code!=='HOSTILE_MAILBOX_NOT_READY') throw err;
        return false;
      }
    },6000);
    let liveSource;
    await check('selected bandit still has a clear victim lane and the rescuer has cover',()=>{
      if (clients.some((c,i)=>c.welcome!==sessions[i].welcome || c.retries!==sessions[i].retries))
        throw Error('Client session changed while arming the hostile trial');
      const current=bodies(true).find(row=>row.id===hostilePlan.source.id && row.section===hostilePlan.source.section && row.hp>0.9 && row.held);
      const victim=hostilePoses.get(b.id), helper=hostilePoses.get(a.id);
      if (current && hostileKnockout.validHostilePositions(current,victim,helper,hostileGraph) &&
          clients.every(c=>c.scene?.rows.some(row=>row.id===current.id && row.hp>0))) liveSource=current;
      return !!liveSource;
    },22000);
    if (hostileFire) throw Error('Player fire observed before hostile exposure');
    const victim=hostilePoses.get(b.id), helper=hostilePoses.get(a.id);
    proof.exposure={source:liveSource,victim,helper};
    hostileWitness=createHostileKnockoutWitness({
      disposable:true,generation:hostileMarker.generation,recipient:b.id,rescuer:a.id,
      source:liveSource,pose:victim,rescuerPose:helper,
    });
    await check('selected worker strike caused a native knockout while both clients held fire',()=>{
      if (worker.child.exitCode!==null) throw Error('Worker exited during hostile exposure');
      hostileWitness.sampleWorker(worker.dir);
      proof.evidence=hostileWitness.diagnostics();
      proof.knockout=hostileWitness.verifyKnockout(hostileMarker.read());
      return !!proof.knockout;
    },95000);
    await exercisePlayerAid();
    await check('worker strike recipient revived with one acknowledged use of a stock medkit',()=>{
      proof.aid=hostileWitness.verifyAid();
      return !!proof.aid;
    },6000);
    proof.evidence=hostileWitness.diagnostics();
    hostileMarker.close();
    hostileMarker=undefined;
    // End the observation on success before the intentional client departures.
    hostileWitness=undefined;
  } else if (pairedRoute) {
    result.pairedRoute=await routeTrial.run({signal,onState:({phase,transfers})=>console.log('Paired stock route',phase,transfers)});
    await check('both games return to Cordon on their original sessions',()=>both() &&
      clients.every(c=>c.welcomes===1 && c.actor.level==='l01_escape' && c.arrival?.accepted));
    const logs=readFileSync(join(root,'logs/server.log'),'utf8');
    const ready=[...logs.matchAll(/Anomaly ready in ([a-z0-9_]+)/g)].map(([,level])=>level);
    await check('both clients share one Darkscape simulation and reuse Cordon',()=>
      ['l01_escape','k01_darkscape'].every(level=>ready.filter(id=>id===level).length===1));
  } else if (values.garbage) {
    if(mixed) await exerciseMixed();
    const logins=clients.map(c=>c.welcomes);
    const travel = async (c, level) => {
      c.arrival = undefined;
      const verb = level === 'l02_garbage' ? 'garbage' : 'cordon';
      if (c.loadingProbe) c.bridge.issue(verb);
      else await issue(c, verb);
      await check(c.id + ' loads ' + level, () => {
        if (c.arrival && !c.arrival.accepted) throw Error('Server refused transfer');
        return c.actor.level === level;
      }, 90000);
      await check(
        c.id + ' transfers without another login',
        () => {
          if (c.arrival && !c.arrival.accepted) throw Error('Server refused transfer');
          const frame = replicas(c);
          return (
            c.welcomes === logins[clients.indexOf(c)] &&
            c.arrival?.spawn.level === level &&
            c.scene &&
            frame?.registry > 0 &&
            frame.creatures === 0 &&
            separation(c.actor, c.arrival.spawn) < 3
          );
        },
        135000,
      );
    };
    if (values.simultaneous) {
      const level = 'l02_garbage';
      for (const c of clients) c.loadingProbe = { level };
      await Promise.all(clients.map((c) => travel(c, level)));
      const observations = clients.map(({ id, loadingProbe }) => ({ id, ...loadingProbe }));
      await check('both clients enter Garbage before the first transfer reply', () => {
        const firstReply = Math.min(...observations.map(({ responseAt }) => responseAt));
        if (!observations.every(({ enteredAt }) => enteredAt < firstReply))
          throw Error('Garbage transfer requests did not overlap');
        return true;
      });
      result.simultaneous = observations;
      for (const c of clients) c.loadingProbe = undefined;
    } else {
      if (!values.returning) await travel(a, 'l02_garbage');
      await check(
        'simultaneous isolated zones',
        () =>
          host.server.stats().online === 2 &&
          b.actor.level === 'l01_escape' &&
          clients.every((c) => !c.actor.peers && !c.render.objects.length && !c.scene.peers.length),
      );
      await travel(b, 'l02_garbage');
    }
    await check(
      'players meet in the same Garbage simulation',
      () => both() && clients.every((c) => c.scene.peers.length === 1),
    );
    await travel(a, 'l01_escape');
    await check(
      'Cordon reused with second player still in Garbage',
      () =>
        !a.actor.peers &&
        !b.actor.peers &&
        clients.every((c) => c.welcomes === logins[clients.indexOf(c)] && c.scene.peers.length === 0),
    );
    await travel(b, 'l01_escape');
    await check(
      'both return to Cordon on original sessions',
      () => both() && clients.every((c) => c.welcomes === logins[clients.indexOf(c)]),
    );
    const logs = readFileSync(join(root, 'logs/server.log'), 'utf8');
    if (values.simultaneous) {
      const ready = [...logs.matchAll(/Anomaly ready in ([a-z0-9_]+)/g)].map(([, level]) => level).sort();
      if (ready.join(',') !== 'l01_escape,l02_garbage') throw Error('Expected one ready worker on each visited map');
    }
    await check('one worker per visited map per server lifetime', () => {
      const levels=[...logs.matchAll(/Anomaly ready in ([a-z0-9_]+)/g)].map(m=>m[1]).sort();
      const expected=['l01_escape','l02_garbage'];
      if(result.mixed?.restarts) {
        expected.push('l01_escape');
        if(zoneAtMs.some(at=>at<Math.floor(mixedSeconds*2000/3))) expected.push('l02_garbage');
      }
      return levels.join(',')===expected.sort().join(',');
    });
  } else {
    if (values.geometry)
      await check('both clients joined a geometry-enabled server', () =>
        clients.every((c) => c.welcome.manifest.geometry),
      );
    function skyMatches(c) {
      if (!c.clock) return false;
      try {
        const text = readFileSync(join(c.dir, 'sky.txt'), 'utf8');
        if (text.startsWith('ERR')) throw Error(text);
        const [m, weather] = text.split(' ');
        const diff = Math.abs(Number(m) - c.clock.minute);
        return weather === c.clock.weather && Math.min(diff, 1440 - diff) <= 2;
      } catch (e) {
        if (!['ENOENT', 'EBUSY', 'EPERM'].includes(e.code)) throw e;
        return false;
      }
    }
    await check('both game clocks and weather match the server', () => clients.every(skyMatches));
    if (values.native) {
      await check('native inventory samples', () =>
        clients.every((c) => {
          const file = join(c.dir, 'native-test.txt');
          const status = existsSync(file) && readFileSync(file, 'utf8');
          if (status && status.startsWith('ERR')) throw Error(status);
          return c.native && c.scene;
        }),
      );
      console.log(
        'native inventory',
        clients.map((c) => c.native.inventory),
      );
      console.log(
        'host NPCs',
        clients.map((c) => c.scene.rows.map((n) => n.section)),
      );
    }
    await check(
      'independent persistent characters in the same world',
      () =>
        a.welcome.characterId &&
        b.welcome.characterId &&
        a.welcome.characterId !== b.welcome.characterId &&
        a.welcome.worldId === b.welcome.worldId,
    );
    if(stashPair || stashUse) {
      const {openStashPairWorker,planStashPairWorker,checkpointStashPairPoses}=await import('./stash-pair-worker.mjs');
      const {database}=loadConfig(root);
      const geometry=values.geometry && (await import('../src/geometry.mjs')).loadGeometry(values.geometry);
      const pose=c=>c.state?.players?.find(player=>player.id===c.id);
      const near=(c,p)=>p && Math.hypot(c.actor.x-p.x,c.actor.y-p.y,c.actor.z-p.z)<=0.55;
      await check('both authenticated actors have accepted Cordon positions',()=>clients.every(c=>
        c.state?.ack>0 && c.actor?.level==='l01_escape' && near(c,pose(c))));
      if(stashUse) await check('both private launchers receive an empty authenticated stash catalogue',()=>clients.every(c=>
        stashUseTools.clearedStashUseMailbox(c.dir,{worldId:c.welcome.worldId,characterId:c.welcome.characterId,level:c.actor.level})),12000);
      const plan=await planStashPairWorker({host:worker,worldId:a.welcome.worldId,disposable:true,signal,geometry,
        poses:clients.map(c=>({...pose(c),level:c.actor.level}))});
      if(plan.reposition) {
        const before=clients.map(c=>c.welcomes);
        await stop();
        checkpointStashPairPoses({database,plan,clients,disposable:true,serverStopped:true});
        host=await startPlaytestHost();
        await check('both test characters resume at verified stash positions',()=>both() && clients.every((c,i)=>
          c.welcomes>before[i] && c.welcome.characterId===c.firstWelcome.characterId && c.state?.ack>0 &&
          near(c,pose(c)) && near(c,plan.poses[i])),20000);
      }
      const pair=await openStashPairWorker({host:worker,clients,database,disposable:true,signal,geometry,plan,
        serverWorld:!!stashUse,take:stashTake,authorizeTake:stashPlacement?.authorizeTake});
      try {
        if(stashUse) {
          stashNetwork=pair.network;
          result.stashUse=await stashUseTools.runPairedStashUse({
            peers:pair.peers.map((p,i)=>({...p,observed:clients[i].stashObserved})),
            expected:stashTake ? pair.take.expected : pair.verified,disposable:true,signal,
            ...(stashTake && {timeout:45000,take:async options=>{
              const {contestStashTake}=await import('./stash-take-live.mjs');
              return contestStashTake(clients,options);
            }}),
          });
          await check('both clients open one authoritative stock stash panel',()=>!!result.stashUse);
          if(stashTake) {
            result.stashClaim=await pair.take.verify(clients.map(c=>c.claimObserver),{signal});
            await check('one native retirement and one matching player inventory increase',()=>
              clients[result.stashClaim.winner]?.id===result.stashUse.take.winner);
          }
        } else {
          const {runPairedStashProjection}=await import('./stash-projection.mjs');
          result.stashProjection=await runPairedStashProjection({
            peers:pair.peers,stashId:pair.stashId,disposable:true,signal});
          console.log('PASS both clients display and withdraw one native stash');
        }
      } finally { stashNetwork=undefined; await pair.close(); }
    }
    if(values.pacing) {
      for (const c of clients) {
        const path=join(c.dir,'pacing.txt');
        c.startBytes=existsSync(path)?statSync(path).size:0;
      }
    }
    if(values.loadout) {
      const {exerciseLoadoutLive}=await import('./loadout-live.mjs');
      await check('both native peers visible for AK-74 inspection',both);
      result.loadout=await exerciseLoadoutLive({
        alpha:a,bravo:b,disposable:true,signal,
        moveAlpha:()=>issue(a,'walk'),restoreAlpha:()=>issue(a,'restore')
      });
      await check('stock AK-74 has no upgrades or remote attachments while walking',()=>!!result.loadout);
    }
    if (values['loadout-l85']) {
      const { exerciseL85Live } = await import('./loadout-live-l85.mjs');
      await check('both native peers visible for L85 inspection', both);
      result.loadoutL85 = await exerciseL85Live({
        alpha: a, bravo: b, disposable: true, signal,
        moveAlpha: () => issue(a, 'walk'),
        restoreAlpha: () => issue(a, 'restore'),
      });
      await check('stock L85 reload, suppressor and cleanup verified', () => !!result.loadoutL85.cleanup);
    }
    if (shotgunLoadout) {
      const {exerciseShotgunLoadoutLive}=await import('./loadout-live.mjs');
      await check('both native peers visible for shotgun and outfit inspection',both);
      result.loadoutShotgun=await exerciseShotgunLoadoutLive({alpha:a,bravo:b,disposable:true,signal});
      await check('MP-133 loaded six native shells and the peer played all three stages',()=>!!result.loadoutShotgun.reload);
      await check('Predator body kept the MP-133 grip and a crouched reload stopped on stow',()=>!!result.loadoutShotgun.interrupted);
      await check('shotgun, ammunition and both outfit fixtures were cleaned up',()=>!!result.loadoutShotgun.cleanup);
    }
    if (aimProbe) {
      await check('both native peers visible for PM aim verification',both);
      await check('starter PM and observer scene are ready',()=>a.native?.inventory?.pm?.ready && b.scene && b.state);
      result.loadoutAim=await aimProbe.exerciseLoadoutAim({alpha:a,bravo:b,disposable:true,signal});
      await check('standing and crouched aim, lower, stow and cleanup verified',()=>
        !!result.loadoutAim.pose && result.loadoutAim.cleanup===true);
    }
    if(mixed) await exerciseMixed();
    if(values.pacing && !mixed) await sleep(20000);
    await sleep(1500);
    await issue(b, 'probe');
    await sleep(500);
    await Promise.all(clients.map((c) => issue(c, 'screenshot')));
    await check('both screenshots', () =>
      clients.every(
        (c) =>
          (c.shot = readdirSync(c.shots).find(
            (f) => /\.jpg$/i.test(f) && statSync(join(c.shots, f)).mtimeMs >= started,
          )),
      ),
    );
    const standing = b.render.objects[0].height;
    await issue(a, 'crouch');
    await check(
      'remote crouch animation lowers the measured skeleton',
      () => b.render.objects[0]?.gait === 'crouch' && b.render.objects[0].height < standing - 0.2,
    );
    await issue(a, 'stand');
    await check('standing pose returns after crouch', () => both() && b.render.objects[0].gait === 'idle');
    for (const c of clients) {
      const origin = c.actor.x;
      const viewer = c === a ? b : a;
      viewer.gaits.clear();
      await issue(c, 'walk');
      await check(c.id + ' walking animation requested', () => viewer.gaits.has('walk') && both());
      await issue(c, 'restore');
      await check(
        c.id + ' idle restored',
        () => both() && Math.abs(c.actor.x - origin) < 0.08 && viewer.render.objects[0].gait === 'idle',
      );
      viewer.gaits.clear();
      await issue(c, 'step');
      await check(
        c.id + ' run animation and motion observed',
        () => viewer.gaits.has('run') && both() && Math.abs(c.actor.x - origin) > 0.22,
      );
      await issue(c, 'restore');
      await check(c.id + ' return observed', () => both() && Math.abs(c.actor.x - origin) < 0.2);
    }
    if (values.native) {
      await issue(a, 'testweapon');
      await check(
        'engine fire callback and magazine decrement',
        () => {
          const path = join(a.dir, 'weapon-test.txt');
          if (!existsSync(path)) return false;
          const text = readFileSync(path, 'utf8');
          if (text && !text.startsWith('real fire confirmed')) throw Error(text);
          return !!text;
        },
        6500,
      );
      await check('other client receives real shot', () =>
        b.scene.peers.some((p) => p.id === a.id && p.shots === 1),
      );
      if(values.held) await check('remote PM is mounted on the other player’s skeleton',()=>{
        const path=join(b.dir,'held.txt');
        if(!existsSync(path)) return false;
        const text=readFileSync(path,'utf8');
        if(text.startsWith('ERR')) throw Error(text);
        if(!text.endsWith('END\n')) return false;
        const row=text.split('\n').find(l=>l.startsWith(a.id+' wpn_pm '));
        if(!row) return false;
        const [x,y,z,dx,dy,dz,grip]=row.split(' ').slice(2,9).map(Number);
        if(![x,y,z,dx,dy,dz,grip].every(Number.isFinite)||Math.abs(Math.hypot(dx,dy,dz)-1)>0.05||
          grip<0.01||grip>0.25||Math.hypot(x-a.actor.x,y-a.actor.y,z-a.actor.z)>2.3) return false;
        result.held=row;
        console.log('mounted weapon',row);
        return true;
      },4500);
      if(values.firing) await check('remote firing animation moves the PM hand',()=>{
        const file=join(b.dir,'animations.txt');
        if(!existsSync(file))return false;
        const line=readFileSync(file,'utf8').split('\n').find(row=>row.startsWith('peer '+a.id+' wpn_pm '));
        if(!line)return false;
        const fields=line.split(' ');
        result.firing=line;
        return fields[7].includes('_attack_') && +fields[8]>0 && +fields[9]>0.003 && +fields[10]>=2;
      },3800);
      if(values.reload){
        const before={...a.native.inventory};
        await sleep(650);
        await issue(a,'reloadweapon');
        await check('real PM enters reload and the other game moves the gun hand',()=>{
          const file=join(b.dir,'animations.txt');
          if(!existsSync(file))return false;
          const line=readFileSync(file,'utf8').split('\n').find(l=>l.startsWith('peer '+a.id+' wpn_pm '));
          if(!line)return false;
          result.reload={before,line};
          const fields=line.split(' ');
          return a.native.inventory.reload && fields[4]==='reload' && fields[7].includes('_reload_') && +fields[9]>0.01 && +fields[10]>=2;
        },5000);
        await check('PM reload used actual reserve and returned to gait',()=>{
          const current=a.native.inventory;
          const file=join(b.dir,'animations.txt');
          result.reload.after=current;
          return current.loaded>before.loaded && !current.reload && current.compatible+current.loaded===before.compatible+before.loaded &&
            existsSync(file) && readFileSync(file,'utf8').split('\n').some(l=>l.startsWith('peer '+a.id+' wpn_pm ') && l.includes(' gait '));
        },6000);
      }
      const strike = lethalActor?.arm();
      try {
        await issue(b, 'downplayer');
        if (strike) await check('Monolith hit caused the native knockout',()=>{
          result.lethalActor=strike.read();
          return result.lethalActor?.verified===true && result.lethalActor.command===b.actor.command;
        });
      } finally {
        strike?.close();
      }
      await check(
        'death callback intercepted and teammate sees zero HP',
        () =>
          b.scene.down &&
          b.native.inventory.hp < 0.1 &&
          a.scene.peers.some((p) => p.id === b.id && p.hp === 0),
      );
      await exercisePlayerAid();
      const original = a.native.inventory.reserve,
        other = b.native.inventory.reserve;
      await issue(a, 'dropammo');
      await check(
        'native ammo removal and matching drop in both games',
        () =>
          a.native.inventory.reserve < original &&
          a.scene.drops.length === 1 &&
          b.scene.drops[0]?.id === a.scene.drops[0].id,
        9500,
      );
      const amount = original - a.native.inventory.reserve;
      result.transferred={amount,original,other};
      if(values.gear){
        const key=a.scene.drops[0].id, before=clients.map(c=>c.welcomes);
        await readyForInterruption();
        await stop();
        await check('both games lose their peer while the box remains unclaimed',()=>
          clients.every(c=>!c.actor.peers && c.render?.objects.length===0));
        await sleep(1100);
        host=await startPlaytestHost();
        await check('both games see the same unclaimed box after server restart',()=>
          both() && clients.every((c,i)=>c.welcomes>before[i] && c.scene?.drops?.length===1 &&
            c.scene.drops[0].id===key && c.scene.drops[0].count===amount));
      }
      await sleep(1500);
      await issue(b, 'takeammo');
      await check(
        'native reserve transferred exactly once',
        () =>
          !a.scene.drops.length &&
          !b.scene.drops.length &&
          b.native.inventory.reserve === other + amount &&
          a.native.inventory.reserve === original - amount,
        7500,
      );
      if (simulation) {
        await check('two games with zero locally simulated NPCs or mutants', () =>
          clients.every((c) => replicas(c)?.local === 0),
        );
        await check(
          'both ALife registries show zero local stalkers and mutants',
          () =>
            clients.every((c) => {
              const f = replicas(c);
              return f?.registry > 0 && f.creatures === 0 && f.online === 0;
            }),
          5000,
        );
        await check('both render the same named and ordinary host NPCs', () =>
          clients.every((c) => {
            const frame = replicas(c);
            if (!frame || frame.local || !c.scene?.rows.length) return false;
            c.replica = frame;
            const matches = c.scene.rows.filter((n) =>
              frame.rows.some((p) => n.id === p.id && Math.hypot(n.x - p.x, n.y - p.y, n.z - p.z) < 3),
            );
            return (
              matches.some((n) => n.section.includes('stalker_fanat')) &&
              matches.some((n) => n.section.startsWith('sim_default_'))
            );
          }),
        );
      }
    }
    const yaw = a.actor.yaw;
    await issue(a, 'turn');
    await check('heading replicated', () => both() && Math.abs(a.actor.yaw - yaw) > 0.3);
    await issue(a, 'step');
    await check(
      'movement accepted before checkpoint',
      () => both() && Math.abs(a.actor.x - a.firstWelcome.spawn.x) > 0.22,
    );
    await sleep(350);
    if(relay){
      const before=clients.map(c=>c.welcomes);
      await readyForInterruption();
      await relay.disconnectFor(450);
      await check('both TLS clients restore their own identities after an interrupted connection',()=>
        clients.every((c,i)=>c.welcomes>before[i] && c.welcome.characterId===c.firstWelcome.characterId) && both());
    }
    const savedX = a.actor.x;
    const beforeRestart=clients.map(c=>c.welcomes);
    await readyForInterruption();
    await stop();
    await check('offline peers removed', () =>
      clients.every((c) => !c.actor.peers && c.render?.objects.length === 0),
    );
    await sleep(1100);
    host = await startPlaytestHost();
    await check(
      'both reconnected after server restart',
      () => clients.every((c,i) => c.welcomes > beforeRestart[i]) && both(),
    );
    await check(
      'restart restores world, characters and accepted positions',
      () =>
        clients.every(
          (c) =>
            c.welcome.restored &&
            c.welcome.characterId === c.firstWelcome.characterId &&
            c.welcome.worldId === c.firstWelcome.worldId,
        ) && Math.abs(a.welcome.spawn.x - savedX) < 0.15,
    );
    if(stashUse) await check('both rejoined replicas discard the stale stash view',()=>clients.every((c,i)=>
      stashUseTools.clearedStashUseMailbox(c.dir,result.stashUse.peers[i].scope)),12000);
    if (values.combat) {
      // Reposition only the two disposable characters, never the host's AI.
      const { DatabaseSync } = await import('node:sqlite');
      const at = (c, id) => c.scene?.rows.find((n) => n.id === id);
      const live = (c, id) => {
        const frame = replicas(c);
        if (frame && (frame.local !== 0 || frame.creatures !== 0 || frame.online !== 0))
          throw Error('Local AI detected on ' + c.id);
        return frame?.rows.find((n) => n.id === id);
      };
      const graph=values.geometry && (await import('../src/geometry.mjs')).loadGeometry(values.geometry);
      async function stage(target, label, poses, phaseSignal) {
        let entry;
        if (values.incoming && graph) {
          const range=values.ballistic?8:2;
          for(let n=0;n<24;n++) {
            const theta=n*Math.PI/12;
            const spot=graph.nearestNode({x:target.x+Math.cos(theta)*range,y:target.y,z:target.z+Math.sin(theta)*range},
              {radius:0.75,maxVertical:0.9});
            if (spot && graph.clearShot({...spot,y:spot.y+1.5},{...target,y:target.y+(target.kind==='m'?0.45:1.25)})) {
              entry=spot;
              break;
            }
          }
          if(!entry) throw Error('No visible navigation node at test range');
        }
        const joins = clients.map((c) => c.welcomes);
        await readyForInterruption();
        await stop();
        const db = new DatabaseSync(join(root, 'data/world.sqlite'));
        try {
          const update = db.prepare('UPDATE characters SET x=?,y=?,z=?,yaw=? WHERE player=?');
          (values.incoming?[a]:clients).forEach((c, i) => {
            const p=poses?.[i] ?? entry;
            phaseSignal?.throwIfAborted();
            const affected=update.run(p?.x??target.x + (values.ballistic ? 8 : i ? -1.7 : 1.7), p?.y??target.y,
              p?.z??target.z, poses?.[i]?.yaw ?? (i ? -Math.PI / 2 : Math.PI / 2), c.id);
            if (affected.changes !== 1) throw Error('Missing disposable character for relocation');
          });
        } finally {
          db.close();
        }
        await sleep(300);
        host = await startPlaytestHost();
        await check(
          (values.incoming?'one player sees host ':'both players see host ') + label + ' after relocation',
          () =>
            (values.incoming?[a]:clients).every(
              (c, i) =>
                !phaseSignal?.aborted && c.welcomes > joins[i] &&
                (!poses || Math.hypot(c.actor.x-poses[i].x,c.actor.z-poses[i].z)<0.9) &&
                Math.hypot(c.actor.x - target.x, c.actor.z - target.z) < (values.ballistic ? 13 : 6) &&
                live(c, target.id),
            ),
          18000,
        );
      }
      const startHP=clients.map(c=>c.native.inventory.hp);
      if (lethalPair) {
        const {planPairedApproach}=await import('./lethal-live.mjs');
        const discover=managedPair ? ()=>managedPair.discover(graph) : lethalTools.createLethalPairDiscovery(worker.dir,graph);
        let plan;
        await check('stock stalker with two reachable firing positions',()=>plan=discover(),18000);
        if (managedPair) result.managedShotTarget={revision:plan.target.migrationRevision};
        result.lethalPair={};
        await lethalTools.runLethalPair({
          disposable:true, clients, plan, geometry:graph, replicas, workerDir:worker.dir,
          dbPath:loadConfig(root).database, audit:lethalAudit, signal, report:result.lethalPair,
          async stage({phase,target,lanes,signal:phaseSignal}) {
            phaseSignal.throwIfAborted();
            const poses=phase==='shoot' ? clients.map(c=>lanes.find(lane=>lane.id===c.id))
              : planPairedApproach(clients.map(c=>c.actor),target,graph);
            if (!poses || poses.some(p=>!p)) throw Error('No valid approach for both players');
            if (phase==='loot') result.lethalPair.approach={body:{x:target.x,y:target.y,z:target.z},poses};
            await stage(target, 'lethal pair '+phase, poses, phaseSignal);
          }
        });
        await check('two rendered players contested the same death and item',()=>result.lethalPair.passed);
        if (shotObserver) {
          result.shotRevisions = shotObserver.observer.results();
          await check('a native Alpha shot carries an applied authoritative frame pair',
            () => result.shotRevisions.some(row => row.accepted), 1000);
        }
      } else if(values.dual){
        const { planEncounters, verifyStrikes, canStageGunmen }=await import('./encounters.mjs');
        if (values.ballistic) await check('two armed groups at least 200 metres apart',()=>canStageGunmen(bodies()),30000);
        const plan=planEncounters(bodies(),graph,values.patrols?'patrols':values.mutant?'mutants':values.ballistic?'gunmen':'mixed');
        result.dual={plan,before:startHP,encounters:plan.map(({actor})=>({minHealth:actor.hp,attackEvents:0}))};
        const joins=clients.map(c=>c.welcomes);
        await readyForInterruption();
        await stop();
        const db=new DatabaseSync(join(root,'data/world.sqlite'));
        try {
          const place=db.prepare('UPDATE characters SET x=?,y=?,z=?,yaw=? WHERE player=?');
          clients.forEach((c,i)=>{
            const {x,y,z}=plan[i].entry;
            if(place.run(x,y,z,0,c.id).changes!==1)throw Error('Missing test character');
            c.hits=new Map();
          });
        } finally {db.close()}
        host=await startPlaytestHost();
        await check('two separated players see only their own local encounter',()=>clients.every((c,i)=>
          c.welcomes>joins[i] && live(c,plan[i].actor.id) && !live(c,plan[1-i].actor.id)),18000);
        await Promise.all(clients.map(async(c,i)=>{
          const target=plan[i].actor.id;
          writeFileSync(join(c.dir,'aim.txt'),target);
          await sleep(850);
          for(let j=0;j<3 && !c.hits.size && at(c,target)?.hp>0;j++){
            await issue(c,'aimnpc');
            await sleep(130);
            await issue(c,'testweapon');
            await sleep(1200);
          }
        }));
        await check('each native attacker injured only the correctly routed player',()=>{
          const frames=clients.map(c=>({hits:[...c.hits.values()],ack:c.native.strikeAck,hp:c.native.inventory.hp}));
          result.dual.frames=frames;
          for(const [i,{actor}] of plan.entries()){
            const pose=clients[i].actor;
            const observed=simulation.view({...pose,level:'l01_escape'},performance.now()).find(n=>n.id===actor.id);
            if(!observed)continue;
            const evidence=result.dual.encounters[i];
            evidence.minHealth=Math.min(evidence.minHealth,observed.hp);
            evidence.attackEvents=Math.max(evidence.attackEvents,(observed.attack??0)-actor.attack);
            evidence.lastPosition={x:observed.x,y:observed.y,z:observed.z};
          }
          return verifyStrikes(plan,frames,startHP);
        },35000);
      } else {
      const pickMutant = () => bodies()
        .filter((n) => n.kind === 'm' && n.hp > 0 && (values.family?n.section.startsWith(values.family):/^(dog|cat|boar|flesh|tushkano)/.test(n.section)))
        .filter(n => !creatureFx || supportedCreatureHitFx(n.model, values.family))
        .sort(
          (a, b) =>
            creatureFx ? b.hp - a.hp : Number(!a.section.startsWith('dog')) - Number(!b.section.startsWith('dog')) || a.hp - b.hp,
        )[0];
      let mutant;
      if (creatureFx) await check('worker published a living stock mutant with a supported hit-FX model',
        () => mutant = pickMutant(), 18000);
      else mutant = pickMutant();
      if (!mutant && !values.bandit) throw Error(creatureFx ? 'No living stock mutant with a supported hit-FX model' : 'No suitable native mutant in this run');
      if (!values.bandit) await stage(mutant, mutant.section);
      const victim = values.bandit ? bodies().sort((a,b)=>(values.retaliate?Number(b.held)-Number(a.held):0)||Math.hypot(a.x-109,a.z+40)-Math.hypot(b.x-109,b.z+40)).find(n=>n.hp>0.9 && n.section.includes('bandit')) : values.mutant
        ? mutant
        : bodies()
            .sort((a, b) => Math.abs(a.x + 227.5) - Math.abs(b.x + 227.5))
            .find(
              (n) => n.hp > 0.95 && n.section.startsWith('sim_default_stalker_') && n.x < -170 && n.z < -100,
            );
      if (!victim) throw Error('No suitable native stalker of requested faction');
      if (!values.mutant) await stage(victim, victim.section);
      result.combat = { target: victim.id, section: victim.section, shots: [] };
      const fxModel = creatureFx && supportedCreatureHitFx(victim.model, values.family);
      const fxWorker = creatureFx && observeCreatureHitFxWorker(worker.dir, victim.id);
      const fxMotion = creatureFx && observeCreatureHitFxMotion(victim.id, victim.attack);
      let fxHost, fxEvidence;
      function sampleCreatureFx() {
        fxHost = fxWorker() ?? fxHost;
        const rendered = clients.map(c => live(c, victim.id));
        fxEvidence = fxMotion(fxHost?.row, rendered);
        return { host: fxHost, rendered, ...fxEvidence };
      }
      async function beginJointCapture() {
        if (!values.joints) return;
        // stage() starts a new TLS session to move the two test players.
        // Never combine its frames with a pre-relocation capture.
        trackedNpc = undefined;
        hostFrames.length = 0;
        const previous = clients.map(c => c.joints?.generation);
        for (const c of clients) {
          c.joints?.close();
          c.joints = undefined;
        }
        await check('both clients published fresh online replica sessions', () =>
          clients.every((c,i) => c.joints ??= armNpcReactionLive(c.dir, {
            disposable:true, ids:[victim.id], waitForSession:true, previousGeneration:previous[i],
          })), 8000);
        trackedNpc = victim.id;
        await check('both native joint probes see the selected living target', () =>
          hostFrames.at(-1)?.[0]?.hp > 0 && clients.every(c =>
            c.joints.read().frames.at(-1)?.rows.some(row => row.id === trackedNpc && row.hp > 0)), 8000);
      }
      await beginJointCapture();
      async function verifyJoints(event) {
        if (!values.joints) return;
        await check('both clients match native ' + event + ' and local skeleton motion', () => {
          const snapshots = clients.map(c => c.joints.read());
          const measurement = verifyNpcReactionLive({hostFrames, clients:snapshots,
            expected:[{id:trackedNpc,kind:victim.kind,event}]});
          result.combat.joints = measurement;
          // A roll alone does not establish articulated skeletal animation.
          return measurement.pass && measurement.events[0].observed.every(sample =>
            sample.activeSamples >= 2 && sample.activeJointMeters > 0.012);
        }, 4200);
        trackedNpc = undefined;
        for (const c of clients) c.joints.close();
      }
      if(values.incoming){
        writeFileSync(join(a.dir,'aim.txt'),victim.id);
        await sleep(1200);
        for(let attempt=0;attempt<4 && !a.strike && at(a,victim.id)?.hp>0.9;attempt++){
          await issue(a,'aimnpc');
          await sleep(100);
          await issue(a,'testweapon');
          await sleep(1400);
        }
        await check('host AI hits the exposed player and native health drops',()=>{
          if(b.strike) throw Error('Unexpected hit to distant player');
          if(!a.strike || (values.ballistic && a.strike.type!==1) || a.native.strikeAck<a.strike.seq || !a.native.strikeAck ||
             !(a.native.inventory.hp<startHP[0]-0.0001)) return false;
          result.incoming={before:startHP,after:clients.map(c=>c.native.inventory.hp),strike:a.strike};
          console.log('incoming',JSON.stringify(result.incoming));
          return true;
        },35000);
        if(values.retaliate)await check('native attacker fires a matching weapon cycle',()=>{
          const file=join(a.dir,'animations.txt');
          if(!existsSync(file))return false;
          const line=readFileSync(file,'utf8').split('\n').find(l=>l.startsWith('npc e'+a.strike.source+'_'));
          if(!line)return false;
          const fields=line.split(' ');
          result.returnFire=line;
          return fields[7].includes('_attack_') && +fields[8]>0 && +fields[9]>0.003 && +fields[10]>=2;
        },6500);
        await check('distant teammate stays outside combat',()=>!b.strike && !b.native.strikeAck && !b.scene.down);
      } else {
      for (const c of clients) writeFileSync(join(c.dir, 'aim.txt'), victim.id);
      await sleep(550);
      for (let i = 0; i < 13 && at(a, victim.id)?.hp > 0; i++) {
        const shooter = i < 5 ? a : b;
        const current = at(shooter, victim.id);
        if (current && Math.hypot(current.x - shooter.actor.x, current.z - shooter.actor.z) > 4) {
          await stage(current, 'moving target');
          await beginJointCapture();
          await sleep(550);
        }
        const before = shooter.native.inventory.loaded,
          shots = shooter.scene.ack;
        await issue(shooter, 'aimnpc');
        await sleep(values.bandit ? 100 : 400);
        let fxShot;
        if (creatureFx) {
          await check('both replicas have the living creature impact baseline', () => {
            const baseline = sampleCreatureFx();
            const row = baseline.host?.row;
            if (!row || row.hp <= 0 || !baseline.rendered.every(r => r?.hp > 0) ||
                !clients.every(c => at(c,victim.id)?.hp > 0 && (at(c,victim.id).impact ?? 0) === (row.impact ?? 0))) return false;
            fxShot = { before: baseline.host, command: readCreatureHitFxCommand(worker.dir)?.sequence ?? 0,
              outgoing: shooter.creatureFxShot ?? 0, sessions: clients.map(c => c.welcomes) };
            return true;
          }, 5500);
        }
        await issue(shooter, 'testweapon');
        await check(
          'PM consumed a round ' + (i + 1),
          () => shooter.scene.ack > shots && shooter.native.inventory.loaded === (before || 8) - 1 &&
            (!fxShot || (shooter.creatureFxShot > fxShot.outgoing && shooter.scene.ack >= shooter.creatureFxShot)),
          5500,
        );
        if (fxShot) {
          const shot = { shooter: shooter.label ?? shooter.id, action: shooter.creatureFxShot };
          result.combat.shots.push(shot);
          const verified = createCreatureHitFxProof({ before: fxShot.before, model: fxModel, sessions: fxShot.sessions });
          const until = performance.now()+2200;
          let command;
          do {
            signal.throwIfAborted();
            sampleCreatureFx();
            command = readCreatureHitFxCommand(worker.dir);
            if (command?.sequence > fxShot.command && command.applied) break;
            await sleep(40);
          } while (performance.now() < until);
          if (!(command?.sequence > fxShot.command && command.applied)) continue;
          shot.worker = command;
          if (command.target !== victim.id) throw Error('The native PM shot hit a different worker target');
          await check('worker wound, native melee and movement, and two matching unreplayed creature FX receipts', () => {
            const { host, rendered, motion, attack } = sampleCreatureFx();
            const observed = clients.map((c,i) => ({
              session:c.welcomes, scene:at(c,victim.id), sample:c.native?.seq, rendered:rendered[i],
              receipt:readCreatureHitFxReceipts(c.dir)?.get(victim.id),
            }));
            shot.evidence = { host, attack, moved: !!motion, receipts: observed.map(c => c.receipt ?? null) };
            const proof = verified(host, observed);
            // Keep confirmed blend evidence if the stock creature never attacks.
            // The combined scenario still requires a verified native melee edge.
            if (proof && !shot.blend) shot.blend = structuredClone(proof);
            if (motion && !shot.motion) shot.motion = structuredClone(motion);
            if (!proof || !motion || !attack) return false;
            result.creatureHitFx = { ...proof, attack, motion, shot };
            return true;
          }, 15000);
          break;
        }
        await sleep(values.reactions ? 1750 : 850);
        let hitTarget=victim.id;
        if (values.bandit && values.reactions && existsSync(join(worker.dir,'commands.txt'))) {
          const [seq,verb,id] = readFileSync(join(worker.dir,'commands.txt'),'utf8').trim().split(' ');
          if (verb==='hit' && at(a,id)?.section.includes('bandit') &&
            readFileSync(join(worker.dir,'results.txt'),'utf8').trim()===seq+' hit') hitTarget=id;
        }
        const impacts = clients.map(c=>live(c,hitTarget)?.reaction);
        if (impacts.some(Boolean)) console.log('impact',JSON.stringify(impacts));
        if (!result.combat.reaction && impacts.every(r=>r && r.samples>=2 && r.peak>0.012) &&
            impacts[0].serial===impacts[1].serial) {result.combat.reaction=impacts; result.combat.hitTarget=hitTarget;}
        result.combat.shots.push({
          shooter: shooter.label ?? shooter.id,
          hp: clients.map((c) => at(c, victim.id)?.hp),
        });
        console.log('shot', i + 1, at(a, victim.id)?.hp, at(b, victim.id)?.hp);
        if (values.reactions && result.combat.reaction) break;
        if (i === 0 && !values.mutant && !values.reactions)
          await check(
            'both clients receive the host wound',
            () => clients.every((c) => at(c, victim.id)?.hp < 1),
            3200,
          );
      }
      if (creatureFx) {
        if (!result.creatureHitFx) throw Error('No qualified nonlethal creature hit FX result from the recorded PM shots');
      } else if (values.reactions) {
        await check('host-confirmed hit moves both skeletons and returns to a regular cycle',()=>{
          const impacts=clients.map(c=>live(c,result.combat.hitTarget??victim.id)?.reaction);
          if(!recoveredFromHit(clients.map(c=>live(c,result.combat.hitTarget??victim.id)))) return false;
          result.combat.reaction=impacts;
          return true;
        },3000);
        await verifyJoints('hit');
      } else {
      await check(
        'server corpse and two matching rendered corpses',
        () => clients.every((c) => at(c, victim.id)?.hp === 0 && live(c, victim.id)?.hp === 0),
        4500,
      );
      if(values.death)await check('lethal hit animates both skeletons before settling',()=>{
        const reactions=clients.map(c=>live(c,victim.id)?.reaction);
        result.death=reactions;
        return reactions.every(r=>r?.phase==='dead' && r.clip.includes('death') && r.length>0 && r.samples>=2 && r.peak>0.02);
      },4400);
      await verifyJoints('death');
      if(!values.death || values.contest || values.rejoin){
      const body = at(a, victim.id);
      const searchers=values.contest?clients:[a];
      if (searchers.some(c=>Math.hypot(c.actor.x-body.x,c.actor.y-body.y,c.actor.z-body.z)>2.3)) await stage(body, 'corpse');
      await sleep(1600);
      const status=c=>{
        const file=join(c.dir,'loot-status.txt');
        return existsSync(file)?readFileSync(file,'utf8').trim():'';
      };
      if(values.contest) {
        await check('both players see the stock corpse search action before opening',()=>{
          result.lootPrompts=searchers.map(c=>{
            const path=join(c.dir,'aid-hint.txt');
            return existsSync(path)?readFileSync(path,'utf8').trim():'';
          });
          return result.lootPrompts.every(text=>/^Search body \([^)]+\)/i.test(text) && !text.includes('ACTION_USE'));
        },4500);
        for(const c of clients)writeFileSync(join(c.dir,'loot-wait.txt'),'hold');
      }
      await Promise.all(searchers.map(c=>issue(c,'lootbody')));
      let winner;
      await check('stock loot dialog returned a selection',()=>{
        const states=searchers.map(status);
        if(states.some(s=>s && !/^(selected|accepted) /.test(s)))throw Error('Loot dialog '+states.join(', '));
        if(!states.every(Boolean))return false;
        if(values.contest && states[0]!==states[1])throw Error('Different corpse selections');
        result.selections=states;
        console.log('loot selection',states);
        return true;
      },7500);
      if(values.contest)for(const c of clients)writeFileSync(join(c.dir,'loot-wait.txt'),'release');
      await check(
        'real host inventory transfer reached one client',
        () => {
          winner=searchers.find(c=>existsSync(join(c.dir,'loot-test.txt')));
          if(!winner)return false;
          const path = join(winner.dir, 'loot-test.txt');
          if (!existsSync(path)) return false;
          const receipt = readFileSync(path, 'utf8');
          if (receipt.includes('false')) throw Error(receipt);
          if (clients.some(c=>c!==winner && existsSync(join(c.dir,'loot-test.txt')))) throw Error('Unexpected second loot delivery');
          const [section, status, before, after] = receipt.trim().split(' ');
          if (status !== 'true' || !(+after > +before)) return false;
          const [, verb, item, count, , ammo] = readFileSync(join(worker.dir, 'results.txt'), 'utf8')
            .trim()
            .split(' ');
          if (verb !== 'item' || item !== section || +after - +before !== +count * Math.max(1, +ammo))
            return false;
          result.combat.loot = { section, before: +before, after: +after, recipient: winner.label ?? winner.id };
          return true;
        },
        6000,
      );
      if(values.contest)await check('only one client won the same item',()=>{
        const loser=clients.find(c=>c!==winner);
        return status(winner).startsWith('accepted ') && status(loser).startsWith('declined ') &&
          status(winner).split(' ')[1]===status(loser).split(' ')[1] && !existsSync(join(loser.dir,'loot-test.txt'));
      },4500);
      const ledger=new DatabaseSync(join(root,'data/world.sqlite'),{readOnly:true});
      try {
        await check('only the looting character acknowledged the transfer',()=>{
          const rows=ledger.prepare('SELECT character_id,r.section,acknowledged FROM loot_receipts r JOIN inventory_items i ON r.id=i.id AND r.character_id=i.owner AND r.section=i.section AND r.ammo=i.ammo AND r.count=i.count AND r.condition=i.condition').all();
          return rows.length===1 && rows[0].character_id===winner.welcome.characterId &&
            rows[0].section===result.combat.loot.section && rows[0].acknowledged===1;
        },4000);
      } finally { ledger.close(); }
      }
      }
      }
      }
    }
    if (values.combat && !creatureFx)
      await check('both clients follow a moving host creature over two metres', () => !!result.motion);
  }
  if(values.gear){
    result.coldGear={};
    for(const [client,survivor] of [[b,a],[a,b]]){
      const expected={...client.native.inventory.pm,reserve:client.native.inventory.reserve};
      const expectedDoses=client.native.inventory.kits.medkit;
      const before=client.welcomes;
      client.quitting=true;
      await issue(client,'quit');
      await check(client.id+' exits to test a new native inventory',()=>client.exited);
      await client.task;
      await check('other player removes departed peer',()=>!survivor.actor.peers && !survivor.render.objects.length);
      for(const name of ['test.flag','replicas.txt','pm-restore.txt'])rmSync(join(client.dir,name),{force:true});
      client.actor=client.render=client.scene=client.native=undefined;
      client.quitting=client.exited=false;
      client.task=client.launch();
      await check(client.id+' rejoins with the same magazine, reserve and wear and no extra box',()=>{
        const stock=client.native?.inventory, pm=stock?.pm;
        result.coldGear[client.id]={expected,expectedDoses,actualDoses:stock?.kits?.medkit,actual:{...pm,reserve:stock?.reserve}};
        return client.welcomes>before && client.welcome.characterId===client.firstWelcome.characterId &&
          client.scene?.drops?.length===0 && client.actor && both() && pm?.ready &&
          stock.kits?.medkit===expectedDoses && pm.loaded===expected.loaded && stock.reserve===expected.reserve &&
          Math.abs(pm.condition-expected.condition)<0.0001;
      },130000);
    }
  }
  if(values.rejoin){
    const {section,after}=result.combat.loot;
    const lastPm={...a.native.inventory.pm,reserve:a.native.inventory.reserve};
    result.beforeRejoin=lastPm;
    const before=a.welcomes;
    a.quitting=true;
    await issue(a,'quit');
    await check('original Anomaly process exits before clean client rejoin',()=>a.exited);
    await a.task;
    await check('surviving player removes the old identity',()=>b.actor.peers===0 && !b.render.objects.length);
    rmSync(join(a.dir,'test.flag'),{force:true});
    rmSync(join(a.dir,'stock-count.txt'),{force:true});
    rmSync(join(a.dir,'replicas.txt'),{force:true});
    writeFileSync(join(a.dir,'probe-stock.txt'),section);
    a.actor=a.render=a.scene=a.native=undefined;
    a.quitting=a.exited=false;
    a.task=a.launch();
    await check('fresh game restores server-owned gear without a client save',()=>{
      const file=join(a.dir,'stock-count.txt');
      return a.welcomes>before && a.welcome.characterId===a.firstWelcome.characterId &&
        a.scene && !a.scene.rewards?.length && a.actor && both() && existsSync(file) &&
        readFileSync(file,'utf8')===section+' '+after;
    },130000);
    await check('server restores the worn pistol, spent rounds and reduced reserve on a clean client',()=>{
      result.afterRejoin={...a.native?.inventory?.pm,reserve:a.native?.inventory?.reserve};
      const now=result.afterRejoin;
      return now.ready && now.loaded===lastPm.loaded && now.reserve===lastPm.reserve &&
        Math.abs(now.condition-lastPm.condition)<0.0001 && now.loaded<8 && now.reserve<32;
    },6500);
    await check('late client sees the same corpse without replaying its death',()=>{
      const id=result.combat.target;
      const joined=replicas(a)?.rows.find(row=>row.id===id);
      const survivor=replicas(b)?.rows.find(row=>row.id===id);
      if(!joined || !survivor || joined.hp!==0 || survivor.hp!==0 || joined.reaction) return false;
      result.lateCorpse={id,joined,survivor};
      return true;
    },12000);
  }
  if(values.stash){
    const {runStashProbe}=await import('./stash-probe.mjs');
    result.stash=await runStashProbe(a.dir,{signal:control.signal});
    await check('native stash placement and bandage round trip',()=>!!result.stash);
  }
  if(values.pacing) {
    const {pacingReport,afterStartup}=await import('./frame-pacing.mjs');
    result.pacing={};
    for(const c of clients) {
      const path=join(c.dir,'pacing.txt');
      const data=readFileSync(path,'utf8');
      writeFileSync(join(report,c.id+'-pacing.txt'),data,{flag:'wx'});
      const stats=result.pacing[c.id]=pacingReport(afterStartup(data,c.startBytes));
      stats.includingStartupMaxMs=pacingReport(data).frameMaxMs;
      console.log('NPC pacing',c.id,JSON.stringify(stats));
      await check(c.id+' measured real moving host attachments across consecutive poses',
        ()=>stats.frames>=100 && stats.segments>=8 && stats.movingMs>=1500);
    }
  }
  if(compactWatch) {
    const {verifiedCompact}=await import('./compact-watch.mjs');
    await check('both clients receive compact NPC poses and fresh baselines across reconnects',
      ()=>verifiedCompact(result.compact,clients));
  }
  for (const c of [b, a]) {
    c.quitting = true;
    await issue(c, 'quit');
    await check(c.id + ' clean exit', () => c.exited);
    if (c === b)
      await check(
        'survivor clears departed model',
        () => a.actor.peers === 0 && a.render.objects.length === 0,
      );
  }
  if (values.internet) {
    await stop();
    const { listServers } = await import('../master/directory.mjs');
    const remaining = await listServers(descriptor);
    await check('graceful game shutdown unlists the server', () => remaining.length === 0);
  }
  signal.throwIfAborted();
  result.ok = true;
} catch (e) {
  // A timer or I/O cancellation can surface a generic AbortError first.
  result.error = result.storage?.stop && signal.reason?.message || e.message;
  result.last = sample();
  console.error(result.error);
  process.exitCode = 1;
} finally {
  if (hostileWitness && result.hostileKnockout) result.hostileKnockout.evidence=hostileWitness.diagnostics();
  try { hostileMarker?.close(); }
  catch (err) {
    result.ok=false;
    result.hostileKnockoutCleanupError=err.message;
    console.error(err.message);
    process.exitCode=1;
  }
  if (shotObserver) result.shotRevisions = shotObserver.observer.results();
  compactWatch?.close();
  clearTimeout(deadline);
  clearInterval(motionTimer);
  control.abort();
  await relay?.close();
  await Promise.allSettled(clients.map((c) => c.task));
  if (mixedWalk) {
    await mixedWalk.finish();
    mixedWalk.cleanup();
    if (!mixedWalk.report.ok) {
      result.ok=false;
      process.exitCode=1;
      console.error('NPC walk trace '+mixedWalk.report.status+': '+(mixedWalk.report.error ?? 'Probe cleanup failed'));
    }
  }
  try { await routeTrial?.cleanup(); }
  catch (err) { result.ok=false; result.routeCleanupError=err.message; process.exitCode=1; console.error(err.message); }
  for(const c of clients){ c.joints?.close(); c.removeJoints?.(); c.removeStash?.(); c.removeProjection?.(); c.removeLoadout?.(); c.removeStashUse?.(); }
  if (mixedHardStop) {
    try { await stop(); await crashHost?.close(); }
    catch (err) { result.ok=false; result.mixedCrashCleanupError=err.message; process.exitCode=1; console.error(err.message); }
  } else await stop();
  if(values.clearance){
    const log=readFileSync(join(root,'logs/server.log'),'utf8');
    const totals={checks:0,wouldReject:0,rejected:0};
    for(const [_,checks,audit,rejected] of log.matchAll(/Player clearance mode=\w+ level=l01_escape checks=(\d+) wouldReject=(\d+) rejected=(\d+)/g)){
      totals.checks+=Number(checks);
      totals.wouldReject+=Number(audit);
      totals.rejected+=Number(rejected);
    }
    result.clearance=totals;
    if(!totals.checks){result.ok=false;process.exitCode=1}
    console.log('Capsule checks',JSON.stringify(totals));
  }
  simulation?.close();
  storyWorld?.close();
  try { await worker?.stop(); } finally { removeStashWorker?.(); }
  if (shotObserver) {
    result.shotRevisions = shotObserver.observer.results();
    if (values['shot-evaluation']) {
      try {
        result.shotRevisionEvaluation = await shotObserver.evaluate();
        if (!result.shotRevisionEvaluation.results.length) throw Error('No verified server contact comparison');
        if (values['shot-render']) {
          const {results,renderReadback}=result.shotRevisionEvaluation;
          const target=result.lethalPair?.target;
          const contacts=renderReadback.results.filter(row=>target && results.some(sample=>
            sample.epoch===row.epoch && sample.seq===row.seq && sample.originalTarget===target));
          if (!contacts.length || contacts.some(row=>row.comparison!=='agree'))
            throw Error('The managed victim lacks a consistent native attachment comparison at fire time');
        }
      } catch (error) {
        result.ok = false;
        result.shotEvaluationError = error.message;
        console.error(error.message);
        process.exitCode = 1;
      }
    }
  }
  if (worker && values['peer-light']) {
    try {
      const {checkSchedule}=await import('./native-duel.mjs');
      const logs=join(report,'patrol-worker','appdata','logs');
      const log=readdirSync(logs).filter(file=>file.endsWith('.log'))
        .map(file=>readFileSync(join(logs,file),'latin1')).join('\n');
      result.workerMarkers=checkSchedule(log,{peers:true,light:true});
      if(!result.workerMarkers.matched) throw Error('Peer scheduler or lighting marker mismatch');
    } catch (e) {
      result.ok=false;
      result.error ??= e.message;
      console.error(e.message);
      process.exitCode=1;
    }
  }
  await master?.close();
  for (const c of clients) {
    if (c.file) c.cli('remove', c.file);
    if (c.shot) copyFileSync(join(c.shots, c.shot), join(report, (c.label ?? c.id) + '.jpg'));
    if (c.owned) {
      c.stopPacing?.();
      for (const name of [
        'pacing.flag','pacing.txt','crowd-render.txt',
        'actor.txt',
        'sync-status.txt',
        'world.txt',
        'world.txt.tmp',
        'link.txt',
        'test.flag',
        'rendered.txt',
        'held.txt',
        'probe-stock.txt','stock-count.txt',
        'scene.txt',
        'scene.txt.tmp',
        'native.txt',
        'native-test.txt',
        'replicas.txt',
        'replica.txt',
        'travel.txt',
        'pm-restore.txt','medical-restore.txt','outfits.txt','aid-target.txt','aid-test.txt','aid-hint.txt','loot-test.txt','loot-status.txt','loot-wait.txt','animations.txt',
        'aim.txt',
        ...(creatureFx ? [creatureHitFxFile] : []),
        'weapon-test.txt',
        ...(hostileKnockout ? ['hostile-knockout.txt','hostile-knockout.txt.tmp'] : []),
        'sky-target.txt',
        'sky.txt',
      ]) {
        const file = join(c.dir, name);
        if (name === 'replicas.txt' && existsSync(file))
          copyFileSync(file, join(report, c.id + '-replicas.txt'));
        if (existsSync(file)) unlinkSync(file);
      }
      const { rmdirSync } = await import('node:fs');
      for (const file of readdirSync(c.dir)) {
        if((stashPair && /^stash-projection-[a-f0-9]{32}\.(check|report)$/.test(file)) ||
            (stashUse && /^stash-use-probe-[a-f0-9]{32}\.(?:result|taken|progress)$/.test(file)) ||
            (values.joints && /^npc-reaction-live-[a-f0-9]{32}\.txt$/.test(file))){
          const archived=join(report,c.id+'-'+file);
          copyFileSync(join(c.dir,file),archived);
          const receipt=result.stashUse?.peers.find(peer=>peer.report===join(c.dir,file));
          if(receipt) receipt.report=archived;
          unlinkSync(join(c.dir,file));
        }
        if(values.stash && /^stash-probe-[0-9a-f-]{36}\.txt$/.test(file)){
          copyFileSync(join(c.dir,file),join(report,file));
          unlinkSync(join(c.dir,file));
        }
        if (/^received-[a-f0-9-]{106}\.txt$/.test(file)) unlinkSync(join(c.dir,file));
      }
      if (!readdirSync(c.dir).length) rmdirSync(c.dir);
    }
  }
  writeFileSync(join(report, 'report.json'), JSON.stringify(result, null, 2));
  console.log('Playtest report', report);
}
