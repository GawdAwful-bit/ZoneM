import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { enginePin, transformWorkerSource, workerSources } from './worker-mode.mjs';

export const marker = 'ZM_WORKER_SOFTWARE_V1';
const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const hw = 'src/Layers/xrRenderDX10/dx10HW.cpp';
const probe = 'src/Layers/xrRenderPC_R4/r2_test_hw.cpp';
const renderer = 'src/Layers/xrRenderPC_R4/r4.cpp';
const gamma = 'src/Layers/xrRender/xr_effgamma.cpp';
const tag = `${marker} ${enginePin}`;
// Exact LF-normalized output of the optional worker-precache transformer on this worker pin.
const precacheDeviceHash = 'd064e34e35b12659297493e2b95ae5862a053bf988d96f9b5f9f12f3e091ec04';

const declarations = `#ifdef USE_DX11
namespace
{
int ZoneMSoftwareMode()
{
    static const int mode = [] {
        wchar_t setting[2] = {};
        if (IsZoneMWorkerMode() && GetEnvironmentVariableW(L"ZONEM_WORKER_SOFTWARE", setting, 2) == 1)
        {
            if (setting[0] == L'0') return 0;
            if (setting[0] == L'1') return 1;
        }
        return -1;
    }();
    return mode;
}

void RequireZoneMSoftware(HRESULT result, const char* stage)
{
    if (SUCCEEDED(result)) return;
    Msg("${tag} warp failure %s %08X", stage, static_cast<unsigned>(result));
    xrLogger::FlushLog();
    TerminateProcess(GetCurrentProcess(), 1);
    std::abort();
}

HRESULT GetZoneMDeviceAdapter(ID3D11Device* device, DXGI_ADAPTER_DESC1& desc)
{
    if (!device) return E_POINTER;
    IDXGIDevice* dxgi = nullptr;
    IDXGIAdapter* adapter = nullptr;
    IDXGIAdapter1* adapter1 = nullptr;
    HRESULT result = device->QueryInterface(IID_PPV_ARGS(&dxgi));
    if (SUCCEEDED(result)) result = dxgi->GetAdapter(&adapter);
    if (SUCCEEDED(result)) result = adapter->QueryInterface(IID_PPV_ARGS(&adapter1));
    if (SUCCEEDED(result)) result = adapter1->GetDesc1(&desc);
    _RELEASE(adapter1);
    _RELEASE(adapter);
    _RELEASE(dxgi);
    return result;
}
}

bool IsZoneMWarpWorker() { return ZoneMSoftwareMode() == 1; }
bool IsZoneMSoftwareExperiment() { return ZoneMSoftwareMode() >= 0; }
#endif

`;

