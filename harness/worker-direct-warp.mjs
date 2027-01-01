import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { marker } from '../native/worker-direct-warp.mjs';
import { enginePin } from '../native/worker-mode.mjs';
import { marker as softwareMarker } from '../native/worker-software.mjs';
import { analyzeWorkerOffscreen } from './worker-offscreen.mjs';

const limit = 32 * 1024 * 1024;

export function readWorkerDirectWarp(log, mode) {
  if (!['control', 'direct'].includes(mode)) throw Error('Expected a direct WARP capture mode');
  const offscreen = analyzeWorkerOffscreen(log);
  if (!offscreen.ready) throw Error('Expected offscreen startup, steady simulation and normal teardown');
  let request, verified, created;
  let adapterSelections = 0, adapterRequests = 0;
  const lines = log.split(/\r?\n/);
  const software = `${softwareMarker} ${enginePin} warp `;
  for (const [index, line] of lines.entries()) {
    if (line.trimEnd().endsWith(`${software}adapter software no-output`)) adapterSelections++;
    if (line.trimEnd().endsWith(`${software}device-request adapter-unknown`)) adapterRequests++;
    if (line.includes(`${software}device-created software `)) created = index;
    const offset = line.indexOf(`${marker} `);
    if (offset < 0) continue;
    const [, pin, pid, selected, event, ownedFactory, ...extra] = line.slice(offset).trimEnd().split(' ');
    if (pin !== enginePin || selected !== mode || !/^[1-9]\d{0,9}$/.test(pid) || Number(pid) > 0xffffffff || extra.length)
      throw Error('Invalid or mixed direct WARP trace');
    if (event === 'request' && !request && ownedFactory === undefined) request = { pid, index };
    else if (event === 'verified' && request?.pid === pid && !verified && ownedFactory === (mode === 'control' ? '1' : '0')) {
      verified = { index, ownedFactory: ownedFactory === '1' };
    } else throw Error('Unexpected direct WARP lifecycle or factory ownership');
  }
  if (!request || !verified || !(request.index < created && created < verified.index))
    throw Error('Missing ordered WARP request, software device and ownership verification');
  const expectedSelections = mode === 'control' ? 1 : 0;
  if (adapterSelections !== expectedSelections || adapterRequests !== expectedSelections)
    throw Error('Unexpected explicit WARP adapter selection');
  return { pid: Number(request.pid), ownsFactory: verified.ownedFactory, adapterSelections,
    featureLevel: offscreen.featureLevel, targets: offscreen.targets };
}

export function compareWorkerDirectWarp(controlLog, directLog) {
  const control = readWorkerDirectWarp(controlLog, 'control');
  const direct = readWorkerDirectWarp(directLog, 'direct');
  if (control.pid === direct.pid || control.featureLevel !== direct.featureLevel ||
      JSON.stringify(control.targets) !== JSON.stringify(direct.targets))
    throw Error('Expected separate software workers with matching feature levels and private targets');
  return { control, direct, engineOwnedFactoriesRemoved: 1, explicitAdapterSelectionsRemoved: control.adapterSelections - direct.adapterSelections };
}

function readLog(file) {
  const info = lstatSync(file);
  if (!info.isFile() || info.size > limit) throw Error('Expected a closed engine log up to 32 MiB');
  return readFileSync(file, 'utf8');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [control, direct, ...extra] = process.argv.slice(2);
    if (!control || !direct || extra.length) throw Error('Usage: node harness/worker-direct-warp.mjs CONTROL_LOG DIRECT_LOG');
    console.log(JSON.stringify(compareWorkerDirectWarp(readLog(control), readLog(direct)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
