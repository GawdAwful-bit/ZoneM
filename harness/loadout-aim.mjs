import { randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const protocol = 'ZM_LOADOUT_AIM_1';
const flagName = 'loadout-aim.flag';
const scriptName = 'zonem_loadout_aim_probe.script';
const script = new URL('./loadout-aim.script', import.meta.url);
const model = String.raw`dynamics\weapons\wpn_pm\wpn_pm`;
const tokenPattern = /^[a-f0-9]{32}$/;
const idPattern = /^[A-Za-z0-9_-]{1,40}$/;
const retryable = new Set(['ENOENT','EBUSY','EACCES','EPERM']);
const phases = [
  { name:'draw', clip:'norm_torso_1_idle_0', aimed:false, crouched:false },
  { name:'aim', clip:'norm_torso_1_aim_0', aimed:true, crouched:false },
  { name:'lower', clip:'norm_torso_1_idle_0', aimed:false, crouched:false },
  { name:'crouch-aim', clip:'cr_torso_1_aim_0', aimed:true, crouched:true },
  { name:'stow', aimed:false, crouched:true },
];

const entry = path => lstatSync(path, { throwIfNoEntry:false });
function directory(path) {
  if (!entry(path)?.isDirectory() || realpathSync(path)!==path) throw Error('Expected a private physical directory at ' + path);
  return path;
}

function bounded(path, limit) {
  const stat = entry(path);
  if (!stat) return;
  if (!stat.isFile() || stat.nlink!==1 || stat.size>limit) throw Error('Invalid private aim probe file at ' + path);
  const value = readFileSync(path, 'utf8');
  if (value.length>limit) throw Error('Oversized private aim probe file');
  return value;
}

function gameAliases(root) {
  const text = bounded(join(root,'fsgame.ltx'),32768);
  const aliases = new Map();
  for (const line of text?.split(/\r?\n/) ?? []) {
    const match = /^\s*(\$\w+\$)\s*=([^;]*)/i.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    if (aliases.has(key)) throw Error('Duplicate game alias');
    aliases.set(key,match[2].split('|').map(s=>s.trim().toLowerCase()));
  }
  if (aliases.has('$fs_root$')) throw Error('Game root alias is overridden');
  for (const [name,parent,leaf] of [
    ['$app_data_root$','$fs_root$','appdata'], ['$game_data$','$fs_root$','gamedata'],
    ['$game_scripts$','$game_data$','scripts'],
  ]) {
    const fields = aliases.get(name);
    if (fields?.[2]!==parent || fields[3]?.replace(/[\\/]$/,'')!==leaf)
      throw Error('Expected stock disposable game alias ' + name);
  }
}

export function stageLoadoutAim(game, { disposable } = {}) {
  if (disposable!==true) throw Error('Stage aim telemetry only on a stopped disposable game');
  const root = directory(resolve(game));
  gameAliases(root);
  const scripts = directory(join(directory(join(root,'gamedata')),'scripts'));
  for (const file of ['zonem.script','zonem_render.script'])
    if (!entry(join(scripts,file))?.isFile()) throw Error('Expected the installed ZoneM client scripts');
  const app = join(root,'appdata'), mailbox = join(app,'zonem');
  if (entry(app)) directory(app);
  if (entry(mailbox)) {
    directory(mailbox);
    if (entry(join(mailbox,'replica.txt')) || entry(join(mailbox,'test.flag')))
      throw Error('Stage this aim sidecar before launching the disposable pair');
  }
  const destination = join(scripts,scriptName);
  const source = readFileSync(script,'utf8');
  writeFileSync(destination,source,{ flag:'wx' });
  return () => {
    directory(scripts);
    const current = bounded(destination,32768);
    if (current!==undefined && current!==source) throw Error('Aim sidecar changed during the run');
    if (current===source) unlinkSync(destination);
  };
}

const engineId = value => /^\d{1,5}$/.test(value) && +value<65535;
const decimal = value => /^-?\d{1,6}\.\d{6}$/.test(value) && Math.abs(+value)<=100000;

export function parseLoadoutAim(text, { run, role, peer }) {
  if (typeof text!=='string' || text.length>1024 || !text.endsWith('\nEND\n')) return;
  const rows = text.split('\n');
  const fields = rows[0].split(' ');
  if (fields[0]!==protocol || fields[1]!==run || fields[2]!==role ||
      !tokenPattern.test(run) || !['alpha','bravo'].includes(role)) return;
  const seq = Number(fields[3]), stage = Number(fields[4]);
  if (fields.length!==5 || !/^[1-9]\d{0,5}$/.test(fields[3]) || !/^[0-5]$/.test(fields[4]) || rows.length!==4)
    throw Error('Invalid aim telemetry header');
  const [kind,...data] = rows[1].split(' ');
  const sample = { seq,stage,kind };
  if (kind==='error' && data.length===1 && /^[a-z0-9-]{1,48}$/.test(data[0])) return { ...sample,reason:data[0] };
  if (role==='alpha') {
    if (kind==='clean' && !data.length) return sample;
    if (kind==='native' && stage>0 && data.length===5 && engineId(data[0]) &&
        (data[1]==='-' || engineId(data[1])) && /^[01]$/.test(data[2]) && /^[01]$/.test(data[3]) && /^[0-8]$/.test(data[4])) {
      return { ...sample,pm:+data[0],active:data[1]==='-' ? null : +data[1],
        aim:data[2]==='1', crouch:data[3]==='1', magazine:+data[4] };
    }
  } else {
    if (kind==='closed' && !data.length) return sample;
    if (kind==='absent' && stage>0 && data.length===1 && data[0]===peer && idPattern.test(peer)) return { ...sample,peer };
    if (['missing','hidden','other','pending'].includes(kind) && stage>0 && !data.length) return sample;
    if (kind==='drawn' && stage>0 && data.length===15 && data[0]===peer && idPattern.test(peer) && data[1]===model &&
        /^[a-z0-9_]{1,64}$/.test(data[2]) && data.slice(3).every(decimal)) {
      const values = data.slice(3).map(Number);
      const [height,grip,alignment] = values.slice(9);
      if (height>=0.4 && height<=2.2 && grip>=0 && grip<=0.5 && Math.abs(alignment)<=1.001)
        return { ...sample,peer,model,clip:data[2],hand:values.slice(0,3),gun:values.slice(3,6),
          forward:values.slice(6,9),height,grip,alignment };
    }
  }
  throw Error('Invalid aim telemetry row');
}

function channel(dir, run, role, peer) {
  const flag = join(dir,flagName);
  const format = [protocol,run,role,peer].join(' ')+'\n';
  const report = join(dir,'loadout-aim-'+run+'.report');
  const owned = new Map();
  let armed = false;
  function write(path,value) {
    if (bounded(flag,160)!==format) throw Error('Aim sidecar lost its disposable scope');
    writeFileSync(path,value,{ flag:'wx' });
    owned.set(path,value);
  }
  return {
    arm() { writeFileSync(flag,format,{ flag:'wx' });armed=true; },
    get armed() { return armed; },
    stage(index,name) { write(join(dir,'loadout-aim-'+run+'.stage-'+index),run+' '+name+'\n'); },
    restore() { write(join(dir,'loadout-aim-'+run+'.restore'),run+'\n'); },
    read() {
      try { return parseLoadoutAim(bounded(report,1024),{ run,role,peer }); }
      catch (error) { if (!retryable.has(error.code)) throw error; }
    },
    async close() {
      if (!armed) return;
      directory(dir);
      for (let attempt=0; ; attempt++) {
        try {
          if (bounded(flag,160)===format) unlinkSync(flag);
          for (const [path,text] of owned) if (bounded(path,160)===text) unlinkSync(path);
          const contents=bounded(report,1024);
          if (contents?.startsWith(protocol+' '+run+' '+role+' ')) unlinkSync(report);
          return;
        } catch (error) {
          if (attempt>=5 || !retryable.has(error.code)) throw error;
          await delay(40);
        }
      }
    },
  };
}

function mailbox(game) {
  const dir = directory(resolve(game.dir));
  if (bounded(join(dir,'test.flag'),1024)===undefined || bounded(join(dir,'replica.txt'),8)!=='client' ||
      bounded(join(dir,'link.txt'),16)!=='online') throw Error('Connect both disposable client replicas first');
  const scripts = directory(join(directory(resolve(dir,'../..')),'gamedata','scripts'));
  if (bounded(join(scripts,scriptName),32768)!==readFileSync(script,'utf8'))
    throw Error('Stage the matching aim sidecar before launch');
  return dir;
}

async function wait(label,poll,timeout,signal,diagnostic) {
  const deadline=performance.now()+timeout;
  while (performance.now()<deadline) {
    signal?.throwIfAborted();
    const result=poll();
    if (result) return result;
    await delay(30,undefined,{ signal });
  }
  throw Error('Timed out waiting for '+label+(diagnostic ? ' '+JSON.stringify(diagnostic()) : ''));
}

function drawMatches(row,clip) {
  return row?.kind==='drawn' && row.clip===clip && row.grip>=0.067 && row.grip<=0.115 && row.alignment>=0.94 &&
    Math.abs(Math.hypot(...row.forward)-1)<=0.05;
}

const distance = (a,b) => Math.hypot(...a.map((value,i)=>value-b[i]));
function separated(a,b) {
  const dot=a.forward.reduce((sum,value,i)=>sum+value*b.forward[i],0);
  const cos=dot/(Math.hypot(...a.forward)*Math.hypot(...b.forward));
  return distance(a.hand,b.hand)>=0.025 || distance(a.gun,b.gun)>=0.025 || cos<=Math.cos(5*Math.PI/180);
}

export function compareLoadoutAimPoses(baseline, aimed, lowered, crouched) {
  const groups=[baseline,aimed,lowered,crouched];
  if (groups.some(samples=>samples.length<3 || new Set(samples.map(row=>row.seq)).size!==samples.length))
    throw Error('Need three advancing physical replica samples per aim pose');
  for (const [samples,reference] of [[aimed,baseline],[lowered,aimed]]) {
    if (samples.filter(row=>reference.every(old=>separated(row,old))).length<2)
      throw Error('Replicated aim clip changed without a distinct measured hand or gun pose');
  }
  if (lowered.filter(row=>baseline.some(old=>!separated(row,old))).length<2)
    throw Error('Lowering did not recover the initial measured pose');
  const crouchDrop=Math.min(...aimed.map(row=>row.height))-Math.max(...crouched.map(row=>row.height));
  if (crouchDrop<0.10) throw Error('Aimed crouch did not lower the rendered skeleton');
  return { crouchDrop, aimHandMeters:Math.max(...aimed.map(row=>distance(row.hand,baseline[0].hand))),
    aimGunMeters:Math.max(...aimed.map(row=>distance(row.gun,baseline[0].gun))) };
}

function observed(side,label) {
  const row=side.read();
  if (row?.kind==='error') throw Error(label+' aim probe reported '+row.reason);
  return row;
}

export async function exerciseLoadoutAim({ alpha, bravo, disposable, signal, timeoutMs=12000 }) {
  if (disposable!==true || !idPattern.test(alpha?.id ?? '') || !idPattern.test(bravo?.id ?? '') ||
      alpha.id===bravo.id || !Number.isInteger(timeoutMs) || timeoutMs<1000 || timeoutMs>60000 ||
      ![alpha,bravo].every(client=>Number.isSafeInteger(client.welcomes) && client.welcomes>0))
    throw Error('Use two connected disposable clients with live session counters');
  signal?.throwIfAborted();
  const left=mailbox(alpha), right=mailbox(bravo);
  if (left===right) throw Error('Aim probe requires separate client mailboxes');
  const run=randomBytes(16).toString('hex');
  const native=channel(left,run,'alpha',bravo.id), replica=channel(right,run,'bravo',alpha.id);
  const sessions=[alpha.welcomes,bravo.welcomes];
  const result={ weapon:'wpn_pm', stages:{} }, errors=[];
  let pm,magazine;
  try {
    replica.arm();
    native.arm();
    for (const [i,phase] of phases.entries()) {
      const ordinal=i+1;
      const originalNative=alpha.native, originalScene=bravo.scene, originalState=bravo.state;
      let seenSeq=0, matchingAt, sampledAt;
      const accepted=[];
      const observedGates=new Set();
      let last;
      replica.stage(ordinal,phase.name);
      native.stage(ordinal,phase.name);
      result.stages[phase.name]=await wait('native and observed '+phase.name,()=>{
        if (alpha.welcomes!==sessions[0] || bravo.welcomes!==sessions[1] ||
            (alpha.actor && alpha.actor.level!=='l01_escape') || (bravo.actor && bravo.actor.level!=='l01_escape'))
          throw Error('Aim probe lost its Cordon client sessions');
        const a=observed(native,'Alpha'), b=observed(replica,'Bravo');
        const drawn=phase.name!=='stow';
        const inv=alpha.native?.inventory;
        const peer=bravo.scene?.peers?.find(row=>row.id===alpha.id);
        const pose=bravo.state?.players?.find(row=>row.id===alpha.id);
        const gates={
          native:a?.stage===ordinal && a.kind==='native' && a.active===(drawn ? a.pm : null) &&
            a.aim===phase.aimed && a.crouch===phase.crouched,
          bridge:!!inv && alpha.native!==originalNative && inv.weapon===(drawn ? 'wpn_pm' : '-') &&
            Boolean(inv.aim)===phase.aimed && (!drawn || inv.loaded===(a?.magazine ?? magazine)) && !inv.reload,
          scene:!!peer && bravo.scene!==originalScene && peer.hp>0 && peer.weapon===(drawn ? 'wpn_pm' : undefined) &&
            Boolean(peer.aim)===phase.aimed && !peer.reload,
          stance:!!pose && bravo.state!==originalState && Boolean(pose.flags&1)===phase.crouched,
          mesh:b?.stage===ordinal && (drawn ? drawMatches(b,phase.clip) : b.kind==='absent'),
        };
        const pending=Object.keys(gates).filter(gate=>!gates[gate]);
        for (const gate of Object.keys(gates)) if (gates[gate]) observedGates.add(gate);
        last={ pending, native:a && { stage:a.stage,active:a.active??null,pm:a.pm,aim:a.aim,crouch:a.crouch,
          magazine:a.magazine }, bridge:inv && { seq:alpha.native.seq,weapon:inv.weapon,aim:!!inv.aim,
          loaded:inv.loaded,reload:!!inv.reload }, scene:peer && { weapon:peer.weapon??'-',aim:!!peer.aim,
          reload:!!peer.reload }, stance:pose?.flags, mesh:b && { stage:b.stage,kind:b.kind,clip:b.clip,
          grip:b.grip,alignment:b.alignment } };
        if (a?.stage!==ordinal || b?.stage!==ordinal || a.kind!=='native' || b.seq<=seenSeq) return;
        seenSeq=b.seq;
        if (pm!==undefined && (a.pm!==pm || a.magazine!==magazine)) throw Error('Native PM identity or ammunition changed');
        if (pending.length) {
          accepted.length=0;
          matchingAt=sampledAt=undefined;
          return;
        }
        pm??=a.pm;
        magazine??=a.magazine;
        const now=performance.now();
        matchingAt??=now;
        if (now-matchingAt<230) return;
        sampledAt??=now;
        accepted.push(b);
        if (accepted.length>12) accepted.shift();
        if (accepted.length>=3 && now-sampledAt>=100)
          return { native:a,replica:accepted,scene:{ weapon:peer.weapon ?? '-',aim:!!peer.aim,crouch:!!(pose.flags&1) } };
      },timeoutMs,signal,()=>({ observed:[...observedGates],last }));
    }
    const { draw,aim,lower,'crouch-aim':crouch }=result.stages;
    result.pose=compareLoadoutAimPoses(draw.replica,aim.replica,lower.replica,crouch.replica);
  } catch (error) { errors.push(error); }
  finally {
    const cleanup=await Promise.allSettled([native,replica].map(async (side,i)=>{
      if (!side.armed) return;
      side.restore();
      await wait(i===0 ? 'restored native selection and stance' : 'closed replica observer',()=>{
        const row=side.read();
        if (row?.kind==='error' && row.reason==='original-slot-changed')
          throw Error('Original native weapon slot changed');
        return row?.kind===(i===0 ? 'clean' : 'closed');
      },5000);
    }));
    for (const item of cleanup) if (item.status==='rejected') errors.push(item.reason);
    const close=await Promise.allSettled([native.close(),replica.close()]);
    for (const item of close) if (item.status==='rejected') errors.push(item.reason);
    if (!cleanup.some(item=>item.status==='rejected')) result.cleanup=true;
  }
  if (errors.length===1) throw errors[0];
  if (errors.length) throw new AggregateError(errors,errors.map(error=>error.message).join(' / '));
  return result;
}
