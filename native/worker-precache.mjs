import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { enginePin, transformWorkerSource, workerMode } from './worker-mode.mjs';

export const marker = 'ZM_WORKER_PRECACHE_V1';
export const sourcePath = 'src/xrEngine/device.cpp';
const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));

const helpers = `extern ENGINE_API BOOL g_appLoaded;

namespace
{
enum class ZoneMPrecacheMode { Disabled, Control, Bypass };

ZoneMPrecacheMode GetZoneMPrecacheMode()
{
#if defined(STATIC_RENDERER_R4) && !defined(INGAME_EDITOR) && !defined(_EDITOR) && !defined(DEDICATED_SERVER)
    static const auto mode = [] {
        wchar_t setting[2] = {};
        if (IsZoneMWorkerMode() && GetEnvironmentVariableW(L"ZONEM_WORKER_PRECACHE", setting, 2) == 1)
        {
            if (setting[0] == L'0') return ZoneMPrecacheMode::Control;
            if (setting[0] == L'1') return ZoneMPrecacheMode::Bypass;
        }
        return ZoneMPrecacheMode::Disabled;
    }();
    return mode;
#else
    return ZoneMPrecacheMode::Disabled;
#endif
}

// Only the main thread updates this state in PreCache, End and on_idle.
u32 zoneMPrecachePlan = 0;
bool zoneMPrecacheDrewReadyFrame = false;

void ReportZoneMPrecache(ZoneMPrecacheMode mode, const char* event, u32 frame, u32 before, u32 after)
{
    Msg("${marker} ${enginePin} %s %s %u %u %u %u",
        mode == ZoneMPrecacheMode::Bypass ? "bypass" : "control", event,
        zoneMPrecachePlan, frame, before, after);
}

// The last tick and its renderer-dependent cleanup always run in End().
void AdvancePrecacheCountdown(u32& remaining)
{
    ::Sound->set_master_volume(0.f);
    --remaining;
}
}

`;

const edits = [
  ['void CRenderDevice::End(void)', helpers + 'void CRenderDevice::End(void)'],
  ['    bool load_finished = false;\n#endif // #ifdef INGAME_EDITOR\n\tif (dwPrecacheFrame)',
    `    bool load_finished = false;
#endif // #ifdef INGAME_EDITOR
\tconst u32 precacheBeforeEnd = dwPrecacheFrame;
\tif (dwPrecacheFrame)`],
  ['\t\t::Sound->set_master_volume(0.f);\n\t\tdwPrecacheFrame--;', '\t\tAdvancePrecacheCountdown(dwPrecacheFrame);'],
  ['\tm_pRender->End();\n\n# ifdef INGAME_EDITOR', `\tm_pRender->End();
\tconst auto precacheMode = GetZoneMPrecacheMode();
\tif (precacheBeforeEnd && precacheMode != ZoneMPrecacheMode::Disabled)
\t\tReportZoneMPrecache(precacheMode, "device", dwFrame, precacheBeforeEnd, dwPrecacheFrame);

# ifdef INGAME_EDITOR`],
  ['\tdwPrecacheFrame = dwPrecacheTotal = amount;', `\tconst u32 previousPrecache = dwPrecacheFrame;
\tdwPrecacheFrame = dwPrecacheTotal = amount;
\tconst auto precacheMode = GetZoneMPrecacheMode();
\tif (precacheMode != ZoneMPrecacheMode::Disabled)
\t{
\t\t++zoneMPrecachePlan;
\t\tzoneMPrecacheDrewReadyFrame = false;
\t\tReportZoneMPrecache(precacheMode, "plan", dwFrame, previousPrecache, amount);
\t}`],
  ['\tconst bool skipWorkerRender = worker && g_pGameLevel && g_pGameLevel->bReady && !dwPrecacheFrame;',
    `\tconst bool skipWorkerRender = worker && g_pGameLevel && g_pGameLevel->bReady && !dwPrecacheFrame;
\tconst auto precacheMode = GetZoneMPrecacheMode();
\tconst auto readyPrecache = [this] {
\t\treturn b_is_Active && g_appLoaded && g_pGameLevel && g_pGameLevel->bReady &&
\t\t\tg_loading_events.empty() && !Paused() && !IsMainMenuActive();
\t};
\tconst bool bypassPrecacheFrame = precacheMode == ZoneMPrecacheMode::Bypass &&
\t\tzoneMPrecacheDrewReadyFrame && dwPrecacheFrame > 1 && !g_bRendering && readyPrecache();
\tconst u32 precachePlanAtFrame = zoneMPrecachePlan;
\tconst u32 precacheAtFrame = dwPrecacheFrame;`],
  ['if (!skipWorkerRender && PCL_currentFrame)', 'if (!skipWorkerRender && !bypassPrecacheFrame && PCL_currentFrame)'],
  ['if (!skipWorkerRender && (Device.Paused() || IsMainMenuActive() || ps_framelimiter))',
    'if (!skipWorkerRender && !bypassPrecacheFrame && (Device.Paused() || IsMainMenuActive() || ps_framelimiter))'],
  ['    SetStreamlineMarker(sl::PCLMarker::eRenderSubmitStart);',
    '    if (!bypassPrecacheFrame) SetStreamlineMarker(sl::PCLMarker::eRenderSubmitStart);'],
  ['\tif (!skipWorkerRender && b_is_Active && Begin())',
    '\tif (!skipWorkerRender && !bypassPrecacheFrame && b_is_Active && Begin())'],
  ['\t\tEnd();\n\t}\n\telse\n\t\tframe_skipped = true;', `\t\tconst bool readyDevicePrecache = precacheMode == ZoneMPrecacheMode::Bypass &&
\t\t\tdwPrecacheFrame > 1 && readyPrecache();
\t\tconst u32 devicePrecachePlan = zoneMPrecachePlan;
\t\tEnd();
\t\tif (readyDevicePrecache && zoneMPrecachePlan == devicePrecachePlan)
\t\t\tzoneMPrecacheDrewReadyFrame = true;
\t}
\telse
\t\tframe_skipped = true;`],
  ['    SetStreamlineMarker(sl::PCLMarker::eRenderSubmitEnd);',
    '    if (!bypassPrecacheFrame) SetStreamlineMarker(sl::PCLMarker::eRenderSubmitEnd);'],
  ['\t\tg_pGamePersistent->OnFrameSkipped();\n\tif (record)', `\t\tg_pGamePersistent->OnFrameSkipped();
\t// Advance once after simulation tasks join. A transition gets the stock path on the next frame.
\tif (bypassPrecacheFrame && zoneMPrecachePlan == precachePlanAtFrame &&
\t\tdwPrecacheFrame == precacheAtFrame && !g_bRendering && readyPrecache())
\t{
\t\tAdvancePrecacheCountdown(dwPrecacheFrame);
\t\tReportZoneMPrecache(precacheMode, "cpu", dwFrame, precacheAtFrame, dwPrecacheFrame);
\t}
\tif (record)`],
  ['\tif (skipWorkerRender)\n\t{\n\t\tstatic bool announced', `\tif (bypassPrecacheFrame)
\t\tstd::this_thread::sleep_until(workerFrameStart + std::chrono::milliseconds(16));
\telse if (skipWorkerRender)
\t{\n\t\tstatic bool announced`],
];

