import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, rename, rmdir, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

export const bundledEngineFile = 'payload/launcher/client-engine.exe';
export const stockBackupFile = 'AnomalyDX11.zonem-stock.bak';
const maxEngineSize = 128 * 1024 * 1024;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const same = (a, b) => ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'nlink'].every((key) => a[key] === b[key]);
async function stat(path) {
  try { return await lstat(path, { bigint: true }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function directory(path) {
  const parent = dirname(path);
  if (path !== parent) await directory(parent);
  if (!(await stat(path))?.isDirectory()) throw Error(`Expected a local directory without links: ${path}`);
}

async function image(path) {
  const before = await stat(path);
  if (!before?.isFile() || before.nlink !== 1n || before.size < 1n || before.size > BigInt(maxEngineSize))
    throw Error(`Expected a bounded, unlinked executable or backup: ${path}`);
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!same(before, await file.stat({ bigint: true }))) throw Error(`File changed during verification: ${path}`);
    const bytes = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await stat(path);
    if (!after || offset !== bytes.length || !same(before, after)) throw Error(`File changed during verification: ${path}`);
    return { bytes, sha256: sha256(bytes), size: bytes.length, stat: after };
  } finally { await file.close(); }
}

function matches(actual, pin) { return actual.size === pin.size && actual.sha256 === pin.sha256; }

async function check(path, pin) {
  const actual = await image(path);
  if (!matches(actual, pin)) throw Error(`Executable SHA-256 or size does not match the package pin: ${path}`);
  return actual;
}

async function writeNew(path, bytes) {
  const file = await open(path, 'wx');
  try {
    try { await file.writeFile(bytes); await file.sync(); }
    finally { await file.close(); }
  } catch (error) { await unlink(path); throw error; }
}

export async function readEngineBuildInput(exe, license, digest) {
  if (!/^[0-9a-f]{64}$/i.test(digest)) throw Error('Supply the independently verified client engine SHA-256.');
  const supplied = await image(resolve(exe));
  if (supplied.sha256 !== digest.toLowerCase()) throw Error('The supplied client engine SHA-256 does not match.');
  const info = await stat(resolve(license));
  if (!info?.isFile() || info.size < 1n || info.size > 1024n * 1024n)
    throw Error('Supply the matching client engine license file.');
  const licenseBytes = await readFile(license);
  if (!licenseBytes.toString('utf8').trim()) throw Error('The supplied license is empty.');
  return { bytes: supplied.bytes, license: licenseBytes, pin: { size: supplied.size, sha256: supplied.sha256 } };
}

export function pinClientEngine(source, pin) {
  const marker = 'export const customClientEngine = null;';
  if (source.split(marker).length !== 2) throw Error('Could not locate the single packaged client engine pin.');
  return source.replace(marker, `export const customClientEngine = Object.freeze(${JSON.stringify(pin)});`);
}

export async function assertManagedGameIdle(executable) {
  if (process.platform !== 'win32' || !process.env.SystemRoot) throw Error('Cannot verify Anomaly is closed on this system.');
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    `$ErrorActionPreference = 'Stop'
    foreach ($game in [Diagnostics.Process]::GetProcessesByName('AnomalyDX11')) {
      try {
        if ($game.HasExited) { continue }
        $path = $game.MainModule.FileName
        if (!$path) { exit 1 }
        if ([String]::Equals($path, $env:ZONEM_MANAGED_EXE, [StringComparison]::OrdinalIgnoreCase)) {
          'busy'
          exit 0
        }
      } finally { $game.Dispose() }
    }
    'idle'`,
  ], { windowsHide: true, timeout: 8000, maxBuffer: 4096,
    env: { ...process.env, ZONEM_MANAGED_EXE: resolve(executable) } });
  if (stdout.trim() !== 'idle') throw Error('Close the Anomaly game running from this launcher first.');
}

export async function withClientEngine(packageRoot, managedRoot, pins, action,
  { assertIdle = assertManagedGameIdle, verifyStock, replace = rename } = {}) {
  const game = join(resolve(managedRoot), 'Game');
  const bin = join(game, 'bin');
  const executable = join(bin, 'AnomalyDX11.exe');
  const backup = join(bin, stockBackupFile);
  const bundled = join(resolve(packageRoot), bundledEngineFile);
  await directory(bin);
  await directory(dirname(bundled));
  const lock = join(game, '.zonem-client-engine-lock');
  try { await mkdir(lock); }
  catch (error) {
    if (error.code === 'EEXIST') throw Error('This custom Game is already in use or has an interrupted engine operation.');
    throw error;
  }
  try {
    await assertIdle(executable);
    const { upstream, custom } = pins;
    if (upstream.sha256 === custom.sha256) throw Error('The custom engine pin must differ from the upstream executable.');
    const packaged = await check(bundled, custom);
    const current = await image(executable);
    if ((await stat(backup))) await check(backup, upstream);
    if (matches(current, custom)) return await action();
    if (!matches(current, upstream)) throw Error('Unsupported AnomalyDX11.exe. Restore the exact upstream Monolith executable first.');
    await verifyStock?.();

    const staged = join(bin, `.zonem-engine-${randomUUID()}.tmp`);
    let temporary = false;
    try {
      // Write and verify independent copies before publishing the rollback file or the replacement.
      if (!(await stat(backup))) await writeNew(backup, current.bytes);
      await writeNew(staged, packaged.bytes);
      temporary = true;
      await check(staged, custom);
      await check(backup, upstream);
      const before = await check(executable, upstream);
      if (!same(current.stat, before.stat)) throw Error('The upstream executable changed during installation.');
      await assertIdle(executable);
      const last = await stat(executable);
      if (!last || !same(before.stat, last)) throw Error('The upstream executable changed before replacement.');
      await replace(staged, executable);
      temporary = false;
      await check(executable, custom);
      await check(backup, upstream);
    } finally {
      if (temporary) await unlink(staged);
    }
    return await action();
  } finally { await rmdir(lock); }
}
