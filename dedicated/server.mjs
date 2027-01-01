import {surfaceLevels} from '../src/maps.mjs';
export {surfaceLevels};
import {
  appendFileSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLAYTEST } from '../src/world.mjs';
import { startServer } from '../src/server.mjs';
import { createStockRotation, parseMapRotation } from '../src/rotation.mjs';
import { createServerRegistry } from '../modules/index.mjs';
import officialDirectory from '../master/official.json' with { type: 'json' };
import { hasManagedReceiptState, openManagedReceiptRuntime } from './receipt-runtime.mjs';

const defaultDescriptor = 'ZoneM-directory.json';
const banReloadMs = 1000;
const healthIntervalMs = 5000;
const healthFormat = 'ZoneM server health';
const healthCounters = [
  'online',
  'peakPlayers',
  'tick',
  'moves',
  'rejected',
  'snapshots',
  'skipped',
  'bytes',
  'maxTickMs',
  'overruns',
  'moduleErrors',
];

const timedPhases = ['checkpointMs', 'worldClockMs', 'workerClockMs', 'replicationMs', 'otherMs'];
const pressureLimit = 8;
const roundMs = (value) => Math.round(value * 1000) / 1000;

export function createTickPhaseMetrics(tickRate) {
  const budgetMs = 1000 / tickRate;
  const phases = Object.fromEntries(timedPhases.map((phase) => [phase, { samples: 0, totalMs: 0, maxMs: 0 }]));
  const recentPressure = [];
  let ticks = 0;
  let overruns = 0;
  let lateStarts = 0;
  let maxLateMs = 0;
  let longestTick;

  function record(sample) {
    const { tick, elapsedMs, lateMs, checkpointMs, worldClockMs, workerClockMs, replicationMs } = sample;
    const otherMs = Math.max(0, elapsedMs - (checkpointMs ?? 0) - (worldClockMs ?? 0) -
      (workerClockMs ?? 0) - replicationMs);
    const times = { checkpointMs, worldClockMs, workerClockMs, replicationMs, otherMs };
    for (const phase of timedPhases) {
      const value = times[phase];
      if (value === null) continue;
      const aggregate = phases[phase];
      aggregate.samples++;
      aggregate.totalMs += value;
      aggregate.maxMs = Math.max(aggregate.maxMs, value);
    }
    ticks++;
    maxLateMs = Math.max(maxLateMs, lateMs);
    const overrun = elapsedMs > budgetMs;
    const late = lateMs > budgetMs;
    if (overrun) overruns++;
    if (late) lateStarts++;
    if (overrun || late || !longestTick || elapsedMs > longestTick.elapsedMs) {
      const entry = { tick, elapsedMs, lateMs, ...times };
      if (!longestTick || elapsedMs > longestTick.elapsedMs) longestTick = entry;
      if (overrun || late) {
        if (recentPressure.length === pressureLimit) recentPressure.shift();
        recentPressure.push(entry);
      }
    }
  }

  function summary() {
    const formatEntry = ({ tick, ...times }) => ({ tick, ...Object.fromEntries(
      Object.entries(times).map(([key, value]) => [key, value === null ? null : roundMs(value)]),
    ) });
    return {
      version: 1,
      budgetMs: roundMs(budgetMs),
      ticks,
      overruns,
      lateStarts,
      maxLateMs: roundMs(maxLateMs),
      phases: Object.fromEntries(timedPhases.map((phase) => {
        const { samples, totalMs, maxMs } = phases[phase];
        return [phase, { samples, meanMs: samples ? roundMs(totalMs / samples) : null, maxMs: samples ? roundMs(maxMs) : null }];
      })),
      longestTick: longestTick ? formatEntry(longestTick) : null,
      recentPressure: recentPressure.map(formatEntry),
    };
  }

  return { record, summary };
}

function writeHealth(path, report) {
  const previous = lstatSync(path, { throwIfNoEntry: false });
  if (previous) {
    if (!previous.isFile() || previous.size > 8192) throw Error('Unexpected health file');
    const existing = JSON.parse(readFileSync(path, 'utf8'));
    if (existing?.format !== healthFormat) throw Error('Unexpected health file contents');
  }
  const temp = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  const file = openSync(temp, 'wx', 0o600);
  try {
    try {
      writeFileSync(file, JSON.stringify(report, null, 2) + '\n');
    } finally {
      closeSync(file);
    }
    renameSync(temp, path);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // Preserve the original report error if cleanup also fails.
    }
    throw error;
  }
}

