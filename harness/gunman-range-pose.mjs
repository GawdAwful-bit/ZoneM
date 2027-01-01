import { lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const traceName = 'gunman-range-pose-trace.txt';
const stopName = 'gunman-range-pose-stop.txt';
const maxBytes = 5 * 1024 * 1024;
const maxRows = 6000;
const epochPattern = /^\d{29}$/;
const phases = new Set(['I','F','N','B','A','C','D']);

function replaceOnce(source, anchor, replacement) {
  const index = source.indexOf(anchor);
  if (index < 0 || source.indexOf(anchor, index+anchor.length) >= 0)
    throw Error('Gunman pose probe source anchor changed');
  return source.slice(0,index) + replacement + source.slice(index+anchor.length);
}

export function instrumentGunmanPose(targets, host, observer, epoch, settle = false, reassert = false) {
  if (!epochPattern.test(epoch)) throw Error('Invalid gunman pose worker epoch');
  let targetSource = targets.replaceAll('\r\n','\n');
  let hostSource = host.replaceAll('\r\n','\n');
  targetSource = replaceOnce(targetSource, '    local function spawn(record, pos, lvid, gvid, now)\n',
    '    local function spawn(record, pos, lvid, gvid, now)\n        pcall(gunpose_remember_spawn, record, pos, lvid, gvid)\n');
  targetSource = replaceOnce(targetSource, 'local function refresh_pose(npc, pos)',
    'local function refresh_pose(npc, pos, record, revision, vertex)');
  targetSource = replaceOnce(targetSource, 'pcall(refresh_pose, npc, pos)',
    'pcall(refresh_pose, npc, pos, record, revision, vertex)');
  targetSource = replaceOnce(targetSource,
    '        if target_distance(npc:position(), pos) > 0.0004 then npc:set_npc_position(pos) end',
    [
      '        pcall(gunpose_mark, npc, pos, record, revision, vertex)',
      '        if target_distance(npc:position(), pos) > 0.0004 then',
      '            pcall(gunpose_correction, true)',
      '            npc:set_npc_position(pos)',
      '            pcall(gunpose_correction, false)',
      '        end',
    ].join('\n'));
  if (settle) {
    targetSource = replaceOnce(targetSource,
      '        if target_distance(npc:position(), pos) > 0.0004 then',
      `        local actual = npc:position()
        local dx, dz = actual.x - pos.x, actual.z - pos.z
        if dx*dx + dz*dz > 0.0004 or math.abs(actual.y - pos.y) > 0.05 then`);
  }
  if (reassert) {
    targetSource = replaceOnce(targetSource,
      '            npc:set_npc_position(pos)',
      '            npc:set_enable_movement_collision(false)\n            npc:set_npc_position(pos)');
  }
  const camera = [
    '                db.actor:set_actor_position(v,false,false)',
    '                db.actor:set_actor_direction(-vector():set(p.x-v.x,p.y-v.y,p.z-v.z):getH(),0.1)',
  ].join('\n');
  hostSource = replaceOnce(hostSource, camera, [
    '                pcall(zonem_targets.gunman_range_pose_camera, true, v, id)',
    camera,
    '                pcall(zonem_targets.gunman_range_pose_camera, false, v, id)',
  ].join('\n'));
  return {
    targets:'local gunpose_epoch = "' + epoch + '"\n' + observer.replaceAll('\r\n','\n') + '\n' + targetSource,
    host:hostSource,
  };
}

export function stageGunmanPose(game, epoch, settle = false, reassert = false) {
  const scripts = join(realpathSync(game), 'gamedata', 'scripts');
  if (realpathSync(scripts) !== scripts) throw Error('Gunman pose needs a private script directory');
  const names = { targets:'zonem_targets.script', host:'zonem_host.script' };
  const originals = {};
  for (const [key,name] of Object.entries(names)) {
    const path = join(scripts,name);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink!==1) throw Error('Gunman pose refusing a linked worker script');
    const current = readFileSync(path);
    if (!current.equals(readFileSync(new URL('../dedicated/' + name, import.meta.url))))
      throw Error('Gunman pose needs the installed, untouched ZoneM script');
    originals[key] = current.toString('utf8');
  }
  const observer = readFileSync(new URL('./gunman-range-pose.script', import.meta.url), 'utf8');
  const patched = instrumentGunmanPose(originals.targets, originals.host, observer, epoch, settle, reassert);
  for (const [key,name] of Object.entries(names)) {
    const path = join(scripts,name);
    writeFileSync(path + '.gunman-pose', patched[key], { flag:'wx' });
    renameSync(path + '.gunman-pose', path);
  }
}

