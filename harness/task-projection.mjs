import { randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const source = new URL('./task-projection.script', import.meta.url);
const nonce = /^[a-f0-9]{32}$/;
const epochPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const active = Object.freeze({ active: true, task: 'task_fanat_training_1', level: 'l01_escape', stage: 0,
  title: 'task_fanat_training_1_1', target: 'esc_2_14_boars_kmb_restr' });
const activeRow = ['active', active.task, active.level, active.stage, active.title, active.target].join(' ');
const states = new Set(['visible', 'empty', 'expired', 'anchor-unavailable', 'local-task', 'occupied',
  'map-hooks', 'title-unavailable', 'marker-unavailable', 'disconnected', 'cleanup-pending']);
const sequence = (seq) => Number.isInteger(seq) && seq >= 1 && seq <= 2147483647;
const isNonce = (value) => typeof value === 'string' && nonce.test(value);
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });

function directory(path) {
  if (!entry(path)?.isDirectory() || realpathSync(path) !== path) throw Error('Expected a physical disposable directory');
  return path;
}

function bounded(path, max) {
  try {
    const stat = entry(path);
    if (!stat) return;
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > max) throw Error('Invalid private task projection file');
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (!['ENOENT', 'EBUSY', 'EACCES', 'EPERM'].includes(error.code)) throw error;
  }
}

function atomicallyWrite(path, contents) {
  const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  writeFileSync(temporary, contents, { flag: 'wx' });
  renameSync(temporary, path);
}

export function stageTaskProjection(game, { disposable } = {}) {
  if (disposable !== true) throw Error('Use a disposable game to stage the task projection sidecar');
  const root = directory(resolve(game));
  const appdata = join(root, 'appdata');
  if (entry(appdata)) directory(appdata);
  const mailbox = join(appdata, 'zonem');
  if (entry(mailbox)) {
    directory(mailbox);
    if (entry(join(mailbox, 'replica.txt'))) throw Error('Stage the task projection before launching the disposable client');
  }
  const scripts = directory(join(directory(join(root, 'gamedata')), 'scripts'));
  const target = join(scripts, 'zonem_task_projection.script');
  writeFileSync(target, readFileSync(source), { flag: 'wx' });
  return target;
}

function parseFrame(text, protocol, run) {
  if (!isNonce(run) || typeof text !== 'string' || text.length > 256 || !text.endsWith('\nEND\n')) return;
  const [header, row, end, rest, ...extra] = text.split('\n');
  const [kind, id, rawSeq, ...fields] = header.split(' ');
  if (kind !== protocol || id !== run) return;
  if (extra.length || rest !== '' || end !== 'END' || fields.length || !/^(0|[1-9]\d{0,9})$/.test(rawSeq))
    throw Error('Malformed task projection frame');
  return { seq: Number(rawSeq), row };
}

export function parseObservedTask(text, run) {
  const snapshot = parseFrame(text, 'ZM_TASK_OBSERVED_1', run);
  if (!snapshot) return;
  const { seq, row } = snapshot;
  if (!sequence(seq)) throw Error('Invalid observed task revision');
  if (row === 'inactive') return { seq, active: false };
  if (row === activeRow) return { seq, ...active };
  throw Error('Unsupported observed task');
}

export function parseProjectionStatus(text, run) {
  if (!isNonce(run) || typeof text !== 'string') return;
  const row = /^ZM_TASK_STATUS_1 ([a-f0-9]{32}) (0|[1-9]\d{0,9}) ([a-z-]+)\nEND\n$/.exec(text);
  if (row?.[1] !== run) return;
  const seq = Number(row[2]);
  if ((seq !== 0 && !sequence(seq)) || !states.has(row[3])) throw Error('Invalid task projection status');
  return { seq, state: row[3] };
}

export function formatTaskView(snapshot, run) {
  if (!isNonce(run) || !sequence(snapshot?.seq)) throw Error('Invalid task projection revision');
  if (snapshot.active !== false && !Object.entries(active).every(([key, value]) => snapshot[key] === value))
    throw Error('Expected the observed initial Fanatic objective');
  return `ZM_TASK_VIEW_1 ${run} ${snapshot.seq}\n${snapshot.active === false ? 'inactive' : activeRow}\nEND\n`;
}

function testMailbox(path, disposable) {
  if (disposable !== true) throw Error('Use an explicitly disposable task projection mailbox');
  const dir = directory(resolve(path));
  if (bounded(join(dir, 'test.flag'), 1024) === undefined) throw Error('Expected the disposable game test marker');
  return dir;
}

function arm(dir, filename, text) {
  const path = join(dir, filename);
  const stopped = 'stopped\n';
  const current = bounded(path, 128);
  if (current === undefined) writeFileSync(path, text, { flag: 'wx' });
  else if (current === stopped) atomicallyWrite(path, text);
  else throw Error('Task projection mailbox is already armed');
  return {
    owned: () => bounded(path, 128) === text,
    close() {
      directory(dir);
      if (bounded(path, 128) === text) atomicallyWrite(path, stopped);
    },
  };
}

export function openTaskProjectionObserver(mailbox, { disposable } = {}) {
  const dir = testMailbox(mailbox, disposable);
  const run = randomBytes(16).toString('hex');
  const path = join(dir, `task-projection-${run}.observed`);
  const scope = arm(dir, 'task-projection-observe.flag', `ZM_TASK_OBSERVE_1 ${run}\n`);
  return {
    read() {
      if (!scope.owned()) return;
      const info = entry(path);
      const ageMs = info ? Date.now() - info.mtimeMs : Infinity;
      if (ageMs > 1000 || ageMs < -250) return;
      return parseObservedTask(bounded(path, 256), run);
    },
    close: scope.close,
  };
}

function bridgeEpoch(dir) {
  if (bounded(join(dir, 'replica.txt'), 8) !== 'client' || bounded(join(dir, 'link.txt'), 16) !== 'online') return;
  const scene = bounded(join(dir, 'scene.txt'), 65536);
  const epoch = /^([^\s]+) \d+ \d+ \d+ \d+\n/.exec(scene ?? '')?.[1];
  if (scene?.endsWith('\nEND\n') && epochPattern.test(epoch ?? '')) return epoch;
}

export function openTaskProjectionClient(mailbox, { disposable, readObserved } = {}) {
  const dir = testMailbox(mailbox, disposable);
  if (typeof readObserved !== 'function') throw Error('Supply a trusted observation reader');
  const epoch = bridgeEpoch(dir);
  if (!epoch) throw Error('Connect the disposable Cordon replica before arming task projection');
  const run = randomBytes(16).toString('hex');
  const view = join(dir, `task-projection-${run}.view`);
  const report = join(dir, `task-projection-${run}.status`);
  const scope = arm(dir, 'task-projection.flag', `ZM_TASK_PROJECTION_1 ${run} ${epoch}\n`);
  let last = 0, closed = false;
  return {
    // Synchronous callback from the private observer. Re-reading its last
    // record cannot renew the native client's lease.
    publish() {
      directory(dir);
      if (closed || !scope.owned() || bridgeEpoch(dir) !== epoch) return false;
      const snapshot = readObserved();
      if (!snapshot) return false;
      const bytes = formatTaskView(snapshot, run);
      if (snapshot.seq <= last) return false;
      atomicallyWrite(view, bytes);
      last = snapshot.seq;
      return true;
    },
    status() { return parseProjectionStatus(bounded(report, 256), run); },
    close() {
      scope.close();
      closed = true;
    },
  };
}
