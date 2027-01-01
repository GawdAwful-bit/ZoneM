import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { decodeEmissionObservation } from '../src/emission-coordinator.mjs';
import { surfaceLevels } from '../src/maps.mjs';

const script = new URL('./zonem_emission_follower.script',import.meta.url);
const epochPattern = /^\d{29}$/;
const entry = (path) => lstatSync(path,{ throwIfNoEntry: false });
const zero = '0 0 0 0 0 0 0';
const integer = (value) => /^(?:0|[1-9]\d{0,9})$/.test(value) && Number(value) <= 0xffff_ffff;
const token = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffff_ffff;

function read(path,limit) {
  try {
    const stat = entry(path);
    if (stat?.isFile() && stat.size <= limit) return readFileSync(path,'utf8');
  } catch (error) {
    if (!['ENOENT','EPERM','EACCES','EBUSY'].includes(error.code)) throw error;
  }
}

function remove(path,contents) {
  const stat = entry(path);
  if (stat?.isFile() && stat.size === contents.length && readFileSync(path).equals(contents)) unlinkSync(path);
}

function frameBody(view) {
  const line = (key,state) => [key,state.active ? 1 : 0,
    state.startedAt?.join(' ') ?? zero,state.schedule.delta,state.schedule.last.join(' ')].join(' ');
  return [
    'CLOCK '+view.gameTime.join(' '),line('EMISSION',view.emission),line('PSI',view.psiStorm),
  ].join('\n')+'\n';
}

export function decodeEmissionFollowerAck(raw,scope) {
  if (typeof raw !== 'string' || raw.length > 640 || !raw.endsWith('\nEND\n')) return;
  const eol = raw.indexOf('\n');
  const [version,epoch,lease,level,sourceEpoch,sequence,status,surge,psi,denied,...extra] = raw.slice(0,eol).split(' ');
  if (version !== 'EMISSIONFOLLOWACK1' || epoch !== scope.epoch || lease !== scope.lease ||
      level !== scope.level || sourceEpoch !== scope.sourceEpoch || extra.length ||
      ![sequence,surge,psi,denied].every(integer) || Number(sequence) < 1 ||
      !['applied','unavailable','blocked'].includes(status)) return;
  const result = { sequence: Number(sequence),status,starts: { emission: Number(surge),psiStorm: Number(psi) },
    gatedStarts: Number(denied) };
  const body = raw.slice(eol+1);
  if (status !== 'applied') return body === 'END\n' ? result : undefined;
  const observation = decodeEmissionObservation(
    ['EMISSIONS1',epoch,lease,level,sequence,'ready'].join(' ')+'\n'+body,{ epoch,lease,level });
  if (observation) return { ...result,gameTime: observation.gameTime,emission: observation.emission,psiStorm: observation.psiStorm };
}

export function prepareWorkerEmissionFollower(game,{
  enabled,disposable,level,source,
} = {}) {
  if (enabled !== true || disposable !== true || !surfaceLevels.includes(level) ||
      !surfaceLevels.includes(source?.level) || source.level === level || !epochPattern.test(source.epoch))
    throw Error('Emission following requires a distinct trusted source and an opt-in disposable worker');
  const { epoch: sourceEpoch,level: sourceLevel } = source;
  const root = resolve(game);
  if (!entry(root)?.isDirectory() || !entry(join(root,'.zonem-host'))?.isFile() ||
      entry(join(root,'.zonem-host.lock')) || entry(join(root,'appdata')))
    throw Error('Emission following requires a fresh provisioned worker without appdata');
  const gamedata = join(root,'gamedata');
  const scripts = join(gamedata,'scripts');
  for (const dir of [gamedata,scripts]) {
    if (!entry(dir)) mkdirSync(dir);
    else if (!entry(dir).isDirectory()) throw Error('Unexpected follower script directory');
  }
  const target = join(scripts,'zonem_emission_follower.script');
  const bytes = readFileSync(script);
  writeFileSync(target,bytes,{ flag: 'wx' });
  const dir = join(root,'appdata','zonem');
  const flagPath = join(dir,'emission-follow.flag');
  const input = join(dir,'emission-follow.txt');
  const output = join(dir,'emission-follow-ack.txt');
  const lease = randomBytes(16).toString('hex');
  let armed,flag,packet,sequence = 0,closed = false,connected = false;
  function authorizeBoot(boot) {
    if (closed || armed || boot?.level !== level || !epochPattern.test(boot.epoch) ||
        !entry(dir)?.isDirectory() || !entry(join(root,'appdata'))?.isDirectory() ||
        read(join(dir,'worker-epoch.txt'),32) !== boot.epoch+'\n' || entry(input) || entry(output)) return false;
    const next = Buffer.from(['EMISSIONFOLLOW1',boot.epoch,lease,level,sourceEpoch,sourceLevel].join(' ')+'\n');
    writeFileSync(flagPath,next,{ flag: 'wx' });
    flag = next;
    armed = { epoch: boot.epoch,lease,level,sourceEpoch,sourceLevel };
    return true;
  }

  return {
    authorizeBoot,
    connect(worker) {
      if (closed || connected || !armed || !worker?.child || worker.child.exitCode != null ||
          worker.child.signalCode != null || realpathSync(worker.dir) !== realpathSync(dir) ||
          read(join(dir,'worker-level.txt'),80) !== level+'\n') throw Error('No matching live emission follower boot');
      connected = true;
      function live() {
        return !closed && worker.child.exitCode == null && worker.child.signalCode == null &&
          read(join(dir,'worker-epoch.txt'),32) === armed.epoch+'\n' &&
          read(flagPath,160) === flag.toString();
      }
      return {
        publish(view) {
          if (!live() || !['ready','unavailable'].includes(view?.status) || !token(sequence+1))
            throw Error('Emission follower is unavailable');
          const serial = sequence+1;
          let body = '';
          if (view.status === 'ready') {
            if (view.source?.level !== armed.sourceLevel || view.source.epoch !== armed.sourceEpoch)
              throw Error('Emission authority changed during the controlled follower boot');
            body = frameBody(view);
            const header = ['EMISSIONS1',armed.sourceEpoch,lease,armed.sourceLevel,serial,'ready'].join(' ');
            if (!decodeEmissionObservation(header+'\n'+body+'END\n',
              { epoch: armed.sourceEpoch,lease,level: armed.sourceLevel }))
              throw Error('Invalid native emission schedule');
          }
          const issued = Math.floor(Date.now()/1000);
          const header = ['EMISSIONFOLLOW1',armed.epoch,lease,level,armed.sourceEpoch,serial,issued,view.status].join(' ');
          const next = Buffer.from(header+'\n'+body+'END\n');
          const temp = input+'.'+lease+'.tmp';
          writeFileSync(temp,next,{ flag: 'wx' });
          try {
            renameSync(temp,input);
            packet = next;
            sequence = serial;
          } finally { remove(temp,next); }
          return serial;
        },
        report(serial) {
          if (!live() || !token(serial) || serial < 1 || serial > sequence) return;
          const ack = decodeEmissionFollowerAck(read(output,640),armed);
          if (ack?.sequence === serial) return ack;
        },
      };
    },
    close() {
      if (closed) return;
      closed = true;
      try { if (packet) remove(input,packet); }
      finally {
        try { if (flag) remove(flagPath,flag); }
        finally { remove(target,bytes); }
      }
    },
  };
}
