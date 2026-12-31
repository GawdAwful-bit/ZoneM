import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  scryptSync,
} from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, parse, resolve, sep } from 'node:path';
import { identityId, validName } from '../src/identity.mjs';

const extension = '.zonem-profile';
const magic = Buffer.from('ZoneM profile\x01');
const saltLength = 16;
const ivLength = 12;
const tagLength = 16;
const headerLength = magic.length + saltLength + ivLength;
const maxFileSize = 16384;
const keyName = 'player.key';
const metadataName = 'player.json';

function checkPassword(password) {
  if (typeof password !== 'string' || password.length < 10 || password.length > 128)
    throw Error('Use a passphrase of 10–128 characters.');
}

function safePath(path) {
  if (typeof path !== 'string' || !path.trim() || /[\x00-\x1f\x7f]/.test(path))
    throw Error('Invalid profile path.');
  const windows = process.platform === 'win32';
  if (windows && (/^[\\/]{2}[?.][\\/]/.test(path) || /^[a-z]:($|[^\\/])/i.test(path)))
    throw Error('Unsafe profile path.');
  const pathWithoutDrive = windows ? path.replace(/^[a-z]:/i, '') : path;
  for (const part of pathWithoutDrive.split(windows ? /[\\/]/ : '/')) {
    if (part === '..') throw Error('Unsafe profile path.');
    if (windows && part && part !== '.') {
      const stem = part.split('.')[0].trimEnd();
      const device = /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i;
      if (/[<>:"|?*]|[ .]$/.test(part) || device.test(stem)) throw Error('Unsafe profile path.');
    }
  }
  return resolve(path);
}

function backupPath(path) {
  const file = safePath(path);
  if (!path.toLowerCase().endsWith(extension)) throw Error(`Choose a ${extension} file.`);
  return file;
}

function profilePath(root, profileDir) {
  return safePath(
    profileDir ||
    process.env.ZONEM_PROFILE_DIR ||
    (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ZoneM') : join(root, 'Profile')),
  );
}

function statIfPresent(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) throw Error('Profile paths cannot contain symbolic links.');
  return stat;
}

function checkDirectory(path, create = false) {
  const { root } = parse(path);
  let current = root;
  if (!statIfPresent(root)?.isDirectory()) throw Error('Invalid profile directory.');
  for (const part of path.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    let stat = statIfPresent(current);
    if (!stat && create) {
      try {
        mkdirSync(current, { mode: 0o700 });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      stat = statIfPresent(current);
    }
    if (!stat?.isDirectory()) throw Error('Invalid or missing profile directory.');
  }
}

function readFile(path) {
  const before = statIfPresent(path);
  if (!before) return undefined;
  if (!before.isFile() || before.nlink !== 1 || before.size > maxFileSize)
    throw Error('Invalid profile file.');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() || stat.nlink !== 1 || stat.size > maxFileSize ||
      stat.ino !== before.ino || stat.dev !== before.dev
    )
      throw Error('Profile file changed while opening it.');
    const buffer = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (!count) break;
      offset += count;
    }
    if (offset !== stat.size) throw Error('Profile file changed while reading it.');
    return buffer.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

function writeNewFile(path, content) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, content);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    unlinkSync(path);
    throw error;
  }
}

function deriveKey(password, salt) {
  return scryptSync(password, salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 160 * 1024 * 1024 });
}

function encrypt(profile, password) {
  const salt = randomBytes(saltLength);
  const iv = randomBytes(ivLength);
  const header = Buffer.concat([magic, salt, iv]);
  const key = deriveKey(password, salt);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: tagLength });
    cipher.setAAD(header);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(profile), 'utf8'), cipher.final()]);
    return Buffer.concat([header, cipher.getAuthTag(), ciphertext]);
  } finally {
    key.fill(0);
  }
}

function decrypt(file, password) {
  if (!file || file.length <= headerLength + tagLength || !file.subarray(0, magic.length).equals(magic))
    throw Error('Invalid or unsupported ZoneM profile backup.');
  const salt = file.subarray(magic.length, magic.length + saltLength);
  const iv = file.subarray(magic.length + saltLength, headerLength);
  const key = deriveKey(password, salt);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: tagLength });
    decipher.setAAD(file.subarray(0, headerLength));
    decipher.setAuthTag(file.subarray(headerLength, headerLength + tagLength));
    const plaintext = Buffer.concat([
      decipher.update(file.subarray(headerLength + tagLength)),
      decipher.final(),
    ]);
    try {
      return JSON.parse(plaintext.toString('utf8'));
    } finally {
      plaintext.fill(0);
    }
  } catch {
    throw Error('The passphrase is incorrect or the profile backup is damaged.');
  } finally {
    key.fill(0);
  }
}