const unsigned = (text, max = 0xffffffff) => /^\d{1,10}$/.test(text) && Number(text)<=max;
const decimal = value => /^-?\d{1,6}\.\d{9}$/.test(value) && Math.abs(Number(value))<=100000;
const xyz = fields => fields.length===3 && fields.every(decimal) ? fields.map(Number) : undefined;
function requiredPoint(value) {
  const result = xyz(value.split(' '));
  if (!result) throw Error('Invalid gunman pose coordinates');
  return result;
}
function optionalPoint(value) { return value==='-' ? null : requiredPoint(value); }
function spatial(value, kind) {
  if (value==='-' && kind==='alife') return null;
  const fields = value.split(' ');
  const position = xyz(fields.slice(0,3)), orientation = xyz(fields.slice(3,6));
  if (fields.length!==8 || !position || !orientation || !unsigned(fields[6]) || !unsigned(fields[7],65535))
    throw Error('Invalid gunman pose ' + kind + ' spatial state');
  return { position, [kind==='alife' ? 'angles' : 'direction']:orientation,
    levelVertex:+fields[6], gameVertex:+fields[7] };
}
function gameVertex(value) {
  if (value==='-') return null;
  const fields = value.split(' ');
  const levelPoint = xyz(fields.slice(2,5)), gamePoint = xyz(fields.slice(5,8));
  if (fields.length!==8 || !unsigned(fields[0],255) || !unsigned(fields[1]) || !levelPoint || !gamePoint)
    throw Error('Invalid game-graph point');
  return { levelId:+fields[0], levelVertex:+fields[1], levelPoint, gamePoint };
}

export function parseGunmanPose(text, epoch, expectedProxy) {
  if (typeof text!=='string' || !epochPattern.test(epoch) || text.length>maxBytes)
    throw Error('Invalid gunman pose capture');
  // The optional reader can consume the complete prefix of an unsealed live trace.
  const lines = text.split('\n');
  lines.pop();
  if (lines.shift()!=='ZMGUNPOSE1 '+epoch) throw Error('Gunman pose epoch mismatch');
  const initial = lines.shift();
  const spawnFields = initial?.split(' ') ?? [];
  let spawn = null;
  if (initial!=='P -') {
    if (spawnFields.length!==6 || spawnFields[0]!=='P' || !unsigned(spawnFields[1]) || !unsigned(spawnFields[2],65535))
      throw Error('Invalid proxy spawn graph evidence');
    spawn = { levelVertex:+spawnFields[1], gameVertex:+spawnFields[2], position:requiredPoint(spawnFields.slice(3).join(' ')) };
  }
  const footer = /^END (requested|budget|identity)$/.exec(lines.at(-1));
  if (footer) lines.pop();
  if (lines.length>maxRows) throw Error('Gunman pose sample budget exceeded');
  const samples = [];
  for (const row of lines) {
    const parts = row.split('|');
    if (parts.length!==15) throw Error('Invalid gunman pose sample fields');
    const [seq,time,kind,pair,revision,proxy,actor,vertex,...extra] = parts[0].split(' ');
    const last = samples.at(-1);
    if (extra.length || !unsigned(seq,maxRows) || +seq!==samples.length+1 || !unsigned(time) || +time<(last?.time ?? 0) ||
        !phases.has(kind) || !unsigned(pair,maxRows) || (['I','F','N'].includes(kind) ? +pair!==0 : +pair===0) ||
        (revision!=='-' && (!/^\d{1,16}$/.test(revision) || !Number.isSafeInteger(+revision))) ||
        !unsigned(proxy,65534) || !unsigned(actor,65534) || proxy===actor || !unsigned(vertex) ||
        (expectedProxy!==undefined && +proxy!==expectedProxy) || (last && (+proxy!==last.proxyId || +actor!==last.actorId)) ||
        (samples.length===0 ? kind!=='I' : kind==='I'))
      throw Error('Invalid gunman pose sample identity or order');
    const cameraFields = parts[5].split(' ');
    const camera = parts[5]==='-' ? null : {
      position:requiredPoint(cameraFields.slice(0,3).join(' ')),
      levelVertex:unsigned(cameraFields[3]) ? +cameraFields[3] : NaN,
    };
    if ((camera!==null)!==['C','D'].includes(kind) ||
        (camera && (cameraFields.length!==4 || !Number.isFinite(camera.levelVertex))) ||
        (parts[12]!=='-' && !unsigned(parts[12])))
      throw Error('Invalid gunman pose camera or lookup vertex');
    samples.push({
      seq:+seq,time:+time,kind,pair:+pair,revision:revision==='-' ? null : +revision,proxyId:+proxy,actorId:+actor,
      requestedVertex:+vertex,requested:requiredPoint(parts[1]),
      proxy:spatial(parts[2],'proxy'),actor:spatial(parts[3],'actor'),cameraDirection:optionalPoint(parts[4]),camera,
      alife:spatial(parts[6],'alife'),requestedNode:optionalPoint(parts[7]),
      onlineNode:optionalPoint(parts[8]),alifeNode:optionalPoint(parts[9]),
      onlineGame:gameVertex(parts[10]),alifeGame:gameVertex(parts[11]),
      mappedOnlineVertex:parts[12]==='-' ? null : +parts[12],
      spawnNode:optionalPoint(parts[13]),spawnGame:gameVertex(parts[14]),
    });
  }
  return { epoch,spawn,reason:footer?.[1] ?? null,samples };
}