const normalize = (text) => text.replaceAll('\r\n', '\n');

export function workerPrecache(checkout, { apply = false } = {}) {
  const root = realpathSync.native(checkout);
  const protectedRoot = lstatSync(reference, { throwIfNoEntry: false });
  if (apply && protectedRoot && !relative(root, realpathSync.native(reference)))
    throw Error('The pinned reference checkout is read-only.');

  for (const directory of ['src', 'src/xrEngine']) {
    if (!lstatSync(join(root, directory)).isDirectory()) throw Error('Unsafe worker precache source directory.');
  }
  const file = join(root, sourcePath);
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1) throw Error('Unsafe worker precache source file.');
  if (workerMode(root).status !== 'already-applied') throw Error('Apply the existing ZoneM worker patch first.');

  const pinned = execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', root, 'show', `${enginePin}:${sourcePath}`],
    { stdio: ['ignore', 'pipe', 'pipe'] }).toString('latin1');
  const original = readFileSync(file, 'latin1');
  if (normalize(original) !== normalize(transformWorkerSource(sourcePath, pinned)))
    throw Error('Worker precache source differs from the pinned worker source.');

  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  let output = original;
  for (const [anchor, replacement] of edits) {
    const exact = anchor.replaceAll('\n', eol);
    const index = original.indexOf(exact);
    if (index < 0 || original.indexOf(exact, index + exact.length) >= 0)
      throw Error(`Expected one worker precache anchor at ${anchor.split('\n')[0].trim()}.`);
    output = output.replace(exact, () => replacement.replaceAll('\n', eol));
  }

  if (apply) {
    const temporary = `${file}.zonem-worker-precache-${randomUUID()}.tmp`;
    const fd = openSync(temporary, 'wx', info.mode & 0o777);
    try {
      try { writeFileSync(fd, output, 'latin1'); }
      finally { closeSync(fd); }
      if (readFileSync(file, 'latin1') !== original) throw Error('Worker precache source changed during preflight.');
      renameSync(temporary, file);
    } finally {
      try { unlinkSync(temporary); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  return { pin: enginePin, file: sourcePath, applied: apply };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [checkout, flag, ...extra] = process.argv.slice(2);
  if (!checkout || checkout.startsWith('-') || (flag && flag !== '--apply') || extra.length) {
    console.error('Usage: node native/worker-precache.mjs CHECKOUT [--apply]');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(workerPrecache(checkout, { apply: flag === '--apply' }))); }
    catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