async function readBans(path) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const ids = new Set();
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const id = line.trim();
    if (!id || id.startsWith('#')) continue;
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw Error(`Invalid player ID in ban file on line ${index + 1}`);
    ids.add(id);
  }
  return ids;
}

export function loadConfig(directory) {
  const defaults = {
    name: 'ZoneM server',
    host: '127.0.0.1',
    port: '25370',
    maxPlayers: '256',
    tickRate: '20',
    visibilityRadius: '150',
    maxVisible: '47',
    persistCharacters: 'true',
    operatorReports: 'false',
    tickPhases: 'false',
    localAdmin:'false',
    persistSimulation:'true',snapshotSeconds:'120',npcCombat:'false',npcTargetLimit:'8',workerClock:'off',squadTracking:'false',squadEnrollment:'false',nativeCheckpoints:'false',
    nativeLootReceipts: 'false',
    enabledModules: '',
    accounts: 'accounts.json',
    bannedFile: 'bans.txt',
    database: 'data/world.sqlite',
    geometryDir: '',
    garbageGeometryDir: '',
    playerClearance: 'off',
    portalDir: '',
    packManifest: '',
    simulationGame: '',
    garbageGame: '',
    mapRotation: '',
    additionalMaps:'', workerRoot:'workers', maxZoneWorkers:'4',
    agropromGame:'',darkscapeGame:'',agropromGeometryDir:'',darkscapeGeometryDir:'',
    log: 'logs/server.log',
    tlsCert: '',
    tlsKey: '',
    public: 'false',
    allowProfiles: 'false',
    directory: defaultDescriptor,
    description: '',
    tags: '',
    region: '',
    passwordFile: '',
  };
  const config = { ...defaults };
  const seen = new Set();
  const text = readFileSync(resolve(directory, 'server.cfg'), 'utf8').replace(/^\uFEFF/, '');
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const match = /^\s*([A-Za-z]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || !Object.hasOwn(defaults, match[1]) || seen.has(match[1]))
      throw Error(`Invalid or duplicate setting on line ${index + 1}`);
    seen.add(match[1]);
    config[match[1]] = match[2];
  }
  for (const key of ['name', 'host', 'accounts', 'database', 'log'])
    if (!config[key]) throw Error(`${key} cannot be empty`);
  if (!['off', 'audit', 'enforce'].includes(config.playerClearance))
    throw Error('playerClearance must be off, audit, or enforce');
  for (const [key, min, max] of [
    ['port', 1, 65535],
    ['maxPlayers', 1, 10000],
    ['tickRate', 10, 30],
    ['visibilityRadius', 20, 500],
    ['maxVisible', 1, 47],
    ['maxZoneWorkers',2,21],
    ['snapshotSeconds',30,3600],
    ['npcTargetLimit',1,32],
  ]) {
    if (!/^\d+$/.test(config[key]) || Number(config[key]) < min || Number(config[key]) > max)
      throw Error(`${key} must be between ${min} and ${max}`);
    config[key] = Number(config[key]);
  }
  const enabled = config.enabledModules ? config.enabledModules.split(',').map((s) => s.trim()) : [];
  if (
    enabled.some((s) => !['housing', 'businesses', 'missions'].includes(s)) ||
    new Set(enabled).size !== enabled.length
  )
    throw Error('enabledModules must contain distinct supported module names');
  if (!['off','observe','align'].includes(config.workerClock)) throw Error('workerClock must be off, observe or align');
  if (!!config.tlsCert !== !!config.tlsKey) throw Error('Set both tlsCert and tlsKey, or leave both empty');
  if (!config.tlsCert && !['127.0.0.1', '::1'].includes(config.host))
    throw Error('A non-loopback host requires tlsCert and tlsKey');
  for (const key of ['public', 'allowProfiles', 'persistCharacters', 'operatorReports', 'tickPhases','localAdmin','persistSimulation','npcCombat','squadTracking','squadEnrollment','nativeCheckpoints', 'nativeLootReceipts']) {
    if (!['true', 'false'].includes(config[key])) throw Error(key + ' must be true or false');
    config[key] = config[key] === 'true';
  }
  if (config.squadEnrollment && !config.squadTracking) throw Error('squadEnrollment requires squadTracking');
  if (config.squadTracking && !config.persistSimulation) throw Error('squadTracking requires persistSimulation');
  if (config.nativeLootReceipts && (!config.persistSimulation || !config.persistCharacters || !config.simulationGame))
    throw Error('nativeLootReceipts requires persistent characters and managed persistent simulation');
  // Older installations may still carry this retired setting.
  delete config.nativeCheckpoints;
  if (config.public) config.allowProfiles = true;
  if (config.allowProfiles && !config.tlsCert)
    throw Error('Use setup.bat to configure TLS before enabling public profiles.');
  if (config.passwordFile && !config.allowProfiles) throw Error('A server password requires profile login.');
  for (const [key, max] of [
    ['description', 160],
    ['tags', 80],
    ['region', 24],
  ])
    if (config[key].length > max || /[\x00-\x1F\x7f]/.test(config[key])) throw Error('Invalid ' + key);
  const path = (value) => resolve(directory, value);
  const extra=config.additionalMaps?config.additionalMaps.split(',').map(id=>id.trim()):[];
  if(new Set(extra).size!==extra.length || extra.some(level=>!surfaceLevels.includes(level) ||
    ['l01_escape','l02_garbage','l03_agroprom','k01_darkscape'].includes(level)))throw Error('Invalid additionalMaps');
  if(extra.length && !config.workerRoot)throw Error('Missing workerRoot');
  const mapRotation = parseMapRotation(config.mapRotation);
  if (mapRotation.includes('l02_garbage')) {
    if (!config.simulationGame || !config.garbageGame || path(config.simulationGame).toLowerCase() === path(config.garbageGame).toLowerCase())
      throw Error('Garbage mapRotation requires separate simulationGame and garbageGame workers');
    if (config.maxZoneWorkers < 3 && (config.agropromGame || config.darkscapeGame || extra.length))
      throw Error('Garbage mapRotation and additional maps require maxZoneWorkers of at least 3');
  }
  const additionalWorkers=Object.fromEntries(extra.map(level=>[level,resolve(directory,config.workerRoot,level)]));
  return {
    ...config,
    mapRotation,
    additionalWorkers,
    enabled,
    accounts: path(config.accounts),
    bannedFile: config.bannedFile && path(config.bannedFile),
    database: path(config.database),
    simulationGame: config.simulationGame && path(config.simulationGame),
    ...Object.fromEntries(['agropromGame','darkscapeGame','agropromGeometryDir','darkscapeGeometryDir'].map(key=>[key,config[key] && path(config[key])])),
    garbageGame: config.garbageGame && path(config.garbageGame),
    geometryDir: config.geometryDir && path(config.geometryDir),
    garbageGeometryDir: config.garbageGeometryDir && path(config.garbageGeometryDir),
    portalDir: config.portalDir && path(config.portalDir),
    packManifest: config.packManifest && path(config.packManifest),
    log: path(config.log),
    directory: path(config.directory || defaultDescriptor),
    passwordFile: config.passwordFile && path(config.passwordFile),
    tlsCert: config.tlsCert && path(config.tlsCert),
    tlsKey: config.tlsKey && path(config.tlsKey),
  };
}

