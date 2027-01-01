import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareFastGeometry } from '../harness/worker-fast-geometry.mjs';
import { workerDx11Probe } from '../native/worker-dx11-probe.mjs';
import { enginePin, workerMode, workerSources } from '../native/worker-mode.mjs';
import { offscreenSources, workerOffscreen } from '../native/worker-offscreen.mjs';
import { workerPrecache } from '../native/worker-precache.mjs';
import { fastGeometrySources, marker, workerRendererFastGeometry } from '../native/worker-renderer-fast-geometry.mjs';
import { workerRendererFog } from '../native/worker-renderer-fog.mjs';
import { softwareSources, workerSoftware } from '../native/worker-software.mjs';

const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const git = (root, ...args) => execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', root, ...args],
  { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).toString('latin1');
const pinned = path => git(reference, 'show', `${enginePin}:${path}`).replaceAll('\r\n', '\n');

test('fast geometry experiment preflights every source after the pinned worker stack', { skip: !existsSync(reference) }, t => {
  const parent = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(parent, 'zonem-fast-geometry-test-'));
  t.after(() => {
    const location = realpathSync.native(root);
    assert.match(relative(parent, location), /^zonem-fast-geometry-test-[A-Za-z0-9]+$/);
    rmSync(location, { recursive: true, force: true, maxRetries: 3 });
  });
  git(root, 'init');
  const objects = git(reference, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').trim();
  writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), `${objects}\n`);
  git(root, 'update-ref', '--no-deref', 'HEAD', enginePin);
  const paths = [...new Set([...workerSources, ...softwareSources, ...offscreenSources, ...fastGeometrySources, 'src/xrEngine/EngineAPI.cpp'])];
  for (const path of paths) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, pinned(path).replaceAll('\n', '\r\n'), 'latin1');
  }
  assert.throws(() => workerRendererFastGeometry(reference, { apply: true }), /read-only/);
  assert.throws(() => workerRendererFastGeometry(root), /offscreen worker patch first/);
  workerMode(root, { apply: true });
  workerDx11Probe(root, { apply: true });
  workerPrecache(root, { apply: true });
  workerSoftware(root, { apply: true });
  workerOffscreen(root, { apply: true });
  workerRendererFog(root, { apply: true });

  const read = path => readFileSync(join(root, path), 'latin1');
  const before = new Map(paths.map(path => [path, read(path)]));
  const assertUnchanged = skipped => {
    for (const path of paths.filter(path => !skipped.includes(path))) assert.equal(read(path), before.get(path));
  };
  assert.equal(workerRendererFastGeometry(root).applied, false);
  assertUnchanged([]);
  const last = fastGeometrySources.at(-1);
  const target = join(root, last);
  const alias = join(root, 'alias.cpp');
  linkSync(target, alias);
  assert.throws(() => workerRendererFastGeometry(root, { apply: true }), /Unsafe/);
  unlinkSync(alias);
  writeFileSync(target, before.get(last) + '// drift\r\n', 'latin1');
  assert.throws(() => workerRendererFastGeometry(root, { apply: true }), /differs/);
  assertUnchanged([last]);
  writeFileSync(target, before.get(last), 'latin1');
  assert.equal(workerRendererFastGeometry(root, { apply: true }).applied, true);
  assertUnchanged(fastGeometrySources);
  assert.throws(() => workerRendererFastGeometry(root, { apply: true }), /differs/);

  for (const path of fastGeometrySources) assert.doesNotMatch(read(path), /(?<!\r)\n/);
  const [loader, visual, modelPool] = fastGeometrySources.map(path => read(path).replaceAll('\r\n', '\n'));
  assert.match(loader, /IsZoneMOffscreenWorker\(\) && IsZoneMWarpWorker\(\)/);
  assert.match(loader, /GetEnvironmentVariableW\(L"ZONEM_WORKER_NO_FAST_GEOMETRY", setting, 2\) == 1/);
  assert.match(loader, /if \(setting\[0\] == L'1'\) return ZoneMFastGeometry::Omit;[\s\S]+return ZoneMFastGeometry::Stock;/);
  assert.match(loader, /"level.geom"\);[\s\S]*?LoadBuffers\(geom,FALSE\);[\s\S]*?if \(!ZoneMOmitFastGeometry\(\)\)\s*\{[^}]+"level.geomx"\);[^}]+LoadBuffers\(geom,TRUE\);/);
  assert.match(loader, /buffer->GetDesc\(&desc\);\s*\+\+result.count;\s*result.bytes \+= desc.ByteWidth;/);
  assert.match(loader, /LoadLights\(fs\);[\s\S]*?CountZoneMBuffers\(xIB\);/);
  assert.match(visual, /#if RENDER == R_R4\s*!ZoneMOmitFastGeometry\(\) &&\s*#endif\s*data->find_chunk\(OGF_FASTPATH\)/);
  assert.ok(/if \(m_fast && RImplementation\.phase == CRender::PHASE_SMAP[^}]+}\s*else\s*\{\s*RCache.set_Geometry\(rm_geom\);/.test(visual));
  assert.match(modelPool, /if \(ZoneMOmitFastGeometry\(\) && !vis_ptr->m_fast\)\s*continue;/);
  const progressive = pinned('src/Layers/xrRender/FProgressive.cpp');
  assert.match(progressive, /if \(m_fast\)\s*\{\s*destructor<IReader> geomdef\(data->open_chunk\(OGF_FASTPATH\)\);/);
  assert.ok(/if \(m_fast && RImplementation\.phase == CRender::PHASE_SMAP\)[^}]+}\s*else\s*\{[\s\S]*?RCache.set_Geometry\(rm_geom\);/.test(progressive));
});

const log = (mode, values = '2 1000 1 500 3 400 2 300', pin = enginePin) =>
  `[12:23:44.12] ${marker} ${pin} ${mode} ${values}\r\n`;

test('compares native descriptor bytes without substituting process memory or ignoring normal geometry', () => {
  const control = log('control', '2 9007199254740993 1 501 3 400 2 300') + log('control', '1 100 1 50 0 0 0 0');
  const omit = log('omit', '2 9007199254740993 1 501 0 0 0 0') + log('omit', '1 100 1 50 0 0 0 0');
  assert.deepEqual(compareFastGeometry(control, omit), { loads: [
    { normalBytes: '9007199254741494', fastBytesRemoved: '700', fastBuffersRemoved: 5 },
    { normalBytes: '150', fastBytesRemoved: '0', fastBuffersRemoved: 0 },
  ] });
  assert.throws(() => compareFastGeometry(log('control'), log('omit')), /still has fast buffers/);
  assert.throws(() => compareFastGeometry(log('control'), log('omit', '2 999 1 500 0 0 0 0')), /different or missing/);
  assert.throws(() => compareFastGeometry(log('control'), ''), /matching level load/);
  assert.throws(() => compareFastGeometry(log('control', '1 100 1 50 0 0 0 0'), log('omit', '1 100 1 50 0 0 0 0')), /no fast geometry/);
  assert.throws(() => compareFastGeometry(log('control', undefined, 'bad-pin'), omit), /Invalid control/);
  assert.throws(() => compareFastGeometry(log('control', '2 1000 1 500 0 400 2 300'), omit), /Invalid fastVertex/);
  assert.throws(() => compareFastGeometry(log('control') + log('omit'), omit), /Invalid control/);
});
