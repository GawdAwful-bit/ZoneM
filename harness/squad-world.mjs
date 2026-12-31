import { copyFileSync, constants, createReadStream, lstatSync, mkdirSync, readFileSync,
  realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { stageSquadHandoff } from '../src/squad-handoff.mjs';

const level = 'l01_escape';
const garbage = 'l02_garbage';
const stamp = /^[a-f0-9]{32}$/;
const identity = /^[A-Za-z0-9_.-]{1,96}$/;
const commonSquad = /^(?:simulation_stalker|stalker_sim_squad_(?:novice|advanced|veteran)(?:_3_4)?)$/;
const lifespan = 100000;
const lockName = '.zonem-host.lock';
const outgoing = 'squad-world-out.txt';

function requireEvidence(value, message) {
  if (!value) throw Error(message);
}

function entry(path) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function readWorkerFile(path, limit = 8192) {
  try {
    const info = entry(path);
    if (!info?.isFile() || info.size > limit) return;
    const text = readFileSync(path, 'utf8');
    if (text.length <= limit) return text;
  } catch (error) {
    if (!['ENOENT', 'EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
  }
}

function number(value, min, max) {
  if (!/^(?:0|[1-9][0-9]*)$/.test(value ?? '')) return;
  const n = Number(value);
  if (Number.isSafeInteger(n) && n >= min && n <= max) return n;
}

export function parseSquadFrame(text, tag) {
  if (typeof text !== 'string' || text.length > 8192 || !text.endsWith('\nEND\n')) return;
  const [header, ...rows] = text.slice(0, -5).split('\n');
  const [version, actual, rawSeq, status, actorLevel, extra] = header.split(' ');
  const sequence = number(rawSeq, 1, Number.MAX_SAFE_INTEGER);
  if (version !== 'squad-world-v1' || !stamp.test(actual) || tag !== actual || !sequence || extra !== undefined) return;
  if (actorLevel !== undefined && ![level, garbage].includes(actorLevel)) return;
  const loaded = actorLevel === undefined ? {} : { actorLevel };
  if (['waiting', 'marshal-required', 'roster-unavailable', 'tag-missing', 'probe-error', 'travel-unavailable'].includes(status))
    return rows.length === 0 ? { sequence, status, ...loaded } : undefined;
  if (!['selected', 'restored'].includes(status) || rows.length < 2 || rows.length > 25) return;

  const [group, ...memberRows] = rows;
  const [s, groupId, name, section, commander, total, online, map, rawGame, rawLevel, tail] = group.split(' ');
  const id = number(groupId, 1, 65534);
  const leaderId = number(commander, 1, 65534);
  const count = number(total, 1, 24);
  const gameVertex = number(rawGame, 0, 65534);
  const levelVertex = number(rawLevel, 0, 4294967294);
  if (s !== 's' || !id || !leaderId || leaderId === id || !identity.test(name ?? '') ||
    !commonSquad.test(section ?? '') || count !== memberRows.length || !/^[01]$/.test(online) ||
    !/^[a-z0-9_]{1,64}$/.test(map ?? '') || gameVertex === undefined || levelVertex === undefined || tail !== undefined)
    return;

  const members = [];
  let previous = 0;
  for (const row of memberRows) {
    const [m, memberId, memberName, memberSection, bound, rawHealth, end] = row.split(' ');
    const member = number(memberId, 1, 65534);
    const health = Number(rawHealth);
    if (m !== 'm' || !member || member <= previous || member === id || !identity.test(memberName ?? '') ||
      !/^sim_default_stalker_[0-4]$/.test(memberSection ?? '') || !/^[01]$/.test(bound) ||
      !/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(rawHealth ?? '') || !(health > 0 && health <= 100) ||
      end !== undefined) return;
    previous = member;
    members.push({ id: member, name: memberName, section: memberSection, online: bound === '1', health });
  }
  if (!members.some(member => member.id === leaderId)) return;
  return { sequence, status, ...loaded, tag, id, name, section, leaderId, online: online === '1',
    level: map, gameVertex, levelVertex, members };
}

export function sameSquad(reference, sample) {
  return reference.tag === sample.tag && reference.id === sample.id && reference.name === sample.name &&
    reference.section === sample.section && reference.leaderId === sample.leaderId &&
    reference.members.length === sample.members.length && reference.members.every((member, index) => {
      const next = sample.members[index];
      return member.id === next.id && member.name === next.name && member.section === next.section;
    });
}

function squadReader(host, tag, signal, mapChanges, boot) {
  let highest = 0;
  let lastLevel, lastActorLevel;
  return async (mode, { actorLevel, accept = () => true } = {}) => {
    let lastStatus = 'no complete probe frame';
    const until = performance.now() + lifespan;
    do {
      signal.throwIfAborted();
      if (host.child.exitCode !== null || host.child.signalCode !== null)
        throw Error('The disposable native worker exited before ' + mode + ' evidence');
      if (entry(join(host.dir, 'worker-error.txt')))
        throw Error('The native worker reported an error in worker-error.txt');
      const frame = parseSquadFrame(readWorkerFile(join(host.dir, outgoing)), tag);
      if (frame && frame.sequence > highest) {
        highest = frame.sequence;
        lastStatus = frame.status;
        if (frame.status === 'marshal-required') throw Error('Stock Marshal support is required for the persistent tag.');
        if (frame.status === 'travel-unavailable') throw Error('The native level-change binding or stock destination graph vertex is unavailable.');
        if (frame.status === mode) {
          if (frame.level !== lastLevel || frame.actorLevel !== lastActorLevel) {
            mapChanges.push({ boot, sequence: frame.sequence, actorLevel: frame.actorLevel,
              level: frame.level, gameVertex: frame.gameVertex });
            lastLevel = frame.level;
            lastActorLevel = frame.actorLevel;
          }
          if ((!actorLevel || frame.actorLevel === actorLevel) && accept(frame)) return frame;
        }
      }
      await delay(100, undefined, { signal });
    } while (performance.now() < until);
    throw Error('Timed out waiting for ' + mode + ' squad evidence' +
      (actorLevel ? ' with the actor in ' + actorLevel : '') + ' (' + lastStatus + ')');
  };
}

async function hashFile(path, expected) {
  const info = entry(path);
  requireEvidence(Number.isSafeInteger(expected?.size) && expected.size > 0 &&
    /^[0-9a-f]{64}$/.test(expected.sha256) && info?.isFile() && info.size === expected.size,
  'Missing or invalid native save file: ' + path);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  requireEvidence(hash.digest('hex') === expected.sha256, 'Native save checksum failed: ' + path);
}

async function verifySave(worker, { expected, previous, live = false, assigned = level } = {}) {
  const app = join(worker, 'appdata');
  const saves = join(app, 'zonem_saves');
  const current = JSON.parse(readFileSync(join(saves, 'zonem-' + assigned + '.json'), 'utf8'));
  const prefix = 'zonem_' + assigned + '_';
  requireEvidence(current.version === 1 && current.level === assigned &&
    current.stem.startsWith(prefix) && stamp.test(current.stem.slice(prefix.length)) && current.stem !== previous?.stem &&
    (!expected || expected === current.stem) && current.previous?.stem === previous?.stem,
  'Unexpected native checkpoint chain');
  if (previous)
    requireEvidence(current.previous.sha256 === previous.sha256 && current.previous.companion?.sha256 === previous.companion.sha256,
      'The checkpoint no longer retains the prior generation fingerprints.');
  const receipt = live ? 'worker-snapshot-saved.txt' : 'worker-saved.txt';
  requireEvidence(readWorkerFile(join(app, 'zonem', receipt)) === current.stem + ' marshal\n',
    'The worker did not acknowledge a marshaled checkpoint.');
  await hashFile(join(saves, current.stem + '.scop'), current);
  await hashFile(join(saves, current.stem + '.scoc'), current.companion);
  return current;
}

function allocate(source, root) {
  source = realpathSync(source);
  const requested = resolve(root);
  const parent = dirname(requested);
  root = join(realpathSync(parent), relative(parent, requested));
  const child = relative(source, root);
  requireEvidence(!entry(root), 'The run root must be new.');
  requireEvidence(child && (isAbsolute(child) || child === '..' || child.startsWith('..' + sep)),
    'Place the run root outside the source Game.');
  mkdirSync(root);
  return { source, root };
}

async function roundTrip(host, next, selected, start, travel, relocate, outboundOnly) {
  requireEvidence(start.actorLevel === level, 'The restored actor was not loaded in Cordon before travel.');
  travel.cordon = start;
  if (relocate) {
    requireEvidence(start.level === level, 'Squad left Cordon before relocation.');
    writeFileSync(join(host.dir, 'squad-world-move.txt'), selected.tag + '\n', { flag: 'wx' });
    travel.relocated = await next('restored', { actorLevel: level, accept: frame => {
      requireEvidence(sameSquad(selected, frame), 'Squad identity changed during relocation.');
      return frame.level === garbage && !frame.online && frame.members.every(member => !member.online);
    } });
    requireEvidence(readWorkerFile(join(host.dir, 'squad-world-move-sent.txt'), 33) === selected.tag + '\n',
      'Missing tagged squad relocation receipt.');
    console.log('Verified the entire tagged squad offline in Garbage while the actor remained in Cordon.');
  }
  const legs = outboundOnly ? [[1, garbage]] : [[1, garbage], [2, level]];
  for (const [leg, destination] of legs) {
    const request = 'squad-world-leg-' + leg;
    writeFileSync(join(host.dir, request + '.txt'), selected.tag + '\n', { flag: 'wx' });
    const arrival = await next('restored', { actorLevel: destination });
    requireEvidence(readWorkerFile(join(host.dir, request + '-sent.txt'), 33) === selected.tag + '\n',
      'Missing native travel request receipt for ' + destination);
    travel[destination] = { arrival };
    requireEvidence(sameSquad(selected, arrival), 'The tagged stock squad or roster changed in transit to ' + destination);
    const advancing = await next('restored', { actorLevel: destination, accept: frame => {
      requireEvidence(sameSquad(selected, frame), 'The tagged stock squad or roster changed in ' + destination);
      if (relocate) return frame.level === garbage &&
        frame.members.every(member => member.online === (destination === garbage));
      if (destination !== garbage) return true;
      return frame.level !== destination && !frame.online && frame.members.every(member => !member.online);
    } });
    travel[destination].advancing = advancing;
    if (relocate && destination === garbage) {
      // Allow native post-load callbacks and squad AI to run before another M_CHANGE_LEVEL.
      travel[destination].settled = await next('restored', { actorLevel: destination, accept: frame => {
        requireEvidence(sameSquad(selected, frame), 'Stock membership changed after activation.');
        return frame.sequence >= advancing.sequence + 8 && frame.level === destination &&
          frame.members.every(member => member.online);
      } });
    }
    console.log('Verified native actor travel to ' + destination + ' in the same saved ALife world.');
  }
}

async function exportAndQuit(host, next, selected, signal) {
  const expected = selected.tag + '\n';
  writeFileSync(join(host.dir, 'squad-world-handoff-save.txt'), expected, { flag: 'wx' });
  const verified = await next('restored', { actorLevel: garbage, accept: frame => {
    requireEvidence(sameSquad(selected, frame), 'Squad identity changed during the handoff save.');
    return frame.level === garbage && frame.members.every(member => member.online) &&
      readWorkerFile(join(host.dir, 'squad-world-handoff-ready.txt'), 33) === expected;
  } });
  writeFileSync(join(host.dir, 'squad-world-abort.txt'), expected, { flag: 'wx' });
  const until = performance.now() + 45000;
  while (host.child.exitCode === null && host.child.signalCode === null && performance.now() < until)
    await delay(100, undefined, { signal });
  requireEvidence(host.child.exitCode === 0 && host.child.signalCode === null,
    'The source worker did not exit cleanly after native export.');
  return verified;
}

export async function runSquadWorld({
  source, root, travel = false, relocate = false, handoff = false, signal = new AbortController().signal,
}) {
  signal.throwIfAborted();
  if (handoff) relocate = true;
  if (relocate) travel = true;
  ({ source, root } = allocate(source, root));
  const worker = join(root, 'worker');
  const tag = randomBytes(16).toString('hex');
  const report = { passed: false, tag, frames: {}, checkpoints: {}, graphLevels: [] };
  if (travel) report.travel = {};
  if (handoff) report.handoff = {};
  let boot = 0;
  function provision(directory) {
    provisionWorker(source, directory);
    const scripts = join(directory, 'gamedata', 'scripts');
    mkdirSync(scripts, { recursive: true });
    copyFileSync(fileURLToPath(new URL('./squad-world.script', import.meta.url)),
      join(scripts, 'zonem_squad_world_probe.script'), constants.COPYFILE_EXCL);
  }
  async function withWorker(control, examine, directory = worker, assigned = level) {
    signal.throwIfAborted();
    const mailboxes = join(directory, 'appdata', 'zonem');
    mkdirSync(mailboxes, { recursive: true });
    rmSync(join(mailboxes, outgoing), { force: true });
    writeFileSync(join(mailboxes, 'squad-world-control.txt'), control + '\n');
    const host = await startWorker(directory, { level: assigned, persist: true });
    let failure, retired;
    try {
      const next = squadReader(host, tag, signal, report.graphLevels, ++boot);
      retired = await examine(host, next);
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      try {
        try {
          if (failure && travel && boot === 2 && !entry(join(host.dir, 'squad-world-abort.txt')))
            writeFileSync(join(host.dir, 'squad-world-abort.txt'), tag + '\n', { flag: 'wx' });
        } finally {
          try {
            await host.stop();
          } catch (error) {
            if (!retired || !/exited before a save could be requested/.test(error.message)) throw error;
          }
          requireEvidence(!entry(join(directory, lockName)), 'The private worker lock survived shutdown.');
        }
      } catch (error) {
        if (!failure) throw error;
        report.shutdownError = error.message;
      }
    }
  }

  try {
    provision(worker);
    if (handoff) {
      writeFileSync(join(root, '.squad-handoff'), tag + '\n', { flag: 'wx', flush: true });
      provision(join(root, 'garbage-worker'));
    }
    await withWorker('select ' + tag, async (host, next) => {
      const selected = await next('selected');
      report.frames.selected = selected;
      const settled = await next('selected');
      requireEvidence(sameSquad(selected, settled), 'Stock squad roster changed before the checkpoint.');
      const snapshot = await host.snapshot();
      report.checkpoints.live = await verifySave(worker, { expected: snapshot.stem, live: true });
      await next('selected');
      const afterLive = await next('selected');
      requireEvidence(sameSquad(selected, afterLive), 'Stock squad roster changed during the live checkpoint.');
      report.frames.afterLive = afterLive;
      console.log('Verified stock squad ' + selected.id + ' through a native live checkpoint.');
    });
    report.checkpoints.shutdown = await verifySave(worker, { previous: report.checkpoints.live });

    const selected = report.frames.selected;
    const sourceMode = handoff ? ' handoff' : relocate ? ' relocate' : travel ? ' travel' : '';
    await withWorker('restore ' + tag + ' ' + selected.id + sourceMode, async (host, next) => {
      const restored = await next('restored');
      const advancing = await next('restored');
      requireEvidence(sameSquad(selected, restored) && sameSquad(selected, advancing),
        'The restored native squad, commander or roster differs from the original.');
      report.frames.restored = restored;
      report.frames.afterRestore = advancing;
      if (travel) await roundTrip(host, next, selected, advancing, report.travel, relocate, handoff);
      if (handoff) {
        report.handoff.exported = await exportAndQuit(host, next, selected, signal);
        return true;
      }
    });
    if (handoff) {
      signal.throwIfAborted();
      const destination = join(root, 'garbage-worker');
      const imported = await stageSquadHandoff(root, tag);
      report.handoff.imported = imported;
      await withWorker('restore ' + tag + ' ' + selected.id + ' garbage', async (_host, next) => {
        const restored = await next('restored', { actorLevel: garbage });
        const advancing = await next('restored', { actorLevel: garbage });
        requireEvidence(sameSquad(selected, restored) && sameSquad(selected, advancing) &&
          [restored, advancing].every(frame => frame.level === garbage && frame.members.every(member => member.online)),
        'The cold destination did not bind the exact exported squad and roster.');
        report.handoff.restored = restored;
        report.handoff.advancing = advancing;
      }, destination, garbage);
      report.handoff.destinationSave = await verifySave(destination, { previous: imported, assigned: garbage });
    } else report.checkpoints.afterRestore = await verifySave(worker, { previous: report.checkpoints.shutdown });
    report.passed = true;
    console.log('Verified the same stock squad, commander, members and persistent tag after restart.');
    return report;
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    const path = join(root, 'report.json');
    writeFileSync(path, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log('Squad world report written to ' + path);
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    live: { type: 'boolean' }, travel: { type: 'boolean' }, relocate: { type: 'boolean' }, handoff: { type: 'boolean' },
    source: { type: 'string' }, root: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: node harness/squad-world.mjs --live --source DIR --root NEW_DIR [--travel | --relocate | --handoff]');
    return;
  }
  requireEvidence(values.live && values.source && values.root, 'Specify --live, --source and --root to run the disposable worker.');
  const abort = new AbortController();
  const cancel = () => abort.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    await runSquadWorld({ ...values, signal: abort.signal });
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
