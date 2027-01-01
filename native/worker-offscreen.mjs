import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { enginePin, transformWorkerSource, workerSources } from './worker-mode.mjs';
import { marker as softwareMarker } from './worker-software.mjs';

export const marker = 'ZM_WORKER_OFFSCREEN_V1';
const tag = `${marker} ${enginePin}`;
const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const hw = 'src/Layers/xrRenderDX10/dx10HW.cpp';
const probe = 'src/Layers/xrRenderPC_R4/r2_test_hw.cpp';
const backend = 'src/Layers/xrRender/dxRenderDeviceRender.cpp';
const bus = 'src/Layers/xrRender/dxRenderDeviceRender_bus.cpp';
const render = 'src/Layers/xrRenderPC_R4/r4_R_render.cpp';
const combine = 'src/Layers/xrRenderPC_R4/r4_rendertarget_phase_combine.cpp';
// These are the exact LF-normalized outputs of worker-software.mjs at this pin.
const softwareHashes = new Map([
  [hw, 'e756188393bbc2ef37f92c7c59bdf1e797cccf2db399e806a7c35397f080b95c'],
  [probe, 'c1655100f859397231c3bfbb458455fc1527e7e7eabdab22c3d0a016d509d1c9'],
  ['src/Layers/xrRenderPC_R4/r4.cpp', '4066cae36ff0ecbe341ab387a1e4a31270c2e6ef856d3edaabee4e01e329d37c'],
  ['src/Layers/xrRender/xr_effgamma.cpp', 'a4e9f3c58c004fda0728ddee33f956d5d599677cd915ac84c4565bd0eefabd3b'],
]);
const precacheDeviceHash = 'd064e34e35b12659297493e2b95ae5862a053bf988d96f9b5f9f12f3e091ec04';
const offscreenDeclaration = 'extern bool IsZoneMOffscreenWorker();';
const colorDeclaration = 'extern ID3D11Texture2D* GetZoneMOffscreenColor();';

