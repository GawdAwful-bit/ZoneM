import { createHash } from 'node:crypto';
import { lstat, mkdir, open, realpath, rmdir, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { TextDecoder } from 'node:util';

export const PACK_LIMITS = Object.freeze({
  manifestBytes: 8 * 1024,
  packs: 32,
  assets: 256,
  assetBytes: 16 * 1024 * 1024,
  totalBytes: 64 * 1024 * 1024,
});
const namespace = 'zonem_packs';
const manifestFields = ['schema', 'roots', 'packs', 'id', 'version', 'requires', 'assets', 'path', 'bytes', 'sha256'];
const utf8 = new TextDecoder('utf-8', { fatal: true });
const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/;
const segment = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,31}(?![\s\S])/.test(value)
  && !reserved.test(value);
const versionPattern = /^(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}(?![\s\S])/;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function fields(value, expected) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== expected.length || !expected.every((key) => Object.hasOwn(value, key))) {
    throw new Error('Invalid pack manifest fields.');
  }
}

function list(value, max) {
  if (!Array.isArray(value) || value.length > max) throw new Error('Invalid pack manifest list.');
  return value;
}

function reference(value) {
  fields(value, ['id', 'version']);
  if (!segment(value.id) || typeof value.version !== 'string' || !versionPattern.test(value.version))
    throw new Error('Invalid pack reference.');
  return value;
}

function assetPath(value) {
  if (typeof value !== 'string' || value.length > 144) throw new Error('Invalid pack asset path.');
  const [kind, ...parts] = value.split('/');
  const extension = kind === 'textures' ? '.dds' : kind === 'sounds' ? '.ogg' : '';
  const leaf = parts.pop();
  if (!extension || !leaf?.endsWith(extension) || parts.length > 3
    || !segment(leaf.slice(0, -extension.length)) || !parts.every(segment))
    throw new Error('Invalid pack asset path.');
  return { kind, parts: [...parts, leaf] };
}

function assetDescriptor(value) {
  fields(value, ['path', 'bytes', 'sha256']);
  assetPath(value.path);
  if (!Number.isSafeInteger(value.bytes) || value.bytes < 1 || value.bytes > PACK_LIMITS.assetBytes
    || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}(?![\s\S])/.test(value.sha256))
    throw new Error('Invalid pack asset size or SHA-256.');
  return value;
}

function manifestJSON(input) {
  if (typeof input === 'string') {
    if (Buffer.byteLength(input) > PACK_LIMITS.manifestBytes) throw new Error('Pack manifest too large.');
    return JSON.parse(input);
  }
  if (!(input instanceof Uint8Array)) throw new TypeError('Pack manifest must be UTF-8 JSON.');
  if (input.byteLength > PACK_LIMITS.manifestBytes) throw new Error('Pack manifest too large.');
  return JSON.parse(utf8.decode(input));
}

/** Validate a server manifest and return the selected packs, dependencies first. */
export function resolvePackManifest(input) {
  const manifest = manifestJSON(input);
  fields(manifest, ['schema', 'roots', 'packs']);
  if (manifest.schema !== 1) throw new Error('Unsupported pack manifest schema.');

  const catalog = new Map();
  const key = ({ id, version }) => `${id}@${version}`;
  for (const pack of list(manifest.packs, PACK_LIMITS.packs)) {
    fields(pack, ['id', 'version', 'requires', 'assets']);
    reference({ id: pack.id, version: pack.version });
    if (catalog.has(key(pack))) throw new Error('Duplicate pack version.');
    const requirements = list(pack.requires, PACK_LIMITS.packs).map(reference);
    if (new Set(requirements.map(key)).size !== requirements.length) throw new Error('Duplicate pack dependency.');
    const assets = list(pack.assets, PACK_LIMITS.assets).map(assetDescriptor);
    if (new Set(assets.map(({ path }) => path)).size !== assets.length) throw new Error('Duplicate pack asset path.');
    catalog.set(key(pack), pack);
  }

  const selected = new Map();
  const pending = new Set();
  const packs = [];
  let assetCount = 0;
  let bytes = 0;
  function visit(ref) {
    const name = key(ref);
    if (pending.has(name)) throw new Error('Pack dependency cycle.');
    if (selected.has(ref.id)) {
      if (selected.get(ref.id) !== ref.version) throw new Error('Conflicting versions for a selected pack.');
      return;
    }
    const pack = catalog.get(name);
    if (!pack) throw new Error('Pack dependency is missing.');
    pending.add(name);
    selected.set(ref.id, ref.version);
    for (const dependency of pack.requires) visit(dependency);
    pending.delete(name);
    for (const asset of pack.assets) {
      assetCount++;
      bytes += asset.bytes;
    }
    if (assetCount > PACK_LIMITS.assets || bytes > PACK_LIMITS.totalBytes)
      throw new Error('Selected packs exceed the asset budget.');
    packs.push(Object.freeze({
      id: pack.id, version: pack.version,
      requires: Object.freeze(pack.requires.map(Object.freeze)),
      assets: Object.freeze(pack.assets.map(Object.freeze)),
    }));
  }
  for (const root of list(manifest.roots, PACK_LIMITS.packs)) visit(reference(root));
  return Object.freeze(packs);
}

