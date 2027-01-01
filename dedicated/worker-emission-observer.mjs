import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { decodeEmissionObservation } from '../src/emission-coordinator.mjs';
import { surfaceLevels } from '../src/maps.mjs';

const overlay = new URL('./zonem_emission_observer.script',import.meta.url);
const marker = '.zonem-host';
const entry = (path) => lstatSync(path,{ throwIfNoEntry: false });
const physical = (path) => entry(path)?.isDirectory();

function readBounded(path,limit,maxAgeMs = Infinity) {
  try {
    const stat = entry(path);
    if (!stat?.isFile() || stat.size > limit) return;
    if (maxAgeMs !== Infinity) {
      const age = Date.now()-Math.floor(stat.mtimeMs);
      if (age < 0 || age >= maxAgeMs) return;
    }
    return readFileSync(path,'utf8');
  } catch (error) {
    if (!['ENOENT','EBUSY','EPERM','EACCES'].includes(error.code)) throw error;
  }
}

function removeOwned(path,bytes) {
  if (entry(path)?.isFile() && readFileSync(path).equals(bytes)) unlinkSync(path);
}

export function stageWorkerEmissionObserver(game, { disposable } = {}) {
  const root = resolve(game);
  if (disposable !== true || !physical(root) || !entry(join(root,marker))?.isFile())
    throw Error('Emit observations only from a provisioned disposable worker');
  const gamedata = join(root,'gamedata');
  const scripts = join(gamedata,'scripts');
  for (const dir of [gamedata,scripts]) {
    if (!entry(dir)) mkdirSync(dir);
    else if (!physical(dir)) throw Error('Unexpected worker scripts directory');
  }
  const target = join(scripts,'zonem_emission_observer.script');
  const bytes = readFileSync(overlay);
  writeFileSync(target,bytes,{ flag: 'wx' });
  return () => removeOwned(target,bytes);
}

export function openWorkerEmissionObserver(worker,{ disposable,level,maxFileAgeMs = 4_000 } = {}) {
  const path = worker?.dir;
  if (disposable !== true || !surfaceLevels.includes(level) || typeof path !== 'string' || !physical(path) ||
      !Number.isSafeInteger(maxFileAgeMs) || maxFileAgeMs < 1 || maxFileAgeMs > 60_000)
    throw Error('Use a disposable worker mailbox for the nominated level');
  const dir = realpathSync(path);
  if (basename(dir) !== 'zonem' || basename(dirname(dir)) !== 'appdata' ||
      !entry(join(dir,'..','..',marker))?.isFile() || !worker.child ||
      worker.child.exitCode != null || worker.child.signalCode != null)
    throw Error('Use a running provisioned disposable worker');
  const epochPath = join(dir,'worker-epoch.txt');
  const levelPath = join(dir,'worker-level.txt');
  const epoch = /^(\d{29})\n$/.exec(readBounded(epochPath,32))?.[1];
  if (!epoch || readBounded(levelPath,80) !== level + '\n') throw Error('Worker emission identity is unavailable');
  const lease = randomBytes(16).toString('hex');
  const scope = Object.freeze({ level,epoch,lease });
  const flag = join(dir,'emission-observe.flag');
  const sample = join(dir,'emission-observation.txt');
  const text = Buffer.from(['EMISSIONS1',epoch,lease,level].join(' ') + '\n');
  writeFileSync(flag,text,{ flag: 'wx' });
  let closed = false, detached = false;
  return {
    ...scope,
    poll() {
      if (closed || detached || worker.child.exitCode != null || worker.child.signalCode != null ||
          readBounded(epochPath,32) !== epoch + '\n' || readBounded(levelPath,80) !== level + '\n' ||
          readBounded(flag,128) !== text.toString()) {
        detached = true;
        return { ...scope,status: 'detached' };
      }
      return decodeEmissionObservation(readBounded(sample,512,maxFileAgeMs),scope);
    },
    close() {
      if (closed) return;
      closed = true;
      removeOwned(flag,text);
    },
  };
}
