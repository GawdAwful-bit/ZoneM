import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { marker, sourcePath, workerDetailGraphics } from '../harness/worker-detail-graphics-patch.mjs';
import { compareWorkerDetailGraphics, readWorkerDetailGraphics } from '../harness/worker-detail-graphics.mjs';
import { workerLoadDraw } from '../native/worker-load-draw.mjs';
import { enginePin, workerMode, workerSources } from '../native/worker-mode.mjs';
import { marker as offscreen, offscreenSources, workerOffscreen } from '../native/worker-offscreen.mjs';
import { workerPrecache } from '../native/worker-precache.mjs';
import { fastGeometrySources, workerRendererFastGeometry } from '../native/worker-renderer-fast-geometry.mjs';
import { workerRendererFog } from '../native/worker-renderer-fog.mjs';
import { marker as software, softwareSources, workerSoftware } from '../native/worker-software.mjs';

const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const git = (root, ...args) => execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', root, ...args],
  { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).toString('latin1');
const pinned = path => git(reference, 'show', `${enginePin}:${path}`).replaceAll('\r\n', '\n');

test('detail graphics applies after the pinned worker rendering stack and preserves the empty-manager contract', { skip: !existsSync(reference) }, t => {
  const temp = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(temp, 'zonem-detail-graphics-test-'));
  t.after(() => {
    const path = realpathSync.native(root);
    assert.match(relative(temp, path), /^zonem-detail-graphics-test-[A-Za-z0-9]+$/);
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  });
  git(root, 'init');
  const objects = git(reference, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').trim();
  writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), `${objects}\n`);
  git(root, 'update-ref', '--no-deref', 'HEAD', enginePin);
  const paths = [...new Set([...workerSources, ...softwareSources, ...offscreenSources, ...fastGeometrySources, sourcePath])];
  for (const path of paths) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, pinned(path).replaceAll('\n', '\r\n'), 'latin1');
  }
  assert.throws(() => workerDetailGraphics(reference, { apply: true }), /read-only/);
  assert.throws(() => workerDetailGraphics(root), /offscreen worker patch first/);
  workerMode(root, { apply: true });
  workerPrecache(root, { apply: true });
  workerSoftware(root, { apply: true });
  workerOffscreen(root, { apply: true });
  workerRendererFog(root, { apply: true });
  workerRendererFastGeometry(root, { apply: true });
  workerLoadDraw(root, { apply: true });

  const read = path => readFileSync(join(root, path), 'latin1');
  const before = new Map(paths.map(path => [path, read(path)]));
  assert.deepEqual(workerDetailGraphics(root), { applied: false, pin: enginePin, files: [sourcePath] });
  assert.equal(read(sourcePath), before.get(sourcePath));
  const file = join(root, sourcePath), alias = join(root, 'alias.cpp');
  linkSync(file, alias);
  assert.throws(() => workerDetailGraphics(root, { apply: true }), /Unsafe/);
  unlinkSync(alias);
  writeFileSync(file, before.get(sourcePath) + '// drift\r\n', 'latin1');
  assert.throws(() => workerDetailGraphics(root, { apply: true }), /differs/);
  writeFileSync(file, before.get(sourcePath), 'latin1');
  assert.equal(workerDetailGraphics(root, { apply: true }).applied, true);
  for (const path of paths.filter(path => path !== sourcePath)) assert.equal(read(path), before.get(path));
  assert.throws(() => workerDetailGraphics(root, { apply: true }), /differs/);

  const result = read(sourcePath);
  assert.doesNotMatch(result, /(?<!\r)\n/);
  const patched = result.replaceAll('\r\n', '\n');
  assert.ok(/IsZoneMOffscreenWorker\(\) && IsZoneMWarpWorker\(\) &&\s*GetEnvironmentVariableW\(L"ZONEM_WORKER_NO_DETAILS", setting, 2\) == 1/.test(patched));
  assert.ok(/if \(!FS.exist\("\$level\$", "level.details"\)\)\s*\{\s*dtFS = NULL;/.test(patched));
  assert.ok(/ZoneMDetailGraphics::Skip && !dtFS && !dtSlots && objects.empty\(\) &&\s*detailBuffer_map.empty\(\) && detailSRV_map.empty\(\)\)\s*\{\s*ReportZoneMDetailGraphics\(detailGraphics, true, true\);\s*return;[^]*dtFS = FS.r_open\(fn\);/.test(patched));
  assert.ok(/hw_Load\(\);[^]*Device.seqParallelRender.push_back[^]*entry.second->GetDesc\(&desc\);[^]*footprint.bufferBytes \+= desc.ByteWidth;/.test(patched));
  const unload = 'void CDetailManager::Unload()';
  assert.equal(patched.slice(patched.indexOf(unload)), pinned(sourcePath).slice(pinned(sourcePath).indexOf(unload)));
  assert.ok(/void CDetailManager::Render\(\)\s*\{[^]*if \(0 == dtSlots\) return;/.test(patched));
  assert.ok(/void __stdcall CDetailManager::MT_CALC\(\)\s*\{[^]*if \(0 == dtSlots\) return;/.test(patched));
  assert.match(pinned('src/Layers/xrRenderPC_R4/r4_R_render.cpp'), /HOM\.MT_RENDER\(\);/);
  assert.match(pinned('src/Layers/xrRenderDX10/dx10DetailManager_VS.cpp'), /xr_array<u32, 8> bufferSizes/);
  assert.match(pinned('src/xrEngine/IGame_Level.cpp'), /ObjectSpace.Load[^]*Render->level_Load/);
});

const event = value => `${offscreen} ${enginePin} ${value}\n`;
const load = (mode, counts, { pid = 7, ordinal = 1 } = {}) => `${marker} ${enginePin} ${pid} ${mode} ${ordinal} ${counts}\n`;
const capture = (detail, { width = 640, steady = true } = {}) => `${software} ${enginePin} warp device-created software B100\n` +
  event(`target ${width} 360`) + '* [x-ray]: Starting Main Loop\n' + detail + event('frame-end') +
  (steady ? '* ZoneM worker: steady-state scene drawing and presentation disabled\n' : '') + event('destroyed');

test('measures real buffer descriptor totals and requires actual bypass on the same ordered asset loads', () => {
  const control = capture(load('control', '1 0 12 720000 8 522240 8') + load('control', '0 0 0 0 0 0 0', { ordinal:2 }));
  const skip = capture(load('skip', '1 1 0 0 0 0 0', { pid:8 }) + load('skip', '0 0 0 0 0 0 0', { ordinal:2, pid:8 }));
  assert.deepEqual(compareWorkerDetailGraphics(control, skip).loads, [
    { assetPresent:true, modelsOmitted:12, slotBytesOmitted:'720000', instanceBuffersOmitted:8, instanceBufferBytesOmitted:'522240', viewsOmitted:8 },
    { assetPresent:false, modelsOmitted:0, slotBytesOmitted:'0', instanceBuffersOmitted:0, instanceBufferBytesOmitted:'0', viewsOmitted:0 },
  ]);
  const single = capture(load('control', '1 0 12 720000 8 522240 8'));
  assert.throws(() => compareWorkerDetailGraphics(single, capture(load('skip', '1 0 12 720000 8 522240 8', { pid:8 }))), /Missing complete/);
  assert.throws(() => compareWorkerDetailGraphics(single, capture(load('skip', '0 0 0 0 0 0 0', { pid:8 }))), /presence differs/);
  assert.throws(() => compareWorkerDetailGraphics(single, capture(load('skip', '1 1 0 0 0 0 0', { pid:8 }), { width:800 })), /matching targets/);
  assert.throws(() => compareWorkerDetailGraphics(single, capture(load('skip', '1 1 0 0 0 0 0'), { steady:false })), /ready simulation/);
  assert.throws(() => readWorkerDetailGraphics(capture(load('skip', '1 1 0 0 1 64 1')), 'skip'), /Inconsistent/);
  assert.throws(() => readWorkerDetailGraphics(capture(load('control', '1 0 12 720000 8 522240 8', { ordinal:2 })), 'control'), /mixed/);
});