const meters = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const delta = (a,b) => a.map((v,i) => v-b[i]);

export function summarizeGunmanPose({ samples, reason, spawn }, bullets = []) {
  const events = [], cameraMoves = [];
  const open = new Map();
  let priorCorrection, unmatched = 0, frameDrift = 0, drifts = 0;
  for (const s of samples) {
    if (s.kind==='B' || s.kind==='C') {
      const key = s.kind+s.pair;
      if (open.has(key)) unmatched++;
      open.set(key,s);
      if (s.kind==='B') priorCorrection=undefined;
    } else if (s.kind==='A' || s.kind==='D') {
      const key = (s.kind==='A' ? 'B' : 'C')+s.pair;
      const before = open.get(key);
      open.delete(key);
      if (!before || before.revision!==s.revision || before.requestedVertex!==s.requestedVertex ||
          meters(before.requested,s.requested)>1e-6 || s.time-before.time>120 ||
          (s.kind==='D' && (s.camera.levelVertex!==before.camera.levelVertex ||
            meters(s.camera.position,before.camera.position)>1e-6))) {
        unmatched++;
        continue;
      }
      if (s.kind==='D') {
        cameraMoves.push({ before:before.seq,after:s.seq,at:s.time,
          actorDelta:delta(s.actor.position,before.actor.position),
          proxyDelta:delta(s.proxy.position,before.proxy.position) });
      } else {
        const event = {
          before:before.seq,after:s.seq,at:s.time,revision:s.revision,requestedDistanceBefore:meters(before.proxy.position,s.requested),
          requestedDistanceAfter:meters(s.proxy.position,s.requested),
          setterDelta:delta(s.proxy.position,before.proxy.position),postOffset:delta(s.proxy.position,s.requested),
          driftBeforeNext:0,afterSamples:0,
        };
        events.push(event);
        priorCorrection={ after:s,event };
      }
    } else if ((s.kind==='F' || s.kind==='N') && priorCorrection) {
      const drift = meters(s.proxy.position,priorCorrection.after.proxy.position);
      priorCorrection.event.afterSamples++;
      priorCorrection.event.driftBeforeNext=Math.max(priorCorrection.event.driftBeforeNext,drift);
      frameDrift=Math.max(frameDrift,drift);
      if (drift>0.02) drifts++;
    }
  }
  const shotBrackets = [];
  let cursor = 0;
  for (const bullet of bullets.filter(b=>Number.isFinite(b.at) && b.launch?.targetRoot).sort((a,b)=>a.at-b.at)) {
    while (samples[cursor]?.time < bullet.at) cursor++;
    if (samples[cursor]?.time===bullet.at) {
      shotBrackets.push({ serial:bullet.serial,at:bullet.at,sameClockSample:true });
      continue;
    }
    const before = samples[cursor-1], after = samples[cursor];
    if (!before || !after || bullet.at-before.time>120 || after.time-bullet.at>120) continue;
    shotBrackets.push({ serial:bullet.serial,at:bullet.at,before:before.seq,after:after.seq,
      toBefore:meters(bullet.launch.targetRoot,before.proxy.position),
      toAfter:meters(bullet.launch.targetRoot,after.proxy.position) });
  }
  return {
    reason,spawn,samples:samples.length,unmatched:unmatched+open.size,
    correctionCount:events.length,offCommandImmediately:events.filter(event=>event.requestedDistanceAfter>0.02).length,
    maxImmediateSetterMotion:Math.max(0,...events.map(event=>Math.hypot(...event.setterDelta))),
    maxBetweenCorrectionDrift:frameDrift,driftingBetweenCorrectionSamples:drifts,
    corrections:events,cameraMoves,shotBrackets,
  };
}

export async function finishGunmanPose(dir, epoch, proxy, bullets, signal) {
  const report = { trace:join(dir,traceName) };
  try {
    writeFileSync(join(dir,stopName),epoch+'\n',{ flag:'wx' });
    const deadline = performance.now()+850;
    let data;
    do {
      const stat = lstatSync(report.trace, { throwIfNoEntry:false });
      if (stat) {
        if (!stat.isFile() || stat.size>maxBytes) throw Error('Gunman pose trace too large or not a regular file');
        try { data = readFileSync(report.trace,'utf8'); }
        catch (error) { if (!['EACCES','EBUSY','EPERM','ENOENT'].includes(error.code)) throw error; }
        if (/\nEND (requested|budget|identity)\n$/.test(data ?? '')) break;
      }
      if (signal?.aborted) break;
      await delay(45);
    } while (performance.now()<deadline);
    if (data) Object.assign(report,summarizeGunmanPose(parseGunmanPose(data,epoch,proxy),bullets));
    else report.error='No proxy pose samples';
  } catch (error) {
    report.error=error.message;
  }
  return report;
}
