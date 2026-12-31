import { randomBytes } from 'node:crypto';
import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { loadPortalInventory } from '../src/portal-inventory.mjs';
import { inspectEndpoint } from './geometry-catalogue.mjs';
import { verifyGeometry } from './portal-coverage.mjs';
import { observePortalSettle, parsePortalLiveFrame } from './portal-live.mjs';

const cordon = 'l01_escape', garbage = 'l02_garbage';
const stockPair = [
  [cordon, garbage, 'esc_space_restrictor_to_garbage_1', 'esc_space_restrictor_to_garbage_drop'],
  [garbage, cordon, 'gar_space_restrictor_to_escape_1', 'gar_space_restrictor_to_escape_1_drop'],
];
const stamp = /^[0-9a-f]{32}$/;
const token = /^[a-z0-9_]+$/;
const pointKeys = ['level', 'levelVertexId', 'gameVertexId', 'x', 'y', 'z'];
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export function planPortalContact(inventory, proof) {
  if (proof.version !== 1 || !proof.ok || !proof.complete) throw Error('Expected a complete stock portal audit');
  return stockPair.map(([from, to, id, path], index) => {
    const route = inventory.catalogue.routes.find((entry) => entry.id === id);
    const record = inventory.native.find((entry) => entry.routes.includes(id));
    const checked = proof.scripted.find((entry) => entry.id === id);
    const targetMatches = (other) => other.source.level === from && pointKeys.every((key) => other.arrival[key] === route.arrival[key]);
    if (route?.from !== from || route.to !== to || !route.silent || !record?.serializedEnabled ||
        record.status !== 'cross-map' || checked?.lookup !== 'passed' || checked.geometryStatus !== 'passed' ||
        !pointKeys.every((key) => checked.handoff[key] === route.handoff[key] && checked.arrival[key] === route.arrival[key]) ||
        inventory.native.filter(targetMatches).length !== 1) throw Error(`Missing unique verified silent changer for ${id}`);
    return { step: index + 1, id, from, to, path, changer: route.changer, nativeTrigger: route.nativeTrigger,
      handoff: route.handoff, arrival: route.arrival, angles: record.angles };
  });
}

export function encodePortalContact(tag, { step, from, changer, path, handoff }) {
  const coords = [handoff?.x, handoff?.y, handoff?.z];
  if (!stamp.test(tag) || ![1, 2].includes(step) || handoff?.level !== from ||
      ![from, changer, path].every((name) => typeof name === 'string' && name.length <= 64 && token.test(name)) ||
      coords.some((value) => !Number.isFinite(value) || Math.abs(value) > 100000)) throw Error('Invalid contact request');
  return [tag, step, from, changer, path, ...coords.map((n) => n.toFixed(8))].join(' ') + '\n';
}

function uint(value, max) {
  return /^(?:0|[1-9]\d*)$/.test(value) && Number(value) <= max;
}

export function parseContactReceipt(text, tag, leg, kind) {
  if (!stamp.test(tag) || !['placed', 'packet'].includes(kind) || typeof text !== 'string' || text.length > 512 ||
      !/^[^\r\n]+\n$/.test(text) || !text.endsWith('\n')) return;
  const fields = text.slice(0, -1).split(' ');
  const [actual, step, map, actor, first, second] = fields;
  const packet = kind === 'packet';
  const coordinates = fields.slice(packet ? 6 : 5);
  if (actual !== tag || step !== String(leg.step) || map !== leg.from || !uint(actor, 65534) || !uint(first, 65534) ||
      (packet && !uint(second, 4294967294)) || coordinates.length !== 9 ||
      !coordinates.every((value) => /^-?\d+(?:\.\d+)?$/.test(value) && Math.abs(Number(value)) <= 100000)) return;
  const point = (index) => ({ x: Number(coordinates[index]), y: Number(coordinates[index + 1]), z: Number(coordinates[index + 2]) });
  return packet ? { actorId: Number(actor), gameVertexId: Number(first), levelVertexId: Number(second),
    source: point(0), destination: point(3), angles: point(6) } :
    { actorId: Number(actor), changerId: Number(first), actorBefore: point(0), changer: point(3), waypoint: point(6) };
}

