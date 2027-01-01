import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { enginePin, workerMode, workerSources } from '../native/worker-mode.mjs';
import { offscreenSources, workerOffscreen } from '../native/worker-offscreen.mjs';
import { workerPrecache } from '../native/worker-precache.mjs';
import { marker, sourcePath, workerRendererFog } from '../native/worker-renderer-fog.mjs';
import { softwareSources, workerSoftware } from '../native/worker-software.mjs';

const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const git = (dir, ...args) => execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', dir, ...args],
  { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).toString('latin1');
const available = existsSync(reference);

test('opt-in fog override checks and applies after the real pinned offscreen stack', { skip: !available }, t => {
  const parent = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(parent, 'zonem-renderer-fog-test-'));
  t.after(() => {
    const location = realpathSync.native(root);
    assert.match(relative(parent, location), /^zonem-renderer-fog-test-[A-Za-z0-9]+$/);
    rmSync(location, { recursive: true, force: true, maxRetries: 3 });
  });
  git(root, 'init');
  const objects = git(reference, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').trim();
  writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), `${objects}\n`);
  git(root, 'update-ref', '--no-deref', 'HEAD', enginePin);
  const paths = [...new Set([...workerSources, ...softwareSources, ...offscreenSources])];
  for (const chosen of paths) {
    const file = join(root, chosen);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, git(reference, 'show', `${enginePin}:${chosen}`).replace(/\r?\n/g, '\r\n'), 'latin1');
  }
  const renderer = join(root, sourcePath);
  const read = path => readFileSync(join(root, path), 'latin1');
  assert.throws(() => workerRendererFog(reference, { apply: true }), /read-only/);
  assert.throws(() => workerRendererFog(root), /offscreen worker patch first/);
  workerMode(root, { apply: true });
  workerPrecache(root, { apply: true });
  workerSoftware(root, { apply: true });
  assert.throws(() => workerRendererFog(root), /offscreen worker patch first/);
  workerOffscreen(root, { apply: true });

  const original = new Map(paths.map(path => [path, read(path)]));
  assert.deepEqual(workerRendererFog(root), { pin: enginePin, files: [sourcePath], applied: false });
  assert.equal(read(sourcePath), original.get(sourcePath));
  const alias = join(root, 'renderer-alias');
  linkSync(renderer, alias);
  assert.throws(() => workerRendererFog(root, { apply: true }), /Unsafe/);
  unlinkSync(alias);
  const drifted = original.get(sourcePath) + '\r\n// drift\r\n';
  writeFileSync(renderer, drifted, 'latin1');
  assert.throws(() => workerRendererFog(root, { apply: true }), /differs/);
  assert.equal(read(sourcePath), drifted);
  writeFileSync(renderer, original.get(sourcePath), 'latin1');
  assert.equal(workerRendererFog(root, { apply: true }).applied, true);
  for (const other of paths.filter(path => path !== sourcePath)) assert.equal(read(other), original.get(other));

  const changed = read(sourcePath);
  assert.doesNotMatch(changed, /(?<!\r)\n/);
  const addition = changed.match(/\r\n\t\/\/ The fluid manager[\s\S]*?\r\n\t\}/)?.[0];
  assert.ok(addition);
  assert.match(addition, /IsZoneMOffscreenWorker\(\) && IsZoneMWarpWorker\(\)/);
  assert.match(addition, /GetEnvironmentVariableW\(L"ZONEM_WORKER_NO_FOG_VOLUMES"[^\r]+== 1/);
  assert.match(addition, /const bool disabled = noWorkerFog\[0\] == L'1';\r\n\t\tif \(disabled\) o\.volumetricfog = false;/);
  assert.ok(addition.includes(marker));
  assert.ok(changed.indexOf(addition) < changed.indexOf('FluidManager.Initialize(70, 70, 70);'));
  assert.equal(changed.replace('\r\nextern bool IsZoneMOffscreenWorker();', '').replace(addition, ''), original.get(sourcePath));
  assert.throws(() => workerRendererFog(root, { apply: true }), /differs/);
});

test('pinned native fog paths honor the existing option and leave unloaded lifecycle operations inert', { skip: !available }, () => {
  const show = path => git(reference, 'show', `${enginePin}:${path}`).replaceAll('\r\n', '\n');
  const fluid = 'src/Layers/xrRenderDX10/3DFluid/dx103DFluidManager';
  const manager = show(`${fluid}.cpp`);
  assert.match(manager, /void dx103DFluidManager::Initialize[\s\S]*?if \(!RImplementation\.o\.volumetricfog\)\s+return;[\s\S]*?InitShaders\(\)/);
  assert.match(manager, /HW\.pDevice->CreateTexture3D/);
  assert.match(manager, /void dx103DFluidManager::Destroy\(\)\s*\{\s*if \(!m_bInited\) return;/);
  assert.match(show(`${fluid}.h`), /SetScreenSize\([^)]*\) \{ if \(m_bInited\)/);
  const loader = show('src/Layers/xrRenderPC_R4/r4_loader.cpp');
  assert.match(loader, /void CRender::Load3DFluid\(\)\s*\{\s*if \(!RImplementation\.o\.volumetricfog\)\s*return;[\s\S]*?"level\.fog_vol"/);
});