/** Extract the optional, validated manifest from a decoded authenticated server frame. */
export function sessionPackManifest(frame) {
  if (!Object.hasOwn(frame, 'packs')) return undefined;
  if (!frame.packs || typeof frame.packs !== 'object' || Array.isArray(frame.packs))
    throw new Error('Invalid server pack manifest.');
  const json = JSON.stringify(frame.packs);
  resolvePackManifest(json);
  // Ignore object-key order when comparing ready and welcome. Keep array order.
  return JSON.stringify(frame.packs, manifestFields);
}

export function checkWelcomePacks(expected, welcome) {
  if (sessionPackManifest(welcome) !== expected)
    throw new Error('The server changed its asset pack manifest after the launch check. Rejoin after the host verifies the manifest.');
}

// Only the legacy two-dimensional block-compressed DDS formats used by the game.
function validDds(bytes) {
  if (bytes.length < 128 || bytes.toString('latin1', 0, 4) !== 'DDS '
    || bytes.readUInt32LE(4) !== 124 || bytes.readUInt32LE(76) !== 32) return false;
  const flags = bytes.readUInt32LE(8);
  const caps = bytes.readUInt32LE(108);
  const height = bytes.readUInt32LE(12);
  const width = bytes.readUInt32LE(16);
  const mips = bytes.readUInt32LE(28) || 1;
  const format = bytes.toString('latin1', 84, 88);
  const blockSize = format === 'DXT1' ? 8 : format === 'DXT3' || format === 'DXT5' ? 16 : 0;
  if (!blockSize || bytes.readUInt32LE(80) !== 4 || (flags & 0x1007) !== 0x1007 || (flags & ~0xa1007)
    || !(caps & 0x1000) || (caps & ~0x401008)
    || bytes.readUInt32LE(24) > 1 || bytes.readUInt32LE(112) !== 0
    || !width || !height || width > 4096 || height > 4096
    || mips > 1 + Math.floor(Math.log2(Math.max(width, height)))) return false;
  if (mips > 1 && (!(flags & 0x20000) || (caps & 0x400008) !== 0x400008)) return false;
  const declaredSize = bytes.readUInt32LE(20);
  const topSize = Math.ceil(width / 4) * Math.ceil(height / 4) * blockSize;
  if ((declaredSize || (flags & 0x80000)) && declaredSize !== topSize) return false;
  let size = 128;
  for (let level = 0; level < mips; level++) {
    size += Math.ceil(Math.max(1, width >> level) / 4) * Math.ceil(Math.max(1, height >> level) / 4) * blockSize;
  }
  return size === bytes.length;
}

const oggCrcTable = Array.from({ length: 256 }, (_, byte) => {
  let crc = byte << 24;
  for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ ((crc >>> 31) ? 0x04c11db7 : 0);
  return crc;
});

function validOggCrc(bytes, start, end) {
  let crc = 0;
  for (let index = start; index < end; index++) {
    const byte = index >= start + 22 && index < start + 26 ? 0 : bytes[index];
    crc = (crc << 8) ^ oggCrcTable[(crc >>> 24) ^ byte];
  }
  return (crc >>> 0) === bytes.readUInt32LE(start + 22);
}

