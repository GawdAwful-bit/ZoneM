import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { enginePin, transformWorkerSource, workerMode } from './worker-mode.mjs';

export const marker = 'ZM_RENDERER_SKIP_V1';
export const counters = Object.freeze([
  'updates', 'joins', 'begins', 'ends', 'dispatches', 'steadyDraws', 'steadySkips',
  'precacheTicks', 'precacheCompletions', 'loadPumps',
]);

const sourcePath = 'src/xrEngine/device.cpp';
const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const declarations = `namespace
{
enum class ZoneMRendererSkipMode { Disabled, Observe, Skip };

ZoneMRendererSkipMode GetZoneMRendererSkipMode()
{
#if defined(STATIC_RENDERER_R4) && !defined(INGAME_EDITOR) && !defined(_EDITOR) && !defined(DEDICATED_SERVER)
    static const auto mode = [] {
        wchar_t value[2] = {};
        if (IsZoneMWorkerMode() && GetEnvironmentVariableW(L"ZONEM_RENDERER_SKIP", value, 2) == 1)
        {
            if (value[0] == L'0') return ZoneMRendererSkipMode::Observe;
            if (value[0] == L'1') return ZoneMRendererSkipMode::Skip;
        }
        return ZoneMRendererSkipMode::Disabled;
    }();
    return mode;
#else
    return ZoneMRendererSkipMode::Disabled;
#endif
}

// These counters are only touched by render-device callbacks on the main thread.
struct ZoneMRendererSkipCounters
{
${counters.map((name) => `    unsigned long long ${name} = 0;`).join('\n')}
};
ZoneMRendererSkipCounters zoneMRendererCounters;

void ReportZoneMRendererSkip(ZoneMRendererSkipMode mode, const char* phase)
{
    const auto& counts = zoneMRendererCounters;
    Msg("${marker} ${enginePin} %s %s${' %llu'.repeat(counters.length)}",
        mode == ZoneMRendererSkipMode::Skip ? "skip" : "observe", phase,
        ${counters.slice(0, 5).map((name) => `counts.${name}`).join(', ')},
        ${counters.slice(5).map((name) => `counts.${name}`).join(', ')});
}
}

`;

const edits = [
  ['ENGINE_API CRenderDevice Device;', declarations + 'ENGINE_API CRenderDevice Device;'],
  ['\t\tdwPrecacheFrame--;', `\t\tdwPrecacheFrame--;
\t\tif (GetZoneMRendererSkipMode() != ZoneMRendererSkipMode::Disabled)
\t\t\t++zoneMRendererCounters.precacheTicks;`],
  ['\t\t\tMemory.mem_compact();', `\t\t\tMemory.mem_compact();
\t\t\tif (GetZoneMRendererSkipMode() != ZoneMRendererSkipMode::Disabled)
\t\t\t\t++zoneMRendererCounters.precacheCompletions;`],
  ['\tconst bool worker = IsZoneMWorkerMode();', `\tconst bool worker = IsZoneMWorkerMode();
\tconst auto renderExperiment = GetZoneMRendererSkipMode();
\tconst bool measureRender = renderExperiment != ZoneMRendererSkipMode::Disabled;`],
  ['\t\tpApp->LoadDraw();\n\t\treturn;', `\t\tpApp->LoadDraw();
\t\tif (measureRender) ++zoneMRendererCounters.loadPumps;
\t\treturn;`],
  ['\tFrameMove();\n\tconst bool record', `\tFrameMove();
\tif (measureRender) ++zoneMRendererCounters.updates;
\tconst bool record`],
  ['\tconst bool skipWorkerRender = worker && g_pGameLevel && g_pGameLevel->bReady && !dwPrecacheFrame;', `\tconst bool workerSteady = worker && g_pGameLevel && g_pGameLevel->bReady && !dwPrecacheFrame;
\tconst bool skipWorkerRender = !measureRender && workerSteady;
\tconst bool experimentalSteady = measureRender && workerSteady && g_loading_events.empty();
\tconst bool paceWorker = skipWorkerRender || experimentalSteady;`],
  ['if (!skipWorkerRender && PCL_currentFrame)', 'if (!paceWorker && PCL_currentFrame)'],
  ['if (!skipWorkerRender && (Device.Paused() || IsMainMenuActive() || ps_framelimiter))',
    'if (!paceWorker && (Device.Paused() || IsMainMenuActive() || ps_framelimiter))'],
  [`\t\tSTART_PROFILE("Process seqRender", PROF_CAT(Rendering));
\t\tseqRender.Process(rp_Render);
\t\tSTOP_PROFILE;

\t\tif (psDeviceFlags.test(rsCameraPos) || psDeviceFlags.test(rsStatistic) || Statistic->errors.size())
\t\t{
\t\t\tPROF_EVENT("Draw statistics", PROF_CAT(Debug));
\t\t\tRENDER_SCOPE(stats);
\t\t\tStatistic->Show();
\t\t}

\t\tEnd();`, `\t\tif (measureRender) ++zoneMRendererCounters.begins;
\t\tconst bool steadyDispatch = experimentalSteady && g_pGameLevel && g_pGameLevel->bReady &&
\t\t\t!dwPrecacheFrame && g_loading_events.empty() && !Device.Paused() && !IsMainMenuActive();
\t\tif (steadyDispatch && renderExperiment == ZoneMRendererSkipMode::Skip)
\t\t{
\t\t\t++zoneMRendererCounters.steadySkips;
\t\t\tframe_skipped = true;
\t\t}
\t\telse
\t\t{
\t\t\tSTART_PROFILE("Process seqRender", PROF_CAT(Rendering));
\t\t\tseqRender.Process(rp_Render);
\t\t\tSTOP_PROFILE;
\t\t\tif (measureRender)
\t\t\t{
\t\t\t\t++zoneMRendererCounters.dispatches;
\t\t\t\tif (steadyDispatch) ++zoneMRendererCounters.steadyDraws;
\t\t\t}

\t\t\tif (psDeviceFlags.test(rsCameraPos) || psDeviceFlags.test(rsStatistic) || Statistic->errors.size())
\t\t\t{
\t\t\t\tPROF_EVENT("Draw statistics", PROF_CAT(Debug));
\t\t\t\tRENDER_SCOPE(stats);
\t\t\t\tStatistic->Show();
\t\t\t}
\t\t}

\t\tEnd();
\t\tif (measureRender) ++zoneMRendererCounters.ends;`],
  ['\t\tg_pGamePersistent->OnFrameSkipped();\n\tif (record)', `\t\tg_pGamePersistent->OnFrameSkipped();
\tif (measureRender && ++zoneMRendererCounters.joins % 120 == 0)
\t\tReportZoneMRendererSkip(renderExperiment, "sample");
\tif (record)`],
  ['\tif (skipWorkerRender)\n\t{\n\t\tstatic bool announced', `\tif (experimentalSteady)
\t\tstd::this_thread::sleep_until(workerFrameStart + std::chrono::milliseconds(16));
\telse if (skipWorkerRender)
\t{\n\t\tstatic bool announced`],
  ['\t// Message cycle\n\tif (IsZoneMWorkerMode())', `\tconst auto renderExperiment = GetZoneMRendererSkipMode();
\tif (renderExperiment != ZoneMRendererSkipMode::Disabled)
\t{
\t\tzoneMRendererCounters = {};
\t\tReportZoneMRendererSkip(renderExperiment, "start");
\t}
\t// Message cycle
\tif (IsZoneMWorkerMode())`],
  ['\tsecondary_tasks.wait();\n\tParticleWorkerCallback.clear();', `\tsecondary_tasks.wait();
\tif (renderExperiment != ZoneMRendererSkipMode::Disabled)
\t\tReportZoneMRendererSkip(renderExperiment, "finish");
\tParticleWorkerCallback.clear();`],
];

