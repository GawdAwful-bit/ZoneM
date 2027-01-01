import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { enginePin } from '../native/worker-mode.mjs';
import { marker } from '../native/worker-renderer-fast-geometry.mjs';

const maxBytes = (1n << 64n) - 1n;
const bufferKinds = ['vertex', 'index', 'fastVertex', 'fastIndex'];

function measurements(log, expectedMode) {
  const records = [];
  for (const line of log.split(/\r?\n/)) {
    const start = line.indexOf(`${marker} `);
    if (start < 0) continue;
    const [, pin, mode, ...values] = line.slice(start).trimEnd().split(' ');
    if (pin !== enginePin || mode !== expectedMode || values.length !== 8 || values.some(value => !/^\d{1,20}$/.test(value)))
      throw Error(`Invalid ${expectedMode} fast geometry marker`);
    const record = {};
    for (const [index, kind] of bufferKinds.entries()) {
      const count = Number(values[index * 2]);
      const bytes = BigInt(values[index * 2 + 1]);
      if (count > 0xffffffff || bytes > maxBytes || (count === 0) !== (bytes === 0n) || bytes < BigInt(count))
        throw Error(`Invalid ${kind} buffer footprint`);
      record[kind] = { count, bytes };
    }
    records.push(record);
  }
  return records;
}

export function compareFastGeometry(controlLog, omitLog) {
  const control = measurements(controlLog, 'control');
  const omit = measurements(omitLog, 'omit');
  if (!control.length || control.length !== omit.length) throw Error('Expected a control and omit marker for each matching level load');
  const loads = control.map((before, index) => {
    const after = omit[index];
    for (const kind of ['vertex', 'index']) {
      if (!before[kind].count || after[kind].count !== before[kind].count || after[kind].bytes !== before[kind].bytes)
        throw Error(`Level load ${index + 1} has different or missing normal ${kind} buffers`);
    }
    if (after.fastVertex.count || after.fastIndex.count) throw Error(`Level load ${index + 1} still has fast buffers`);
    return { normalBytes: (before.vertex.bytes + before.index.bytes).toString(),
      fastBytesRemoved: (before.fastVertex.bytes + before.fastIndex.bytes).toString(),
      fastBuffersRemoved: before.fastVertex.count + before.fastIndex.count };
  });
  if (!loads.some(load => load.fastBuffersRemoved)) throw Error('The control had no fast geometry to remove');
  return { loads };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [control, omit, ...extra] = process.argv.slice(2);
    if (!control || !omit || extra.length) throw Error('Usage: node harness/worker-fast-geometry.mjs CONTROL_LOG OMIT_LOG');
    console.log(JSON.stringify(compareFastGeometry(readFileSync(control, 'utf8'), readFileSync(omit, 'utf8')), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
