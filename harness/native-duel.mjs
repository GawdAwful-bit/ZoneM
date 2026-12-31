import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { createPopulation } from '../src/population.mjs';
import { connectSimulation } from '../src/simulation.mjs';
import { loadGeometry } from '../src/geometry.mjs';
import { planEncounters } from './encounters.mjs';

const level = 'l01_escape';
const marker = 'ZoneM worker: multiplayer active-object updates enabled';
const peerMarker = 'ZoneM worker: peer schedule published';
export function checkSchedule(log, {active=false,peers=false,light=false,bones=false}={}) {
  if (active && peers) throw Error('Select either --active or --peers');
  if (light && !peers) throw Error('Use --light with --peers');
  if (bones && !peers) throw Error('Use --bones with --peers');
  const samples = [...log.matchAll(/ZoneM worker: peer bones sample anchors=(\d+) camera=(\d+) added=(\d+) duplicates=(\d+)/g)];
  const boneSamples = samples.map(([,anchors,camera,added,duplicates]) =>
    ({anchors:+anchors, camera:+camera, added:+added, duplicates:+duplicates}));
  const boneMatched = bones ? boneSamples.some(s => s.anchors>=2 && s.added>0) : !boneSamples.length;
  const engineConfirmed=log.includes(marker), peerConfirmed=log.includes(peerMarker);
  const lighting=log.includes('ZoneM worker: peer light sampling active');
  return {engineConfirmed, peerConfirmed, boneSamples, ...(lighting && {lighting}), matched:lighting===light && boneMatched && engineConfirmed===active && peerConfirmed===peers};
}
const hash = value => createHash('sha256').update(value).digest('hex');

export function copyFixture(source, worker) {
  const folder = 'zonem_saves', name = 'zonem-' + level + '.json';
  const lock = join(source, '.zonem-host.lock');
  if (existsSync(lock)) throw Error('Use a stopped fixture');
  const from = join(source, 'appdata', folder);
  const dest = join(worker, 'appdata', folder);
  const load = (file, limit) => {
    const path = join(from, file);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size < 1 || stat.size > limit) throw Error('Invalid fixture file');
    return readFileSync(path);
  };
  const bytes = load(name, 8192);
  const record = JSON.parse(bytes);
  if (record.level !== level || record.version !== 1 || typeof record.stem !== 'string' || !/^zonem_l01_escape_[0-9a-f]{32}$/.test(record.stem))
    throw Error('Expected a Cordon checkpoint');
  mkdirSync(join(worker, 'appdata'));
  mkdirSync(dest);
  for (const [suffix, metadata] of [['.scop', record], ['.scoc', record.companion]]) {
    const file = record.stem + suffix;
    const data = load(file, 128 * 1024 * 1024);
    if (!metadata || data.length !== metadata.size || hash(data) !== metadata.sha256)
      throw Error('Invalid fixture checksum');
    writeFileSync(join(dest, file), data, { flag: 'wx' });
  }
  if (existsSync(lock) || !load(name,8192).equals(bytes)) throw Error('Fixture changed while copying');
  // Only the selected generation was copied. Keep the original untouched.
  writeFileSync(join(dest, name), JSON.stringify({ ...record, previous:undefined }) + '\n', { flag: 'wx' });
  return { world:record.sha256, scripts:record.companion.sha256 };
}

function capture(dir) {
  let text, actors;
  try { text = readFileSync(join(dir, 'population-out.txt'), 'utf8'); }
  catch (error) {
    if (['ENOENT','EBUSY','EACCES','EPERM'].includes(error.code)) return;
    throw error;
  }
  const feed = createPopulation(level, { project: rows => (actors = rows) });
  if (feed.ingest(text, performance.now())) return actors.map(row=>({...row, engaged:row.target !== '-'}));
}

export function parseDuelSample(raw, plan) {
  const [first,a,b,end,rest,...extra] = raw.split('\n');
  if (extra.length || rest!=='' || end!=='END') return;
  const header = first.split(' ').map(Number);
  if (header.length!==5 || !header.every(Number.isFinite)) return;
  const [seq,peers,...actor]=header;
  const encounters = [];
  for (const [i,line] of [a,b].entries()) {
    const fields=line.split(' '), gun=fields.pop();
    const nums=fields.map(Number);
    if (![8,13,17].includes(nums.length) || !nums.every(Number.isFinite)) return;
    const [x,y,z,lvid,gvid,online,selected,sight]=nums, pos=plan[i].entry;
    if (Math.hypot(x-pos.x,y-pos.y,z-pos.z)>0.66) return;
    const [hostile,remembered,clear,facing,distance,calls,positive,light,value]=nums.slice(8);
    encounters.push({lvid,gvid,online,selected,sight,gun,
      ...(nums.length>=13 && {hostile,remembered,clear,facing,distance}),
      ...(nums.length===17 && {calls,positive,light,value})});
  }
  return {seq,peers,actor,encounters};
}

export function stageDuelSight(worker, stock) {
  const original=readFileSync(stock);
  if(createHash('sha256').update(original).digest('hex')!=='d95820886909eb605a63385881278fd627cb116b082a8c5184159ec4bb7cec48')
    throw Error('Expected stock Anomaly 1.5.3 visual_memory_manager.script');
  const extra=readFileSync(new URL('./duel-sight.script',import.meta.url));
  writeFileSync(join(worker,'gamedata','scripts','visual_memory_manager.script'),
    Buffer.concat([original,Buffer.from('\n'),extra]),{flag:'wx'});
}