const normalize = (text) => text.replaceAll('\r\n', '\n');

export function rendererSkip(checkout, { apply = false } = {}) {
  const root = realpathSync.native(checkout);
  const base = lstatSync(reference, { throwIfNoEntry: false });
  if (apply && base && !relative(root, realpathSync.native(reference)))
    throw Error('The pinned reference checkout is read-only.');

  const file = join(root, sourcePath);
  for (const dir of ['src', 'src/xrEngine']) {
    if (!lstatSync(join(root, dir)).isDirectory()) throw Error('Unsafe renderer skip source directory.');
  }
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1) throw Error('Unsafe renderer skip source file.');
  if (workerMode(root).status !== 'already-applied') throw Error('Apply the existing ZoneM worker patch first.');
  const pinned = execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', root,
    'show', `${enginePin}:${sourcePath}`], { stdio: ['ignore', 'pipe', 'pipe'] }).toString('latin1');
  const original = readFileSync(file, 'latin1');
  if (normalize(original) !== normalize(transformWorkerSource(sourcePath, pinned)))
    throw Error('The renderer skip source differs from the pinned worker source.');

  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const preserveEol = (text) => text.replaceAll('\n', eol);
  let output = original;
  for (const [anchor, replacement] of edits) {
    const exact = preserveEol(anchor);
    const index = original.indexOf(exact);
    if (index < 0 || original.indexOf(exact, index + exact.length) >= 0)
      throw Error(`Expected one renderer skip anchor at ${anchor.split('\n')[0].trim()}.`);
    output = output.replace(exact, () => preserveEol(replacement));
  }
  if (apply) {
    const temporary = `${file}.zonem-renderer-skip-${randomUUID()}.tmp`;
    const fd = openSync(temporary, 'wx', info.mode & 0o777);
    try {
      try { writeFileSync(fd, output, 'latin1'); }
      finally { closeSync(fd); }
      if (readFileSync(file, 'latin1') !== original) throw Error('Renderer skip source changed during preflight.');
      renameSync(temporary, file);
    } finally {
      try { unlinkSync(temporary); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  return { pin: enginePin, applied: apply, file: sourcePath };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [checkout, flag, ...extra] = process.argv.slice(2);
  if (!checkout || checkout.startsWith('-') || (flag && flag !== '--apply') || extra.length) {
    console.error('Usage: node native/renderer-skip.mjs CHECKOUT [--apply]');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(rendererSkip(checkout, { apply: flag === '--apply' }))); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
