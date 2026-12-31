import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { enginePin, transformWorkerSource, workerMode, workerSources } from './worker-mode.mjs';

const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
export const marker = 'ZM_RENDERER_PROBE_V1';

const sites = [
  ['src/xrEngine/x_ray.cpp', 'renderdoc_initialize();', 'begin'],
  ['src/xrEngine/x_ray.cpp', 'Device.Create();', 'engine-device-create'],
  ['src/xrEngine/x_ray.cpp', 'use_reshade = init_reshade();', 'reshade-init'],
  ['src/xrEngine/x_ray.cpp', 'Device.Run();', 'loop-enter'],
  ['src/xrEngine/x_ray.cpp', 'stop_mem_stats_async();', 'loop-return'],
  ['src/xrEngine/x_ray.cpp', 'if (!Device.Begin()) return;', 'load-draw'],
  ['src/xrEngine/x_ray.cpp', 'Engine.Destroy();', 'device-destroy-return'],
  ['src/xrEngine/Device_Initialize.cpp', '// Create the render window', 'main-window-create'],
  ['src/Layers/xrRenderPC_R4/r2_test_hw.cpp', 'HMODULE hD3D11 = LoadLibrary("d3d11.dll");', 'capability-load-d3d11'],
  ['src/Layers/xrRenderPC_R4/r2_test_hw.cpp', 'hr = pD3D11CreateDeviceAndSwapChain(', 'capability-device-and-chain'],
  ['src/Layers/xrRenderDX10/dx10HW.cpp', 'R_CHK(CreateDXGIFactory2(', 'dxgi-factory-create'],
  ['src/Layers/xrRenderDX10/dx10HW.cpp', 'R_CHK(D3D11CreateDevice(', 'hardware-device-create'],
  ['src/Layers/xrRenderDX10/dx10HW.cpp', 'R_CHK(m_pFactory->CreateSwapChainForHwnd(', 'hwnd-swap-chain-create'],
  ['src/Layers/xrRender/dxRenderDeviceRender.cpp', 'Resources->OnDeviceCreate(shName);', 'device-resource-init'],
  ['src/Layers/xrRender/dxRenderDeviceRender.cpp', 'HRESULT _hr = HW.m_pSwapChain->Present(0, DXGI_PRESENT_TEST);', 'present-test'],
  ['src/Layers/xrRender/dxRenderDeviceRender.cpp', 'const HRESULT hr = HW.m_pSwapChain->Present(present_interval, present_flags);', 'present-submit'],
  ['src/xrEngine/IGame_Level.cpp', 'ObjectSpace.Load( [](Fvector* V,', 'level-collision-load', 'repeat'],
  ['src/Layers/xrRenderPC_R4/r4_loader.cpp', 'R_ASSERT(!b_loaded);', 'level-render-load', 'repeat'],
  ['src/Layers/xrRenderPC_R4/r4_loader.cpp', 'b_loaded = TRUE;', 'level-render-ready', 'repeat'],
  ['src/Layers/xrRenderDX10/dx10BufferUtils.cpp', 'HRESULT res = HW.pDevice->CreateBuffer(&desc, &subData, ppBuffer);', 'geometry-buffer-upload'],
  ['src/xrEngine/device.cpp', 'Device.seqFrame.Process(rp_Frame);', 'frame-update'],
  ['src/xrEngine/device.cpp', 'seqRender.Process(rp_Render);', 'frame-render-dispatch'],
  ['src/xrEngine/device.cpp', 'seqRender.Process(rp_Render);', 'steady-render-dispatch', 'steady'],
  ['src/xrEngine/device.cpp', 'Log("* ZoneM worker: steady-state scene drawing and presentation disabled");', 'worker-steady-skip', 'worker'],
];

export const rendererSources = Object.freeze([...new Set(sites.map(([path]) => path))]);
export const rendererEvents = Object.freeze(sites.map(([, , event]) => event));
export const repeatedEvents = Object.freeze(sites.filter(([, , , mode]) => mode === 'repeat').map(([, , event]) => event));

function snippet(indent, event, mode, variant) {
  const payload = event === 'begin' ? `begin ${variant} ${enginePin}` : event;
  const body = mode === 'repeat' ? [
    'static const bool enabled = [] {',
    '    wchar_t setting[2] = {};',
    '    return GetEnvironmentVariableW(L"ZONEM_RENDERER_PROBE", setting, 2) == 1 && setting[0] == L\'1\';',
    '}();',
    `if (enabled) Log("${marker} ${payload}");`,
  ] : [
    'static const bool reported = [] {',
    '    wchar_t setting[2] = {};',
    '    if (GetEnvironmentVariableW(L"ZONEM_RENDERER_PROBE", setting, 2) == 1 && setting[0] == L\'1\')',
    `        Log("${marker} ${payload}");`,
    '    return true;',
    '}();',
    '(void)reported;',
  ];
  const guard = mode === 'steady' ? ['if (g_pGameLevel && g_pGameLevel->bReady && !dwPrecacheFrame)'] : [];
  return [...guard, '{', ...body.map((line) => '    ' + line), '}'].map((line) => indent + line);
}

