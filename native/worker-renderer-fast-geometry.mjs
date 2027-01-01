import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { enginePin } from './worker-mode.mjs';
import { marker as offscreenMarker } from './worker-offscreen.mjs';

export const marker = 'ZM_WORKER_FAST_GEOMETRY_V1';
const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const hardware = 'src/Layers/xrRenderDX10/dx10HW.cpp';
const loader = 'src/Layers/xrRenderPC_R4/r4_loader.cpp';
const visual = 'src/Layers/xrRender/FVisual.cpp';
const modelPool = 'src/Layers/xrRender/ModelPool.cpp';
const normalize = text => text.replaceAll('\r\n', '\n');
const visualFlag = 'extern bool ZoneMOmitFastGeometry();';

const edits = {
  [loader]: [
    ['void CRender::level_Load(IReader* fs)', `extern bool IsZoneMWarpWorker();
extern bool IsZoneMOffscreenWorker();

namespace
{
enum class ZoneMFastGeometry { Stock, Control, Omit };

ZoneMFastGeometry GetZoneMFastGeometry()
{
	static const auto mode = [] {
		wchar_t setting[2] = {};
		if (IsZoneMOffscreenWorker() && IsZoneMWarpWorker() &&
			GetEnvironmentVariableW(L"ZONEM_WORKER_NO_FAST_GEOMETRY", setting, 2) == 1)
		{
			if (setting[0] == L'0') return ZoneMFastGeometry::Control;
			if (setting[0] == L'1') return ZoneMFastGeometry::Omit;
		}
		return ZoneMFastGeometry::Stock;
	}();
	return mode;
}

struct ZoneMBufferFootprint
{
	u32 count = 0;
	unsigned long long bytes = 0;
};

template <typename Buffer>
ZoneMBufferFootprint CountZoneMBuffers(const xr_vector<Buffer*>& buffers)
{
	ZoneMBufferFootprint result;
	for (auto* buffer : buffers)
	{
		if (!buffer) continue;
		D3D_BUFFER_DESC desc{};
		buffer->GetDesc(&desc);
		++result.count;
		result.bytes += desc.ByteWidth;
	}
	return result;
}
}

bool ZoneMOmitFastGeometry()
{
	return GetZoneMFastGeometry() == ZoneMFastGeometry::Omit;
}

void CRender::level_Load(IReader* fs)`],
    ['\t\t//...and alternate/fast geometry\n\t\t{', '\t\t//...and alternate/fast geometry\n\t\tif (!ZoneMOmitFastGeometry())\n\t\t{'],
    ['\tLoadLights(fs);\n\n\t// End', `	LoadLights(fs);

	const auto fastGeometry = GetZoneMFastGeometry();
	if (fastGeometry != ZoneMFastGeometry::Stock && !g_dedicated_server)
	{
		const auto vertex = CountZoneMBuffers(nVB);
		const auto index = CountZoneMBuffers(nIB);
		const auto fastVertex = CountZoneMBuffers(xVB);
		const auto fastIndex = CountZoneMBuffers(xIB);
		Msg("${marker} ${enginePin} %s %u %llu %u %llu %u %llu %u %llu",
			fastGeometry == ZoneMFastGeometry::Omit ? "omit" : "control",
			vertex.count, vertex.bytes, index.count, index.bytes,
			fastVertex.count, fastVertex.bytes, fastIndex.count, fastIndex.bytes);
	}

	// End`],
  ],
  [visual]: [
    ['#include "../xrRenderDX10/dx10BufferUtils.h"', `#include "../xrRenderDX10/dx10BufferUtils.h"

#if RENDER == R_R4
${visualFlag}
#endif`],
    ['\t\tif (data->find_chunk(OGF_FASTPATH))', `		if (
#if RENDER == R_R4
			!ZoneMOmitFastGeometry() &&
#endif
			data->find_chunk(OGF_FASTPATH))`],
  ],
  [modelPool]: [
    ['#include "ModelPool.h"', `#include "ModelPool.h"

#if RENDER == R_R4
${visualFlag}
#endif`],
    ['\t\tif (vis_ptr == NULL)\n\t\t\tcontinue;\n#if !defined(USE_DX10)', `		if (vis_ptr == NULL)
			continue;
#if RENDER == R_R4
		if (ZoneMOmitFastGeometry() && !vis_ptr->m_fast)
			continue;
#endif
#if !defined(USE_DX10)`],
  ],
};

