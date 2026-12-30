import { createReadStream, createWriteStream } from 'node:fs';
import { access, copyFile, lstat, mkdir, mkdtemp, rename, rm, stat, statfs } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const STOCK_SIZE = 9742156148;
export const STOCK_MD5 = 'd6bce51a4e6d98f9610ef0aa967ba964';
export const MONOLITH_SHA256 = '92a9c77ba0b63f4a57ca27321ac3796eb6faa7f21f0099badb3b5800d6ea0f6b';
const START = 'https://www.moddb.com/downloads/start/277404';
const RELEASE =
  'https://github.com/themrdemonized/xray-monolith/releases/download/2026.12.26/STALKER-Anomaly-modded-exes-MT_2026.12.26.zip';
const MANUAL =
  'Download the official Anomaly 1.5.3 full archive from https://www.moddb.com/mods/stalker-anomaly/downloads/stalker-anomaly-153 and retry with --archive <path>.';
const GB = 1024 ** 3;

export function parseArgs(args) {
  const result = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (
      !['--root', '--archive', '--monolith'].includes(key) ||
      !args[i + 1] ||
      args[i + 1].startsWith('--') ||
      result[key.slice(2)]
    )
      throw new Error(
        'Usage: node installer.mjs --root <launcher-dir> [--archive <official-7z>] [--monolith <release-zip>]',
      );
    result[key.slice(2)] = path.resolve(args[++i]);
  }
  if (!result.root) throw new Error('The --root launcher directory is required.');
  return result;
}
export async function digest(file, algorithm) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
export async function verifyArchive(file, kind, io = { stat, digest }) {
  const info = await io.stat(file);
  if (!info.isFile()) throw new Error(`Archive is not a file: ${file}`);
  if (kind === 'stock' && (info.size !== STOCK_SIZE || (await io.digest(file, 'md5')) !== STOCK_MD5))
    throw new Error(`Anomaly archive does not match the published 1.5.3 size and MD5. ${MANUAL}`);
  if (kind === 'monolith' && (await io.digest(file, 'sha256')) !== MONOLITH_SHA256)
    throw new Error('Monolith archive SHA-256 mismatch.');
}
export function findMirror(html) {
  const match = html.match(/\/downloads\/mirror\/277404\/\d+\/[a-zA-Z0-9]+/);
  if (!match) throw new Error(`ModDB did not provide a download mirror. ${MANUAL}`);
  return `https://www.moddb.com${match[0]}`;
}
async function download(url, dest, referer) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'ZoneM installer', ...(referer ? { Referer: referer } : {}) },
    signal: AbortSignal.timeout(30 * 60 * 1000),
  });
  if (!response.ok || !response.body) throw new Error(`Download failed (HTTP ${response.status}): ${url}`);
  const total = Number(response.headers.get('content-length'));
  const input = Readable.fromWeb(response.body);
  let bytes = 0,
    next = 0;
  input.on('data', (chunk) => {
    bytes += chunk.length;
    if (Date.now() >= next) {
      next = Date.now() + 1500;
      const progress = total ? Math.floor((100 * bytes) / total) + '%' : Math.round(bytes / 1048576) + ' MiB';
      console.log('Downloading ' + path.basename(dest) + '   ' + progress);
    }
  });
  await pipeline(input, createWriteStream(dest, { flags: 'wx' }));
}
async function stockDownload(dest) {
  try {
    const response = await fetch(START, {
      headers: {
        'User-Agent': 'ZoneM installer',
        Referer: 'https://www.moddb.com/mods/stalker-anomaly/downloads/stalker-anomaly-153',
      },
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await download(findMirror(await response.text()), dest, START);
  } catch (error) {
    throw new Error(`Automatic Anomaly download failed: ${error.message} ${MANUAL}`);
  }
}
async function exists(p) {
  try {
    await lstat(p);
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}
async function find7z(root) {
  const candidates = [
    path.join(root, 'tools', '7z.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, '7-Zip', '7z.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], '7-Zip', '7z.exe'),
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      await access(p);
      return p;
    } catch {}
  }
  // Allow an installed 7-Zip on PATH.
  try {
    await run('7z', ['i']);
    return '7z';
  } catch {
    throw new Error('7-Zip is required. Install it or place 7z.exe and its supporting files in tools/.');
  }
}
async function run(command, args) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`7-Zip failed with exit code ${code}.`)),
    );
  });
}
export async function install(options, overrides = {}) {
  const deps = { exists, statfs, find7z, stockDownload, download, verifyArchive, run, ...overrides };
  const { root, archive, monolith } = options;
  const game = path.join(root, 'Game');
  if (await deps.exists(game))
    throw new Error(`Game already exists: ${game}. No installation files were changed.`);
  for (const name of ['zonem.script', 'zonem_render.script'])
    await access(path.join(root, 'payload', 'client', 'gamedata', 'scripts', name));
  const space = await deps.statfs(root);
  const needed = (archive ? 25 : 35) * GB;
  if (Number(space.bavail) * Number(space.bsize) < needed)
    throw new Error(`At least ${needed / GB} GiB of free disk space is required in the launcher directory.`);
  const seven = await deps.find7z(root);
  const work = await mkdtemp(path.join(root, '.zonem-install-'));
  try {
    const stock = archive || path.join(work, 'Anomaly.7z');
    const release = monolith || path.join(work, 'monolith.zip');
    if (!archive) {
      console.log('Downloading Anomaly 1.5.3...');
      await deps.stockDownload(stock);
    }
    console.log('Verifying Anomaly archive...');
    await deps.verifyArchive(stock, 'stock');
    if (!monolith) {
      console.log('Downloading Monolith release...');
      await deps.download(RELEASE, release);
    }
    console.log('Verifying Monolith archive...');
    await deps.verifyArchive(release, 'monolith');
    const stage = path.join(work, 'Game');
    await mkdir(stage);
    console.log('Extracting Anomaly...');
    await deps.run(seven, ['x', stock, `-o${stage}`, '-y', '-bso0']);
    console.log('Applying Monolith...');
    await deps.run(seven, ['x', release, `-o${stage}`, '-y', '-bso0']);
    for (const required of ['bin/AnomalyDX11.exe', 'fsgame.ltx', 'db/mods/00_modded_exes_gamedata.db0'])
      if (!(await deps.exists(path.join(stage, required))))
        throw new Error(`Extracted installation is missing ${required}.`);
    const scripts = path.join(stage, 'gamedata', 'scripts');
    await mkdir(scripts, { recursive: true });
    for (const name of ['zonem.script', 'zonem_render.script'])
      await copyFile(
        path.join(root, 'payload', 'client', 'gamedata', 'scripts', name),
        path.join(scripts, name),
      );
    if (await deps.exists(game))
      throw new Error(`Game appeared during installation: ${game}. Refusing to overwrite it.`);
    console.log('Finalizing installation...');
    await rename(stage, game);
    console.log(`Installed: ${game}`);
  } finally {
    try {
      await rm(work, { recursive: true, force: true });
    } catch (error) {
      console.error(`Could not remove installer staging folder ${work}: ${error.message}`);
    }
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await install(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`Installation failed: ${error.message}`);
    process.exitCode = 1;
  }
}