export function verifyContactEvidence(leg, placed, packet, arrival) {
  if (!placed || !packet || !arrival || placed.actorId !== packet.actorId || arrival.actorId !== packet.actorId ||
      arrival.level !== leg.to || distance(placed.actorBefore, leg.handoff) < 8 || distance(placed.changer, leg.nativeTrigger) > 1 ||
      distance(placed.waypoint, leg.handoff) > 0.05 || distance(packet.source, leg.handoff) > 1.5 ||
      packet.gameVertexId !== leg.arrival.gameVertexId || packet.levelVertexId !== leg.arrival.levelVertexId ||
      distance(packet.destination, leg.arrival) > 0.01 || distance(packet.angles, leg.angles) > 0.01) {
    throw Error(`Incomplete or mismatched native contact evidence for ${leg.id}`);
  }
}

const mailbox = (directory, name) => join(directory, `portal-contact-${name}.txt`);
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });

function read(path) {
  try {
    const info = entry(path);
    if (!info?.isFile() || info.size > 512) return;
    const text = readFileSync(path, 'utf8');
    if (text.length <= 512) return text;
  } catch (error) {
    if (!['ENOENT', 'EACCES', 'EPERM', 'EBUSY'].includes(error.code)) throw error;
  }
}

function dispatch(path, text) {
  writeFileSync(`${path}.new`, text, { flag: 'wx' });
  renameSync(`${path}.new`, path);
}

async function waitForContactActor({ host, tag, level, geometry, signal, timeout, leg, previous, record }) {
  const start = performance.now();
  let sequence = previous?.sequence ?? 0, last;
  while (performance.now() - start < timeout) {
    signal.throwIfAborted();
    if (host.child.exitCode !== null || host.child.signalCode !== null) throw Error(`Native worker exited while waiting for ${level}`);
    const problem = read(mailbox(host.dir, 'error'));
    if (entry(join(host.dir, 'worker-error.txt')) || problem?.startsWith(tag + ' ')) throw Error(problem?.trim().split(' ').at(-1) ?? 'Worker error');
    if (leg) {
      record.placement ??= parseContactReceipt(read(mailbox(host.dir, `placed-${leg.step}`)), tag, leg, 'placed');
      record.packet ??= parseContactReceipt(read(mailbox(host.dir, `packet-${leg.step}`)), tag, leg, 'packet');
    }
    const frame = parsePortalLiveFrame(read(mailbox(host.dir, 'out')), tag);
    if (frame && frame.sequence > sequence) {
      sequence = frame.sequence;
      if (frame.level === level) {
        last = { ...frame, settled: observePortalSettle(last, frame, leg?.arrival) };
        record.actor = last;
        if (last.settled >= 3) {
          const sample = inspectEndpoint(geometry, frame, leg?.from ?? garbage);
          if (sample.inBounds && sample.rejectsOtherLevel && sample.acceptedSteps.length) {
            if (leg) verifyContactEvidence(leg, record.placement, record.packet, frame);
            record.geometry = sample;
            record.elapsedMs = Math.round(performance.now() - start);
            return last;
          }
        }
      } else if (frame.level !== (leg?.from ?? 'fake_start') || last) {
        throw Error(`Unexpected native level ${frame.level} while waiting for ${level}`);
      }
    }
    await delay(100, undefined, { signal });
  }
  if (leg && !record.placement) throw Error(`No placement receipt for ${leg.changer}. The named enabled changer may be unavailable.`);
  if (leg && !record.packet) throw Error(`No native transition packet after placement at ${leg.path}`);
  throw Error(`Timed out waiting for settled actor in ${level}`);
}

