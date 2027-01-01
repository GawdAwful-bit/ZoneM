import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { enginePin, transformWorkerSource } from './worker-mode.mjs';
import { marker as offscreenMarker } from './worker-offscreen.mjs';

export const marker = 'ZM_WORKER_LOAD_DRAW_V1';
export const sourcePath = 'src/xrEngine/x_ray.cpp';
const hardware = 'src/Layers/xrRenderDX10/dx10HW.cpp';
const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const normalize = text => text.replaceAll('\r\n', '\n');

const edits = [
  ['void CApplication::LoadBegin()', `#if defined(STATIC_RENDERER_R4) && !defined(INGAME_EDITOR) && !defined(_EDITOR) && !defined(DEDICATED_SERVER)
extern bool IsZoneMWarpWorker();
extern bool IsZoneMOffscreenWorker();
extern bool ScreenshotPending();
extern ENGINE_API xr_atomic_bool g_bRendering;

namespace
{
enum class ZoneMLoadDraw { Stock, Control, Skip };

ZoneMLoadDraw GetZoneMLoadDraw()
{
	static const auto mode = [] {
		wchar_t setting[2] = {};
		if (IsZoneMWorkerMode() && IsZoneMOffscreenWorker() && IsZoneMWarpWorker() &&
			GetEnvironmentVariableW(L"ZONEM_WORKER_LOAD_DRAW", setting, 2) == 1)
		{
			if (setting[0] == L'0') return ZoneMLoadDraw::Control;
			if (setting[0] == L'1') return ZoneMLoadDraw::Skip;
		}
		return ZoneMLoadDraw::Stock;
	}();
	return mode;
}

// CApplication loading references and all of these draw counters belong to the main thread.
struct ZoneMLoadDrawCounts
{
	u32 calls = 0;
	u32 submitted = 0;
	u32 declined = 0;
	u32 skipped = 0;
	u32 eligibleSubmitted = 0;
	u32 precacheProtected = 0;
};

u32 zoneMLoadDrawPlan = 0;
ZoneMLoadDrawCounts zoneMLoadDrawCounts;

void ReportZoneMLoadDraw(ZoneMLoadDraw mode)
{
	const auto& counts = zoneMLoadDrawCounts;
	Msg("${marker} ${enginePin} %lu %s %u %u %u %u %u %u %u",
		GetCurrentProcessId(), mode == ZoneMLoadDraw::Skip ? "skip" : "control", zoneMLoadDrawPlan,
		counts.calls, counts.submitted, counts.declined, counts.skipped, counts.eligibleSubmitted, counts.precacheProtected);
}
}
#endif

void CApplication::LoadBegin()`],
  ['\tif (1 == ll_dwReference)\n\t{\n\t\tg_appLoaded = FALSE;', `	if (1 == ll_dwReference)
	{
#if defined(STATIC_RENDERER_R4) && !defined(INGAME_EDITOR) && !defined(_EDITOR) && !defined(DEDICATED_SERVER)
		if (GetZoneMLoadDraw() != ZoneMLoadDraw::Stock)
		{
			++zoneMLoadDrawPlan;
			zoneMLoadDrawCounts = {};
		}
#endif
		g_appLoaded = FALSE;`],
  ['\t\tm_loading_logo[0] = 0;\n\t\t// DUMP_PHASE;', `		m_loading_logo[0] = 0;
#if defined(STATIC_RENDERER_R4) && !defined(INGAME_EDITOR) && !defined(_EDITOR) && !defined(DEDICATED_SERVER)
		const auto loadDrawMode = GetZoneMLoadDraw();
		if (loadDrawMode != ZoneMLoadDraw::Stock)
			ReportZoneMLoadDraw(loadDrawMode);
#endif
		// DUMP_PHASE;`],
  ['\tDevice.dwFrame += 1;\n\n\n\tif (!Device.Begin()) return;', `	Device.dwFrame += 1;

#if defined(STATIC_RENDERER_R4) && !defined(INGAME_EDITOR) && !defined(_EDITOR) && !defined(DEDICATED_SERVER)
	const auto loadDrawMode = GetZoneMLoadDraw();
	const bool counted = loadDrawMode != ZoneMLoadDraw::Stock && ll_dwReference > 0;
	const bool hasPrecache = Device.dwPrecacheFrame != 0;
	const bool eligible = counted && Device.b_is_Ready && Device.b_is_Active && !hasPrecache &&
		!g_bRendering && !g_dedicated_server && !g_bBenchmark && !g_SASH.IsRunning() && !use_reshade && !ScreenshotPending();
	if (counted)
	{
		++zoneMLoadDrawCounts.calls;
		if (hasPrecache) ++zoneMLoadDrawCounts.precacheProtected;
		if (eligible && loadDrawMode == ZoneMLoadDraw::Skip && zoneMLoadDrawCounts.eligibleSubmitted != 0)
		{
			FPU::m24r(); // Keep the CPU float mode set by a successful CRenderDevice::Begin().
			++zoneMLoadDrawCounts.skipped;
			return;
		}
	}
#endif

	if (!Device.Begin())
	{
#if defined(STATIC_RENDERER_R4) && !defined(INGAME_EDITOR) && !defined(_EDITOR) && !defined(DEDICATED_SERVER)
		if (counted) ++zoneMLoadDrawCounts.declined;
#endif
		return;
	}`],
  ['\t\tload_draw_internal();\n\n\tDevice.End();\n}', `		load_draw_internal();

	Device.End();
#if defined(STATIC_RENDERER_R4) && !defined(INGAME_EDITOR) && !defined(_EDITOR) && !defined(DEDICATED_SERVER)
	if (counted)
	{
		++zoneMLoadDrawCounts.submitted;
		if (eligible) ++zoneMLoadDrawCounts.eligibleSubmitted;
	}
#endif
}`],
];

