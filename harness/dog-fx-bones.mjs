import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runGame } from './game.mjs';
import { validateVisualRoot } from './visual-only.mjs';

export const dogModels = Object.freeze({ dog_white:667, dog_bulterier_small:700, dog_black:700, dog_red_small:700 });
const base = 'stand_walk_fwd_0', impact = 'critical_hit_torso_0';
const folder = 'zonem-dog-fx-bones';
const limit = 768 * 1024;
const unsigned = /^(0|[1-9]\d{0,3})$/;
const coordinate = /^-?\d{1,2}\.\d{6}$/;
const modelPath = name => 'monsters\\dog\\' + name;

export function parseDogBones(text, token, model) {
  if (typeof text !== 'string' || text.length > limit || !text.endsWith('\nEND\n')) return;
  if (!/^[a-f0-9]{32}$/.test(token) || !Object.hasOwn(dogModels, model)) throw Error('Invalid dog probe identity');
  const lines = text.slice(0, -5).split('\n');
  if (lines[0] !== ['ZMDOGBONES1', token, modelPath(model), base, impact].join(' '))
    throw Error('Wrong session, model or stock clip');
  const trials = [];
  let cursor = 1;
  for (const ordinal of [1,2]) {
    const header = /^TRIAL ([12]) ([1-9]\d{3})$/.exec(lines[cursor++]);
    const cycleMs = Number(header?.[2]);
    if (header?.[1] !== String(ordinal) || cycleMs < 1850 || cycleMs > 2250 ||
        (trials.length && trials[0].cycleMs !== cycleMs))
      throw Error('Invalid crossover trial or walk duration');
    const bones = [];
    while (lines[cursor]?.startsWith('B ')) {
      const match = /^B (\d{1,3}) ([\w-]{1,64})$/.exec(lines[cursor++]);
      if (!match || Number(match[1]) >= 128 || Number(match[1]) <= (bones.at(-1)?.id ?? -1) ||
          match[2] === 'bip01_pelvis' || bones.length >= 40 || bones.some(bone => bone.name === match[2]))
        throw Error('Invalid dog bone manifest');
      bones.push({ id:Number(match[1]), name:match[2] });
    }
    if (bones.length < 25 || !bones.some(bone => bone.name === 'bip01_head') ||
        (trials.length && JSON.stringify(bones) !== JSON.stringify(trials[0].bones)))
      throw Error('Expected the same stock dog skeleton in both trials');
    const samples = [];
    let hitAt, hitMs, resumeAt;
    while (cursor < lines.length && lines[cursor] !== 'STOP ' + ordinal) {
      const [kind, rawTime, ...fields] = lines[cursor++].split(' ');
      const time = Number(rawTime), last = samples.at(-1)?.time ?? -1;
      if (!unsigned.test(rawTime) || time > 3000) throw Error('Invalid dog capture clock');
      if (kind === 'H') {
        hitMs = Number(fields[1]);
        if (fields.length !== 2 || fields[0] !== String(ordinal) || !unsigned.test(fields[1]) ||
            hitAt !== undefined || Math.abs(hitMs - dogModels[model]) > 2 || time !== last || time < 650 || time > 850)
          throw Error('Invalid treated slot or impact duration');
        hitAt = time;
      } else if (kind === 'R') {
        if (fields.length || resumeAt !== undefined || hitAt === undefined || time !== last ||
            time-hitAt < 650 || time-hitAt > 790) throw Error('Invalid matched walk recovery');
        resumeAt = time;
      } else {
        if (kind !== 'S' || time <= last || samples.length >= 122 || fields.length !== bones.length * 6 ||
            !fields.every(value => coordinate.test(value) && Math.abs(Number(value)) <= 3))
          throw Error('Incomplete or invalid dog skeletal frame');
        samples.push({ time, positions:fields.map(Number) });
      }
    }
    if (lines[cursor++] !== 'STOP ' + ordinal || resumeAt === undefined || (samples[0]?.time ?? Infinity) > 140 ||
        samples.at(-1).time - resumeAt < 750 || samples.at(-1).time - resumeAt >= cycleMs)
      throw Error('Capture is missing baseline or resumed walking');
    trials.push({ ordinal, cycleMs, bones, hitAt, hitMs, resumeAt, samples });
  }
  if (cursor !== lines.length) throw Error('Unexpected trailing dog capture data');
  return { model, trials };
}