async function run({source,checkpoint,root,geometry,spawn,active=false,peers=false,light=false,bones=false,sight,observe=false}) {
  checkSchedule("",{active,peers,bones,light});
  if (existsSync(join(source,'duel.json'))) throw Error('Use a source without a previous duel report');
  const graph = loadGeometry(geometry);
  const worker = provisionWorker(source, root);
  if (sight) stageDuelSight(worker,sight);
  const report = { light, observe, sightTrace:!!sight, fixture:copyFixture(checkpoint,worker), active, peers, bones, crossTable:!!spawn, passed:false, probes:[] };
  process.env.ZONEM_WORKER_ACTIVE_OBJECTS = active ? '1' : '0';
  process.env.ZONEM_WORKER_PEER_LIGHT = light ? '1' : '0';
  process.env.ZONEM_WORKER_PEER_SCHEDULE = peers ? '1' : '0';
  const host = await startWorker(worker, {level, persist:true, spawnPath:spawn, peerBones:bones});
  const link = connectSimulation(host.dir,level,{npcCombat:true});
  try {
    const until = performance.now() + 95000;
    let plan;
    while (!plan && performance.now() < until) {
      if (host.child.exitCode !== null) throw Error('Worker exited');
      await delay(100);
      if (!link.ready()) continue;
      const rows = capture(host.dir);
      if (!rows) continue;
      try { plan = planEncounters(rows,graph,'patrols'); }
      catch(error) { if (!error.message.startsWith('No separated')) throw error; }
    }
    if (!plan) throw Error('No qualifying separated gunmen');
    const start = performance.now();
    report.plan = plan;
    writeFileSync(join(host.dir,'duel-watch.txt'),plan.map(p=>p.actor.id).join(' ')+'\n',{flag:'wx'});
    report.samples=[];
    const probes = report.probes = plan.map(({entry},i) => ({
      pose:{...entry,level,id:i?'bravo':'alpha'}, hits:[], shots:[], minHealth:1, attackEvents:0
    }));
    const seen = new Set();
    while (performance.now() - start < 35000) {
      await delay(40);
      const now = performance.now();
      const ms = Math.round(now-start);
      if (host.child.exitCode !== null) throw Error('Worker exited');
      try {
        const sample=parseDuelSample(readFileSync(join(host.dir,'duel-sample.txt'),'utf8'),plan);
        if (sample && sample.seq>(report.samples.at(-1)?.seq??0)) report.samples.push({ms,...sample});
      } catch(error) {
        if (!['ENOENT','EBUSY','EACCES','EPERM'].includes(error.code)) throw error;
      }
      for (const [i, probe] of probes.entries()) {
        const {pose,hits,shots} = probe;
        const row = link.view(pose,now).find(r=>r.id===plan[i].actor.id);
        const incoming = link.defend(pose,now,false,hits.at(-1)?.seq);
        for (const hit of incoming) {
          if (seen.has(hit.seq) || plan[1-i].sources.includes(hit.source)) throw Error('Duplicate or crossed strike');
          seen.add(hit.seq);
          hits.push({ms,seq:hit.seq,type:hit.type,source:hit.source});
        }
        if (!row) continue;
        probe.minHealth = Math.min(probe.minHealth,row.hp);
        probe.attackEvents = Math.max(probe.attackEvents,(row.attack??0)-(plan[i].actor.attack??0));
        probe.lastPosition = {x:row.x,y:row.y,z:row.z};
        if (ms < (observe?9000:1500) || ms-(shots.at(-1)??-4000)<4000 || row.hp <= 0.86 || hits.length || shots.length>=6) continue;
        const dx=row.x-pose.x, dz=row.z-pose.z, dy=row.y-pose.y-0.25, d=Math.hypot(dx,dy,dz);
        if (d<1) continue;
        pose.yaw = Math.atan2(-dx,dz);
        link.shoot(pose,{id:'wpn_pm',ray:[pose.x,pose.y+1.5,pose.z,dx/d,dy/d,dz/d]},now,graph);
        shots.push(ms);
      }
    }
    report.routed = probes.every((p,i)=>p.hits.some(hit=>hit.type===1 && plan[i].sources.includes(hit.source)));
    for (const probe of probes) {
      if (probe.hits.length) link.defend(probe.pose,performance.now(),false,probe.hits.at(-1).seq);
    }
  } finally {
    link.close();
    try {
      await host.stop();
      const logs=join(worker,'appdata','logs');
      const log = readdirSync(logs).filter(file=>file.endsWith('.log'))
        .map(file=>readFileSync(join(logs,file),'latin1')).join('\n');
      Object.assign(report,checkSchedule(log,{active,peers,bones,light}));
      report.passed = !!report.routed && report.matched;
    } finally {
      writeFileSync(join(worker,'duel.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
    }
  }
  if (!report.passed) throw Error('Missing independent return fire or engine marker. See duel.json');
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {values} = parseArgs({options:{
    source:{type:'string'}, spawn:{type:'string'}, checkpoint:{type:'string'}, root:{type:'string'}, geometry:{type:'string'},
    light:{type:'boolean'},sight:{type:'string'},observe:{type:'boolean'},active:{type:'boolean'},peers:{type:'boolean'},bones:{type:'boolean'},live:{type:'boolean'}
  }});
  if (!values.live || !values.source || !values.checkpoint || !values.root || !values.geometry)
    throw Error('Use --live --source GAME --checkpoint STOPPED_WORKER --root NEW_WORKER --geometry CORDON [--active | --peers [--light] [--bones]] [--spawn ALL_SPAWN] [--observe] [--sight STOCK_VISUAL_MEMORY_SCRIPT]');
  await run(values);
}