const edits = {
  [hw]: [
    ['bool IsZoneMSoftwareExperiment() { return ZoneMSoftwareMode() >= 0; }', `bool IsZoneMSoftwareExperiment() { return ZoneMSoftwareMode() >= 0; }

bool IsZoneMOffscreenWorker()
{
    static const bool enabled = [] {
        wchar_t setting[2] = {};
        return IsZoneMWorkerMode() && GetEnvironmentVariableW(L"ZONEM_WORKER_OFFSCREEN", setting, 2) == 1 && setting[0] == L'1';
    }();
    return enabled;
}

// Keep the reported mode, initial target and any reset on one private size.
static bool ZoneMCompactSurface(RECT& rect)
{
    static const bool enabled = [] {
        wchar_t setting[2] = {};
        return IsZoneMOffscreenWorker() && IsZoneMWarpWorker() &&
            GetEnvironmentVariableW(L"ZONEM_WORKER_SMALL_SURFACE", setting, 2) == 1 && setting[0] == L'1';
    }();
    if (!enabled) return false;
    rect = RECT{0, 0, 640, 360};
    return true;
}

void RequireZoneMOffscreen(HRESULT result, const char* stage)
{
    if (SUCCEEDED(result)) return;
    Msg("${tag} failure %s %08X", stage, static_cast<unsigned>(result));
    xrLogger::FlushLog();
    TerminateProcess(GetCurrentProcess(), 1);
    std::abort();
}

ID3D11Texture2D* GetZoneMOffscreenColor()
{
    RequireZoneMOffscreen(HW.pBaseRT && !HW.m_pSwapChain ? S_OK : E_POINTER, "color-view");
    ID3D11Resource* resource = nullptr;
    HW.pBaseRT->GetResource(&resource);
    RequireZoneMOffscreen(resource ? S_OK : E_POINTER, "color-resource");
    ID3D11Texture2D* color = nullptr;
    const HRESULT queried = resource->QueryInterface(IID_PPV_ARGS(&color));
    resource->Release();
    RequireZoneMOffscreen(queried, "color-texture-interface");
    return color;
}`],
    ['    if (warp)\n        RequireZoneMSoftware(g_screenmode == 0 && !ps_r4_hdr10_on ? S_OK : E_INVALIDARG, "windowed-sdr-required");',
      `    const bool offscreen = IsZoneMOffscreenWorker();
    if (offscreen) RequireZoneMOffscreen(warp ? S_OK : E_INVALIDARG, "warp-required");
    if (warp)
        RequireZoneMSoftware(g_screenmode == 0 && !ps_r4_hdr10_on ? S_OK : E_INVALIDARG, "windowed-sdr-required");`],
    ['        RequireZoneMSoftware(GetClientRect(_hw->m_hWnd, &rect) && rect.right > rect.left && rect.bottom > rect.top',
      '        RequireZoneMSoftware(ZoneMCompactSurface(rect) || (GetClientRect(_hw->m_hWnd, &rect) && rect.right > rect.left && rect.bottom > rect.top)'],
    ['void CHW::selectResolution(u32& dwWidth, u32& dwHeight, BOOL bWindowed)\n{\n    fill_vid_mode_list(this);',
      `void CHW::selectResolution(u32& dwWidth, u32& dwHeight, BOOL bWindowed)
{
    fill_vid_mode_list(this);
#ifdef USE_DX11
    RECT compact{};
    if (ZoneMCompactSurface(compact))
    {
        dwWidth = static_cast<u32>(compact.right);
        dwHeight = static_cast<u32>(compact.bottom);
        Log("${tag} small-surface");
        return;
    }
#endif`],
    ['    // create swapchain\n    if (warp)', `    // create swapchain only for presenting modes
    if (offscreen)
        RequireZoneMOffscreen(!m_pSwapChain ? S_OK : E_FAIL, "unexpected-swapchain");
    else if (warp)`],
    [`    if (IsZoneMSoftwareExperiment())\n        Msg("${softwareMarker} ${enginePin} %s chain-created %s"`,
      `    if (!offscreen && IsZoneMSoftwareExperiment())\n        Msg("${softwareMarker} ${enginePin} %s chain-created %s"`],
    ['    if (!is_windowed) {\n        m_pSwapChain->SetFullscreenState',
      '    if (m_pSwapChain && !is_windowed) {\n        m_pSwapChain->SetFullscreenState'],
    ['    DestroyD3D();\n\n#ifndef _EDITOR', `    DestroyD3D();
#ifdef USE_DX11
    if (IsZoneMOffscreenWorker()) Log("${tag} destroyed");
#endif

#ifndef _EDITOR`],
    ['    const HRESULT resized = m_pSwapChain->ResizeBuffers(cd.BufferCount, cd.Width, cd.Height, cd.Format, flags);\n    if (warp) RequireZoneMSoftware(resized, "resize-windowed-chain");\n    else CHK_DX(resized);',
      `    if (!IsZoneMOffscreenWorker())
    {
        const HRESULT resized = m_pSwapChain->ResizeBuffers(cd.BufferCount, cd.Width, cd.Height, cd.Format, flags);
        if (warp) RequireZoneMSoftware(resized, "resize-windowed-chain");
        else CHK_DX(resized);
    }`],
    [`    ID3DTexture2D* pBuffer;
\tR = m_pSwapChain->GetBuffer(0, __uuidof( ID3DTexture2D), (LPVOID*)&pBuffer);
    R_CHK(R);

    R = pDevice->CreateRenderTargetView(pBuffer, NULL, &pBaseRT);
    pBuffer->Release();
    R_CHK(R);`, `    ID3DTexture2D* pBuffer = nullptr;
#ifdef USE_DX11
    const bool offscreen = IsZoneMOffscreenWorker();
    if (offscreen)
    {
        RequireZoneMOffscreen(!m_pSwapChain && sd.Width && sd.Height && sd.Format == DXGI_FORMAT_R8G8B8A8_UNORM
            ? S_OK : E_INVALIDARG, "target-descriptor");
        D3D11_TEXTURE2D_DESC color{};
        color.Width = sd.Width;
        color.Height = sd.Height;
        color.Format = sd.Format;
        color.MipLevels = 1;
        color.ArraySize = 1;
        color.SampleDesc.Count = 1;
        color.Usage = D3D11_USAGE_DEFAULT;
        color.BindFlags = D3D11_BIND_RENDER_TARGET;
        RequireZoneMOffscreen(pDevice->CreateTexture2D(&color, nullptr, &pBuffer), "create-color");
    }
    else
#endif
    {
        R = m_pSwapChain->GetBuffer(0, __uuidof(ID3DTexture2D), (LPVOID*)&pBuffer);
        R_CHK(R);
    }

    R = pDevice->CreateRenderTargetView(pBuffer, NULL, &pBaseRT);
    pBuffer->Release();
#ifdef USE_DX11
    if (offscreen) RequireZoneMOffscreen(R, "create-color-view");
    else
#endif
        R_CHK(R);`],
    ['    R_CHK(R);\n\n    //\tCreate Depth/stencil view', `#ifdef USE_DX11
    if (offscreen) RequireZoneMOffscreen(R, "create-depth");
    else
#endif
        R_CHK(R);

    //\tCreate Depth/stencil view`],
    ['    R_CHK(R);\n\n    pDepthStencil->Release();', `#ifdef USE_DX11
    if (offscreen)
    {
        RequireZoneMOffscreen(R, "create-depth-view");
        Msg("${tag} target %u %u", sd.Width, sd.Height);
    }
    else
#endif
        R_CHK(R);

    pDepthStencil->Release();`],
  ],
  [probe]: [
    ['bool TestDX11Present()\n{', `${offscreenDeclaration}
extern void RequireZoneMOffscreen(HRESULT result, const char* stage);

bool TestDX11Present()
{
    if (IsZoneMOffscreenWorker())
    {
        RequireZoneMOffscreen(IsZoneMWarpWorker() ? S_OK : E_INVALIDARG, "warp-required");
        Log("${tag} capability-skipped");
        return true;
    }`],
  ],
  [backend]: [
    ['bool ScreenshotPending();', `#ifdef USE_DX11
${offscreenDeclaration}
extern void RequireZoneMOffscreen(HRESULT result, const char* stage);
#endif

bool ScreenshotPending();`],
    ['\tHW.Validate();\n#if defined(USE_DX10) || defined(USE_DX11)', `\tHW.Validate();
#ifdef USE_DX11
    if (IsZoneMOffscreenWorker())
    {
        RequireZoneMOffscreen(HW.pDevice && !HW.m_pSwapChain ? S_OK : E_FAIL, "device-state");
        RequireZoneMOffscreen(HW.pDevice->GetDeviceRemovedReason(), "device-removed");
        return dsOK;
    }
#endif
#if defined(USE_DX10) || defined(USE_DX11)`],
    ['\tif (!Device.m_SecondViewport.IsSVPFrame() && !Device.m_SecondViewport.isCamReady) {',
      '\tif (\n#ifdef USE_DX11\n        !IsZoneMOffscreenWorker() &&\n#endif\n        !Device.m_SecondViewport.IsSVPFrame() && !Device.m_SecondViewport.isCamReady) {'],
    ['\tbus_readback_poll();\n#endif', `\tbus_readback_poll();
    if (IsZoneMOffscreenWorker())
    {
        RequireZoneMOffscreen(!HW.m_pSwapChain ? S_OK : E_FAIL, "frame-end-swapchain");
        static const bool reported = [] { Log("${tag} frame-end"); return true; }();
        (void)reported;
    }
#endif`],
    ['    if (hTargetMon == NULL)', '#ifdef USE_DX11\n    if (IsZoneMOffscreenWorker()) return false;\n#endif\n    if (hTargetMon == NULL)'],
  ],
  [bus]: [
    ['// copies the block of every armed lane reading this source, null reads the back buffer',
      `${offscreenDeclaration}\n${colorDeclaration}\n\n// copies the block of every armed lane reading this source, null reads the back buffer`],
    ['\tif (first < lanes.size() && !res && SUCCEEDED(HW.m_pSwapChain->GetBuffer(0, __uuidof(ID3DTexture2D), (LPVOID*)&buffer)))\n\t\tres = buffer;',
      `\tif (first < lanes.size() && !res)
\t{
\t\tif (IsZoneMOffscreenWorker()) res = buffer = GetZoneMOffscreenColor();
\t\telse if (SUCCEEDED(HW.m_pSwapChain->GetBuffer(0, __uuidof(ID3DTexture2D), (LPVOID*)&buffer)))
\t\t\tres = buffer;
\t}`],
  ],
  [render]: [
    ['void CRender::RenderToTarget(RRT target)', `${offscreenDeclaration}\n${colorDeclaration}\n\nvoid CRender::RenderToTarget(RRT target)`],
    ['\tID3DTexture2D* pBuffer = nullptr;\n\tHW.m_pSwapChain->GetBuffer(0, __uuidof(ID3D11Texture2D), (LPVOID*)&pBuffer);',
      `\tID3DTexture2D* pBuffer = nullptr;
\tif (IsZoneMOffscreenWorker()) pBuffer = GetZoneMOffscreenColor();
\telse HW.m_pSwapChain->GetBuffer(0, __uuidof(ID3D11Texture2D), (LPVOID*)&pBuffer);`],
  ],
  [combine]: [
    ['void CRenderTarget::DoAsyncScreenshot()', `${offscreenDeclaration}\n${colorDeclaration}\n\nvoid CRenderTarget::DoAsyncScreenshot()`],
    ['\t\thr = HW.m_pSwapChain->GetBuffer(0, __uuidof( ID3D10Texture2D), (LPVOID*)&pBuffer);',
      `\t\tif (IsZoneMOffscreenWorker()) pBuffer = GetZoneMOffscreenColor();
\t\telse hr = HW.m_pSwapChain->GetBuffer(0, __uuidof( ID3D10Texture2D), (LPVOID*)&pBuffer);`],
  ],
};