const edits = {
  [hw]: [
    ['# include <dxgi1_5.h>', '# include <dxgi1_5.h>\n# include <cstdlib>'],
    ['CHW HW;', declarations + 'CHW HW;'],
    ['    R_CHK(CreateDXGIFactory2(0, IID_PPV_ARGS(&m_pFactory)));', `    const bool warp = IsZoneMWarpWorker();
    if (warp)
        RequireZoneMSoftware(CreateDXGIFactory2(0, IID_PPV_ARGS(&m_pFactory)), "factory-create");
    else
        R_CHK(CreateDXGIFactory2(0, IID_PPV_ARGS(&m_pFactory)));`],
    ['    m_bUsePerfhud = false;', `    m_bUsePerfhud = false;
#ifdef USE_DX11
    if (warp)
    {
        IDXGIFactory4* factory4 = nullptr;
        RequireZoneMSoftware(m_pFactory->QueryInterface(IID_PPV_ARGS(&factory4)), "factory4");
        const HRESULT result = factory4->EnumWarpAdapter(IID_PPV_ARGS(&m_pAdapter));
        _RELEASE(factory4);
        RequireZoneMSoftware(result, "enum-warp-adapter");
        DXGI_ADAPTER_DESC1 desc{};
        RequireZoneMSoftware(m_pAdapter->GetDesc1(&desc), "warp-adapter-description");
        RequireZoneMSoftware((desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) ? S_OK : E_FAIL, "warp-software-flag");
        m_SupportsVRR = false;
        Log("${tag} warp adapter software no-output");
        return;
    }
#endif`],
    ['    m_move_window = move_window;\n    CreateD3D();', `    m_move_window = move_window;
#ifdef USE_DX11
    const bool warp = IsZoneMWarpWorker();
    if (warp)
        RequireZoneMSoftware(g_screenmode == 0 && !ps_r4_hdr10_on ? S_OK : E_INVALIDARG, "windowed-sdr-required");
#endif
    CreateD3D();`],
    ['    sd.Flags       = DXGI_SWAP_CHAIN_FLAG_ALLOW_MODE_SWITCH;', `    sd.Flags       = DXGI_SWAP_CHAIN_FLAG_ALLOW_MODE_SWITCH;
#ifdef USE_DX11
    if (warp) sd.Flags = 0;
#endif`],
    [`    ID3D11Device* device;
    ID3D11DeviceContext* context;
    R_CHK(D3D11CreateDevice(
        nullptr,
        D3D_DRIVER_TYPE_HARDWARE,
        nullptr,
        create_device_flags,
        pFeatureLevels,
        ARRAYSIZE(pFeatureLevels),
        D3D11_SDK_VERSION,
        &device,
        &FeatureLevel,
        &context));`, `    ID3D11Device* device = nullptr;
    ID3D11DeviceContext* context = nullptr;
    if (IsZoneMSoftwareExperiment())
        Msg("${tag} %s device-request %s", warp ? "warp" : "control", warp ? "adapter-unknown" : "default-hardware");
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
    else R_CHK(createResult);

    if (IsZoneMSoftwareExperiment())
    {
        DXGI_ADAPTER_DESC1 selected{};
        DXGI_ADAPTER_DESC1 actual{};
        const HRESULT described = GetZoneMDeviceAdapter(device, actual);
        if (warp)
        {
            RequireZoneMSoftware(described, "device-adapter-description");
            RequireZoneMSoftware(m_pAdapter->GetDesc1(&selected), "selected-adapter-description");
            const bool matches = (actual.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) &&
                actual.AdapterLuid.HighPart == selected.AdapterLuid.HighPart &&
                actual.AdapterLuid.LowPart == selected.AdapterLuid.LowPart;
            RequireZoneMSoftware(matches ? S_OK : E_FAIL, "device-adapter-mismatch");
        }
        const char* kind = FAILED(described) ? "unknown" :
            (actual.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) ? "software" : "hardware";
        Msg("${tag} %s device-created %s %04X", warp ? "warp" : "control", kind, static_cast<unsigned>(FeatureLevel));
    }`],
    ['    R_CHK(m_pFactory->CreateSwapChainForHwnd(pDevice, m_hWnd, &sd, &sd_fullscreen, NULL, &m_pSwapChain));',
      `    if (warp)
    {
        RequireZoneMSoftware(m_pFactory->CreateSwapChainForHwnd(pDevice, m_hWnd, &sd, nullptr, nullptr, &m_pSwapChain), "windowed-chain");
        RequireZoneMSoftware(m_pFactory->MakeWindowAssociation(m_hWnd, DXGI_MWA_NO_ALT_ENTER), "window-association");
    }
    else
        R_CHK(m_pFactory->CreateSwapChainForHwnd(pDevice, m_hWnd, &sd, &sd_fullscreen, NULL, &m_pSwapChain));
    if (IsZoneMSoftwareExperiment())
        Msg("${tag} %s chain-created %s", warp ? "warp" : "control", bWindowed ? "windowed" : "fullscreen");`],
    ['    IDXGISwapChain3* swapchain3;', '    if (!warp)\n    {\n    IDXGISwapChain3* swapchain3;'],
    ['    _RELEASE(swapchain3);', '    _RELEASE(swapchain3);\n    }'],
    ['    cd_fs.Windowed = bWindowed;', `    const bool warp = IsZoneMWarpWorker();
    if (warp) RequireZoneMSoftware(g_screenmode == 0 && !ps_r4_hdr10_on ? S_OK : E_INVALIDARG, "reset-windowed-sdr-required");
    cd_fs.Windowed = bWindowed;`],
    ['    m_pSwapChain->SetFullscreenState(!bWindowed, bWindowed ? NULL : m_pOutput);',
      '#ifdef USE_DX11\n    if (!warp)\n#endif\n    m_pSwapChain->SetFullscreenState(!bWindowed, bWindowed ? NULL : m_pOutput);'],
    ['    CHK_DX(m_pSwapChain->ResizeTarget(&mode));', '    if (!warp) CHK_DX(m_pSwapChain->ResizeTarget(&mode));'],
    ['    UINT flags = DXGI_SWAP_CHAIN_FLAG_ALLOW_MODE_SWITCH;\n    if (m_SupportsVRR)',
      '    UINT flags = warp ? 0 : DXGI_SWAP_CHAIN_FLAG_ALLOW_MODE_SWITCH;\n    if (m_SupportsVRR)'],
    [`    CHK_DX(m_pSwapChain->ResizeBuffers(
        cd.BufferCount,
        cd.Width,
        cd.Height,
        cd.Format,
        flags));`, `    const HRESULT resized = m_pSwapChain->ResizeBuffers(cd.BufferCount, cd.Width, cd.Height, cd.Format, flags);
    if (warp) RequireZoneMSoftware(resized, "resize-windowed-chain");
    else CHK_DX(resized);`],
    ['    VERIFY(_hw->m_pOutput);', `#ifdef USE_DX11
    if (IsZoneMWarpWorker())
    {
        RECT rect{};
        RequireZoneMSoftware(GetClientRect(_hw->m_hWnd, &rect) && rect.right > rect.left && rect.bottom > rect.top
            ? S_OK : E_FAIL, "window-client-size");
        string32 windowMode;
        xr_sprintf(windowMode, sizeof(windowMode), "%ldx%ld", rect.right - rect.left, rect.bottom - rect.top);
        vid_mode_token = xr_alloc<xr_token>(2);
        vid_mode_token[0].id = 0;
        vid_mode_token[0].name = xr_strdup(windowMode);
        vid_mode_token[1].id = -1;
        vid_mode_token[1].name = nullptr;
        return;
    }
#endif
    VERIFY(_hw->m_pOutput);`],
  ],
  [probe]: [
    ['bool TestDX11Present()', `extern bool IsZoneMWarpWorker();
extern bool IsZoneMSoftwareExperiment();

bool TestDX11Present()`],
    ['\thr = pD3D11CreateDeviceAndSwapChain(NULL, D3D_DRIVER_TYPE_HARDWARE, NULL, 0, pFeatureLevels, 1,',
      `\tconst bool warp = IsZoneMWarpWorker();
\tif (IsZoneMSoftwareExperiment())
\t\tMsg("${tag} %s capability-request %s", warp ? "warp" : "control", warp ? "warp-driver" : "default-hardware");
\thr = pD3D11CreateDeviceAndSwapChain(NULL, warp ? D3D_DRIVER_TYPE_WARP : D3D_DRIVER_TYPE_HARDWARE, NULL, 0, pFeatureLevels, 1,`],
  ],
  [renderer]: [
    ['#include "NGXWrapper.h"', '#include "NGXWrapper.h"\n\nextern bool IsZoneMWarpWorker();'],
    ['    if (o.ssfx_core && o.dx10_msaa == 0)\n    {\n        g_SLWrapper.SL_Init();',
      '    if (!IsZoneMWarpWorker() && o.ssfx_core && o.dx10_msaa == 0)\n    {\n        g_SLWrapper.SL_Init();'],
  ],
  [gamma]: [
    ['#if defined(USE_DX10) || defined(USE_DX11)\n\nvoid CGammaControl::Update()\n{',
      `#if defined(USE_DX10) || defined(USE_DX11)

#ifdef USE_DX11
extern bool IsZoneMWarpWorker();
#endif

void CGammaControl::Update()
{
#ifdef USE_DX11
    // Desktop gamma is output state. This windowed SDR device has no selected output.
    if (IsZoneMWarpWorker()) return;
#endif`],
  ],
};