function validVorbisComment(packet) {
  let offset = 7;
  function skipString() {
    if (offset + 4 > packet.length) return false;
    offset += 4 + packet.readUInt32LE(offset);
    return offset < packet.length;
  }
  if (!skipString() || offset + 4 > packet.length) return false;
  const count = packet.readUInt32LE(offset);
  offset += 4;
  if (count > (packet.length - offset - 1) / 4) return false;
  for (let index = 0; index < count; index++) {
    if (!skipString()) return false;
  }
  return offset === packet.length - 1 && packet[offset] === 1;
}

// Check Ogg framing and Vorbis identification, comment and setup packet types.
// The game still owns Vorbis decoding and interpretation of sound metadata.
function validOgg(bytes) {
  let offset = 0;
  let serial;
  let page = 0;
  let packets = 0;
  let continued = false;
  let ended = false;
  let packetSize = 0;
  const commentParts = [];
  const prefix = Buffer.alloc(30);
  const headerTypes = [1, 3, 5];
  while (offset < bytes.length) {
    if (ended || bytes.length - offset < 27 || bytes.toString('latin1', offset, offset + 4) !== 'OggS'
      || bytes[offset + 4] !== 0) return false;
    const flags = bytes[offset + 5];
    const count = bytes[offset + 26];
    const stream = bytes.readUInt32LE(offset + 14);
    serial ??= stream;
    if (serial !== stream || bytes.readUInt32LE(offset + 18) !== page || (flags & ~7)
      || Boolean(flags & 2) !== (page === 0) || Boolean(flags & 1) !== continued
      || count === 0 || offset + 27 + count > bytes.length) return false;
    let body = offset + 27 + count;
    for (let i = 0; i < count; i++) {
      const size = bytes[offset + 27 + i];
      if (body + size > bytes.length) return false;
      if (packetSize < prefix.length) bytes.copy(prefix, packetSize, body, body + Math.min(size, prefix.length - packetSize));
      if (packets === 1) {
        if (packetSize + size > 65536) return false;
        if (size) commentParts.push(bytes.subarray(body, body + size));
      }
      packetSize += size;
      body += size;
      continued = size === 255;
      if (continued) continue;
      if (packets < 3 && (packetSize < 7 || prefix[0] !== headerTypes[packets]
        || prefix.toString('latin1', 1, 7) !== 'vorbis')) return false;
      if (packets === 0 && (page !== 0 || count !== 1 || packetSize !== 30
        || prefix.readUInt32LE(7) !== 0 || (prefix[11] !== 1 && prefix[11] !== 2)
        || !prefix.readUInt32LE(12) || prefix.readUInt32LE(12) > 96000 || prefix[29] !== 1
        || (prefix[28] & 15) < 6 || (prefix[28] >>> 4) > 13 || (prefix[28] >>> 4) < (prefix[28] & 15))) return false;
      if (packets === 1 && !validVorbisComment(Buffer.concat(commentParts, packetSize))) return false;
      if (packets === 2 && packetSize < 8) return false;
      if (packets >= 3 && (!packetSize || (prefix[0] & 1))) return false;
      packets++;
      packetSize = 0;
    }
    if (!validOggCrc(bytes, offset, body)) return false;
    ended = Boolean(flags & 4);
    page++;
    offset = body;
  }
  return ended && !continued && packets >= 4;
}

/** Verify exact length, SHA-256 and the permitted asset format, returning a private byte copy. */
export function verifyPackAsset(descriptor, data) {
  const { path, bytes, sha256: hash } = assetDescriptor(descriptor);
  if (!(data instanceof Uint8Array) || data.byteLength !== bytes) throw new Error('Pack asset size mismatch.');
  const copy = Buffer.from(data);
  if (sha256(copy) !== hash) throw new Error('Pack asset SHA-256 mismatch.');
  const valid = assetPath(path).kind === 'textures' ? validDds(copy) : validOgg(copy);
  if (!valid) throw new Error('Pack asset format is invalid or unsupported.');
  return copy;
}

const sameIdentity = (a, b) => a.ino !== 0n && a.ino === b.ino && a.dev === b.dev;
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const stats = (path) => lstat(path, { bigint: true });

