import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { enginePin, workerMode } from './worker-mode.mjs';

export const marker = 'ZM_WORKER_DX11_PROBE_V1';
export const sourcePath = 'src/xrEngine/EngineAPI.cpp';
const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const anchor = '            bSupports_r4 = test_dx11_rendering();';
const replacement = `            wchar_t setting[2] = {};
            const bool workerExperiment = IsZoneMWorkerMode() &&
                GetEnvironmentVariableW(L"ZONEM_WORKER_DX11_PROBE", setting, 2) == 1 &&
                (setting[0] == L'0' || setting[0] == L'1');
            const bool deferProbe = workerExperiment && setting[0] == L'1';
            if (deferProbe)
            {
                // Static R4 is the only backend in this build. Device.Create is still authoritative.
                bSupports_r4 = true;
                Log("${marker} ${enginePin} bypass 0 0 deferred");
            }
            else if (workerExperiment)
            {
                const auto started = GetTickCount64();
                bSupports_r4 = test_dx11_rendering();
                Msg("${marker} ${enginePin} control 1 %llu %s",
                    GetTickCount64() - started, bSupports_r4 ? "passed" : "failed");
            }
            else
                bSupports_r4 = test_dx11_rendering();`;

const normalize = (text) => text.replaceAll('\r\n', '\n');

export function workerDx11Probe(checkout, { apply = false } = {}) {
  const root = realpathSync.native(checkout);
  const protectedRoot = lstatSync(reference, { throwIfNoEntry: false });
  if (apply && protectedRoot && !relative(root, realpathSync.native(reference)))
    throw Error('The pinned reference checkout is read-only.');

  for (const directory of ['src', 'src/xrEngine']) {
    if (!lstatSync(join(root, directory)).isDirectory()) throw Error('Unsafe worker DX11 source directory.');
  }
  const file = join(root, sourcePath);
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1) throw Error('Unsafe worker DX11 source file.');
  if (workerMode(root).status !== 'already-applied') throw Error('Apply the existing ZoneM worker patch first.');
  const pinned = execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', root,
    'show', `${enginePin}:${sourcePath}`], { stdio: ['ignore', 'pipe', 'pipe'] }).toString('latin1');
  if (pinned.split(anchor).length !== 2) throw Error('Expected exactly one R4 capability invocation.');

  const original = readFileSync(file, 'latin1');
  const expected = normalize(pinned);
  const patched = expected.replace(anchor, () => replacement);
  if (normalize(original) === patched) return { pin: enginePin, file: sourcePath, status: 'already-applied' };
  if (normalize(original) !== expected) throw Error('Worker DX11 source differs from the pinned engine source.');

  if (apply) {
    const temporary = `${file}.zonem-dx11-probe-${randomUUID()}.tmp`;
    const fd = openSync(temporary, 'wx', info.mode & 0o777);
    try {
      const eol = original.includes('\r\n') ? '\r\n' : '\n';
      try { writeFileSync(fd, original.replace(anchor, () => replacement.replaceAll('\n', eol)), 'latin1'); }
      finally { closeSync(fd); }
      if (readFileSync(file, 'latin1') !== original) throw Error('Worker DX11 source changed during preflight.');
      renameSync(temporary, file);
    } finally {
      try { unlinkSync(temporary); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  return { pin: enginePin, file: sourcePath, status: apply ? 'applied' : 'ready' };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [checkout, flag, ...extra] = process.argv.slice(2);
  if (!checkout || checkout.startsWith('-') || (flag && flag !== '--apply') || extra.length) {
    console.error('Usage: node native/worker-dx11-probe.mjs CHECKOUT [--apply]');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(workerDx11Probe(checkout, { apply: flag === '--apply' }))); }
    catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