function playerKey(pem) {
  let key;
  try {
    key = createPrivateKey(pem);
  } catch {
    throw Error('Invalid player key.');
  }
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Invalid player key.');
  return {
    id: identityId(createPublicKey(key)),
    privateKey: key.export({ type: 'pkcs8', format: 'pem' }),
  };
}

function withProfileLock(dir, action) {
  const lock = join(dir, '.profile-backup-lock');
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    statIfPresent(lock);
    throw Error('Another profile backup or restore is in progress.');
  }
  try {
    return action();
  } finally {
    rmdirSync(lock);
  }
}

export function exportProfile(root, path, password, profileDir) {
  checkPassword(password);
  const file = backupPath(path);
  checkDirectory(dirname(file));
  if (statIfPresent(file)) throw Error('A file already exists at the backup destination.');
  const dir = profilePath(root, profileDir);
  checkDirectory(dir);
  const profile = withProfileLock(dir, () => {
    const pem = readFile(join(dir, keyName));
    if (!pem) throw Error('No player profile to export.');
    const { id, privateKey } = playerKey(pem);
    const metadata = readFile(join(dir, metadataName));
    let name;
    try {
      name = metadata
        ? JSON.parse(metadata.toString('utf8').replace(/^\uFEFF/, ''))?.name
        : 'Stalker_' + id.slice(-6);
    } catch {
      throw Error('Invalid player profile name.');
    }
    if (!validName(name)) throw Error('Invalid player profile name.');
    return { id, name, privateKey };
  });
  const { id, name } = profile;
  const encrypted = encrypt(profile, password);
  checkDirectory(dirname(file));
  writeNewFile(file, encrypted);
  return { id, name, path: file };
}

function removeStage(path) {
  for (const name of [keyName, metadataName, 'previous.json']) {
    const file = join(path, name);
    if (statIfPresent(file)) unlinkSync(file);
  }
  rmdirSync(path);
}

function installProfile(dir, profile) {
  const keyFile = join(dir, keyName);
  const nameFile = join(dir, metadataName);
  const previousKey = readFile(keyFile);
  const previousName = readFile(nameFile);
  const stage = mkdtempSync(join(dir, '.profile-restore-'));
  let backupDir = null;
  try {
    writeNewFile(join(stage, keyName), profile.privateKey);
    writeNewFile(join(stage, metadataName), JSON.stringify({ id: profile.id, name: profile.name }));
    if (previousName) writeNewFile(join(stage, 'previous.json'), previousName);
    if (previousKey || previousName) {
      const backup = mkdtempSync(join(dir, 'profile-backup-'));
      try {
        if (previousKey) writeNewFile(join(backup, keyName), previousKey);
        if (previousName) writeNewFile(join(backup, metadataName), previousName);
      } catch (error) {
        removeStage(backup);
        throw error;
      }
      backupDir = backup;
    }

    // Replace each file atomically. Replace the identity last so a failed key
    // replacement only needs to roll back the name.
    renameSync(join(stage, metadataName), nameFile);
    try {
      renameSync(join(stage, keyName), keyFile);
    } catch (error) {
      try {
        if (previousName) renameSync(join(stage, 'previous.json'), nameFile);
        else unlinkSync(nameFile);
      } catch (rollbackError) {
        const location = backupDir ? ` Previous files are in ${backupDir}.` : '';
        throw new AggregateError(
          [error, rollbackError],
          `Profile restore could not roll back the name.${location}`,
        );
      }
      throw error;
    }
    return backupDir;
  } finally {
    removeStage(stage);
  }
}

export function restoreProfile(root, path, password, profileDir) {
  checkPassword(password);
  const file = backupPath(path);
  checkDirectory(dirname(file));
  const profile = decrypt(readFile(file), password);
  if (!validName(profile?.name) || typeof profile.privateKey !== 'string')
    throw Error('Invalid player profile in the backup.');
  const { id, privateKey } = playerKey(profile.privateKey);
  if (id !== profile.id) throw Error('The player identity does not match the backup.');
  const dir = profilePath(root, profileDir);
  checkDirectory(dir, true);
  const { name } = profile;
  const backupDir = withProfileLock(dir, () => installProfile(dir, { id, name, privateKey }));
  return { id, name, backupDir };
}