// Generate insert-only hunks with original context and the working file's EOL.
function filePatch(path, source, variant) {
  const lines = source.split('\n');
  const insertions = new Map();
  for (const [, anchor, event, mode] of sites.filter(([file]) => file === path)) {
    if (mode === 'worker' && variant !== 'worker') continue;
    const matches = lines.flatMap((line, index) => line.trimStart().startsWith(anchor) ? [index] : []);
    if (matches.length !== 1) throw Error(`Expected one renderer probe anchor for ${event} in ${path}.`);
    const index = matches[0];
    const line = lines[index];
    const eol = line.endsWith('\r') ? '\r' : '';
    const indent = /^\s*/.exec(line)[0];
    const added = snippet(indent, event, mode, variant).map((text) => '+' + text + eol);
    insertions.set(index, [...(insertions.get(index) ?? []), ...added]);
  }
  const patch = [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`];
  const groups = [];
  for (const index of [...insertions.keys()].sort((a, b) => a - b)) {
    const start = Math.max(0, index - 2);
    const end = Math.min(lines.length - 2, index + 2);
    const last = groups.at(-1);
    if (last && last.end >= start - 1) last.end = end;
    else groups.push({ start, end });
  }
  let inserted = 0;
  for (const { start, end } of groups) {
    const body = [];
    for (let index = start; index <= end; index++) body.push(...(insertions.get(index) ?? []), ' ' + lines[index]);
    patch.push(`@@ -${start + 1},${end - start + 1} +${start + 1 + inserted},${body.length} @@`, ...body);
    inserted += body.length - (end - start + 1);
  }
  return patch.join('\n') + '\n';
}

function git(root, args, input) {
  return execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', root, ...args], {
    input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 4 * 1024 * 1024,
  });
}

function sourceFile(root, path) {
  let current = root;
  const parts = path.split('/');
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = lstatSync(current);
    if (index === parts.length - 1 ? !info.isFile() || info.nlink !== 1 : !info.isDirectory())
      throw Error(`Unsafe renderer source: ${path}`);
  }
  return current;
}

const normalize = (text) => text.replaceAll('\r\n', '\n');

export function rendererProbe(checkout, { variant = 'stock', apply = false } = {}) {
  if (!['stock', 'worker'].includes(variant)) throw Error('Expected stock or worker variant.');
  const root = realpathSync.native(checkout);
  const top = git(root, ['rev-parse', '--show-toplevel']).toString().trim();
  if (relative(root, realpathSync.native(top)) || git(root, ['rev-parse', 'HEAD']).toString().trim() !== enginePin)
    throw Error(`Expected a checkout root at Monolith ${enginePin}.`);
  if (apply) {
    const protectedRoot = lstatSync(reference, { throwIfNoEntry: false }) && realpathSync.native(reference);
    if (protectedRoot && !relative(root, protectedRoot)) throw Error('The pinned reference checkout is read-only.');
  }
  if (variant === 'worker' && workerMode(root).status !== 'already-applied')
    throw Error('Apply the existing ZoneM worker patch before probing the worker variant.');

  let patch = '';
  for (const path of rendererSources) {
    const pinned = git(root, ['show', `${enginePin}:${path}`]).toString('latin1');
    const expected = variant === 'worker' && workerSources.includes(path) ? transformWorkerSource(path, pinned) : pinned;
    const source = readFileSync(sourceFile(root, path), 'latin1');
    if (normalize(source) !== normalize(expected)) throw Error(`Renderer source differs from the expected ${variant} source: ${path}`);
    patch += filePatch(path, source, variant);
  }
  const bytes = Buffer.from(patch, 'latin1');
  const flags = ['apply', '--whitespace=nowarn'];
  git(root, [...flags, '--check', '-'], bytes);
  if (apply) git(root, [...flags, '-'], bytes);
  return { pin: enginePin, variant, applied: apply, files: rendererSources };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [checkout, variant, flag, ...extra] = process.argv.slice(2);
  if (!checkout || checkout.startsWith('-') || !['stock', 'worker'].includes(variant) || (flag && flag !== '--apply') || extra.length) {
    console.error('Usage: node native/renderer-worker.mjs CHECKOUT stock|worker [--apply]');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(rendererProbe(checkout, { variant, apply: flag === '--apply' }))); }
    catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
