import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runGame } from './game.mjs';
import { validateVisualRoot } from './visual-only.mjs';

const model = String.raw`monsters\zombie\zombie_2`;
const cycle = 'stand_walk_fwd_0';
const header = 'ZMZOMBIEBONES1';
const directory = 'zonem-zombie-fx-bones';
const maxTrace = 4 * 1024 * 1024;
const positive = /^[1-9]\d{0,3}$/;
const unsigned = /^(0|[1-9]\d{0,3})$/;
const coordinate = /^-?\d{1,2}\.\d{6}$/;
const length = a => Math.hypot(...a);
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];

function pose(fields) {
  if (!fields.every(field => coordinate.test(field))) throw Error('Invalid bone coordinate');
  const values = fields.map(Number);
  const position = values.slice(0, 3), i = values.slice(3, 6), j = values.slice(6, 9);
  if (length(position) > 5 || Math.abs(length(i) - 1) > 0.04 || Math.abs(length(j) - 1) > 0.04 ||
      Math.abs(dot(i, j)) > 0.04) throw Error('Invalid model-space bone transform');
  return { position, i, j };
}

export function parseZombieBones(text, token) {
  if (typeof text !== 'string' || text.length > maxTrace ||
      !/^[a-f0-9]{32}$/.test(token) || !text.endsWith('\nEND\n')) return;
  const lines = text.slice(0, -5).split('\n');
  if (lines[0] !== [header, token, model, cycle, 'right'].join(' ')) throw Error('Wrong session, model, cycle or hit side');
  let cursor = 1;
  const trials = [];
  for (const ordinal of [1, 2]) {
    const trial = /^TRIAL ([12]) ([1-9]\d{3,4})$/.exec(lines[cursor++]);
    const clipMs = Number(trial?.[2]);
    if (trial?.[1] !== String(ordinal) || clipMs < 4300 || clipMs > 15000 ||
        (trials.length && trials[0].clipMs !== clipMs)) throw Error('Unexpected trial or base clip duration');
    const bones = [];
    while (lines[cursor]?.startsWith('B ')) {
      const match = /^B (\d{1,3}) ([a-zA-Z0-9_-]{1,64})$/.exec(lines[cursor++]);
      if (!match || Number(match[1]) >= 128 || Number(match[1]) <= (bones.at(-1)?.id ?? -1) ||
          bones.length >= 48 || bones.some(({ name }) => name === match[2])) throw Error('Invalid skeleton manifest');
      bones.push({ id:Number(match[1]), name:match[2] });
    }
    if (bones.length < 20 || (trials.length && JSON.stringify(bones) !== JSON.stringify(trials[0].bones)))
      throw Error('Expected two trials with the same stock skeleton');
    const samples = [];
    let hitAt;
    while (cursor < lines.length && lines[cursor] !== 'STOP ' + ordinal) {
      const [kind, at, role, extra] = lines[cursor++].split(' ');
      const time = Number(at);
      const previous = samples.at(-1)?.time ?? -1;
      if (kind === 'H') {
        if (hitAt !== undefined || !positive.test(at) || time !== previous || time < 650 || time > 850 ||
            role !== String(ordinal) || extra !== undefined) throw Error('Invalid or wrong-arm FX receipt');
        hitAt = time;
        continue;
      }
      if (kind !== 'S' || !unsigned.test(at) || role !== undefined || time <= previous || time > 4500 ||
          samples.length >= 182) throw Error('Invalid sample clock');
      const pairs = bones.map(({ id }) => {
        const row = lines[cursor++]?.split(' ');
        if (row?.length !== 20 || row[0] !== 'P' || row[1] !== String(id))
          throw Error('Incomplete or mismatched skeletal frame');
        return [pose(row.slice(2, 11)), pose(row.slice(11, 20))];
      });
      samples.push({ time, pairs });
    }
    if (lines[cursor++] !== 'STOP ' + ordinal || hitAt === undefined ||
        (samples[0]?.time ?? Infinity) > 140 || (samples.at(-1)?.time ?? 0) - hitAt < 3000 ||
        samples.at(-1).time >= clipMs)
      throw Error('Missing capture before or after the hit');
    trials.push({ ordinal, clipMs, hitAt, bones, samples });
  }
  if (cursor !== lines.length) throw Error('Trailing data after both trials');
  return trials;
}