export const fastGeometrySources = Object.freeze(Object.keys(edits));

function regularSource(root, path) {
  let file = root;
  const parts = path.split('/');
  for (const [index, part] of parts.entries()) {
    file = join(file, part);
    const stat = lstatSync(file);
    if (index === parts.length - 1 ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory())
      throw Error(`Unsafe fast geometry source: ${path}`);
  }
  return file;
}

function replaceSources(changes) {
  const token = randomUUID();
  const temporary = [];
  const replaced = [];
  let keepBackups = false;
  try {
    for (const change of changes) {
      change.staged = `${change.file}.zonem-fast-geometry-${token}.new`;
      change.backup = `${change.file}.zonem-fast-geometry-${token}.old`;
      for (const [file, text] of [[change.staged, change.patched], [change.backup, change.source]]) {
        const fd = openSync(file, 'wx');
        temporary.push(file);
        try { writeFileSync(fd, text, 'latin1'); }
        finally { closeSync(fd); }
      }
    }
    for (const { file, source } of changes) {
      if (readFileSync(file, 'latin1') !== source) throw Error('Engine source changed during preflight');
    }
    for (const change of changes) {
      renameSync(change.staged, change.file);
      replaced.push(change);
    }
  } catch (error) {
    const failures = [];
    for (const { backup, file } of replaced.reverse()) {
      try { renameSync(backup, file); }
      catch (failure) { failures.push(failure); }
    }
    if (failures.length) {
      keepBackups = true;
      throw new AggregateError([error, ...failures], `Fast geometry rollback failed. Backups end in .zonem-fast-geometry-${token}.old`);
    }
    throw error;
  } finally {
    if (!keepBackups) for (const file of temporary) {
      try { unlinkSync(file); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
}

export function workerRendererFastGeometry(checkout, { apply = false } = {}) {
  const root = realpathSync.native(checkout);
  if (apply && lstatSync(reference, { throwIfNoEntry: false }) && !relative(root, realpathSync.native(reference)))
    throw Error('The pinned reference checkout is read-only');
  const git = (...args) => execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', root, ...args],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).toString('latin1');
  if (relative(root, realpathSync.native(git('rev-parse', '--show-toplevel').trim())) || git('rev-parse', 'HEAD').trim() !== enginePin)
    throw Error(`Expected a checkout root at Monolith ${enginePin}`);

  const hw = normalize(readFileSync(regularSource(root, hardware), 'latin1'));
  if (!hw.includes('bool IsZoneMOffscreenWorker()\n{') || !hw.includes(`${offscreenMarker} ${enginePin} target`))
    throw Error('Apply the pinned offscreen worker patch first');

  const changes = fastGeometrySources.map(path => {
    const file = regularSource(root, path);
    const source = readFileSync(file, 'latin1');
    if (normalize(source) !== normalize(git('show', `${enginePin}:${path}`))) throw Error(`Fast geometry source differs from pin: ${path}`);
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    let patched = source;
    for (const [anchor, replacement] of edits[path]) {
      const exact = anchor.replaceAll('\n', eol);
      if (patched.split(exact).length !== 2) throw Error(`Expected one fast geometry anchor in ${path}`);
      patched = patched.replace(exact, () => replacement.replaceAll('\n', eol));
    }
    return { file, source, patched };
  });
  if (apply) replaceSources(changes);
  return { pin: enginePin, files: fastGeometrySources, applied: apply };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [checkout, flag, ...extra] = process.argv.slice(2);
  if (!checkout || checkout.startsWith('-') || (flag && flag !== '--apply') || extra.length) {
    console.error('Usage: node native/worker-renderer-fast-geometry.mjs CHECKOUT [--apply]');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(workerRendererFastGeometry(checkout, { apply: flag === '--apply' }))); }
    catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