export async function run(directory, { extensions = [], moduleSettings, simulation, zones, stashPlacement } = {}) {
  const config = loadConfig(directory);
  if (config.tickPhases && startServer.supportsTickPhases !== true)
    throw Error('tickPhases requires the ZoneM server tick timing hook.');
  if (stashPlacement && stashPlacement.enabled !== false && (config.public || !config.tlsCert ||
      !['127.0.0.1', '::1'].includes(config.host)))
    throw Error('Private stash placement requires a loopback TLS server');
  if (config.nativeLootReceipts && (simulation || zones))
    throw Error('nativeLootReceipts requires the dedicated managed worker lifecycle');
  if (!config.nativeLootReceipts && hasManagedReceiptState(config.database))
    throw Error('This world has managed receipt state. Keep nativeLootReceipts enabled for it.');
  const moduleRegistry = createServerRegistry(extensions);
  config.enabled.push(...extensions.map(({ name }) => name));
  if (config.enabled.length > 32 || config.enabled.join(', ').length > 512)
    throw Error('Too many modules for the server listing');
  const banned = (config.bannedFile ? await readBans(config.bannedFile) : null) ?? new Set();
  if (!existsSync(config.accounts)) {
    if (!['127.0.0.1', '::1'].includes(config.host))
      throw Error('Create accounts.json before starting a non-loopback server');
    const invite = resolve(directory, 'invites/player-stalker.json');
    if (existsSync(invite))
      throw Error(
        'Account file is missing but the starter invite already exists; restore the account file or move the invite',
      );
    const token = randomBytes(32).toString('hex');
    mkdirSync(dirname(config.accounts), { recursive: true });
    mkdirSync(dirname(invite), { recursive: true });
    writeFileSync(config.accounts, JSON.stringify({ stalker: token }, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
    writeFileSync(
      invite,
      JSON.stringify(
        { host: config.host, port: config.port, secure: !!config.tlsCert, id: 'stalker', token },
        null,
        2,
      ) + '\n',
      { flag: 'wx', mode: 0o600 },
    );
    console.log('Created private starter account and invites/player-stalker.json');
  }
  const accounts = JSON.parse(readFileSync(config.accounts, 'utf8'));
  const transport = config.tlsCert
    ? { cert: readFileSync(config.tlsCert), key: readFileSync(config.tlsKey) }
    : undefined;
  const password = config.passwordFile ? readFileSync(config.passwordFile, 'utf8').trim() : '';
  if (config.passwordFile && (!password || password.length > 128 || /[\r\n]/.test(password)))
    throw Error('Use one password of 1 to 128 characters.');
  const metadata = {
    description: config.description,
    tags: config.tags,
    region: config.region,
    mods: config.enabled.join(', '),
  };
  let api, master;
  if (config.public) {
    api = await import('../master/directory.mjs');
    if (existsSync(config.directory)) {
      master = api.directory(JSON.parse(readFileSync(config.directory, 'utf8').replace(/^\uFEFF/, '')));
    } else if (config.directory === resolve(directory, defaultDescriptor)) {
      master = api.directory(officialDirectory);
    } else {
      throw Error('Missing ZoneM directory descriptor. Set directory in server.cfg.');
    }
  }
  mkdirSync(dirname(config.database), { recursive: true });
  mkdirSync(dirname(config.log), { recursive: true });
  const log = (message) => {
    const line = `${new Date().toISOString()} ${message}`;
    appendFileSync(config.log, line + '\n');
    console.log(line);
  };
  let saveErrors = 0;
  const onAudit = ({ type, id }) => {
    if (!['join', 'leave', 'ban', 'save-error', 'module-error'].includes(type)) return;
    if (type === 'save-error') saveErrors++;
    const player = typeof id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(id) ? ` id=${id}` : '';
    try {
      log(`Audit ${type}${player}`);
    } catch {
      console.warn(`Audit ${type}${player} (could not write server log)`);
    }
  };
  const workers={l01_escape:config.simulationGame,l02_garbage:config.garbageGame,
    l03_agroprom:config.agropromGame,k01_darkscape:config.darkscapeGame,...config.additionalWorkers};
  const enabled=Object.keys(workers).filter(level=>workers[level]);
  if(enabled.length>config.maxZoneWorkers && !config.persistSimulation)
    throw Error('Enable persistSimulation before allowing empty maps to be unloaded');
  if((config.darkscapeGame||config.agropromGame||Object.keys(config.additionalWorkers).length)&&(!config.portalDir||!config.garbageGame||!config.simulationGame))
    throw Error('Additional workers require portalDir and a configured Cordon/Garbage pair');
  if(enabled.length>2 && new Set(enabled.map(level=>workers[level].toLowerCase())).size!==enabled.length)
    throw Error('Each zone requires a separate worker directory');
  const manageSimulation = config.simulationGame && !simulation;
  const clearanceLevels = new Set(manageSimulation && config.garbageGame ? enabled :
    zones?.levels ?? (zones ? ['l01_escape', 'l02_garbage'] : ['l01_escape']));
  const clearanceCounters = new Map();
  const arrivalResolvers = new Map();
  async function loadZoneGeometry(dir, level) {
    const { loadGeometry } = await import('../src/geometry.mjs');
    if (config.playerClearance === 'off' || !clearanceLevels.has(level)) return loadGeometry(dir, level);
    const { createClearance } = await import('../src/clearance.mjs');
    const { createPortalPlacement } = await import('../src/movement-placement.mjs');
    const enforce = config.playerClearance === 'enforce';
    return loadGeometry(dir, level, {
      createPlayerMoveCheck(mesh, level, materials) {
        const { sweep } = createClearance(mesh, level, materials);
        if (enforce) arrivalResolvers.set(level,createPortalPlacement(mesh,level,sweep));
        const counts = { checks: 0, wouldReject: 0, rejected: 0 };
        clearanceCounters.set(level, counts);
        return (from, to, options) => {
          const { clear } = sweep(from, to, options);
          counts.checks++;
          if (!clear) {
            if (enforce) counts.rejected++;
            else counts.wouldReject++;
          }
          return clear || !enforce;
        };
      },
    });
  }
  function reportClearance() {
    for (const [level, counts] of clearanceCounters) {
      if (!counts.checks) continue;
      const { checks, wouldReject, rejected } = counts;
      try {
        log(`Player clearance mode=${config.playerClearance} level=${level} checks=${checks} wouldReject=${wouldReject} rejected=${rejected}`);
      } catch {
        console.warn('Could not write player clearance counts to server log.');
      }
      counts.checks = counts.wouldReject = counts.rejected = 0;
    }
  }
  const extraGeometry={};
  for(const [level,dir] of [['l03_agroprom',config.agropromGeometryDir],['k01_darkscape',config.darkscapeGeometryDir]]){
    if(dir)extraGeometry[level]=await loadZoneGeometry(dir,level);
  }
  for(const level of Object.keys(config.additionalWorkers)){
    const dir=resolve(config.portalDir,'levels',level);
    if(existsSync(dir))extraGeometry[level]=await loadZoneGeometry(dir,level);
  }
  let packs,portals;
  if(config.packManifest) {
    if(lstatSync(config.packManifest).size>65536) throw Error('Pack manifest file is too large');
    packs=JSON.parse(readFileSync(config.packManifest,'utf8'));
    const {sessionPackManifest}=await import('../launcher/packs.mjs');
    sessionPackManifest({packs});
  }
  if(config.portalDir) {
    if(!zones && !config.garbageGame) throw Error('Portal data requires both zones');
    const {loadPortals}=await import('../src/portals.mjs');
    portals=loadPortals({
      spawnPath:resolve(config.portalDir,'spawns/all.spawn'),
      sectionsPath:resolve(config.portalDir,'configs/sr_teleport_sections.ltx'),
      levels:zones?.levels??enabled,
    });
    if(!portals.routes.some(r=>r.from==='l01_escape') || !portals.routes.some(r=>r.from==='l02_garbage'))
      throw Error('Missing stock Cordon or Garbage routes');
    for(const reverse of [false,true]){
      const seen=new Set(['l01_escape']);
      for(const level of seen)for(const route of portals.routes){
        if((reverse?route.to:route.from)===level)seen.add(reverse?route.from:route.to);
      }
      for(const level of enabled)if(!seen.has(level))throw Error('No verified round trip for '+level);
    }
  }
  const garbageGeometry = config.garbageGeometryDir
    ? await loadZoneGeometry(config.garbageGeometryDir, 'l02_garbage')
    : undefined;
  const geometry = config.geometryDir
    ? await loadZoneGeometry(config.geometryDir, 'l01_escape')
    : undefined;
  if (config.playerClearance !== 'off' && !clearanceCounters.size)
    throw Error('playerClearance requires geometry for at least one enabled level');
  if (config.garbageGame && (!config.simulationGame || config.garbageGame === config.simulationGame))
    throw Error('Garbage requires a separate worker directory alongside simulationGame');
  const rotation = createStockRotation({
    order: config.mapRotation,
    levels: manageSimulation && config.garbageGame ? enabled : zones?.levels ?? ['l01_escape'],
    portals, geometry, garbageGeometry,
  });
  const heldRotationZones = [];
  const releaseRotationZones = () => {
    for (const release of heldRotationZones.splice(0)) release();
  };
  let storyWorld, managed, receiptRuntime,
    shuttingDown = false,
    onFailure;
  function closeManagedState() {
    try { storyWorld?.close(); }
    finally { receiptRuntime?.close(); }
  }
  async function warmRotation(manager) {
    for (const level of rotation?.order ?? []) {
      if (level === 'l01_escape') continue;
      if (typeof manager?.retain !== 'function' || typeof manager.ensure !== 'function')
        throw Error('Map rotation requires a managed worker for ' + level);
      heldRotationZones.push(manager.retain(level));
      const instance = await manager.ensure(level);
      if (shuttingDown || !instance?.ready?.()) throw Error('Map rotation worker is unavailable for ' + level);
    }
  }
  if (manageSimulation) {
    const { startWorker } = await import('./worker.mjs');
    const { connectSimulation } = await import('../src/simulation.mjs');
    const { createZones } = await import('../src/zones.mjs');
    const { openStoryWorld } = await import('../src/migration.mjs');
    managed = createZones({enabled,maxResident:config.maxZoneWorkers,
      async start(level) {
        const path = workers[level];
        if (!path) throw Error('No worker installed for ' + level);
        const receiptWorker = receiptRuntime?.forWorker(level, path);
        const worker = await startWorker(path, { level,persist:config.persistSimulation,peerVision:config.npcCombat,workerClock:config.workerClock,squadTracking:config.squadTracking,squadEnrollment:config.squadEnrollment,
          ...receiptWorker?.workerOptions,
          ...(config.portalDir && {spawnPath:resolve(config.portalDir,'spawns/all.spawn')}) });
        async function stopWorker() {
          await worker.stop();
          receiptWorker?.sealShutdown(worker);
        }
        let instance;
        try {
          instance=connectSimulation(worker.dir,level,{clockEpoch:worker.clockEpoch,npcCombat:config.npcCombat,targetLimit:config.npcTargetLimit,
            ...storyWorld.forWorker(level,path,worker.squadEpoch,worker.squadEnrollment), ...receiptWorker?.simulationOptions(worker)});
          if (receiptRuntime) instance=receiptRuntime.bindSimulation(instance);
        } catch(error) {
          await stopWorker();
          throw error;
        }
        let closing = false, snapshotTimer;
        async function stop() {
          closing = true;
          clearTimeout(snapshotTimer);
          instance.close();
          await stopWorker();
        }
        try {
          log('Waiting for the Anomaly simulation in ' + level);
          const deadline = performance.now() + 120000;
          while (!instance.ready()) {
            if (shuttingDown) throw Error('Startup cancelled');
            if (worker.child.exitCode !== null || worker.child.signalCode !== null)
              throw Error('Anomaly exited during startup');
            if (performance.now() >= deadline) throw Error('Timed out waiting for the Anomaly population');
            await delay(100);
          }
          worker.child.once('close', () => {
            if (closing || shuttingDown) return;
            console.error('The Anomaly simulation exited in ' + level);
            shuttingDown = true;
            onFailure?.();
          });
          function scheduleSnapshot() {
            if(closing || shuttingDown || !config.persistSimulation) return;
            snapshotTimer=setTimeout(async()=>{
              try {
                await worker.snapshot();
                log('World snapshot committed in '+level);
              } catch(error) {
                onAudit({type:'save-error'});
                console.error('World snapshot failed in '+level,error.message);
              } finally {
                scheduleSnapshot();
              }
            },config.snapshotSeconds*1000);
            snapshotTimer.unref();
          }
          scheduleSnapshot();
          log('Anomaly ready in ' + level);
          return { simulation: instance, stop };
        } catch (error) {
          await stop();
          throw error;
        }
      },
    });
    const cancel = () => {
      shuttingDown = true;
    };
    process.once('SIGINT', cancel);
    process.once('SIGTERM', cancel);
    try {
      storyWorld=openStoryWorld(config.database,{squadTracking:config.squadTracking});
      if (config.nativeLootReceipts) receiptRuntime=openManagedReceiptRuntime(config.database);
      await managed.ensure('l01_escape');
      if (rotation) {
        if (shuttingDown) throw Error('Map rotation startup cancelled');
        await warmRotation(managed);
      }
      simulation = managed.simulation;
      if (config.garbageGame) zones = managed;
    } catch (error) {
      releaseRotationZones();
      try { await managed.stop() } finally { closeManagedState() }
      throw error;
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
  } else if (rotation) {
    try {
      await warmRotation(zones);
    } catch (error) {
      releaseRotationZones();
      throw error;
    }
  }
  const itemsPath = fileURLToPath(new URL('./admin-items.json', import.meta.url));
  const adminItems = config.localAdmin && existsSync(itemsPath) ? JSON.parse(readFileSync(itemsPath, 'utf8')) : undefined;
  const tickMeasurements = config.tickPhases ? createTickPhaseMetrics(config.tickRate) : undefined;
  const server = await startServer({
    adminItems,
    simulation,
    zones,
    stashPlacement,
    ...(rotation && { rotation }),
    geometry,garbageGeometry,extraGeometry,portals,packs,
    settleArrival(target) {
      const result=arrivalResolvers.get(target.level)?.(target);
      return result?.kind==='settled' ? result.pose : target;
    },
    playtest: true,
    profiles: config.allowProfiles,
    metadata,
    password,
    name: config.name,
    host: config.host,
    port: config.port,
    maxPlayers: config.maxPlayers,
    tickRate: config.tickRate,
    visibilityRadius: config.visibilityRadius,
    maxVisible: config.maxVisible,
    persistCharacters: config.persistCharacters,
    banned,
    onAudit: config.operatorReports ? onAudit : undefined,
    onTickPhases: tickMeasurements?.record,
    enabled: config.enabled,
    moduleRegistry,
    moduleSettings,
    dbPath: config.database,
    accounts,
    transport,
  }).catch(async (error) => {
    shuttingDown = true;
    releaseRotationZones();
    try { await managed?.stop() } finally { closeManagedState() }
    throw error;
  });
  if (tickMeasurements) {
    const readStats = server.stats;
    server.stats = () => ({ ...readStats(), tickPhases: tickMeasurements.summary() });
  }
  log(`${config.name} listening on ${config.host}:${server.port}`);
  let clearanceTimer;
  if (clearanceCounters.size) {
    log(`Player clearance mode=${config.playerClearance} levels=${[...clearanceCounters.keys()].join(',')}`);
    clearanceTimer = setInterval(reportClearance, healthIntervalMs);
    clearanceTimer.unref();
  }
  let admin;
  let stopping = false,
    banTimer,
    healthTimer,
    timer,
    heartbeat,
    listing,
    failed = null;
  const healthPath = resolve(directory, 'health.json');
  const started = performance.now();
  let healthWriteFailed = false;
  function reportHealth(status) {
    const stats = server.stats();
    const counters = Object.fromEntries(
      healthCounters.filter((key) => Number.isFinite(stats[key])).map((key) => [key, stats[key]]),
    );
    const updatedAt = new Date().toISOString();
    const report = {
      format: healthFormat,
      version: 1,
      updatedAt,
      status,
      uptimeSeconds: Math.floor((performance.now() - started) / 1000),
      maxPlayers: config.maxPlayers,
      tickRate: config.tickRate,
      ...(simulation && { simulationReady: !stopping && simulation.ready() }),
      saveErrors,
      ...counters,
      ...(stats.tickPhases && { tickPhases: stats.tickPhases }),
    };
    console.log(
      `${updatedAt} Health ${status} players=${stats.online}/${config.maxPlayers} ` +
        `tick=${stats.tick} overruns=${stats.overruns} saveErrors=${saveErrors}`,
    );
    try {
      writeHealth(healthPath, report);
      healthWriteFailed = false;
    } catch {
      if (!healthWriteFailed)
        console.warn('Could not update health.json. Check the file and server folder permissions.');
      healthWriteFailed = true;
    }
  }
  if (config.operatorReports) {
    reportHealth('running');
    healthTimer = setInterval(() => reportHealth('running'), healthIntervalMs);
  }
  if (config.bannedFile) {
    let lastError;
    async function reloadBans() {
      try {
        const next = await readBans(config.bannedFile);
        if (stopping) return;
        if (next) {
          banned.clear();
          for (const id of next) banned.add(id);
        }
        lastError = undefined;
      } catch (error) {
        if (stopping) return;
        const message = error.code ?? error.message;
        if (message !== lastError) log(`Could not reload ban file (${message}). Keeping current bans.`);
        lastError = message;
      }
      banTimer = setTimeout(reloadBans, banReloadMs);
    }
    banTimer = setTimeout(reloadBans, banReloadMs);
  }
  if (master) {
    listing = {
      ...metadata,
      name: config.name,
      port: server.port,
      caPem: transport.cert.toString(),
      build: PLAYTEST,
      map: 'Cordon',
      maxPlayers: config.maxPlayers,
      password: !!password,
    };
    const update = () => {
      if (stopping || heartbeat) return;
      heartbeat = api
        .advertise(master, { ...listing, online: server.stats().online }, transport.key.toString())
        .then(() => {
          if (failed !== false) log('Directory listing active');
          failed = false;
        })
        .catch(() => {
          if (failed !== true)
            log(
              'Directory registration failed. Check endpoint, advertised address and certificate. Retrying.',
            );
          failed = true;
        })
        .finally(() => {
          heartbeat = undefined;
        });
    };
    update();
    timer = setInterval(update, 20000);
  }
  async function stop() {
    if (stopping) return;
    stopping = true;
    admin?.close();
    shuttingDown = true;
    clearTimeout(banTimer);
    clearInterval(healthTimer);
    clearInterval(clearanceTimer);
    clearInterval(timer);
    let closeFailed = false;
    try {
      await server.close();
    } catch {
      closeFailed = true;
    }
    reportClearance();
    releaseRotationZones();
    if (managed) {
      try {
        await managed.stop();
      } catch {
        closeFailed = true;
      }
    }
    try { closeManagedState() } catch { closeFailed=true }
    if (config.operatorReports) reportHealth('stopped');
    if (master) {
      await heartbeat;
      try {
        await api.unlist(master, { ...listing, online: 0 }, transport.key.toString());
      } catch {
        log('Directory unavailable. Listing will expire.');
      }
    }
    process.off('SIGINT', stopOnSignal);
    process.off('SIGTERM', stopOnSignal);
    log(closeFailed ? 'Server stopped with a shutdown error' : 'Server stopped');
    if (closeFailed) throw Error('Could not finish server shutdown.');
  }
  function stopOnSignal() {
    stop().catch(() => {
      process.exitCode = 1;
    });
  }
  process.once('SIGINT', stopOnSignal);
  process.once('SIGTERM', stopOnSignal);
  onFailure = () => {
    process.exitCode = 1;
    stopOnSignal();
  };
  if (shuttingDown) onFailure();
  if (config.localAdmin) {
    try {
      const {startAdmin}=await import('./admin.mjs');
      admin=startAdmin(directory,{
        onPlaytest:server.onPlaytest, getPlayers:server.getPlayers,
        bannedFile:config.bannedFile,
        protectedPaths:[config.accounts,config.database,config.database+'-wal',config.database+'-shm',
          config.database+'-journal',config.log,config.tlsCert,config.tlsKey,config.passwordFile,config.directory,
          resolve(directory,'server.cfg'),healthPath].filter(Boolean),
        async onLifecycle(action) {
          if (stopping) throw Error('Already shutting down');
          await stop();
          if(action==='restart') {
            try { await run(directory,{extensions,moduleSettings}); }
            catch(error) {process.exitCode=1; throw error;}
          }
        },
        onError:code=>console.warn('Local administration failed',code),
      });
    } catch (error) {
      await stop();
      throw error;
    }
  }
  return { server, stop };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(dirname(fileURLToPath(import.meta.url))).catch((error) => {
    console.error(`Cannot start server: ${error.message}. Check server.cfg and the referenced files.`);
    process.exitCode = 1;
  });
}
