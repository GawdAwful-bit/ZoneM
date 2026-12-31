import { createHash, createPublicKey, verify } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { spawn, execFileSync } from 'node:child_process';
import { swap } from './swap.mjs';

const self = fileURLToPath(import.meta.url);
const project = 'GawdAwful-bit/ZoneM';
const filename = 'ZoneM-launcher-win-x64.zip';
const manifest = 'ZoneM-manifest.json';
const pinned = createPublicKey({
  format: 'der',
  type: 'spki',
  key: Buffer.from('MCowBQYDK2VwAyEAaT28vw22LxFWB+CuUOHa4v4aT4ZTf+Nm7rV3KLhSWL0=', 'base64'),
});
const limit = 256 * 1024 * 1024;
const installed = (root) => readFileSync(join(root, 'payload/version.txt'), 'utf8').trim();
const download = (tag, name) => 'https://github.com/' + project + '/releases/download/' + tag + '/' + name;

export function newer(tag, local) {
  const parts = (s) => /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(s)?.slice(1).map(Number);
  const a = parts(tag),
    b = parts(local);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

export const statement = ({ version, tag, size, sha256 }) =>
  Buffer.from(JSON.stringify([filename, version, tag, size, sha256]));

export function authenticate(doc, key = pinned) {
  const { version, tag, size, sha256, signature } = doc;
  if (
    typeof version !== 'string' ||
    !/^v\d+\.\d+\.\d+$/.test(version) ||
    typeof tag !== 'string' ||
    !(
      tag === version ||
      (tag.startsWith(version + '-playtest.') && /^\d+$/.test(tag.slice(version.length + 10)))
    ) ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > limit ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    typeof signature !== 'string' ||
    !verify(null, statement(doc), key, Buffer.from(signature, 'base64'))
  )
    throw Error('Invalid ZoneM release signature or metadata.');
  return { version, tag, size, sha256 };
}

async function fetchBytes(url, max) {
  const res = await fetch(url, { signal: AbortSignal.timeout(max > 2e6 ? 180000 : 12000) });
  if (!res.ok) throw Error('GitHub update request failed (' + res.status + ').');
  const chunks = [];
  let total = 0;
  for await (const bytes of res.body) {
    total += bytes.length;
    if (total > max) throw Error('Update download exceeded its size limit.');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

export async function available(root, offline) {
  const local = installed(root);
  if (offline) {
    const doc = authenticate(JSON.parse(readFileSync(join(offline, manifest), 'utf8')));
    return newer(doc.version, local) ? doc : null;
  }
  const releases = JSON.parse(
    await fetchBytes('https://api.github.com/repos/' + project + '/releases?per_page=20', 2e6),
  );
  const choices = releases
    .filter(
      (r) =>
        !r.draft && r.assets.some((a) => a.name === manifest) && r.assets.some((a) => a.name === filename),
    )
    .map((r) => r.tag_name)
    .filter((tag) => /^v\d+\.\d+\.\d+(-playtest\.\d+)?$/.test(tag) && newer(tag.split('-')[0], local))
    .sort((a, b) =>
      newer(b.split('-')[0], a.split('-')[0]) ? 1 : newer(a.split('-')[0], b.split('-')[0]) ? -1 : 0,
    );
  if (!choices.length) return null;
  const doc = authenticate(JSON.parse(await fetchBytes(download(choices[0], manifest), 8192)));
  if (doc.tag !== choices[0]) throw Error('Unexpected ZoneM release tag.');
  return doc;
}

export function checkArchive(bytes, doc) {
  if (bytes.length !== doc.size || createHash('sha256').update(bytes).digest('hex') !== doc.sha256)
    throw Error('Update integrity check failed.');
}

function files(root, prefix = '') {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap((entry) => {
    const name = prefix + entry.name;
    if (entry.isDirectory()) return files(root, name + '/');
    if (!entry.isFile()) throw Error('Unexpected entry in update archive.');
    return [name];
  });
}

export async function stageUpdate(root, offline, preview) {
  const doc = await available(root, offline);
  if (!doc) throw Error('No newer ZoneM release is available.');
  console.log('Verifying ZoneM ' + doc.version + '…');
  const bytes = offline
    ? readFileSync(join(offline, filename))
    : await fetchBytes(download(doc.tag, filename), doc.size);
  checkArchive(bytes, doc);
  const work = mkdtempSync(join(tmpdir(), 'ZoneM-update-'));
  try {
    const stage = join(work, 'stage');
    const zip = join(work, filename);
    writeFileSync(zip, bytes, { flag: 'wx' });
    execFileSync(join(root, 'tools/7z.exe'), ['x', '-y', '-o' + stage, zip], {
      windowsHide: true,
      stdio: 'ignore',
    });
    rmSync(zip);
    if (installed(stage) !== doc.version || !existsSync(join(stage, 'ZoneM.exe')))
      throw Error('Incomplete ZoneM package.');
    for (const file of ['updater.mjs', 'swap.mjs']) copyFileSync(join(dirname(self), file), join(work, file));
    const runtime = join(work, 'node.exe');
    copyFileSync(process.execPath, runtime);
    const child = spawn(
      runtime,
      [
        join(work, 'updater.mjs'),
        'finish',
        root,
        String(process.ppid),
        doc.version,
        ...(preview ? [resolve(preview)] : []),
      ],
      {
        cwd: work,
        stdio: 'ignore',
        detached: true,
        windowsHide: true,
      },
    );
    await once(child, 'spawn');
    child.unref();
  } catch (error) {
    rmSync(work, { recursive: true, force: true });
    throw error;
  }
}

async function finish(root, pid, version) {
  const log = join(root, 'ZoneM-update.log');
  const stage = join(dirname(self), 'stage');
  try {
    for (let i = 0; i < 1200; i++) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        if (error.code === 'ESRCH') break;
        throw error;
      }
      if (i === 1199) throw Error('Close ZoneM and retry the update.');
      await delay(250);
    }
    await delay(500);
    if (!newer(version, installed(root))) return;
    const { backup } = await swap(root, stage, files(stage));
    writeFileSync(log, 'Installed ' + version + '\nBackup: ' + backup + '\n');
    const preview = process.argv[6];
    const ui = spawn(join(root, 'ZoneM.exe'), preview ? ['--preview', preview] : [], {
      cwd: root,
      stdio: 'ignore',
      detached: true,
      windowsHide: !!preview,
    });
    await once(ui, 'spawn');
    ui.unref();
  } catch (error) {
    writeFileSync(log, 'Update failed: ' + error.message + '\n');
    process.exitCode = 1;
  } finally {
    rmSync(stage, { recursive: true, force: true });
    // A running Windows process cannot delete its own executable.
    const cleanup = spawn(
      join(root, 'node.exe'),
      [
        '-e',
        `
      const fs=require('node:fs'),path=require('node:path');
      const folder=process.argv[1];
      let attempts=0;
      const timer=setInterval(()=>{
        if(++attempts>40) return clearInterval(timer);
        try {
          for(const name of ['node.exe','updater.mjs','swap.mjs']) fs.rmSync(path.join(folder,name),{force:true});
          fs.rmdirSync(folder);
          clearInterval(timer);
        } catch {}
      },250);`,
        dirname(self),
      ],
      { cwd: root, stdio: 'ignore', detached: true, windowsHide: true },
    );
    cleanup.on('error', () => {});
    cleanup.unref();
  }
}

if (
  process.argv[2] === 'finish' &&
  resolve(process.argv[1]) === self &&
  /^\d+$/.test(process.argv[4]) &&
  /^ZoneM-update-[\w-]+$/.test(dirname(self).split(/[\\/]/).at(-1))
)
  await finish(resolve(process.argv[3]), Number(process.argv[4]), process.argv[5]);
