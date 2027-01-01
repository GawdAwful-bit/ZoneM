import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareWorkerDirectWarp, readWorkerDirectWarp } from '../harness/worker-direct-warp.mjs';
import { marker, sourcePath, workerDirectWarp } from '../native/worker-direct-warp.mjs';
import { workerLoadDraw } from '../native/worker-load-draw.mjs';
import { enginePin, workerMode, workerSources } from '../native/worker-mode.mjs';
import { marker as offscreen, offscreenSources, workerOffscreen } from '../native/worker-offscreen.mjs';
import { workerPrecache } from '../native/worker-precache.mjs';
import { marker as software, softwareSources, workerSoftware } from '../native/worker-software.mjs';

const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const git = (root, ...args) => execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', root, ...args],
  { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).toString('latin1');
const pinned = path => git(reference, 'show', `${enginePin}:${path}`).replaceAll('\r\n', '\n');

test('direct WARP transform preflights the pinned worker stack and verifies the actual adapter before graphics setup', { skip: !existsSync(reference) }, t => {
  const temp = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(temp, 'zonem-direct-warp-test-'));
  t.after(() => {
    const path = realpathSync.native(root);
    assert.match(relative(temp, path), /^zonem-direct-warp-test-[A-Za-z0-9]+$/);
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  });
  git(root, 'init');
  const objects = git(reference, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').trim();
  writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), `${objects}\n`);
  git(root, 'update-ref', '--no-deref', 'HEAD', enginePin);
  const paths = [...new Set([...workerSources, ...softwareSources, ...offscreenSources])];
  for (const path of paths) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, pinned(path).replaceAll('\n', '\r\n'), 'latin1');
  }
  assert.throws(() => workerDirectWarp(reference, { apply: true }), /read-only/);
  assert.throws(() => workerDirectWarp(root), /exact pinned offscreen/);
  workerMode(root, { apply: true });
  workerPrecache(root, { apply: true });
  workerSoftware(root, { apply: true });
  assert.throws(() => workerDirectWarp(root), /exact pinned offscreen/);
  workerOffscreen(root, { apply: true });
  workerLoadDraw(root, { apply: true });

  const read = path => readFileSync(join(root, path), 'latin1');
  const before = new Map(paths.map(path => [path, read(path)]));
  assert.deepEqual(workerDirectWarp(root), { applied: false, pin: enginePin, files: [sourcePath] });
  assert.equal(read(sourcePath), before.get(sourcePath));
  const file = join(root, sourcePath), alias = join(root, 'alias.cpp');
  linkSync(file, alias);
  assert.throws(() => workerDirectWarp(root, { apply: true }), /Unsafe/);
  unlinkSync(alias);
  writeFileSync(file, before.get(sourcePath) + '// drift\r\n', 'latin1');
  assert.throws(() => workerDirectWarp(root, { apply: true }), /exact pinned offscreen/);
  writeFileSync(file, before.get(sourcePath), 'latin1');
  assert.equal(workerDirectWarp(root, { apply: true }).applied, true);
  for (const path of paths.filter(path => path !== sourcePath)) assert.equal(read(path), before.get(path));
  assert.throws(() => workerDirectWarp(root, { apply: true }), /exact pinned offscreen/);

  const result = read(sourcePath);
  assert.doesNotMatch(result, /(?<!\r)\n/);
  const source = result.replaceAll('\r\n', '\n');
  assert.equal(source.match(/\bD3D11CreateDevice\(/g)?.length, 1);
  assert.ok(/offscreen && warp &&\s*GetEnvironmentVariableW\(L"ZONEM_WORKER_DIRECT_WARP", setting, 2\) == 1/.test(source));
  assert.ok(/if \(SUCCEEDED\(result\) && retained\)\s*\{\s*\*retained = adapter1;\s*adapter1 = nullptr;\s*}\s*_RELEASE\(adapter1\)/.test(source));
  assert.ok(/if \(directWarp\)\s*\{[^}]*!m_pFactory && !m_pAdapter && !m_pOutput && !m_pSwapChain/.test(source));
  const direct = source.indexOf('createDevice(nullptr, D3D_DRIVER_TYPE_WARP, &device, &context)');
  const ownAdapter = source.indexOf('GetZoneMDeviceAdapter(device, actual, &m_pAdapter)');
  const normalCaps = source.indexOf('m_pAdapter->GetDesc(&Desc)');
  assert.ok(direct > 0 && direct < ownAdapter && ownAdapter < normalCaps);
  assert.ok(/actual.Flags & DXGI_ADAPTER_FLAG_SOFTWARE\) \? S_OK : E_FAIL, "direct-warp-software"\);\s*}\s*else\s*#endif\s*CreateD3D\(\);/.test(source));
  assert.ok(/if \(!directWarp\)\s*\{[^}]*warp \? D3D_DRIVER_TYPE_UNKNOWN : D3D_DRIVER_TYPE_HARDWARE/.test(source));
  assert.ok(/directWarp \? !m_pFactory : !!m_pFactory/.test(source));
  const destroy = 'void CHW::DestroyD3D()';
  const create = 'void CHW::CreateDevice(HWND hwnd, bool move_window)';
  const destroyFn = text => text.slice(text.indexOf(destroy), text.indexOf(create));
  assert.equal(destroyFn(source), destroyFn(before.get(sourcePath).replaceAll('\r\n', '\n')));
});

const softwareEvent = value => `${software} ${enginePin} warp ${value}\n`;
const offscreenEvent = value => `${offscreen} ${enginePin} ${value}\n`;
const evidence = (mode, value, pid) => `${marker} ${enginePin} ${pid} ${mode} ${value}\n`;
function capture(mode, { pid = mode === 'control' ? 17 : 19, factory = mode === 'control' ? 1 : 0, width = 640, ready = true } = {}) {
  return (mode === 'control' ? softwareEvent('adapter software no-output') : '') + evidence(mode, 'request', pid) +
    (mode === 'control' ? softwareEvent('device-request adapter-unknown') : '') + softwareEvent('device-created software B100') +
    evidence(mode, `verified ${factory}`, pid) + offscreenEvent(`target ${width} 360`) + '* [x-ray]: Starting Main Loop\n' +
    offscreenEvent('frame-end') + (ready ? '* ZoneM worker: steady-state scene drawing and presentation disabled\n' : '') + offscreenEvent('destroyed');
}

test('direct WARP evidence requires matched real software devices, an absent factory and native readiness', () => {
  const result = compareWorkerDirectWarp(capture('control'), capture('direct'));
  assert.equal(result.engineOwnedFactoriesRemoved, 1);
  assert.equal(result.explicitAdapterSelectionsRemoved, 1);
  assert.equal(result.direct.ownsFactory, false);
  assert.equal(result.control.ownsFactory, true);
  assert.throws(() => compareWorkerDirectWarp(capture('control'), capture('direct', { factory:1 })), /factory ownership/);
  assert.throws(() => compareWorkerDirectWarp(capture('control'), capture('direct', { pid:17 })), /separate software workers/);
  assert.throws(() => compareWorkerDirectWarp(capture('control'), capture('direct', { width:800 })), /matching feature levels/);
  assert.throws(() => readWorkerDirectWarp(softwareEvent('adapter software no-output') + capture('direct'), 'direct'), /explicit WARP adapter/);
  assert.throws(() => readWorkerDirectWarp(capture('direct', { ready:false }), 'direct'), /steady simulation/);
  assert.throws(() => readWorkerDirectWarp(capture('direct').replace(evidence('direct', 'request', 19), ''), 'direct'), /lifecycle/);
});