async function directory(path) {
  const info = await stats(path);
  if (!info.isDirectory() || info.isSymbolicLink() || info.ino === 0n || !samePath(path, await realpath(path)))
    throw new Error('Pack paths must use ordinary directories without links.');
  return info;
}

async function walk(root, parts, prepared) {
  if (!sameIdentity(root.info, await directory(root.path))) throw new Error('Game directory changed.');
  let path = root.path;
  let relative = '';
  for (const part of parts) {
    relative += relative ? '/' + part : part;
    path = join(path, part);
    const info = await directory(path);
    const original = prepared?.get(relative);
    if (original && !sameIdentity(original, info)) throw new Error('Pack parent directory was replaced.');
  }
  return path;
}

async function createDirectory(root, parts, prepared, journal, exclusive = false) {
  const parent = await walk(root, parts.slice(0, -1), prepared);
  const path = join(parent, parts.at(-1));
  let created = false;
  try {
    await mkdir(path);
    created = true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (exclusive) throw new Error('Pack destination already exists.', { cause: error });
  }
  const info = await directory(path);
  if (created) journal.push({ parts, info });
  prepared.set(parts.join('/'), info);
}

async function writeAsset(root, parts, bytes, descriptor, prepared, journal) {
  const parents = parts.slice(0, -1);
  const parent = await walk(root, parents, prepared);
  const path = join(parent, parts.at(-1));
  const file = await open(path, 'wx');
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile() || info.ino === 0n || info.nlink !== 1n)
      throw new Error('Could not identify newly created pack asset.');
    const entry = { parts, info, descriptor, partial: bytes };
    journal.push(entry);
    await walk(root, parents, prepared);
    if (!sameIdentity(info, await stats(path))) throw new Error('Pack asset path changed during installation.');
    await file.writeFile(bytes);
    entry.partial = undefined;
  } finally {
    await file.close();
  }
}

async function readExact(file, length) {
  const bytes = Buffer.alloc(length);
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
    if (!bytesRead) return null;
    offset += bytesRead;
  }
  return bytes;
}

const sameFileState = (a, b) => sameIdentity(a, b) && a.nlink === b.nlink
  && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

async function removeAsset(root, entry, prepared) {
  const parents = entry.parts.slice(0, -1);
  const parent = await walk(root, parents, prepared);
  const path = join(parent, entry.parts.at(-1));
  const info = await stats(path);
  if (!info.isFile() || !sameIdentity(entry.info, info)) throw new Error('Pack asset was replaced.');
  const expected = BigInt(entry.descriptor.bytes);
  if (info.nlink !== 1n || (entry.partial ? info.size > expected : info.size !== expected))
    throw new Error('Pack asset changed.');
  const file = await open(path, 'r');
  try {
    if (!sameFileState(info, await file.stat({ bigint: true }))) throw new Error('Pack asset changed.');
    const size = Number(info.size);
    const bytes = await readExact(file, size);
    const matching = bytes && (entry.partial ? bytes.equals(entry.partial.subarray(0, size))
      : sha256(bytes) === entry.descriptor.sha256);
    if (!matching || !sameFileState(info, await file.stat({ bigint: true }))) throw new Error('Pack asset changed.');
  } finally {
    await file.close();
  }
  await walk(root, parents, prepared);
  if (!sameFileState(info, await stats(path))) throw new Error('Pack asset changed.');
  await unlink(path);
}

function cleanupProblem(entry, cause) {
  return new Error(`Could not remove Game/${entry.parts.join('/')}: ${cause.message}`, { cause });
}

async function removeDirectories(root, entries, prepared, errors) {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    try {
      const parent = await walk(root, entry.parts.slice(0, -1), prepared);
      const path = join(parent, entry.parts.at(-1));
      if (!sameIdentity(entry.info, await directory(path))) throw new Error('Pack directory was replaced.');
      await rmdir(path);
      entries.splice(index, 1);
    } catch (error) {
      if (error.code === 'ENOENT') entries.splice(index, 1);
      else if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') errors.push(cleanupProblem(entry, error));
    }
  }
}

