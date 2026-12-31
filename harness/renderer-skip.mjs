import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { counters, marker } from '../native/renderer-skip.mjs';
import { enginePin } from '../native/worker-mode.mjs';

const maxLogBytes = 64 * 1024 * 1024;
const recordPrefix = new RegExp(`^(?:\\[\\d{2}:\\d{2}:\\d{2}\\.\\d{3}\\] )?${marker}(?: |$)`);

export function analyzeRendererSkip(text) {
  if (typeof text !== 'string' || text.length > maxLogBytes) throw Error('Invalid renderer skip log size.');
  let mode;
  let previous;
  let samples = 0;
  let finished = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const prefix = recordPrefix.exec(line);
    if (!prefix) continue;
    const [pin, runMode, phase, ...values] = line.slice(prefix[0].length).split(' ');
    if (pin !== enginePin || !['observe', 'skip'].includes(runMode) || !['start', 'sample', 'finish'].includes(phase) ||
        values.length !== counters.length || values.some((value) => !/^(?:0|[1-9][0-9]{0,15})$/.test(value)))
      throw Error('Invalid renderer skip record.');
    if (finished || (mode ? runMode !== mode || phase === 'start' : phase !== 'start'))
      throw Error('Expected a single renderer skip session with a start record.');
    mode = runMode;

    const counts = Object.fromEntries(counters.map((name, i) => [name, Number(values[i])]));
    if (counters.some((name) => !Number.isSafeInteger(counts[name]) ||
        (phase === 'start' ? counts[name] !== 0 : counts[name] < previous[name])))
      throw Error('Renderer skip counters are invalid or went backwards.');
    const { updates, joins, begins, ends, dispatches, steadyDraws, steadySkips, precacheTicks, precacheCompletions } = counts;
    if (updates !== joins || begins !== ends || begins > joins || steadyDraws > dispatches ||
        dispatches !== begins - steadySkips || precacheCompletions > precacheTicks ||
        (mode === 'observe' ? steadySkips !== 0 : steadyDraws !== 0))
      throw Error('Renderer skip counters contradict the frame lifecycle.');
    if (phase === 'sample') {
      if (joins !== 120 * (samples + 1)) throw Error('Renderer skip sample boundary is missing or out of order.');
      samples++;
    }
    if (phase === 'finish') {
      if (Math.floor(joins / 120) !== samples) throw Error('Final renderer skip record is missing frame samples.');
      finished = true;
    }
    previous = counts;
  }
  if (!mode) throw Error('No renderer skip start record. Check the build, worker flag, and experiment opt-in.');

  const steadyFrames = mode === 'observe' ? previous.steadyDraws : previous.steadySkips;
  return {
    pin: enginePin, mode, samples, finished, counts: previous,
    // Require both a sustained ready world and evidence of its loading paths.
    verified: finished && steadyFrames >= 120 && previous.precacheCompletions > 0 && previous.loadPumps > 0,
  };
}

function readLog(path) {
  const info = lstatSync(path);
  if (!info.isFile() || info.size > maxLogBytes) throw Error('Expected a regular engine log up to 64 MiB.');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino || opened.size !== info.size)
      throw Error('Engine log changed before reading.');
    const bytes = Buffer.allocUnsafe(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) throw Error('Engine log changed while reading.');
      offset += count;
    }
    const end = fstatSync(fd);
    if (end.size !== opened.size || end.mtimeMs !== opened.mtimeMs) throw Error('Capture a closed engine log.');
    return bytes.toString('latin1');
  } finally { closeSync(fd); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [log, flag, ...extra] = process.argv.slice(2);
  if (!log || log.startsWith('-') || (flag && flag !== '--require-verified') || extra.length) {
    console.error('Usage: node harness/renderer-skip.mjs ENGINE-LOG [--require-verified]');
    process.exitCode = 2;
  } else {
    try {
      const report = analyzeRendererSkip(readLog(log));
      console.log(JSON.stringify(report, null, 2));
      if (flag && !report.verified) process.exitCode = 1;
    } catch (error) {
      console.error(error.message);
      process.exitCode = 2;
    }
  }
}