function distance(a, offsetA, b, offsetB) {
  return Math.hypot(a[offsetA] - b[offsetB], a[offsetA + 1] - b[offsetB + 1], a[offsetA + 2] - b[offsetB + 2]);
}

function assess({ ordinal, cycleMs, bones, hitAt, hitMs, resumeAt, samples }) {
  const baseline = samples.filter(({ time }) => time <= hitAt);
  const active = samples.filter(({ time }) => time > hitAt && time <= resumeAt);
  const recovery = samples.filter(({ time }) => time >= resumeAt + 160);
  if ([baseline, active, recovery].some(rows => rows.length < 6) ||
      samples.some((sample, index) => index && sample.time - samples[index - 1].time > 140))
    throw Error('Trial ' + ordinal + ': insufficient continuous bone samples');

  const verified = [];
  let baselineResidual = 0, recoveredResidual = 0;
  const motion = { baseline:0, active:0, recovery:0 };
  for (const [index, bone] of bones.entries()) {
    const left = 6 * index, right = left + 3, control = ordinal === 1 ? right : left;
    const separation = ({ positions }) => distance(positions, left, positions, right);
    const before = Math.max(...baseline.map(separation));
    const settled = Math.max(...recovery.map(separation));
    baselineResidual = Math.max(baselineResidual, before);
    recoveredResidual = Math.max(recoveredResidual, settled);
    if (before > 0.004 || settled > 0.005)
      throw Error('Trial ' + ordinal + ': unmatched walk pose on ' + bone.name);
    for (const [phase, frames] of Object.entries({ baseline, active, recovery })) {
      const start = frames[0].positions;
      motion[phase] = Math.max(motion[phase], ...frames.map(({ positions }) => distance(start, control, positions, control)));
    }
    const threshold = Math.max(0.012, before * 4 + 0.002);
    let runStart, runLast, count = 0, peak = 0, proof;
    for (const frame of active) {
      const meters = separation(frame);
      if (meters < threshold) {
        count = 0;
        continue;
      }
      if (!count || frame.time - runLast > 105) {
        runStart = frame.time;
        count = 0;
        peak = 0;
      }
      runLast = frame.time;
      count++;
      peak = Math.max(peak, meters);
      if (count >= 3 && runLast - runStart >= 45)
        proof = { name:bone.name, peakMeters:peak, samples:count, firstMs:runStart-hitAt, lastMs:runLast-hitAt };
    }
    if (proof) verified.push(proof);
  }
  if (Object.values(motion).some(meters => meters < 0.008))
    throw Error('Trial ' + ordinal + ': base walk control did not advance in every phase');
  if (!verified.length) throw Error('Trial ' + ordinal + ': hit produced no sustained pelvis-relative movement');
  return { ordinal, treatedSlot:ordinal, hitAt, hitMs, cycleMs, resumeAt, baselineResidual, recoveredResidual,
    controlMeters:motion, bones:verified };
}

export function compareDogBones(capture) {
  const { model, trials } = capture ?? {};
  if (!Object.hasOwn(dogModels, model) || trials?.length !== 2 || trials[0].ordinal !== 1 || trials[1].ordinal !== 2)
    throw Error('Two complete dog crossover trials are required');
  const results = trials.map(assess);
  const replicatedBones = results[0].bones.map(bone => bone.name)
    .filter(name => results[1].bones.some(bone => bone.name === name));
  if (!replicatedBones.length) throw Error('No affected dog bone reproduced after swapping the treated slot');
  return { model:modelPath(model), base, impact, replicatedBones, results };
}

function readProbe(path, maximum) {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > maximum) throw Error('Invalid or oversized dog probe file');
    const data = readFileSync(path, 'utf8');
    if (data.length > maximum) throw Error('Oversized dog probe file');
    return data;
  } catch (error) {
    if (!['ENOENT','EPERM','EBUSY','EACCES'].includes(error.code)) throw error;
  }
}