async function removeOwned(root, files, directories, prepared) {
  const errors = [];
  for (let index = files.length - 1; index >= 0; index--) {
    try {
      await removeAsset(root, files[index], prepared);
      files.splice(index, 1);
    } catch (error) {
      if (error.code === 'ENOENT') files.splice(index, 1);
      else errors.push(cleanupProblem(files[index], error));
    }
  }
  await removeDirectories(root, directories, prepared, errors);
  if (errors.length) throw new AggregateError(errors, errors[0].message);
}

/**
 * Install into the supplied, existing Game directory. readAsset receives
 * { id, version, path, bytes, sha256 } and returns bytes. There are no network
 * calls here. Await cleanup after the game closes, including failed joins.
 */
export async function installPacks(gameRoot, manifest, readAsset) {
  if (typeof readAsset !== 'function') throw new TypeError('Pass a pack asset reader.');
  const selected = resolvePackManifest(manifest);
  const absolute = resolve(gameRoot);
  const initial = await stats(absolute);
  if (!initial.isDirectory() || initial.isSymbolicLink()) throw new Error('Invalid game directory.');
  const path = await realpath(absolute);
  const root = { path, info: await directory(path) };
  if (!sameIdentity(initial, root.info)) throw new Error('Game directory changed.');
  const verified = [];
  for (const pack of selected) {
    for (const descriptor of pack.assets) {
      const ref = Object.freeze({ id: pack.id, version: pack.version, ...descriptor });
      const bytes = verifyPackAsset(descriptor, await readAsset(ref));
      const { kind, parts } = assetPath(descriptor.path);
      verified.push({ ref, descriptor, bytes, dirs: ['gamedata', kind, namespace, pack.id], parts });
    }
  }

  const files = [];
  const directories = [];
  const prepared = new Map();
  let activeCleanup;
  function cleanup() {
    activeCleanup ??= removeOwned(root, files, directories, prepared).finally(() => { activeCleanup = undefined; });
    return activeCleanup;
  }
  try {
    for (const { dirs, parts, bytes, descriptor } of verified) {
      const destination = [...dirs, ...parts];
      for (let length = 1; length < destination.length; length++) {
        const parent = destination.slice(0, length);
        const key = parent.join('/');
        if (prepared.has(key)) continue;
        await createDirectory(root, parent, prepared, directories, length === dirs.length);
      }
      await writeAsset(root, destination, bytes, descriptor, prepared, files);
    }
  } catch (error) {
    try {
      await cleanup();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], `Pack install failed: ${error.message}. ${cleanupError.message}`);
    }
    throw error;
  }
  const assets = verified.map(({ ref, dirs, parts }) => Object.freeze({
    ...ref, resource: [...dirs.slice(1), ...parts].join('/'),
  }));
  return Object.freeze({ assets: Object.freeze(assets), cleanup });
}

/** Install server-selected assets from the player's manually provisioned Packs directory. */
export async function installLocalPacks(launcherRoot, manifest) {
  if (manifest === undefined) return undefined;
  const root = await realpath(resolve(launcherRoot));
  let source;
  return installPacks(join(root, 'Game'), manifest, async ({ id, version, path, bytes }) => {
    const relative = [id, version, ...path.split('/')];
    try {
      if (!source) {
        const directoryPath = join(root, 'Packs');
        source = { path: directoryPath, info: await directory(directoryPath) };
      }
      const parent = await walk(source, relative.slice(0, -1));
      const filename = join(parent, relative.at(-1));
      const info = await stats(filename);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('Pack source must be an ordinary local file.');
      if (info.size !== BigInt(bytes)) throw new Error('Local pack asset size mismatch.');
      const file = await open(filename, 'r');
      try {
        const opened = await file.stat({ bigint: true });
        if (!sameIdentity(info, opened) || opened.size !== info.size)
          throw new Error('Local pack asset changed while opening.');
        const data = await readExact(file, bytes);
        const after = await file.stat({ bigint: true });
        if (!data || after.size !== opened.size || after.mtimeNs !== opened.mtimeNs || after.ctimeNs !== opened.ctimeNs)
          throw new Error('Local pack asset changed while reading.');
        return data;
      } finally {
        await file.close();
      }
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('Missing local pack asset: Packs/' + relative.join('/'));
      throw error;
    }
  });
}
