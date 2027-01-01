import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { enginePin } from '../native/worker-mode.mjs';
import { marker as offscreenMarker } from '../native/worker-offscreen.mjs';

export const marker = 'ZM_WORKER_DETAIL_GRAPHICS_V1';
export const sourcePath = 'src/Layers/xrRender/DetailManager.cpp';
const hardware = 'src/Layers/xrRenderDX10/dx10HW.cpp';
const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const normalize = text => text.replaceAll('\r\n', '\n');

const edits = [
  ['void CDetailManager::Load()', `#if defined(USE_DX11) && RENDER == R_R4
extern bool IsZoneMWarpWorker();
extern bool IsZoneMOffscreenWorker();

namespace
{
enum class ZoneMDetailGraphics { Stock, Control, Skip };

ZoneMDetailGraphics GetZoneMDetailGraphics()
{
	static const auto mode = [] {
		wchar_t setting[2] = {};
		if (IsZoneMOffscreenWorker() && IsZoneMWarpWorker() &&
			GetEnvironmentVariableW(L"ZONEM_WORKER_NO_DETAILS", setting, 2) == 1)
		{
			if (setting[0] == L'0') return ZoneMDetailGraphics::Control;
			if (setting[0] == L'1') return ZoneMDetailGraphics::Skip;
		}
		return ZoneMDetailGraphics::Stock;
	}();
	return mode;
}

struct ZoneMDetailFootprint
{
	u32 models = 0;
	unsigned long long slotBytes = 0;
	u32 buffers = 0;
	unsigned long long bufferBytes = 0;
	u32 views = 0;
};

void ReportZoneMDetailGraphics(ZoneMDetailGraphics mode, bool asset, bool skipped, const ZoneMDetailFootprint& footprint = {})
{
	static u32 load = 0; // Level load, reset and details_reload dispatch on the main thread.
	Msg("${marker} ${enginePin} %lu %s %u %u %u %u %llu %u %llu %u",
		GetCurrentProcessId(), mode == ZoneMDetailGraphics::Skip ? "skip" : "control", ++load,
		asset ? 1u : 0u, skipped ? 1u : 0u, footprint.models, footprint.slotBytes,
		footprint.buffers, footprint.bufferBytes, footprint.views);
}
}
#endif

void CDetailManager::Load()`],
  ['\t// Open file stream\n\tif (!FS.exist("$level$", "level.details"))\n\t{\n\t\tdtFS = NULL;\n\t\treturn;\n\t}', `	// Open file stream
#if defined(USE_DX11) && RENDER == R_R4
	const auto detailGraphics = GetZoneMDetailGraphics();
#endif
	if (!FS.exist("$level$", "level.details"))
	{
		dtFS = NULL;
#if defined(USE_DX11) && RENDER == R_R4
		if (detailGraphics != ZoneMDetailGraphics::Stock)
			ReportZoneMDetailGraphics(detailGraphics, false, false);
#endif
		return;
	}
#if defined(USE_DX11) && RENDER == R_R4
	// Keep the same empty-manager state as a map without a level.details asset.
	if (detailGraphics == ZoneMDetailGraphics::Skip && !dtFS && !dtSlots && objects.empty() &&
		detailBuffer_map.empty() && detailSRV_map.empty())
	{
		ReportZoneMDetailGraphics(detailGraphics, true, true);
		return;
	}
#endif`],
  ['\t\tDevice.seqParallelRender.push_back(xr_make_delegate(this, &CDetailManager::MT_CALC));\n\t}\n}\n#endif\nvoid CDetailManager::Unload()', `		Device.seqParallelRender.push_back(xr_make_delegate(this, &CDetailManager::MT_CALC));
	}
#if defined(USE_DX11) && RENDER == R_R4
	if (detailGraphics != ZoneMDetailGraphics::Stock)
	{
		ZoneMDetailFootprint footprint;
		footprint.models = static_cast<u32>(objects.size());
		footprint.slotBytes = static_cast<unsigned long long>(slot_count) * sizeof(DetailSlot);
		for (const auto& entry : detailBuffer_map)
		{
			D3D11_BUFFER_DESC desc{};
			entry.second->GetDesc(&desc);
			++footprint.buffers;
			footprint.bufferBytes += desc.ByteWidth;
		}
		footprint.views = static_cast<u32>(detailSRV_map.size());
		ReportZoneMDetailGraphics(detailGraphics, true, false, footprint);
	}
#endif
}
#endif
void CDetailManager::Unload()`],
];

function regularFile(root, path) {
  let file = root;
  const parts = path.split('/');
  for (const [index, part] of parts.entries()) {
    file = join(file, part);
    const info = lstatSync(file);
    if (index === parts.length - 1 ? !info.isFile() || info.nlink !== 1 : !info.isDirectory())
      throw Error(`Unsafe worker detail graphics source: ${path}`);
  }
  return file;
}

export function workerDetailGraphics(checkout, { apply = false } = {}) {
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
  if (normalize(original) !== normalize(git('show', `${enginePin}:${sourcePath}`)))
    throw Error('Detail graphics source differs from the pinned source');
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  let patched = original;
  for (const [anchor, replacement] of edits) {
    const exact = anchor.replaceAll('\n', eol);
    if (patched.split(exact).length !== 2) throw Error(`Expected one detail graphics anchor: ${anchor.split('\n')[0]}`);
    patched = patched.replace(exact, () => replacement.replaceAll('\n', eol));
  }
  if (apply) {
    const staged = `${file}.zonem-detail-graphics-${randomUUID()}.new`;
    const fd = openSync(staged, 'wx');
    try {
      try { writeFileSync(fd, patched, 'latin1'); }
      finally { closeSync(fd); }
      if (readFileSync(regularFile(root, sourcePath), 'latin1') !== original) throw Error('Detail graphics source changed during preflight');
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
    console.error('Usage: node harness/worker-detail-graphics-patch.mjs CHECKOUT [--apply]');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(workerDetailGraphics(checkout, { apply: flag === '--apply' }))); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