function regularFile(root, path) {
  let file = root;
  const parts = path.split('/');
  for (const [index, part] of parts.entries()) {
    file = join(file, part);
    const info = lstatSync(file);
    if (index === parts.length - 1 ? !info.isFile() || info.nlink !== 1 : !info.isDirectory())
      throw Error(`Unsafe load draw source: ${path}`);
  }
  return file;
}

export function workerLoadDraw(checkout, { apply = false } = {}) {
  const root = realpathSync.native(checkout);
  if (apply && lstatSync(reference, { throwIfNoEntry: false }) && !relative(root, realpathSync.native(reference)))
    throw Error('The pinned reference checkout is read-only');
  const git = (...args) => execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', root, ...args],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).toString('latin1');
  if (relative(root, realpathSync.native(git('rev-parse', '--show-toplevel').trim())) || git('rev-parse', 'HEAD').trim() !== enginePin)
    throw Error(`Expected a checkout root at Monolith ${enginePin}`);
  const hw = normalize(readFileSync(regularFile(root, hardware), 'latin1'));
  if (!hw.includes('bool IsZoneMOffscreenWorker()\n{') || !hw.includes(`${offscreenMarker} ${enginePin} target`))
    throw Error('Apply the pinned offscreen worker patch first');

  const file = regularFile(root, sourcePath);
  const original = readFileSync(file, 'latin1');
  const expected = transformWorkerSource(sourcePath, git('show', `${enginePin}:${sourcePath}`));
  if (normalize(original) !== normalize(expected)) throw Error('Load draw source differs from the pinned worker source');
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  let patched = original;
  for (const [anchor, replacement] of edits) {
    const exact = anchor.replaceAll('\n', eol);
    if (patched.split(exact).length !== 2) throw Error(`Expected one load draw anchor: ${anchor.split('\n')[0]}`);
    patched = patched.replace(exact, () => replacement.replaceAll('\n', eol));
  }
  if (apply) {
    const staged = `${file}.zonem-load-draw-${randomUUID()}.new`;
    const fd = openSync(staged, 'wx');
    try {
      try { writeFileSync(fd, patched, 'latin1'); }
      finally { closeSync(fd); }
      if (readFileSync(regularFile(root, sourcePath), 'latin1') !== original) throw Error('Load draw source changed during preflight');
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
    console.error('Usage: node native/worker-load-draw.mjs CHECKOUT [--apply]');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(workerLoadDraw(checkout, { apply: flag === '--apply' }))); }
    catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
