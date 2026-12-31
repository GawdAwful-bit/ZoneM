import { randomBytes } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultPair, readPairedRoutePlan } from './paired-route-plan.mjs';
import { createPairedRouteBridgeObserver, parsePairedRouteNative, verifyPairedRouteBridge, verifyPairedRouteNative } from './paired-route-trace.mjs';

const overlay = new URL('./paired-route.script', import.meta.url);
const roles = ['alpha', 'bravo'];
const maxTrace = 2 * 1024 ** 2;

function readSmall(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > maxTrace) throw Error('Expected a bounded paired route evidence file');
  return readFileSync(path, 'utf8');
}

export function openPairedRouteBridgeTrace(file, tag, { disposable = false } = {}) {
  if (!disposable || !/^[0-9a-f]{32}$/.test(tag)) throw Error('Paired bridge trace requires a tagged disposable pair');
  const fd = openSync(file, 'wx');
  let size = 0;
  const observer = createPairedRouteBridgeObserver(tag, (row) => {
    const data = JSON.stringify(row) + '\n';
    size += Buffer.byteLength(data);
    if (size > maxTrace) throw Error('Paired bridge evidence exceeded its size limit');
    writeSync(fd, data);
  });
  return { onEvent: observer, close() { closeSync(fd); } };
}

export function stagePairedRoute(directory, plan) {
  const tag = randomBytes(16).toString('hex');
  mkdirSync(directory);
  const lua = readFileSync(overlay, 'utf8');
  for (const role of roles) {
    const folder = join(directory, role, 'gamedata', 'scripts');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'zonem_paired_route_probe.script'), lua.replace('__PAIR_TAG__', tag).replace('__PAIR_ROLE__', role), { flag: 'wx' });
  }
  const manifest = { version: 1, tag, routeIds: plan.legs.map(({ id }) => id), plan };
  writeFileSync(join(directory, 'plan.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  return manifest;
}

if (import.meta.main) {
  const local = fileURLToPath(new URL('../.local/', import.meta.url));
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      audit: { type: 'string', default: join(local, 'portal-batch', 'combined-coverage.json') },
      'portal-dir': { type: 'string', default: join(local, 'mapdata8') },
      unpacker: { type: 'string', default: join(local, 'unpacker') },
      forward: { type: 'string' }, back: { type: 'string' }, work: { type: 'string' },
      manifest: { type: 'string' }, alpha: { type: 'string' }, bravo: { type: 'string' }, bridge: { type: 'string' },
    } });
    const [mode = 'plan', ...extra] = positionals;
    if (!['plan', 'stage', 'verify'].includes(mode) || extra.length || !!values.forward !== !!values.back) {
      throw Error('Use plan, stage, or verify and provide both --forward and --back when choosing a pair');
    }
    if (mode === 'stage' && !values.work) throw Error('Stage needs a new disposable output folder via --work');
    if (mode === 'verify' && (!values.manifest || !values.alpha || !values.bravo || !values.bridge || values.forward)) {
      throw Error('Verify needs --manifest, --alpha, --bravo, and --bridge from one staged pair');
    }
    const manifest = mode === 'verify' ? JSON.parse(readSmall(values.manifest)) : null;
    if (manifest && (!/^[0-9a-f]{32}$/.test(manifest.tag) || manifest.version !== 1 || !Array.isArray(manifest.routeIds))) {
      throw Error('Invalid paired route staging manifest');
    }
    const routeIds = manifest?.routeIds ?? (values.forward ? [values.forward, values.back] : defaultPair);
    const plan = readPairedRoutePlan({ audit: values.audit, portalDir: values['portal-dir'], unpacker: values.unpacker, routeIds });
    if (mode === 'stage') console.log(JSON.stringify(stagePairedRoute(values.work, plan), null, 2));
    else if (mode === 'verify') {
      const alpha = verifyPairedRouteNative(parsePairedRouteNative(readSmall(values.alpha), manifest.tag, 'alpha'), plan, 'alpha');
      const bravo = verifyPairedRouteNative(parsePairedRouteNative(readSmall(values.bravo), manifest.tag, 'bravo'), plan, 'bravo');
      const bridge = verifyPairedRouteBridge(readSmall(values.bridge), manifest.tag, plan);
      console.log(JSON.stringify({ ok: true, routes: routeIds, alpha, bravo, bridge }, null, 2));
    } else console.log(JSON.stringify(plan, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