const axisAngle = (a, b) => Math.atan2(length([
  a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0],
]), dot(a, b)) * 180 / Math.PI;
const difference = (a, b) => ({
  meters:Math.hypot(...a.position.map((value, axis) => value - b.position[axis])),
  degrees:Math.max(axisAngle(a.i, b.i), axisAngle(a.j, b.j)),
});

function assess({ ordinal, clipMs, hitAt, bones, samples }) {
  const control = ordinal === 1 ? 1 : 0;
  const baseline = samples.filter(({ time }) => time <= hitAt);
  const after = samples.filter(({ time }) => time > hitAt && time <= hitAt + 1100);
  const tail = samples.filter(({ time }) => time >= hitAt + 2400);
  if (baseline.length < 7 || after.length < 8 || tail.length < 5 ||
      samples.some((sample, i) => i && sample.time - samples[i - 1].time > 140))
    throw Error('Trial ' + ordinal + ': insufficient continuous skeletal samples');

  let baseMotion = false;
  const verified = [];
  for (const [index, { name }] of bones.entries()) {
    const initial = baseline[0].pairs[index][control];
    const later = tail[0].pairs[index][control];
    const moving = (frames, from) => frames.some(frame => {
      const d = difference(frame.pairs[index][control], from);
      return d.meters >= 0.006 || d.degrees >= 1.2;
    });
    // Live control must continue sampling a playing cycle before and after the effect.
    if (moving(baseline, initial) && moving(tail, later)) baseMotion = true;

    const residual = frames => frames.reduce((peak, frame) => {
      const d = difference(...frame.pairs[index]);
      return { meters:Math.max(peak.meters, d.meters), degrees:Math.max(peak.degrees, d.degrees) };
    }, { meters:0, degrees:0 });
    const before = residual(baseline), settled = residual(tail);
    if (before.meters > 0.003 || before.degrees > 0.75 || settled.meters > 0.004 || settled.degrees > 1)
      throw Error('Trial ' + ordinal + ': unmatched base-cycle phase on ' + name);

    const positionLimit = Math.max(0.006, before.meters * 4 + 0.001);
    const rotationLimit = Math.max(2, before.degrees * 4 + 0.4);
    let run = [], evidence;
    for (const frame of after) {
      const d = difference(...frame.pairs[index]);
      if (d.meters < positionLimit && d.degrees < rotationLimit) { run = []; continue; }
      if (run.length && frame.time - run.at(-1).time > 100) run = [];
      run.push({ time:frame.time, ...d });
      if (run.length >= 3 && run.at(-1).time - run[0].time >= 45) {
        const meters = Math.max(...run.map(sample => sample.meters));
        const degrees = Math.max(...run.map(sample => sample.degrees));
        evidence = { name, samples:run.length, onsetMs:run[0].time-hitAt, throughMs:frame.time-hitAt, meters, degrees };
      }
    }
    if (evidence) verified.push(evidence);
  }
  if (!baseMotion) throw Error('Trial ' + ordinal + ': control cycle did not advance before and after the hit');
  if (!verified.length) throw Error('Trial ' + ordinal + ': allocated FX produced no sustained bone displacement or rotation');
  return { ordinal, treatedSlot:ordinal, clipMs, hitAt, baselineSamples:baseline.length, postHitSamples:after.length,
    settledSamples:tail.length, bones:verified };
}

export function compareZombieBones(trials) {
  if (trials?.length !== 2 || trials[0]?.ordinal !== 1 || trials[1]?.ordinal !== 2)
    throw Error('Two complete crossover trials are required');
  const results = trials.map(assess);
  const replicatedBones = results[0].bones.map(({ name }) => name)
    .filter(name => results[1].bones.some(bone => bone.name === name));
  if (!replicatedBones.length) throw Error('No affected bone reproduced when the treated slot changed');
  return { model, cycle, side:'right', replicatedBones, results };
}

