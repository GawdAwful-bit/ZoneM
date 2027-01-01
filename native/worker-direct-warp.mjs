import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { enginePin } from './worker-mode.mjs';
import { marker as softwareMarker } from './worker-software.mjs';

export const marker = 'ZM_WORKER_DIRECT_WARP_V1';
export const sourcePath = 'src/Layers/xrRenderDX10/dx10HW.cpp';
const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const offscreenHash = '1f6c94831ca183d7d1cab1aec2c9eda55c8c9f2a7dedca14b0b13b15395a2dbc';
const normalize = source => source.replaceAll('\r\n', '\n');
const tag = `${marker} ${enginePin}`;

const createFlags = `    D3D_FEATURE_LEVEL pFeatureLevels[] = {
        D3D_FEATURE_LEVEL_11_1,
        D3D_FEATURE_LEVEL_11_0,
        // D3D_FEATURE_LEVEL_10_1,
        // D3D_FEATURE_LEVEL_10_0,
    };

    UINT create_device_flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT;
    if (Core.ParamsData.test(ECoreParams::dxgi_dbg)) {
        // enables d3d11 debug layer validation and output
        // viewable in VS debugger \`Output > Debug\` view or using a tool like Sysinternals DebugView
        create_device_flags |= D3D11_CREATE_DEVICE_DEBUG;
    }`;

const edits = [
  ['HRESULT GetZoneMDeviceAdapter(ID3D11Device* device, DXGI_ADAPTER_DESC1& desc)',
    'HRESULT GetZoneMDeviceAdapter(ID3D11Device* device, DXGI_ADAPTER_DESC1& desc, IDXGIAdapter1** retained = nullptr)'],
  ['    if (SUCCEEDED(result)) result = adapter1->GetDesc1(&desc);\n    _RELEASE(adapter1);', `    if (SUCCEEDED(result)) result = adapter1->GetDesc1(&desc);
    if (SUCCEEDED(result) && retained)
    {
        *retained = adapter1;
        adapter1 = nullptr;
    }
    _RELEASE(adapter1);`],
  ['    if (warp)\n        RequireZoneMSoftware(g_screenmode == 0 && !ps_r4_hdr10_on ? S_OK : E_INVALIDARG, "windowed-sdr-required");\n#endif\n    CreateD3D();', `    if (warp)
        RequireZoneMSoftware(g_screenmode == 0 && !ps_r4_hdr10_on ? S_OK : E_INVALIDARG, "windowed-sdr-required");

    // Keep one device request and use the same feature levels and flags in both WARP modes.
    const auto createDevice = [&](IDXGIAdapter* adapter, D3D_DRIVER_TYPE type, ID3D11Device** device, ID3D11DeviceContext** context)
    {
${createFlags.replace(/^ +/gm, '    $&')}
        return D3D11CreateDevice(adapter, type, nullptr, create_device_flags, pFeatureLevels,
            ARRAYSIZE(pFeatureLevels), D3D11_SDK_VERSION, device, &FeatureLevel, context);
    };
    wchar_t setting[2] = {};
    const bool measureDriver = offscreen && warp &&
        GetEnvironmentVariableW(L"ZONEM_WORKER_DIRECT_WARP", setting, 2) == 1 && (setting[0] == L'0' || setting[0] == L'1');
    const bool directWarp = measureDriver && setting[0] == L'1';
    ID3D11Device* device = nullptr;
    ID3D11DeviceContext* context = nullptr;
    if (directWarp)
    {
        RequireZoneMOffscreen(!m_pFactory && !m_pAdapter && !m_pOutput && !m_pSwapChain && !pDevice && !pContext
            ? S_OK : E_UNEXPECTED, "direct-warp-ownership");
        m_bUsePerfhud = false;
        m_SupportsVRR = false;
        Msg("${tag} %lu direct request", GetCurrentProcessId());
        RequireZoneMOffscreen(createDevice(nullptr, D3D_DRIVER_TYPE_WARP, &device, &context), "direct-warp-create");
        DXGI_ADAPTER_DESC1 actual{};
        RequireZoneMOffscreen(GetZoneMDeviceAdapter(device, actual, &m_pAdapter), "direct-warp-adapter");
        RequireZoneMOffscreen(m_pAdapter && (actual.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) ? S_OK : E_FAIL, "direct-warp-software");
    }
    else
#endif
        CreateD3D();`],
  [`${createFlags}

    // create device
    ID3D11Device* device = nullptr;
    ID3D11DeviceContext* context = nullptr;
    if (IsZoneMSoftwareExperiment())
        Msg("${softwareMarker} ${enginePin} %s device-request %s", warp ? "warp" : "control", warp ? "adapter-unknown" : "default-hardware");
    const HRESULT createResult = D3D11CreateDevice(
        warp ? m_pAdapter : nullptr,
        warp ? D3D_DRIVER_TYPE_UNKNOWN : D3D_DRIVER_TYPE_HARDWARE,
        nullptr,
        create_device_flags,
        pFeatureLevels,
        ARRAYSIZE(pFeatureLevels),
        D3D11_SDK_VERSION,
        &device,
        &FeatureLevel,
        &context);
    if (warp) RequireZoneMSoftware(createResult, "device-create");
    else R_CHK(createResult);`, `    if (!directWarp)
    {
        if (measureDriver) Msg("${tag} %lu control request", GetCurrentProcessId());
        if (IsZoneMSoftwareExperiment())
            Msg("${softwareMarker} ${enginePin} %s device-request %s", warp ? "warp" : "control", warp ? "adapter-unknown" : "default-hardware");
        const HRESULT createResult = createDevice(warp ? m_pAdapter : nullptr,
            warp ? D3D_DRIVER_TYPE_UNKNOWN : D3D_DRIVER_TYPE_HARDWARE, &device, &context);
        if (warp) RequireZoneMSoftware(createResult, "device-create");
        else R_CHK(createResult);
    }`],
  ['    R_CHK(device->QueryInterface(&pDevice));\n    R_CHK(context->QueryInterface(&pContext));', `    if (directWarp)
    {
        RequireZoneMOffscreen(device->QueryInterface(&pDevice), "direct-warp-device-interface");
        RequireZoneMOffscreen(context->QueryInterface(&pContext), "direct-warp-context-interface");
    }
    else
    {
        R_CHK(device->QueryInterface(&pDevice));
        R_CHK(context->QueryInterface(&pContext));
    }

    if (measureDriver)
    {
        RequireZoneMOffscreen(pDevice && pContext && m_pAdapter && !m_pOutput && !m_pSwapChain &&
            (directWarp ? !m_pFactory : !!m_pFactory) ? S_OK : E_FAIL, "direct-warp-device-state");
        Msg("${tag} %lu %s verified %u", GetCurrentProcessId(),
            directWarp ? "direct" : "control", m_pFactory ? 1u : 0u);
    }`],
];