async function runLive({ source, requested, root, proof, plan, timeout, levels }) {
  source = realpathSync(source);
  const target = resolve(requested);
  const output = join(realpathSync(dirname(target)), relative(dirname(target), target));
  const child = relative(source, output);
  if (!child || (!isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`))) throw Error('Place the new work folder outside the source game');
  mkdirSync(output);
  const report = { version: 1, ok: false, legs: [], start: {} };
  const controller = new AbortController();
  const cancel = () => controller.abort(Error('Portal contact interrupted'));
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  const tag = randomBytes(16).toString('hex');
  let host, worker;
  try {
    const geometry = {};
    for (const level of [cordon, garbage]) {
      if (proof.geometry[level]?.status !== 'passed') throw Error(`No geometry batch for ${level}`);
      geometry[level] = await verifyGeometry(join(root, 'levels', level), level, levels[level], proof.geometry[level]);
    }
    controller.signal.throwIfAborted();
    worker = provisionWorker(source, join(output, 'worker'));
    const scripts = join(worker, 'gamedata', 'scripts'), dir = join(worker, 'appdata', 'zonem');
    mkdirSync(scripts, { recursive: true });
    mkdirSync(dir, { recursive: true });
    copyFileSync(fileURLToPath(new URL('./portal-contact.script', import.meta.url)), join(scripts, 'zonem_portal_contact.script'), constants.COPYFILE_EXCL);
    dispatch(mailbox(dir, 'arm'), tag + '\n');
    host = await startWorker(worker, { persist: false });
    report.pid = host.child.pid;
    const reader = { host, tag, signal: controller.signal, timeout };
    let previous = await waitForContactActor({ ...reader, level: cordon, geometry: geometry[cordon], record: report.start });
    for (const leg of plan) {
      const record = { ...leg };
      report.legs.push(record);
      controller.signal.throwIfAborted();
      console.error(`Placing actor at ${leg.path} in ${leg.from}`);
      dispatch(mailbox(dir, 'enter'), encodePortalContact(tag, leg));
      previous = await waitForContactActor({ ...reader, level: leg.to, geometry: geometry[leg.to], leg, previous, record });
    }
    report.ok = true;
  } catch (error) {
    report.error = error.message;
  } finally {
    if (host) {
      try { dispatch(mailbox(host.dir, 'quit'), tag + '\n'); }
      catch (error) { report.quitError = error.message; }
      try {
        await host.stop();
        report.stop = { code: host.child.exitCode, signal: host.child.signalCode, lockReleased: !entry(join(worker, '.zonem-host.lock')) };
        if (report.stop.code !== 0 || report.stop.signal || !report.stop.lockReleased) throw Error('Unclean worker shutdown');
      } catch (error) {
        report.ok = false;
        report.stopError = error.message;
      }
    }
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  }
  console.log(join(output, 'report.json'));
  if (!report.ok) process.exitCode = 1;
}

if (import.meta.main) {
  const local = fileURLToPath(new URL('../.local/', import.meta.url));
  const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
  try {
    const { values } = parseArgs({ options: {
      live: { type: 'boolean' }, source: { type: 'string' }, work: { type: 'string' },
      audit: { type: 'string', default: join(local, 'portal-batch', 'combined-coverage.json') },
      'portal-dir': { type: 'string', default: join(local, 'mapdata8') },
      'geometry-root': { type: 'string', default: join(local, 'geometry13', 'stock-surface') },
      'timeout-ms': { type: 'string', default: '90000' },
    } });
    const portal = values['portal-dir'];
    const inventory = loadPortalInventory({ spawnPath: join(portal, 'spawns', 'all.spawn'), sectionsPath: join(portal, 'configs', 'sr_teleport_sections.ltx') });
    const plan = planPortalContact(inventory, json(values.audit));
    if (!values.live) console.log(JSON.stringify(plan, null, 2));
    else {
      const timeout = Number(values['timeout-ms']);
      if (!values.source || !values.work || !Number.isInteger(timeout) || timeout < 5000 || timeout > 180000) {
        throw Error('Live mode requires --source GAME, --work NEW_DIR and a timeout between 5000 and 180000 ms');
      }
      const root = values['geometry-root'];
      await runLive({ source: values.source, requested: values.work, root, plan, timeout, levels: inventory.levels,
        proof: json(join(root, 'report.json')) });
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
