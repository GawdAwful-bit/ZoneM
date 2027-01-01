import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { enginePin } from '../native/worker-mode.mjs';
import { marker } from './worker-detail-graphics-patch.mjs';
import { analyzeWorkerOffscreen } from './worker-offscreen.mjs';

const limit = 32 * 1024 * 1024;
const uint = (word, max) => /^\d{1,20}$/.test(word) && BigInt(word) <= max;
const uint32 = 0xffffffffn;
const uint64 = 0xffffffffffffffffn;

export function readWorkerDetailGraphics(log, expectedMode) {
  if (!['control', 'skip'].includes(expectedMode)) throw Error('Expected an offscreen detail graphics mode');
  const offscreen = analyzeWorkerOffscreen(log);
  if (!offscreen.ready) throw Error('Expected offscreen startup, ready simulation and graceful teardown');
  let pid;
  const loads = [];
  for (const line of log.split(/\r?\n/)) {
    const offset = line.indexOf(`${marker} `);
    if (offset < 0) continue;
    const [, pin, process, mode, index, asset, skipped, models, slotBytes, buffers, bufferBytes, views, ...extra] = line.slice(offset).trimEnd().split(' ');
    if (extra.length || pin !== enginePin || mode !== expectedMode || !uint(process, uint32) || Number(process) === 0 ||
        pid !== undefined && pid !== Number(process) || index !== String(loads.length + 1) ||
        !['0', '1'].includes(asset) || !['0', '1'].includes(skipped) ||
        ![models, buffers, views].every(value => uint(value, uint32)) || ![slotBytes, bufferBytes].every(value => uint(value, uint64)))
      throw Error('Invalid or mixed detail graphics trace');
    pid = Number(process);
    const row = { asset: asset === '1', skipped: skipped === '1', models: Number(models), slotBytes: BigInt(slotBytes).toString(),
      buffers: Number(buffers), bufferBytes: BigInt(bufferBytes).toString(), views: Number(views) };
    if ((!row.asset && row.skipped) || (expectedMode === 'control' && row.skipped) ||
        ((!row.asset || row.skipped) && (row.models || row.buffers || row.views || row.slotBytes !== '0' || row.bufferBytes !== '0')) ||
        ((row.buffers === 0) !== (row.bufferBytes === '0')) || row.views > row.buffers)
      throw Error('Inconsistent detail graphics counters');
    loads.push(row);
  }
  if (!loads.length) throw Error('No completed detail graphics load records');
  return { pid, loads, featureLevel: offscreen.featureLevel, target: offscreen.targets[0] };
}

export function compareWorkerDetailGraphics(controlLog, skipLog) {
  const control = readWorkerDetailGraphics(controlLog, 'control');
  const skip = readWorkerDetailGraphics(skipLog, 'skip');
  if (control.pid === skip.pid || control.featureLevel !== skip.featureLevel ||
      control.target.width !== skip.target.width || control.target.height !== skip.target.height ||
      control.loads.length !== skip.loads.length) throw Error('Expected independent offscreen runs with matching targets and detail loads');
  const loads = control.loads.map((before, index) => {
    const after = skip.loads[index];
    if (before.asset !== after.asset) throw Error(`Detail asset presence differs on load ${index + 1}`);
    if (before.asset && (!after.skipped || before.buffers !== 8 || before.views !== 8 || BigInt(before.bufferBytes) === 0n))
      throw Error(`Missing complete control allocation or detail bypass on load ${index + 1}`);
    return { assetPresent: before.asset, modelsOmitted: before.models, slotBytesOmitted: before.slotBytes,
      instanceBuffersOmitted: before.buffers, instanceBufferBytesOmitted: before.bufferBytes, viewsOmitted: before.views };
  });
  if (!loads.some(load => load.assetPresent)) throw Error('No detail asset was available to bypass');
  return { control, skip, loads };
}

function readLog(file) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > limit) throw Error('Expected a closed engine log up to 32 MiB');
  return readFileSync(file, 'utf8');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [control, skip, ...extra] = process.argv.slice(2);
    if (!control || !skip || extra.length) throw Error('Usage: node harness/worker-detail-graphics.mjs CONTROL_LOG SKIP_LOG');
    console.log(JSON.stringify(compareWorkerDetailGraphics(readLog(control), readLog(skip)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
