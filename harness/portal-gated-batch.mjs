import { randomBytes } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { readGatedPortalBatch } from './portal-gated-batch-plan.mjs';
import { trackGatedPortalBatch } from './portal-gated-batch-trace.mjs';

const overlay = new URL('./portal-gated-batch.script', import.meta.url);
const maxTrace = 12 * 1024 ** 2;
const tagPattern = /^[a-f0-9]{32}$/;
const token = /^[a-z0-9_]{1,128}$/;

export function stageGatedPortalBatch(work, plan, requested = []) {
  const routes = new Map(plan.legs.map(({ id, changer, path, gate }) => [id, { changer, path, paid: gate?.paid === true }]));
  if (!routes.size || [...routes].some(([id, { changer, path }]) => ![id, changer, path].every((value) => token.test(value)))) {
    throw Error('Invalid stock route tokens');
  }
  const tag = randomBytes(16).toString('hex');
  const table = [...routes].map(([id, { changer, path, paid }]) =>
    `    ["${id}"] = { changer = "${changer}", path = "${path}"${paid ? ', paid = true' : ''} },`).join('\n');
  mkdirSync(work);
  const folder = join(work, 'gamedata', 'scripts');
  mkdirSync(folder, { recursive: true });
  const lua = readFileSync(overlay, 'utf8').replace('__GATED_BATCH_TAG__', tag).replace('__GATED_BATCH_ROUTES__', `{\n${table}\n}`);
  writeFileSync(join(folder, 'zonem_portal_gated_batch.script'), lua, { flag: 'wx' });
  const manifest = { version: 1, tag, requested, plan };
  writeFileSync(join(work, 'plan.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  return manifest;
}

function readManifest(path) {
  const file = lstatSync(path);
  if (!file.isFile() || file.size > 512 * 1024) throw Error('Invalid gated portal manifest size');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  if (manifest.version !== 1 || !tagPattern.test(manifest.tag) || !Array.isArray(manifest.requested) || !manifest.plan) {
    throw Error('Invalid gated portal manifest');
  }
  return manifest;
}

function queueTrace(path, ingest) {
  const bytes = Buffer.alloc(8192);
  let offset = 0, remainder = '';
  return () => {
    let handle;
    try {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat) return;
      if (!stat.isFile() || stat.size > maxTrace || stat.size < offset) throw Error('Invalid, oversized or truncated native trace');
      if (stat.size === offset) return;
      handle = openSync(path, 'r');
      while (offset < stat.size) {
        const read = readSync(handle, bytes, 0, Math.min(bytes.length, stat.size - offset), offset);
        if (!read) break;
        offset += read;
        const lines = (remainder + bytes.toString('ascii', 0, read)).split('\n');
        remainder = lines.pop();
        if (remainder.length > 512) throw Error('Oversized native trace line');
        for (const line of lines) ingest(line);
      }
    } catch (error) {
      if (!['ENOENT', 'EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
    } finally {
      if (handle !== undefined) closeSync(handle);
    }
  };
}

async function collect({ mode, plan, tag, trace, timeoutMs, reportPath }) {
  if (basename(trace) !== `portal-gated-${tag}.txt`) throw Error('Choose the native trace named for this staged tag');
  // Reserve a new report early, including failed and interrupted runs.
  const report = openSync(reportPath, 'wx');
  const tracker = trackGatedPortalBatch(plan, tag);
  const collectTrace = queueTrace(trace, (line) => tracker.ingest(line));
  const controller = new AbortController();
  const cancel = () => controller.abort(Error('Stopped by operator'));
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  let result;
  try {
    if (mode === 'verify') {
      collectTrace();
      if (tracker.current) tracker.abort('Trace ended before the stock route completed');
    } else {
      let active, deadline;
      while (tracker.current) {
        controller.signal.throwIfAborted();
        const leg = tracker.current;
        if (active !== leg.step) {
          active = leg.step;
          deadline = performance.now() + timeoutMs;
          console.error(`Leg ${leg.step}/${plan.legs.length} ${leg.id}. Walk to ${leg.from} ` +
            `[${[leg.trigger.x, leg.trigger.y, leg.trigger.z].map((value) => value.toFixed(2)).join(', ')}] and use the stock prompt.`);
        }
        collectTrace();
        if (tracker.current?.step === active && performance.now() >= deadline) {
          tracker.abort(`Timed out waiting for ${tracker.phase} on ${leg.id}`);
          break;
        }
        if (tracker.current) await delay(750, undefined, { signal: controller.signal });
      }
    }
  } catch (error) {
    tracker.abort(controller.signal.aborted ? controller.signal.reason.message : error.message);
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    result = { ...tracker.report(), tag, gaps: plan.gaps };
    try { writeFileSync(report, JSON.stringify(result, null, 2) + '\n'); }
    finally { closeSync(report); }
  }
  return result;
}

if (import.meta.main) {
  const local = fileURLToPath(new URL('../.local/', import.meta.url));
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      audit: { type: 'string', default: join(local, 'portal-batch', 'combined-coverage.json') },
      'portal-dir': { type: 'string', default: join(local, 'mapdata8') }, unpacker: { type: 'string', default: join(local, 'unpacker') },
      route: { type: 'string', multiple: true }, start: { type: 'string' }, work: { type: 'string' },
      manifest: { type: 'string' }, trace: { type: 'string' }, report: { type: 'string' },
      'timeout-ms': { type: 'string', default: '1200000' },
    } });
    const [mode = 'plan', ...extra] = positionals;
    if (extra.length || !['plan', 'stage', 'watch', 'verify'].includes(mode)) throw Error('Choose plan, stage, watch, or verify');
    const readPlan = (start, requested) => readGatedPortalBatch({ audit: values.audit, portalDir: values['portal-dir'], unpacker: values.unpacker, start, requested });
    if (mode === 'plan') console.log(JSON.stringify(readPlan(values.start, values.route), null, 2));
    else if (mode === 'stage') {
      if (!values.work) throw Error('Stage requires --work NEW_DIR');
      const manifest = stageGatedPortalBatch(values.work, readPlan(values.start, values.route), values.route);
      console.log(JSON.stringify({ tag: manifest.tag, steps: manifest.plan.legs.length, targetCount: manifest.plan.targetCount }));
    } else {
      const timeoutMs = Number(values['timeout-ms']);
      if (!values.manifest || !values.trace || !values.report || values.start || values.route || !Number.isInteger(timeoutMs) ||
          timeoutMs < 5000 || timeoutMs > 3600000) throw Error('Supply --manifest, --trace and a new --report path with a valid per-leg timeout');
      const manifest = readManifest(values.manifest);
      const plan = readPlan(manifest.plan.start, manifest.requested);
      if (!isDeepStrictEqual(manifest.plan, plan)) throw Error('Staged route plan differs from the pinned offline inputs');
      const result = await collect({ mode, plan, tag: manifest.tag, trace: values.trace, timeoutMs, reportPath: values.report });
      console.log(JSON.stringify({ ok: result.ok, completed: result.completed, targetsPassed: result.targetsPassed, ...(result.error && { error: result.error }) }));
      if (!result.ok) process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
