import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { marker, rendererEvents, repeatedEvents } from '../native/renderer-worker.mjs';
import { enginePin } from '../native/worker-mode.mjs';

const maxBytes = 64 * 1024 * 1024;
const milestones = ['loop-enter', 'frame-update', 'loop-return', 'device-destroy-return'];
// xrLogger can insert its optional [HH:MM:SS.mmm] timestamp.
const prefix = new RegExp(`^(?:\\[\\d{2}:\\d{2}:\\d{2}(?:[.:]\\d{3})?\\]\\s+)?${marker}(?:\\s|$)`);

export function analyzeRendererLog(text) {
  if (typeof text !== 'string' || text.length > maxBytes) throw Error('Invalid renderer log size.');
  const events = [];
  const seen = new Map();
  let variant;
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    const tag = prefix.exec(line);
    if (!tag) continue;
    const fields = line.slice(tag[0].length).trim().split(/\s+/);
    const [event, mode, pin] = fields;
    if (!rendererEvents.includes(event)) throw Error(`Unknown renderer probe event on line ${index + 1}.`);
    if (event === 'begin') {
      if (variant || fields.length !== 3 || !['stock', 'worker'].includes(mode) || pin !== enginePin)
        throw Error('Invalid pin or multiple probe sessions. Supply one fresh engine log.');
      variant = mode;
    } else if (!variant || fields.length !== 1 || (event === 'worker-steady-skip' && variant !== 'worker')) {
      throw Error(`Unexpected renderer probe payload on line ${index + 1}.`);
    }
    const count = (seen.get(event) ?? 0) + 1;
    if (count > 1 && !repeatedEvents.includes(event)) throw Error(`Duplicate renderer probe event: ${event}.`);
    if (events.length >= 5000) throw Error('Too many renderer probe records.');
    seen.set(event, count);
    events.push({ event, line: index + 1 });
  }
  if (!variant) throw Error('No renderer probe start record. Check the build, log, and opt-in.');
  const order = milestones.map((event) => events.findIndex((record) => record.event === event));
  const complete = order.every((index, i) => index > (i ? order[i - 1] : 0));
  return {
    pin: enginePin,
    variant,
    complete,
    levels: { loadAttempts: seen.get('level-render-load') ?? 0, ready: seen.get('level-render-ready') ?? 0 },
    observed: rendererEvents.filter((event) => seen.has(event)),
    unobserved: rendererEvents.filter((event) => !seen.has(event)),
    events,
  };
}

function readLog(path) {
  const file = lstatSync(path);
  if (!file.isFile() || file.size > maxBytes) throw Error('Expected a regular engine log up to 64 MiB.');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || file.dev !== opened.dev || file.ino !== opened.ino || opened.size !== file.size)
      throw Error('Engine log changed before reading.');
    const buffer = Buffer.alloc(opened.size);
    // Read just the recorded extent even if an active log continues growing.
    let size = 0;
    while (size < buffer.length) {
      const length = readSync(fd, buffer, size, buffer.length - size, null);
      if (!length) throw Error('Engine log changed while reading.');
      size += length;
    }
    const after = fstatSync(fd);
    if (after.mtimeMs !== opened.mtimeMs || after.size !== opened.size) throw Error('Use a closed engine log.');
    return buffer.toString('latin1');
  } finally { closeSync(fd); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [log, flag, ...extra] = process.argv.slice(2);
  if (!log || log.startsWith('-') || (flag && flag !== '--require-complete') || extra.length) {
    console.error('Usage: node harness/renderer-worker.mjs ENGINE-LOG [--require-complete]');
    process.exitCode = 2;
  } else {
    try {
      const result = analyzeRendererLog(readLog(log));
      console.log(JSON.stringify(result, null, 2));
      if (flag && !result.complete) process.exitCode = 1;
    } catch (error) {
      console.error(error.message);
      process.exitCode = 2;
    }
  }
}
