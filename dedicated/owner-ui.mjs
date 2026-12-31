import { randomUUID } from 'node:crypto';
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { adminCommand } from './admin.mjs';

const intervalMs = 500;
const freshMs = 3000;
const commandIntervalMs = 1000;
const rosterLimit = 1024 * 1024;
const snapshotLimit = 128 * 1024;
const tokenPattern = /^[a-f0-9]{32}$/;
const playerId = /^[A-Za-z0-9_-]{1,40}$/;
const itemSection = /^(?:[a-z0-9_]{1,64}|ammo_[0-9]{0,2}\.[0-9]{1,3}[a-z0-9_]{1,48})$/;
const windows = process.platform === 'win32';
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });
const regular = (info) => info?.isFile() && info.nlink === 1;
const fresh = (stamp, now) => Number.isFinite(stamp) && stamp <= now + 100 && now - stamp <= freshMs;

function localPath(input) {
  return isAbsolute(input) && !input.split(/[/\\]/).includes('..') &&
    (!windows || /^[A-Za-z]:[/\\][^:*?"<>|]*$/.test(input));
}

function localDirectory(path) {
  if (!localPath(path)) throw Error('Expected a local absolute path.');
  const root = parse(path).root;
  let current = root;
  for (const part of relative(root, path).split(sep).filter(Boolean)) {
    current = join(current, part);
    if (!entry(current)?.isDirectory()) throw Error('Expected an existing regular directory.');
  }
  const canonical = realpathSync.native(path);
  if (!localPath(canonical) || relative(canonical, path) !== '') throw Error('Directory resolves elsewhere.');
}

function readLocal(path, limit) {
  const original = entry(path);
  if (!original) return null;
  if (!regular(original) || original.size > limit) throw Error('Invalid file.');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (windows ? 0 : (constants.O_NOFOLLOW ?? 0)));
  try {
    const before = fstatSync(fd);
    if (!regular(before) || before.dev !== original.dev || before.ino !== original.ino || before.size > limit)
      throw Error('File changed before reading.');
    const bytes = Buffer.allocUnsafe(before.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = readSync(fd, bytes, count, bytes.length - count, null);
      if (read === 0) break;
      count += read;
    }
    const after = fstatSync(fd);
    if (count !== before.size || after.mtimeMs !== before.mtimeMs || after.size !== before.size)
      throw Error('File changed while reading.');
    return { text: decoder.decode(bytes.subarray(0, count)), mtime: after.mtimeMs };
  } finally {
    closeSync(fd);
  }
}

function settings(directory) {
  const input = readLocal(join(directory, 'AdminOverlay.cfg'), 4096)?.text ?? '';
  const options = new Map();
  for (const line of input.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^(gameFolder|hotkey)\s*=\s*(.+)$/.exec(trimmed);
    if (!match || options.has(match[1])) throw Error('Invalid overlay setting.');
    options.set(match[1], match[2]);
  }
  const game = options.get('gameFolder');
  const key = /^F([1-9]|1[0-9]|2[0-4])$/i.exec(options.get('hotkey') ?? 'F8');
  if (!key || (game && !localPath(game))) throw Error('Invalid overlay setting.');
  return { gameFiles: game && join(resolve(game), 'appdata', 'zonem'), hotkey: Number(key[1]) };
}

function readRoster(path, now) {
  const input = readLocal(path, rosterLimit);
  if (!input || !fresh(input.mtime, now)) throw Error('Roster unavailable.');
  const { updatedAt, players } = JSON.parse(input.text);
  if (!Number.isSafeInteger(updatedAt) || !fresh(updatedAt, now) || !Array.isArray(players) || players.length > 1024)
    throw Error('Invalid roster.');
  const ids = new Set();
  for (const player of players) {
    if (typeof player?.id !== 'string' || !playerId.test(player.id) || ids.has(player.id) ||
        typeof player.name !== 'string' || typeof player.god !== 'boolean' || typeof player.noclip !== 'boolean' ||
        typeof player.supported !== 'boolean') throw Error('Invalid player.');
    ids.add(player.id);
  }
  return players;
}

function readItems(path) {
  const input = readLocal(path, 128 * 1024);
  const data = input ? JSON.parse(input.text) : {};
  if (!data || Object.getPrototypeOf(data) !== Object.prototype || Object.keys(data).length > 1024)
    throw Error('Invalid item catalog.');
  const items = new Map();
  for (const [section, label] of Object.entries(data)) {
    if (itemSection.test(section) && typeof label === 'string') {
      const bytes = Buffer.from(label.replace(/[\p{C}\s]+/gu, ' ').trim());
      let end = Math.min(bytes.length, 96);
      while ((bytes[end] & 0xc0) === 0x80) end--;
      const name = bytes.toString('utf8', 0, end).trimEnd();
      if (name) items.set(section, name);
    }
  }
  return items;
}

function previousState(path) {
  const state = readLocal(path, snapshotLimit);
  if (!state || !state.text.endsWith('\nEND\n')) return null;
  const line = state.text.split('\n', 1)[0];
  const match = /^ZMUI1 ([a-f0-9]{32}) ([1-9][0-9]*) (?:[1-9]|1[0-9]|2[0-4]) (0|[1-9][0-9]*) (idle|pending|queued|failed)$/.exec(line);
  if (!match) return null;
  const rev = Number(match[2]);
  const ack = Number(match[3]);
  return Number.isSafeInteger(rev) && rev < Number.MAX_SAFE_INTEGER && Number.isSafeInteger(ack)
    ? { token: match[1], rev, ack, status: match[4] } : null;
}

function writeState(path, text) {
  if (Buffer.byteLength(text) > snapshotLimit) throw Error('State is too large.');
  const existing = entry(path);
  if (existing && !regular(existing)) throw Error('Invalid state file.');
  const temp = join(dirname(path), `.owner-ui-${randomUUID()}.tmp`);
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try { writeFileSync(fd, text, 'utf8'); }
    finally { closeSync(fd); }
    renameSync(temp, path);
  } finally {
    try { unlinkSync(temp); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

function readCommand(path, token, now, after, lastSeq) {
  let input;
  try { input = readLocal(path, 384); }
  catch { return null; }
  if (!input || !fresh(input.mtime, now) || Math.floor(input.mtime) <= after || !input.text.endsWith('\n')) return null;
  const match = /^ZMUI1 ([a-f0-9]{32}) ([1-9][0-9]{0,15}) ([a-z]{1,16}) ([A-Za-z0-9_-]{1,40}) ([A-Za-z0-9_.-]{1,64}) (0|[1-9]|10)\n$/.exec(input.text);
  if (!match || match[0] !== input.text || match[1] !== token) return null;
  const [, , seq, action, id, value, count] = match;
  const number = Number(seq);
  return Number.isSafeInteger(number) && number > lastSeq ? { seq: number, action, id, value, count: Number(count) } : null;
}

export function startOwnerUi(directory, onStatus = () => {}) {
  let config;
  directory = resolve(directory);
  try {
    localDirectory(directory);
    config = settings(directory);
  } catch { /* An invalid configuration keeps the helper idle. */ }

  let current;
  let active = false;
  let rev = 0;
  let pending = false;
  let lastDispatch = -Infinity;
  const retired = new Set();

  function tick() {
    const now = Date.now();
    let online = false;
    try {
      const game = config?.gameFiles;
      if (!game) return;
      localDirectory(game);
      localDirectory(join(directory, '.admin'));
      const ready = readLocal(join(game, 'ui-ready.txt'), 33);
      const token = ready?.text.slice(0, -1);
      if (!ready || !fresh(ready.mtime, now) || !ready.text.endsWith('\n') || !tokenPattern.test(token) ||
          readLocal(join(game, 'replica.txt'), 16)?.text !== 'client' ||
          readLocal(join(game, 'link.txt'), 16)?.text !== 'online') return;
      const players = readRoster(join(directory, '.admin', 'players.json'), now);
      const items = readItems(join(directory, 'admin-items.json'));
      const statePath = join(game, 'ui-state.txt');
      const newSession = current?.token !== token;
      if (newSession) {
        if (retired.has(token) || retired.size >= 1024) return;
        if (current) retired.add(current.token);
        const prior = previousState(statePath);
        rev = Math.max(rev, prior?.rev ?? 0);
        if (prior && prior.token !== token) retired.add(prior.token);
        const same = prior?.token === token;
        const status = same ? (prior.status === 'pending' ? 'failed' : prior.status) : 'idle';
        current = { token, ack: same ? prior.ack : 0, status, after: now };
      }

      const session = current;
      const command = active && !newSession && !pending && performance.now() - lastDispatch >= commandIntervalMs &&
        readCommand(join(game, 'ui-command.txt'), token, now, session.after, session.ack);
      const valid = command && players.some(({ id, supported }) => id === command.id && supported) &&
        (command.action === 'give'
          ? command.count >= 1 && items.has(command.value)
          : ['god', 'noclip'].includes(command.action) && ['on', 'off'].includes(command.value) && command.count === 0);
      const ack = command ? command.seq : session.ack;
      const status = command ? (valid ? 'pending' : 'failed') : session.status;
      rev = Math.max(now, rev + 1);
      const rows = players.map(({ id, name, god, noclip, supported }) =>
        `p ${id} ${Number(god)} ${Number(noclip)} ${Number(supported)} ${name.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 64) || id}`);
      const labels = [...items].map(([section, label]) => `i ${section} ${label}`);
      // Publish the replay guard before crossing into the owner command inbox.
      writeState(statePath, [`ZMUI1 ${token} ${rev} ${config.hotkey} ${ack} ${status}`, ...rows, ...labels, 'END', ''].join('\n'));
      if (!active || newSession) session.after = Date.now();
      session.ack = ack;
      session.status = status;
      online = true;
      if (valid) {
        pending = true;
        lastDispatch = performance.now();
        const { action, id, value } = command;
        const count = action === 'give' ? command.count : undefined;
        void adminCommand(directory, action, id, { role: 'owner', value, count }).then(
          (reply) => { session.status = reply.outcome === 'completed' && reply.code === 'queued' ? 'queued' : 'failed'; },
          () => { session.status = 'failed'; },
        ).finally(() => { pending = false; });
      }
    } catch { /* Read races and unavailable files are retried on the next tick. */ }
    finally {
      active = online;
      onStatus(online ? 'active' : 'idle');
    }
  }

  tick();
  const timer = setInterval(tick, intervalMs);
  return { close() { clearInterval(timer); } };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const helper = startOwnerUi(dirname(fileURLToPath(import.meta.url)), (state) => {
    if (!process.stdout.writableNeedDrain) process.stdout.write(state + '\n');
  });
  // The overlay keeps this pipe open for the lifetime of its helper.
  process.stdin.on('end', () => process.exit(0));
  process.stdin.on('error', () => process.exit(0));
  process.stdout.on('error', () => process.exit(0));
  process.on('SIGTERM', () => { helper.close(); process.exit(0); });
  process.stdin.resume();
}