function regularFile(root) {
  let file = root;
  const parts = sourcePath.split('/');
  for (const [index, part] of parts.entries()) {
    file = join(file, part);
    const info = lstatSync(file);
    if (index === parts.length - 1 ? !info.isFile() || info.nlink !== 1 : !info.isDirectory())
      throw Error(`Unsafe direct WARP source: ${sourcePath}`);
  }
  return file;
}

export function workerDirectWarp(checkout, { apply = false } = {}) {
  const root = realpathSync.native(checkout);
  if (apply && lstatSync(reference, { throwIfNoEntry: false }) && !relative(root, realpathSync.native(reference)))
    throw Error('The pinned reference checkout is read-only');
  const git = (...args) => execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', root, ...args],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).toString().trim();
  if (relative(root, realpathSync.native(git('rev-parse', '--show-toplevel'))) || git('rev-parse', 'HEAD') !== enginePin)
    throw Error(`Expected a checkout root at Monolith ${enginePin}`);
  const file = regularFile(root);
  const original = readFileSync(file, 'latin1');
  if (createHash('sha256').update(normalize(original), 'latin1').digest('hex') !== offscreenHash)
    throw Error('Expected the exact pinned offscreen worker hardware source');
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  let patched = original;
  for (const [anchor, replacement] of edits) {
    const exact = anchor.replaceAll('\n', eol);
    if (patched.split(exact).length !== 2) throw Error(`Expected one direct WARP anchor: ${anchor.split('\n')[0]}`);
    patched = patched.replace(exact, () => replacement.replaceAll('\n', eol));
  }
  if (apply) {
    const staged = `${file}.zonem-direct-warp-${randomUUID()}.new`;
    const fd = openSync(staged, 'wx');
    try {
      try { writeFileSync(fd, patched, 'latin1'); }
      finally { closeSync(fd); }
      if (readFileSync(regularFile(root), 'latin1') !== original) throw Error('Direct WARP source changed during preflight');
      renameSync(staged, file);
    } finally {
      if (lstatSync(staged, { throwIfNoEntry: false })) unlinkSync(staged);
    }
  }
  return { pin: enginePin, files: [sourcePath], applied: apply };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [checkout, flag, ...extra] = process.argv.slice(2);
  if (!checkout || checkout.startsWith('-') || (flag && flag !== '--apply') || extra.length) {
    console.error('Usage: node native/worker-direct-warp.mjs CHECKOUT [--apply]');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(workerDirectWarp(checkout, { apply: flag === '--apply' }))); }
    catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
