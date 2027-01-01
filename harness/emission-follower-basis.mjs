import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { prepareWorkerEmissionFollower } from '../dedicated/emission-follower.mjs';
import { openWorkerEmissionObserver, stageWorkerEmissionObserver } from '../dedicated/worker-emission-observer.mjs';
import { surfaceLevels } from '../src/maps.mjs';
import { runEmissionFollowerLive } from './emission-follower-live.mjs';

const epochPattern = /^\d{29}$/;
const leasePattern = /^[a-f0-9]{32}$/;
const sampleMaxAgeMs = 1250;
const sourceMaxAgeMs = 1500;
const stockActiveFactor = 10;
const entry = path => lstatSync(path,{throwIfNoEntry:false});
const uint = /^(?:0|[1-9]\d{0,9})$/;
const rate = /^(?:0|[1-9]\d{0,2})\.\d{6}$/;
const sameDay = (a,b) => a.slice(0,3).every((part,i)=>part===b[i]);
const seconds = t => t[3]*3600+t[4]*60+t[5]+t[6]/1000;

function nativeDate(fields) {
  const date = fields.map(Number);
  const [y,m,d,h,mi,s,ms] = date;
  const leap = y%4===0 && (y%100!==0 || y%400===0);
  const days = [31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
  if (fields.length===7 && fields.every(value=>uint.test(value)) && y>0 && y<=65535 && m>=1 && m<=12 &&
      d>=1 && d<=days[m-1] && h<=23 && mi<=59 && s<=59 && ms<=999) return date;
}

export function decodeEmissionFollowerBasis(raw,scope) {
  if (typeof raw!=='string' || raw.length>384 || !raw.endsWith('\nEND\n')) return;
  const [head,...lines] = raw.slice(0,-5).split('\n');
  const [version,epoch,lease,level,serial,status,...extra] = head.split(' ');
  if (version!=='EMISSIONBASIS1' || !epochPattern.test(epoch) || !leasePattern.test(lease) || !surfaceLevels.includes(level) ||
      epoch!==scope?.epoch || lease!==scope.lease || level!==scope.level || !uint.test(serial) || !Number(serial) || extra.length) return;
  const result = {epoch,lease,level,sequence:Number(serial),status};
  if (status==='unavailable') return lines.length===0 ? result : undefined;
  if (status!=='ready' || lines.length!==1) return;
  const fields = lines[0].split(' ');
  const [factor,normal,emission,psiStorm] = fields.slice(8);
  const gameTime = nativeDate(fields.slice(1,8));
  if (fields[0]!=='CLOCK' || fields.length!==12 || !gameTime || ![factor,normal].every(value=>rate.test(value) && Number(value)>0 && Number(value)<=100) ||
      !['0','1'].includes(emission) || !['0','1'].includes(psiStorm)) return;
  return {...result,gameTime,factor:Number(factor),normalFactor:Number(normal),emission:emission==='1',psiStorm:psiStorm==='1'};
}

export function inspectEmissionFollowerBasis(view,source,follower) {
  if (view?.status!=='ready' || source?.status!=='ready' || follower?.status!=='ready') return 'unavailable';
  if (source.level!==view.source?.level || source.epoch!==view.source.epoch || follower.level===source.level || follower.epoch===source.epoch)
    return 'wrong-worker';
  if (![source.gameTime,follower.gameTime].every(t=>sameDay(t,view.gameTime)) ||
      Math.abs(seconds(source.gameTime)-seconds(view.gameTime))>8 ||
      Math.abs(seconds(follower.gameTime)-seconds(source.gameTime))>20) return 'calendar-skew';
  if (source.emission!==view.emission.active || source.psiStorm!==view.psiStorm.active ||
      (source.emission && source.psiStorm) || follower.emission || follower.psiStorm) return 'phase-mismatch';
  if (source.normalFactor!==follower.normalFactor || follower.factor!==follower.normalFactor ||
      source.factor!==((source.emission || source.psiStorm) ? stockActiveFactor : source.normalFactor)) return 'rate-mismatch';
  const active = view.emission.active ? view.emission : view.psiStorm.active ? view.psiStorm : undefined;
  if (active && (!Array.isArray(active.startedAt) || !sameDay(active.startedAt,view.gameTime) || [view.gameTime,source.gameTime,follower.gameTime].some(t=>{
    const age = seconds(t)-seconds(active.startedAt);
    return age<0 || age>20;
  }))) return 'outside-start-window';
  return 'aligned';
}

function read(path,maxAge) {
  try {
    const stat = entry(path);
    if (!stat?.isFile() || stat.nlink!==1 || stat.size>384) return;
    const age = Date.now()-stat.mtimeMs;
    if (maxAge && (age < -250 || age > maxAge)) return;
    return readFileSync(path,'utf8');
  } catch (error) {
    if (!['ENOENT','EBUSY','EPERM','EACCES'].includes(error.code)) throw error;
  }
}

function remove(path,owned) {
  if (entry(path)?.isFile() && readFileSync(path).equals(owned)) unlinkSync(path);
}

function stageBasis(root) {
  assert(entry(root)?.isDirectory() && realpathSync(root)===root && entry(join(root,'.zonem-host'))?.isFile() &&
    !entry(join(root,'appdata')) && !entry(join(root,'.zonem-host.lock')),'Basis probe requires a fresh private worker');
  const game = join(root,'gamedata'), scripts = join(game,'scripts');
  for (const path of [game,scripts]) {
    if (!entry(path)) mkdirSync(path);
    else assert(entry(path).isDirectory(),'Expected physical worker scripts');
  }
  const target = join(scripts,'zonem_emission_follower_basis.script');
  const owned = readFileSync(new URL('./emission-follower-basis.script',import.meta.url));
  writeFileSync(target,owned,{flag:'wx'});
  return () => remove(target,owned);
}

function openBasis(worker,level,role) {
  const dir = worker.dir, epoch = read(join(dir,'worker-epoch.txt'))?.trim();
  assert(entry(dir)?.isDirectory() && realpathSync(dir)===dir && epochPattern.test(epoch) &&
    read(join(dir,'worker-level.txt'))===level+'\n','Basis probe requires a verified native worker boot');
  const lease = randomBytes(16).toString('hex');
  const flag = join(dir,'emission-basis.flag');
  const armed = Buffer.from(`EMISSIONBASIS1 ${epoch} ${lease} ${level} ${role}\n`);
  writeFileSync(flag,armed,{flag:'wx'});
  const scope = {epoch,lease,level};
  let sequence=0;
  return {
    read() {
      if (worker.child.exitCode!=null || worker.child.signalCode!=null || read(flag)!==armed.toString() ||
          read(join(dir,'worker-epoch.txt'))!==epoch+'\n') return;
      const sample = decodeEmissionFollowerBasis(read(join(dir,'emission-basis.txt'),sampleMaxAgeMs),scope);
      if (!sample || sample.sequence<sequence) return;
      sequence = sample.sequence;
      return sample;
    },
    close:()=>remove(flag,armed),
  };
}

const payload = sample => JSON.stringify([sample.gameTime,sample.emission,sample.psiStorm]);

// The trusted caller supplies the last raw sample accepted by its observer.
// An active view must still match that exact sample at the point of forwarding.
export function guardEmissionFollowerLink(channel, {
  disposable, allowActive = false, authority, readSource, readFollower, now = () => performance.now(), observe = () => {},
} = {}) {
  assert(disposable===true && typeof allowActive==='boolean' &&
    [authority,readSource,readFollower,channel?.publish,channel?.report].every(fn=>typeof fn==='function'),
  'Emission basis link requires real disposable authority and clock probes');
  let lastActive;
  return {
    publish(view) {
      if (view?.status!=='ready') return channel.publish(view);
      const source = readSource(), follower = readFollower();
      const decision = inspectEmissionFollowerBasis(view,source,follower);
      const raw = authority();
      const age = raw && now()-raw.receivedAt;
      const sample = raw?.sample;
      const active = view.emission.active || view.psiStorm.active;
      observe({decision,source,follower,active});
      if (sample?.status!=='ready' || sample.level!==view.source.level || sample.epoch!==view.source.epoch ||
          !leasePattern.test(sample.lease) || !Number.isSafeInteger(sample.sequence) || sample.sequence<1 ||
          !(age>=0 && age<=(active ? sourceMaxAgeMs : 4000)) || payload(view)!==payload(sample))
        throw Error('Stock emission sample is stale or unverified');
      if (active) {
        if (!allowActive) throw Error('This live check only forwards idle stock schedules');
        if (decision!=='aligned') throw Error(`Active stock emission basis rejected: ${decision}`);
        if (lastActive?.lease===sample.lease && sample.sequence<=lastActive.sequence)
          throw Error('Active stock emission sample was already forwarded');
        const sequence = channel.publish(view);
        lastActive = sample;
        return sequence;
      }
      return channel.publish(view);
    },
    report:sequence=>channel.report(sequence),
  };
}

export async function runEmissionFollowerBasisLive(options, {signal,progress,requireAligned=false} = {}) {
  const evidence = [];
  let sourceProbe, latest;
  const report = await runEmissionFollowerLive(options,{
    signal,progress,
    stageObserver(root) {
      const cleanup = stageBasis(root);
      try {
        const unstage = stageWorkerEmissionObserver(root,{disposable:true});
        return () => { try { unstage(); } finally { cleanup(); } };
      } catch (error) { cleanup(); throw error; }
    },
    openObserver(worker,settings) {
      const observer = openWorkerEmissionObserver(worker,{...settings,maxFileAgeMs:sourceMaxAgeMs});
      let probe;
      try { probe = openBasis(worker,settings.level,'source'); }
      catch (error) { observer.close(); throw error; }
      sourceProbe = probe;
      latest = undefined;
      let sourceSequence = 0;
      return {...observer,
        poll() {
          const sample = observer.poll();
          if (sample?.status==='detached') latest = undefined;
          if (sample?.sequence>sourceSequence) {
            sourceSequence = sample.sequence;
            latest = sample.status==='ready' ? {sample,receivedAt:performance.now()} : undefined;
          }
          return sample;
        },
        close() {
          latest = undefined;
          sourceProbe = undefined;
          try { observer.close(); } finally { probe.close(); }
        },
      };
    },
    prepareFollower(root,settings) {
      const unstage = stageBasis(root);
      let native, probe;
      try { native = prepareWorkerEmissionFollower(root,settings); }
      catch (error) { unstage(); throw error; }
      return {
        authorizeBoot:native.authorizeBoot,
        connect(worker) {
          probe = openBasis(worker,settings.level,'follower');
          const channel = guardEmissionFollowerLink(native.connect(worker),{
            disposable:true,authority:()=>latest,readSource:()=>sourceProbe?.read(),readFollower:()=>probe.read(),
            observe:row=>evidence.push(row),
          });
          let sent;
          return {
            publish(view) {
              const sequence = channel.publish(view);
              sent = {sequence,view};
              return sequence;
            },
            report(sequence) {
              const ack = channel.report(sequence);
              if (ack?.status!=='applied') return ack;
              const source = sourceProbe?.read(), follower = probe.read();
              if (sent?.sequence!==sequence || source?.status!=='ready' || follower?.status!=='ready') return;
              evidence.push({decision:inspectEmissionFollowerBasis(sent.view,source,follower),source,follower,sequence});
              return ack;
            },
          };
        },
        close() {
          try { probe?.close(); }
          finally { try { native.close(); } finally { unstage(); } }
        },
      };
    },
  });
  const pairedBasis = evidence.filter(({source,follower})=>source?.status==='ready' && follower?.status==='ready');
  const aligned = pairedBasis.some(row=>row.decision==='aligned');
  const result = {ok:pairedBasis.length>0 && (!requireAligned || aligned),aligned,evidence};
  writeFileSync(join(report.root,'emission-follower-basis.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  assert(pairedBasis.length,'No fresh native clock samples from both games');
  if (requireAligned) assert(aligned,'Neither native clock pair met the calendar and rate gate');
  return {...report,basis:result};
}

if (import.meta.main) {
  const {values,positionals} = parseArgs({options:{live:{type:'boolean'},'require-aligned':{type:'boolean'}},allowPositionals:true});
  if (!values.live || positionals.length!==2) throw Error('Usage: node harness/emission-follower-basis.mjs --live STOPPED_GAME NEW_RUN_DIRECTORY [--require-aligned]');
  const control = new AbortController();
  const cancel = () => control.abort(Error('Emission follower basis run interrupted'));
  process.on('SIGINT',cancel);
  process.on('SIGTERM',cancel);
  try {
    const report = await runEmissionFollowerBasisLive({live:true,source:resolve(positionals[0]),destination:resolve(positionals[1])},
      {signal:control.signal,progress:console.log,requireAligned:values['require-aligned']===true});
    console.log(`Native basis ${report.basis.aligned ? 'aligned' : 'blocked'}; evidence in ${report.root}`);
  } finally {
    process.off('SIGINT',cancel);
    process.off('SIGTERM',cancel);
  }
}