async function waitFor(check, signal, timeout, description) {
  const deadline = performance.now() + timeout;
  do {
    signal.throwIfAborted();
    const value = check();
    if (value) return value;
    await sleep(35, undefined, { signal });
  } while (performance.now() < deadline);
  throw Error('Timed out waiting for ' + description);
}

async function runLive(input, output, model) {
  if (process.platform !== 'win32') throw Error('The native dog bone probe requires Windows');
  if (realpathSync(process.cwd()) !== realpathSync(fileURLToPath(new URL('..', import.meta.url))))
    throw Error('Run from the ZoneM checkout root');
  const root = validateVisualRoot(input);
  const report = resolve(output);
  mkdirSync(report);
  const script = join(root, 'gamedata', 'scripts', 'zonem_dog_fx_bones_probe.script');
  const sidecar = join(root, 'appdata', folder);
  const token = randomBytes(16).toString('hex');
  const file = name => join(sidecar, name + '.txt');
  mkdirSync(join(root, 'gamedata', 'scripts'), { recursive:true });
  mkdirSync(sidecar, { recursive:true });
  writeFileSync(script, readFileSync(new URL('./dog-fx-bones.script', import.meta.url)), { flag:'wx' });
  writeFileSync(file('request'), token + ' ' + model + '\n', { flag:'wx' });
  let evidence, failure;
  try {
    await runGame({ root, exe:'AnomalyDX11.exe', timeout:'180', screenshot:false }, async (mailbox, { signal, timeout }) => {
      unlinkSync(join(mailbox, 'test.flag'));
      try {
        const raw = await waitFor(() => {
          const error = readProbe(file('error'), 512);
          if (error?.startsWith(token + ' ')) throw Error(error.slice(token.length + 1).trim());
          if (readProbe(file('done'), 64) === token + '\n') return readProbe(file('trace'), limit);
        }, signal, timeout, 'both native dog walk and impact trials');
        writeFileSync(join(report, 'dog-bones-trace.txt'), raw, { flag:'wx' });
        evidence = compareDogBones(parseDogBones(raw, token, model));
      } catch (error) { failure = error; }
      writeFileSync(file('quit'), token + '\n', { flag:'wx' });
      await waitFor(() => readProbe(file('quit-ack'), 64) === token + '\n', signal, 5000, 'dog attachment cleanup');
      return failure ? { probeError:failure.message } : { skeletalEvidence:evidence };
    }, report);
  } catch (error) {
    failure ??= error;
  }
  const evidencePath = join(report, 'skeletal-evidence.json');
  writeFileSync(evidencePath, JSON.stringify({ ok:!failure, ...(evidence ?? {}), ...(failure && { error:failure.message }) },
    null, 2) + '\n', { flag:'wx' });
  console.log(evidencePath);
  if (failure) process.exitCode = 1;
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options:{
      live:{ type:'boolean' }, model:{ type:'string' }, root:{ type:'string' }, output:{ type:'string' },
      trace:{ type:'string' },
    } });
    if (values.trace && !values.live && !values.root && !values.output && !values.model) {
      const text = readProbe(values.trace, limit);
      const identity = /^ZMDOGBONES1 ([a-f0-9]{32}) monsters\\dog\\([a-z0-9_]+) /.exec(text ?? '');
      if (!identity) throw Error('Invalid dog bone trace header');
      console.log(JSON.stringify(compareDogBones(parseDogBones(text, identity[1], identity[2])), null, 2));
    } else {
      if (!values.live || !values.root || !values.output || values.trace ||
          !Object.hasOwn(dogModels, values.model ?? 'dog_white'))
        throw Error('Usage: node harness/dog-fx-bones.mjs --live --root <disposable-game> --output <new-dir> [--model ' +
          Object.keys(dogModels).join('|') + '] | --trace <capture>');
      await runLive(values.root, values.output, values.model ?? 'dog_white');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