export const offscreenSources = Object.freeze(Object.keys(edits));
const normalize = (source) => source.replaceAll('\r\n', '\n');

function regularSource(root, path) {
  const parts = path.split('/');
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = lstatSync(current);
    if (index === parts.length - 1 ? !info.isFile() || info.nlink !== 1 : !info.isDirectory())
      throw Error(`Unsafe worker offscreen source: ${path}`);
  }
  return current;
}

function replaceSources(changes) {
  const token = randomUUID();
  const staged = [];
  const replaced = [];
  const temporary = [];
  let keepBackups = false;
  try {
    for (const { file, source, patched } of changes) {
      const next = `${file}.zonem-offscreen-${token}.new`;
      const backup = `${file}.zonem-offscreen-${token}.old`;
      for (const [path, content] of [[next, patched], [backup, source]]) {
        const fd = openSync(path, 'wx');
        temporary.push(path);
        try { writeFileSync(fd, content, 'latin1'); }
        finally { closeSync(fd); }
      }
      staged.push({ file, source, next, backup });
    }
    for (const item of staged) {
      if (readFileSync(item.file, 'latin1') !== item.source) throw Error('Engine source changed during preflight.');
    }
    for (const item of staged) {
      renameSync(item.next, item.file);
      replaced.push(item);
    }
  } catch (error) {
    const failures = [];
    for (const item of replaced.reverse()) {
      try { renameSync(item.backup, item.file); }
      catch (failure) { failures.push(failure); }
    }
    if (failures.length) {
      keepBackups = true;
      throw new AggregateError([error, ...failures], `Rollback failed. Backups end in .zonem-offscreen-${token}.old.`);
    }
    throw error;
  } finally {
    if (!keepBackups) for (const path of temporary) {
      try { unlinkSync(path); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
}

export function workerOffscreen(checkout, { apply = false } = {}) {
  const root = realpathSync.native(checkout);
  if (apply && lstatSync(reference, { throwIfNoEntry: false }) && !relative(root, realpathSync.native(reference)))
    throw Error('The pinned reference checkout is read-only.');
  const git = (...args) => execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', root, ...args],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  const top = git('rev-parse', '--show-toplevel').toString().trim();
  if (relative(root, realpathSync.native(top)) || git('rev-parse', 'HEAD').toString().trim() !== enginePin)
    throw Error(`Expected a checkout root at Monolith ${enginePin}.`);

  const changes = [];
  for (const path of new Set([...softwareHashes.keys(), ...workerSources, ...offscreenSources])) {
    const file = regularSource(root, path);
    const source = readFileSync(file, 'latin1');
    const normalized = normalize(source);
    const hash = createHash('sha256').update(normalized, 'latin1').digest('hex');
    if (softwareHashes.has(path)) {
      if (hash !== softwareHashes.get(path)) throw Error(`Apply the pinned worker software patch first or restore drift: ${path}`);
    } else if (path !== 'src/xrEngine/device.cpp' || hash !== precacheDeviceHash) {
      const pinned = git('show', `${enginePin}:${path}`).toString('latin1');
      const expected = workerSources.includes(path) ? transformWorkerSource(path, pinned) : pinned;
      if (normalized !== normalize(expected)) throw Error(`Worker offscreen source differs from the pin: ${path}`);
    }

    if (!Object.hasOwn(edits, path)) continue;
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    let patched = source;
    for (const [anchor, replacement] of edits[path]) {
      const exact = anchor.replaceAll('\n', eol);
      if (source.split(exact).length !== 2) throw Error(`Expected one offscreen anchor in ${path}: ${anchor.split('\n')[0]}`);
      patched = patched.replace(exact, () => replacement.replaceAll('\n', eol));
    }
    changes.push({ file, source, patched });
  }
  if (apply) replaceSources(changes);
  return { pin: enginePin, files: offscreenSources, applied: apply };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [checkout, flag, ...extra] = process.argv.slice(2);
  if (!checkout || checkout.startsWith('-') || (flag && flag !== '--apply') || extra.length) {
    console.error('Usage: node native/worker-offscreen.mjs CHECKOUT [--apply]');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(workerOffscreen(checkout, { apply: flag === '--apply' }))); }
    catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
