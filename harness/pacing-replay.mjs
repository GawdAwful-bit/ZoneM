import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { replayTransforms } from './pacing-replay-lua.mjs';

const rendererPath = 'client/gamedata/scripts/zonem_render.script';
const project = new URL('../', import.meta.url);
const distance = (ax, az, bx, bz) => Math.hypot(ax - bx, az - bz);
const rounded = (value) => Number(value.toFixed(6));
const quantile = (values, fraction) => values.length ? values[Math.ceil(values.length * fraction) - 1] : null;

export function parseTiming(text) {
  const frames = [];
  const labels = new Map();
  let current;
  for (const line of text.trim().split(/\r?\n/)) {
    const fields = line.split(' ');
    if (fields.length === 2 && fields[0] === 'f') {
      const time = Number(fields[1]);
      if (!/^\d+$/.test(fields[1]) || !Number.isSafeInteger(time)) throw Error('Invalid replay clock');
      current = { time, rows: [] };
      frames.push(current);
      continue;
    }
    const [label, kind, ...fieldsOfPosition] = fields;
    const [x, z, px, pz] = fieldsOfPosition.map(Number);
    if (!current || !/^[A-Za-z0-9_-]{1,64}$/.test(label) || !['s', 'm'].includes(kind) ||
        fieldsOfPosition.length !== 4 || fieldsOfPosition.some((value) => !value || !Number.isFinite(Number(value)) ||
          Math.abs(Number(value)) > 100000)) throw Error('Invalid pacing sample');
    if (!labels.has(label)) labels.set(label, labels.size + 1);
    const id = labels.get(label);
    if (current.rows.some((row) => row.id === id)) throw Error('Duplicate pacing sample');
    current.rows.push({ id, kind, x, z, px, pz });
  }
  return frames;
}

export function measurePacing(frames) {
  const tracks = new Map();
  const gaps = [], lag = [];
  const actors = new Set();
  let movingMs = 0, measuredMs = 0, excludedFrameMs = 0, pausedMs = 0, worstPauseMs = 0;
  let speedError = 0, speedErrorSquared = 0, targetDistance = 0, frameIndex = 0;
  for (const { time, rows } of frames) {
    for (const row of rows) {
      const previous = tracks.get(row.id);
      if (!previous || previous.index !== frameIndex - 1 || previous.row.kind !== row.kind ||
          time < previous.time || time - previous.time > 650) {
        tracks.set(row.id, { index: frameIndex, time, row, start: time, moving: false, frames: [] });
        continue;
      }
      const dt = time - previous.time;
      if (dt > 0) previous.frames.push({ dt, step: distance(row.px, row.pz, previous.row.px, previous.row.pz),
        lag: distance(row.x, row.z, row.px, row.pz) });
      if (row.x !== previous.row.x || row.z !== previous.row.z) {
        const elapsed = time - previous.start;
        const meters = distance(previous.row.x, previous.row.z, row.x, row.z);
        const speed = meters * 1000 / elapsed;
        const moving = elapsed >= 40 && elapsed <= 650 && speed >= 0.35 && speed <= 12 && meters <= 5;
        if (moving && previous.moving) {
          gaps.push(elapsed);
          actors.add(row.id);
          movingMs += elapsed;
          let hold = 0;
          for (const point of previous.frames) {
            // Large device frame stalls cannot be improved by a pose curve.
            if (point.dt > 100) {
              excludedFrameMs += point.dt;
              hold = 0;
              continue;
            }
            measuredMs += point.dt;
            if (point.step < 0.0001) {
              hold += point.dt;
              pausedMs += point.dt;
              worstPauseMs = Math.max(worstPauseMs, hold);
            } else hold = 0;
            const relative = point.step * 1000 / (point.dt * speed) - 1;
            speedError += relative * point.dt;
            speedErrorSquared += relative ** 2 * point.dt;
            targetDistance += point.lag * point.dt;
            lag.push(point.lag);
          }
        }
        Object.assign(previous, { start: time, moving, frames: [] });
      }
      Object.assign(previous, { index: frameIndex, time, row });
    }
    frameIndex++;
  }
  gaps.sort((a, b) => a - b);
  lag.sort((a, b) => a - b);
  return { frames: frames.length, actors: actors.size, segments: gaps.length, movingMs, measuredMs, excludedFrameMs,
    targetGapMedianMs: quantile(gaps, 0.5), targetGapP95Ms: quantile(gaps, 0.95), pausedMs, worstPauseMs,
    relativeSpeedVariance: measuredMs ? rounded(Math.max(0, speedErrorSquared / measuredMs - (speedError / measuredMs) ** 2)) : null,
    relativeSpeedRmsError: measuredMs ? rounded(Math.sqrt(speedErrorSquared / measuredMs)) : null,
    meanTargetGapM: measuredMs ? rounded(targetDistance / measuredMs) : null, p95TargetGapM: quantile(lag, 0.95) === null ?
      null : rounded(quantile(lag, 0.95)) };
}

export async function comparePacing(frames, sources) {
  const result = { observed: measurePacing(frames) };
  for (const [name, source] of Object.entries(sources)) result[name] = measurePacing(await replayTransforms(frames, source));
  return result;
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true,
      options: { baseline: { type: 'string', default: 'HEAD' }, 'working-only': { type: 'boolean' } } });
    if (!positionals.length) throw Error('Provide one or more local pacing files as arguments');
    const sources = { working: readFileSync(new URL(rendererPath, project), 'utf8') };
    const report = { inputs: [] };
    if (!values['working-only']) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(values.baseline)) throw Error('Invalid baseline Git ref');
      const git = (args) => execFileSync('git', args, { cwd: fileURLToPath(project), encoding: 'utf8' });
      report.baseline = git(['rev-parse', '--verify', `${values.baseline}^{commit}`]).trim();
      sources.baseline = git(['show', `${report.baseline}:${rendererPath}`]);
    }
    for (const file of positionals) report.inputs.push(await comparePacing(parseTiming(readFileSync(file, 'utf8')), sources));
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