export const softwareSources = Object.freeze(Object.keys(edits));
const normalize = (source) => source.replaceAll('\r\n', '\n');

function regularSource(root, path) {
  const parts = path.split('/');
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = lstatSync(current);
    if (index === parts.length - 1 ? !info.isFile() || info.nlink !== 1 : !info.isDirectory())
      throw Error(`Unsafe worker software source: ${path}`);
  }
  return current;
}

function replaceSources(changes) {
  const token = randomUUID();
  const pending = [];
  const replaced = [];
  const temporary = [];
  let rollbackFailed = false;
  try {
    for (const { file, source, patched } of changes) {
      const staged = `${file}.zonem-warp-${token}.new`;
      const backup = `${file}.zonem-warp-${token}.old`;
      for (const [name, contents] of [[staged, patched], [backup, source]]) {
        const fd = openSync(name, 'wx');
        temporary.push(name);
        try { writeFileSync(fd, contents, 'latin1'); }
        finally { closeSync(fd); }
      }
      pending.push({ staged, backup, file, source });
    }
    for (const entry of pending) {
      if (readFileSync(entry.file, 'latin1') !== entry.source) throw Error('Engine source changed during preflight.');
    }
    for (const entry of pending) {
      renameSync(entry.staged, entry.file);
      replaced.push(entry);
    }
  } catch (error) {
    const failures = [];
    for (const entry of replaced.reverse()) {
      try { renameSync(entry.backup, entry.file); }
      catch (failure) { failures.push(failure); }
    }
    if (failures.length) {
      rollbackFailed = true;
      throw new AggregateError([error, ...failures], `Software patch rollback failed. Backups have suffix .zonem-warp-${token}.old.`);
    }
    throw error;
  } finally {
    if (!rollbackFailed) for (const file of temporary) {
      try { unlinkSync(file); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
}

export function workerSoftware(checkout, { apply = false } = {}) {
  const root = realpathSync.native(checkout);
  if (apply && lstatSync(reference, { throwIfNoEntry: false }) && !relative(root, realpathSync.native(reference)))
    throw Error('The pinned reference checkout is read-only.');
  const git = (...args) => execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', root, ...args],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  const top = git('rev-parse', '--show-toplevel').toString().trim();
  if (relative(root, realpathSync.native(top)) || git('rev-parse', 'HEAD').toString().trim() !== enginePin)
    throw Error(`Expected a checkout root at Monolith ${enginePin}.`);

  const changes = [];
  for (const path of new Set([...workerSources, ...softwareSources])) {
    const file = regularSource(root, path);
    const pinned = git('show', `${enginePin}:${path}`).toString('latin1');
    const workerFile = workerSources.includes(path);
    const expected = workerFile ? transformWorkerSource(path, pinned) : pinned;
    const source = readFileSync(file, 'latin1');
    const normalized = normalize(source);
    const isPrecacheDevice = path === 'src/xrEngine/device.cpp' &&
      createHash('sha256').update(normalized, 'latin1').digest('hex') === precacheDeviceHash;
    if (normalized !== normalize(expected) && !isPrecacheDevice)
      throw Error(`Worker software source differs from the pin: ${path}. Apply the existing ZoneM worker patch first.`);
    if (!Object.hasOwn(edits, path)) continue;

    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    let patched = source;
    for (const [anchor, replacement] of edits[path]) {
      const exact = anchor.replaceAll('\n', eol);
      if (source.split(exact).length !== 2) throw Error(`Expected one worker software anchor in ${path}: ${anchor.split('\n')[0]}`);
      patched = patched.replace(exact, () => replacement.replaceAll('\n', eol));
    }
    changes.push({ file, source, patched });
  }
  if (apply) replaceSources(changes);
  return { pin: enginePin, files: softwareSources, applied: apply };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [checkout, flag, ...extra] = process.argv.slice(2);
  if (!checkout || checkout.startsWith('-') || (flag && flag !== '--apply') || extra.length) {
    console.error('Usage: node native/worker-software.mjs CHECKOUT [--apply]');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(workerSoftware(checkout, { apply: flag === '--apply' }))); }
    catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
