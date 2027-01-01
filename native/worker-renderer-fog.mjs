import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { enginePin } from './worker-mode.mjs';
import { marker as offscreenMarker } from './worker-offscreen.mjs';

export const marker = 'ZM_WORKER_RENDERER_FOG_V1';
export const sourcePath = 'src/Layers/xrRenderPC_R4/r4.cpp';
const hardwarePath = 'src/Layers/xrRenderDX10/dx10HW.cpp';
const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const softwareSourceHash = '4066cae36ff0ecbe341ab387a1e4a31270c2e6ef856d3edaabee4e01e329d37c';
const option = 'o.volumetricfog = ps_r2_ls_flags.test(R3FLAG_VOLUMETRIC_SMOKE);';
const normalize = text => text.replaceAll('\r\n', '\n');

function regularSource(root, path) {
  let file = root;
  const parts = path.split('/');
  for (const [index, part] of parts.entries()) {
    file = join(file, part);
    const stat = lstatSync(file);
    if (index === parts.length - 1 ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory())
      throw Error(`Unsafe renderer fog source: ${path}`);
  }
  return file;
}

function transform(source) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const declaration = 'extern bool IsZoneMWarpWorker();';
  if (source.split(declaration).length !== 2 || source.split(option).length !== 2) throw Error('Expected the pinned R4 fog anchors');
  return source.replace(declaration, declaration + eol + 'extern bool IsZoneMOffscreenWorker();')
    .replace(option, () => `${option}
	// The fluid manager and level fog loader both honor this startup option.
	wchar_t noWorkerFog[2] = {};
	if (IsZoneMOffscreenWorker() && IsZoneMWarpWorker() &&
		GetEnvironmentVariableW(L"ZONEM_WORKER_NO_FOG_VOLUMES", noWorkerFog, 2) == 1 &&
		(noWorkerFog[0] == L'0' || noWorkerFog[0] == L'1'))
	{
		const bool configured = o.volumetricfog;
		const bool disabled = noWorkerFog[0] == L'1';
		if (disabled) o.volumetricfog = false;
		Msg("${marker} ${enginePin} %s configured=%u", disabled ? "disabled" : "control", configured ? 1u : 0u);
	}`.replaceAll('\n', eol));
}

export function workerRendererFog(checkout, { apply = false } = {}) {
  const root = realpathSync.native(checkout);
  if (apply && lstatSync(reference, { throwIfNoEntry: false }) && !relative(root, realpathSync.native(reference)))
    throw Error('The pinned reference checkout is read-only');
  const git = (...args) => execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', root, ...args],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).toString().trim();
  if (relative(root, realpathSync.native(git('rev-parse', '--show-toplevel'))) || git('rev-parse', 'HEAD') !== enginePin)
    throw Error(`Expected a checkout root at Monolith ${enginePin}`);

  const hardware = normalize(readFileSync(regularSource(root, hardwarePath), 'latin1'));
  if (!hardware.includes('bool IsZoneMOffscreenWorker()\n{') || !hardware.includes(`${offscreenMarker} ${enginePin} target`))
    throw Error('Apply the pinned offscreen worker patch first');
  const file = regularSource(root, sourcePath);
  const source = readFileSync(file, 'latin1');
  if (createHash('sha256').update(normalize(source), 'latin1').digest('hex') !== softwareSourceHash)
    throw Error('R4 source differs from the pinned software worker output');
  const patched = transform(source);
  if (apply) {
    const staged = `${file}.zonem-worker-fog-${randomUUID()}.new`;
    const fd = openSync(staged, 'wx');
    try {
      try { writeFileSync(fd, patched, 'latin1'); }
      finally { closeSync(fd); }
      if (readFileSync(regularSource(root, sourcePath), 'latin1') !== source) throw Error('R4 source changed during preflight');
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
    console.error('Usage: node native/worker-renderer-fog.mjs CHECKOUT [--apply]');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(workerRendererFog(checkout, { apply: flag === '--apply' }))); }
    catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
