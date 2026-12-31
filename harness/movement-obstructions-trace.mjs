import { move } from '../src/world.mjs';
import { cordon } from './movement-obstructions-plan.mjs';

const tagPattern = /^[0-9a-f]{32}$/;
const coordinatePattern = /^-?\d+(?:\.\d+)?$/;
const modes = ['off', 'audit', 'enforce'];
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export function encodeObstructionTrials(tag, trials) {
  if (!tagPattern.test(tag) || !trials.length || trials.length > 40) throw Error('Invalid obstruction trial list');
  return [tag, ...trials.map(({ id, kind, from, to }, index) => {
    const points = [from.x, from.y, from.z, to.x, to.y, to.z];
    if (id !== index + 1 || !['brush', 'wall'].includes(kind) || [from, to].some(({ level }) => level !== cordon) ||
        points.some((n) => !Number.isFinite(n) || Math.abs(n) > 100000)) throw Error('Invalid obstruction trial');
    return [id, kind, ...points.map((n) => n.toFixed(8))].join(' ');
  })].join('\n') + '\n';
}

export function parseObstructionTrace(text, tag, trials) {
  if (typeof text !== 'string' || text.length > 192 * 1024 || !text.endsWith('\nEND\n')) return;
  const [header, ...rows] = text.slice(0, -5).split('\n');
  if (!tagPattern.test(tag) || header !== `movement-obstructions-v1 ${tag}`) return;
  const output = [];
  let samples = [];
  for (const row of rows) {
    const [type, id, time, sx, sy, sz, stance, extra] = row.split(' ');
    const trial = trials[output.length];
    if (!trial || id !== String(trial.id) || extra !== undefined) return;
    if (type === 'stop') {
      if (!['reached', 'elapsed'].includes(time) || sx !== undefined || samples.length < 3) return;
      output.push({ ...trial, samples, reason: time });
      samples = [];
      continue;
    }
    if (type !== 'move' || !/^\d{1,4}$/.test(time) || !/^[01]$/.test(stance) || samples.length >= 200 ||
        ![sx, sy, sz].every((value) => coordinatePattern.test(value ?? '') && Math.abs(Number(value)) <= 100000)) return;
    const at = Number(time);
    if (at > 5000 || (samples.length ? at <= samples.at(-1).at : at !== 0)) return;
    samples.push({ at, level: cordon, x: Number(sx), y: Number(sy), z: Number(sz), flags: Number(stance) });
  }
  if (!samples.length && output.length === trials.length) return output;
}

export function assessObstructionMotion(trial) {
  const { from, to, samples, reason, kind } = trial;
  const length = Math.hypot(to.x - from.x, to.z - from.z);
  const dx = (to.x - from.x) / length, dz = (to.z - from.z) / length;
  const progress = ({ x, z }) => (x - from.x) * dx + (z - from.z) * dz;
  const maxProgress = Math.max(...samples.map(progress));
  const crossTrack = Math.max(...samples.map(({ x, z }) => Math.abs((z - from.z) * dx - (x - from.x) * dz)));
  const last = samples.at(-1), first = samples[0];
  const controlled = Math.hypot(first.x - from.x, first.z - from.z) <= 0.35 && Math.abs(first.y - from.y) <= 0.45 &&
    crossTrack <= 0.45 && samples.every((pose) => Math.abs(pose.y - first.y) <= 0.5 && pose.flags === 0);
  const reached = reason === 'reached' && Math.hypot(last.x - to.x, last.z - to.z) <= 0.35;
  const stalled = reason === 'elapsed' && last.at >= 1600 && maxProgress - progress(first) >= 0.2 &&
    maxProgress <= length - 0.25 && distance(last, samples.at(-3)) <= 0.12;
  return { passed: controlled && (kind === 'brush' ? reached : stalled), controlled, reached, stalled, crossTrack, maxProgress };
}

function authority(geometry, mode, notices) {
  const { allowsPlayerMove: sweep, ...thin } = geometry;
  if (mode === 'off') return thin;
  return { ...thin, allowsPlayerMove(from, to, options) {
    const result = sweep(from, to, options);
    if (!result.clear) notices.push(result);
    return mode === 'audit' || result.clear;
  } };
}

export function replayObstructionTrial(trial, geometry) {
  const native = assessObstructionMotion(trial);
  const first = trial.samples[0];
  const modesResult = Object.fromEntries(modes.map((mode) => {
    const notices = [], rejections = [];
    const movement = authority(geometry, mode, notices);
    const player = { pose: first, ack: 0, credit: 2, movedAt: 0 };
    for (const [index, sample] of trial.samples.entries()) {
      if (!index) continue;
      const code = move(player, { ...sample, seq: index }, sample.at, movement);
      if (code) rejections.push({ seq: index, at: sample.at, code, reported: sample, kept: player.pose, ack: player.ack });
    }
    let forged;
    if (trial.kind === 'wall') {
      // Use the settled native starting pose for a separate in-budget crossing.
      // Never feed the forged pose to the real actor or count it as native motion.
      const control = { pose: first, ack: 0, credit: 2, movedAt: 0 };
      const target = { ...trial.to, seq: 1 };
      const code = move(control, target, 500, movement);
      forged = { code: code ?? null, ack: control.ack, kept: control.pose, passed: code === 'OBSTRUCTED' &&
        control.pose === first && control.ack === 0 };
    }
    return [mode, { received: trial.samples.length - 1, ack: player.ack, rejections, notices, forged }];
  }));
  const passed = native.passed && Object.values(modesResult).every(({ rejections, forged }) =>
    rejections.length === 0 && (!forged || forged.passed));
  return { ...trial, native, modes: modesResult, passed };
}
