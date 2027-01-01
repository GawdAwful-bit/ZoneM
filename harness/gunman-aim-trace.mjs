import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { aimTraceLimit, marker } from '../native/worker-aim-trace.mjs';
import { enginePin } from '../native/worker-mode.mjs';
import { projectTargetPlane } from './gunman-range.mjs';

const uint32 = 0xffffffff;
const objectId = 65534;
const maxLog = 32 * 1024 * 1024;
const maxReport = 16 * 1024 * 1024;
const maxTrialRows = 512;
const validUInt = (value, max) => Number.isInteger(value) && value >= 0 && value <= max;
const integer = (value, max) => /^\d{1,10}$/.test(value) && validUInt(Number(value), max);
const validVector = value => Array.isArray(value) && value.length === 3 && value.every(n => Number.isFinite(n) && Math.abs(n) <= 100000);
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const key = (parent, weapon, bullet) => `${parent}:${weapon}:${bullet}`;

export function parseWorkerAimTrace(log) {
  if (typeof log !== 'string' || log.length > maxLog) throw Error('Expected a bounded closed engine log');
  let pid = null, truncated = false;
  const shots = [];
  const sequences = new Set();
  const prefix = `${marker} `;
  for (const line of log.split(/\r?\n/)) {
    const start = line.indexOf(prefix);
    if (start < 0) continue;
    const [pin, kind, process, ...fields] = line.slice(start + prefix.length).trimEnd().split(' ');
    if (pin !== enginePin || !integer(process, uint32) || Number(process) === 0 || pid !== null && pid !== Number(process))
      throw Error('Mixed process or unexpected aim-trace pin');
    pid = Number(process);
    if (kind === 'limit' && fields.length === 0 && !truncated) {
      truncated = true;
      continue;
    }
    if (kind !== 'shot' || fields.length !== 15) throw Error('Malformed aim-trace record');
    const [sequence, at, parent, weapon, bullet, ...floats] = fields;
    if (!integer(sequence, aimTraceLimit) || Number(sequence) === 0 || sequences.has(Number(sequence)) ||
        !integer(at, uint32) || !integer(parent, objectId) || !integer(weapon, objectId) || !integer(bullet, uint32) ||
        floats.some(value => value.length > 24 || !decimal.test(value))) throw Error('Invalid aim-trace shot fields');
    const [dispersion, ...vectors] = floats.map(Number);
    const origin = vectors.slice(0, 3), pre = vectors.slice(3, 6), launch = vectors.slice(6, 9);
    if (!Number.isFinite(dispersion) || dispersion < 0 || ![origin, pre, launch].every(validVector)) throw Error('Invalid aim-trace vectors');
    const seq = Number(sequence);
    sequences.add(seq);
    shots.push({ seq, at: Number(at), parent: Number(parent), weapon: Number(weapon), bullet: Number(bullet), dispersion, origin, pre, launch });
  }
  const incomplete = shots.some(({ seq }) => seq > shots.length) || (truncated && shots.length !== aimTraceLimit);
  return { pid, truncated, incomplete, shots };
}

function normalized(vector) {
  const length = Math.hypot(...vector);
  return length > 1e-8 ? vector.map(n => n / length) : undefined;
}