function readProbe(path, limit) {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > limit) throw Error('Invalid or oversized probe file');
    const text = readFileSync(path, 'utf8');
    if (text.length > limit) throw Error('Oversized probe file');
    return text;
  } catch (error) {
    if (!['ENOENT', 'EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
  }
}

async function waitFor(check, signal, milliseconds, label) {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const value = check();
    if (value) return value;
    await sleep(35, undefined, { signal });
  }
  throw Error('Timed out waiting for ' + label);
}

async function runLive(input, output) {
  if (process.platform !== 'win32') throw Error('This native probe requires Windows');
  const repository = fileURLToPath(new URL('..', import.meta.url));
  if (realpathSync(process.cwd()) !== realpathSync(repository)) throw Error('Run from the ZoneM checkout root');
  const root = validateVisualRoot(input);
  const reportDir = resolve(output);
  realpathSync(dirname(reportDir));
  mkdirSync(reportDir);
  const script = join(root, 'gamedata', 'scripts', 'zonem_zombie_fx_bones_probe.script');
  const sidecar = join(root, 'appdata', directory);
  const token = randomBytes(16).toString('hex');
  const file = name => join(sidecar, name + '.txt');
  mkdirSync(dirname(script), { recursive:true });
  mkdirSync(sidecar, { recursive:true });
  writeFileSync(script, readFileSync(new URL('./zombie-fx-bones.script', import.meta.url)), { flag:'wx' });
  writeFileSync(file('request'), token + '\n', { flag:'wx' });
  const evidencePath = join(reportDir, 'skeletal-evidence.json');
  let evidence, failure;
  try {
    await runGame({ root, exe:'AnomalyDX11.exe', timeout:'180', screenshot:false }, async (mailbox, { signal, timeout }) => {
      unlinkSync(join(mailbox, 'test.flag'));
      let error;
      try {
        const capture = await waitFor(() => {
          const failure = readProbe(file('error'), 512);
          if (failure?.startsWith(token + ' ')) throw Error(failure.slice(token.length + 1).trim());
          if (readProbe(file('done'), 65) === token + '\n') return readProbe(file('trace'), maxTrace);
        }, signal, timeout, 'both zombie skeletal trials');
        writeFileSync(join(reportDir, 'zombie-bones-trace.txt'), capture, { flag:'wx' });
        evidence = compareZombieBones(parseZombieBones(capture, token));
      } catch (probeError) {
        error = probeError;
      }
      writeFileSync(file('quit'), token + '\n', { flag:'wx' });
      await waitFor(() => readProbe(file('quit-ack'), 65) === token + '\n',
        signal, 5000, 'attachment cleanup and quit acknowledgement');
      if (error) {
        failure = error;
        return { probeError:error.message };
      }
      return { skeletalEvidence:evidence };
    }, reportDir);
  } catch (error) {
    failure ??= error;
  }
  writeFileSync(evidencePath, JSON.stringify({ ok:!failure, ...(evidence ?? {}), ...(failure && { error:failure.message }) },
    null, 2) + '\n', { flag:'wx' });
  console.log(evidencePath);
  if (failure) process.exitCode = 1;
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options:{
      live:{ type:'boolean' }, root:{ type:'string' }, output:{ type:'string' }, trace:{ type:'string' },
    } });
    if (values.trace && !values.live && !values.root && !values.output) {
      const text = readProbe(values.trace, maxTrace);
      const token = text?.match(/^ZMZOMBIEBONES1 ([a-f0-9]{32}) /)?.[1];
      if (!token) throw Error('Invalid zombie bone trace header');
      console.log(JSON.stringify(compareZombieBones(parseZombieBones(text, token)), null, 2));
    } else {
      if (!values.live || !values.root || !values.output || values.trace)
        throw Error('Usage: node harness/zombie-fx-bones.mjs --live --root <disposable-game> --output <new-dir> | --trace <capture>');
      await runLive(values.root, values.output);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