function angleBetween(a, b) {
  const cross = [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  return Math.atan2(Math.hypot(...cross), a.reduce((dot, component, index) => dot + component*b[index], 0));
}

function projection(trace, launch, referenceMeters) {
  const pre = normalized(trace.pre), post = normalized(trace.launch);
  const target = { start: trace.origin, targetRoot: launch.targetRoot, targetBody: launch.targetBody ?? undefined };
  const before = pre && projectTargetPlane({ ...target, direction: pre });
  const after = post && projectTargetPlane({ ...target, direction: post });
  const preLength = Math.hypot(...trace.pre), launchLength = Math.hypot(...trace.launch);
  const deflectionRadians = pre && post ? angleBetween(pre, post) : null;
  const measured = { preLength, launchLength, dispersionRadians: trace.dispersion, deflectionRadians, before: before ?? null, after: after ?? null };
  if (!before || !after) return { ...measured, pattern: 'unprojectable' };
  if (!target.targetBody) return { ...measured, pattern: 'spine-unavailable' };
  const beforeMeters = Math.hypot(before.horizontalFromBodyM, before.heightFromBodyM);
  const afterMeters = Math.hypot(after.horizontalFromBodyM, after.heightFromBodyM);
  const preNear = beforeMeters <= referenceMeters, postNear = afterMeters <= referenceMeters;
  const pattern = preNear ? (postNear ? 'both-near-spine' : 'dispersion-moves-away') :
    (postNear ? 'dispersion-moves-near' : 'offset-before-and-after');
  return { ...measured, beforeMeters, afterMeters, pattern };
}

const vectorAgreement = (a, b) => a.every((value, index) => Math.abs(value - b[index]) <= 1e-6 + Math.abs(value) * 5e-9);

function indexBy(items, getKey) {
  const result = new Map();
  for (const item of items) {
    const itemKey = getKey(item);
    if (itemKey === undefined) continue;
    result.set(itemKey, result.has(itemKey) ? null : item);
  }
  return result;
}

export function selectGunmanAimTrial(report, { range, repeat } = {}) {
  if (report?.version !== 1 || !Array.isArray(report.trials) || !Number.isFinite(report.cameraMin) || report.cameraMin < 0)
    throw Error('Expected a version 1 gunman-range report with a camera gate');
  const trials = report.trials.filter(trial => (range === undefined || trial.range === range) && (repeat === undefined || trial.repeat === repeat));
  if (trials.length !== 1) throw Error('Select exactly one trial with --range and, when needed, --repeat');
  return { trial: trials[0], cameraMin: report.cameraMin };
}

export function compareGunmanAimTrace(log, { trial, cameraMin, referenceMeters = 0.3 }) {
  if (!trial || !Number.isFinite(trial.range) || trial.range <= 0 || !validUInt(trial.engineId, objectId) ||
      !validUInt(trial.proxy?.id, objectId) || trial.engineId === trial.proxy.id || !Number.isFinite(cameraMin) || cameraMin < 0 ||
      !(Number.isFinite(referenceMeters) && referenceMeters > 0) || !Array.isArray(trial.bullets) || !Array.isArray(trial.impacts) ||
      trial.bullets.length > maxTrialRows || trial.impacts.length > maxTrialRows) throw Error('Invalid or oversized gunman trial');
  const trace = parseWorkerAimTrace(log);
  const source = trial.engineId;
  const launchKey = ({ launch }) => validUInt(launch?.weaponId, objectId) && validUInt(launch?.bulletId, uint32)
    ? key(source, launch.weaponId, launch.bulletId) : undefined;
  const launches = indexBy(trial.bullets, launchKey);
  const traces = indexBy(trace.shots, shot => key(shot.parent, shot.weapon, shot.bullet));
  const impacts = new Map();
  for (const impact of trial.impacts) {
    if (!validUInt(impact?.bulletId, uint32) || !validUInt(impact.weaponId, objectId) || !validUInt(impact.at, uint32) ||
        !validUInt(impact.serial, Number.MAX_SAFE_INTEGER) || impact.source !== source || impact.target !== trial.proxy.id) continue;
    const impactKey = key(source, impact.weaponId, impact.bulletId);
    const events = impacts.get(impactKey) ?? [];
    events.push(impact);
    impacts.set(impactKey, events);
  }

  const shots = [];
  const unresolved = [];
  const counts = {};
  const band = Math.max(2, trial.range * 0.12);
  for (const bullet of trial.bullets) {
    if (bullet.selected !== true || Math.abs(bullet.range - trial.range) > band || !(bullet.cameraDistance >= cameraMin) ||
        !Number.isFinite(bullet.range) || !Number.isFinite(bullet.cameraDistance)) continue;
    const launch = bullet.launch;
    const shotKey = launchKey(bullet);
    const native = traces.get(shotKey);
    let reason;
    if (!shotKey || !validUInt(bullet.at, uint32) || ![launch.start, launch.direction, launch.targetRoot].every(validVector) ||
        (launch.targetBody != null && !validVector(launch.targetBody))) reason = 'missing-native-launch';
    else if (launches.get(shotKey) === null || native === null) reason = 'ambiguous-projectile-id';
    else if (!native) reason = 'no-trace';
    else if (native.at !== bullet.at || !vectorAgreement(native.origin, launch.start) || !vectorAgreement(native.launch, launch.direction))
      reason = 'trace-launch-mismatch';
    if (reason) {
      unresolved.push({ serial: bullet.serial, reason });
      continue;
    }
    const evidence = projection(native, launch, referenceMeters);
    counts[evidence.pattern] = (counts[evidence.pattern] ?? 0) + 1;
    const proxyImpactSerials = [...new Set((impacts.get(shotKey) ?? []).filter(event => event.at >= native.at).map(event => event.serial))];
    shots.push({ serial: bullet.serial, bulletId: native.bullet, weaponId: native.weapon, proxyImpactSerials, ...evidence });
  }
  return { range: trial.range, repeat: trial.repeat, referenceMeters, pid: trace.pid,
    capReached: trace.truncated || trace.shots.length === aimTraceLimit,
    incompleteTrace: trace.incomplete, projectileGaps: trial.projectileGaps ?? 0, counts, shots, unresolved };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      range: { type: 'string' }, repeat: { type: 'string' }, 'reference-meters': { type: 'string' },
    } });
    const [log, report, ...extra] = positionals;
    if (!log || !report || extra.length) throw Error('Usage: node harness/gunman-aim-trace.mjs LOG GUNMAN_RANGE_JSON [--range N] [--repeat N] [--reference-meters M]');
    if (statSync(log).size > maxLog || statSync(report).size > maxReport) throw Error('Aim trace input is too large');
    const selected = selectGunmanAimTrial(JSON.parse(readFileSync(report, 'utf8')), {
      range: values.range === undefined ? undefined : Number(values.range),
      repeat: values.repeat === undefined ? undefined : Number(values.repeat),
    });
    const result = compareGunmanAimTrace(readFileSync(log, 'utf8'), {
      ...selected, referenceMeters: values['reference-meters'] === undefined ? undefined : Number(values['reference-meters']),
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.shots.length) process.exitCode = 2;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
