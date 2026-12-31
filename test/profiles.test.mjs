import assert from 'node:assert/strict';
import { createCipheriv, randomBytes, scryptSync } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { player } from '../launcher/browser.mjs';
import { exportProfile, restoreProfile } from '../launcher/profiles.mjs';

const password = 'a portable profile passphrase';

function workspace(t) {
  const dir = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'zonem-profile-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    source: join(dir, 'Source'),
    target: join(dir, 'Target'),
    file: join(dir, 'backup.zonem-profile'),
  };
}

function profileFiles(dir) {
  return ['player.key', 'player.json'].map((file) => fs.readFileSync(join(dir, file)));
}

test('portable export hides profile data and restore keeps a safety backup of the previous files', (t) => {
  const { dir, source, target, file } = workspace(t);
  const { id, name } = player(dir, 'PortableScout', source);
  const sourceFiles = profileFiles(source);
  player(dir, 'OldScout', target);
  const oldFiles = profileFiles(target);
  fs.writeFileSync(join(target, 'unrelated.txt'), 'keep');

  assert.deepEqual(exportProfile(dir, file, password, source), { id, name, path: file });
  const encrypted = fs.readFileSync(file);
  for (const value of [id, name, password, 'PRIVATE KEY', sourceFiles[0]]) {
    assert.equal(encrypted.includes(value), false);
  }
  const secondFile = join(dir, 'second.zonem-profile');
  exportProfile(dir, secondFile, password, source);
  assert.notDeepEqual(fs.readFileSync(secondFile), encrypted);
  assert.deepEqual(profileFiles(source), sourceFiles);

  const result = restoreProfile(dir, file, password, target);
  assert.deepEqual(result, { id, name, backupDir: result.backupDir });
  assert.match(basename(result.backupDir), /^profile-backup-/);
  assert.deepEqual(profileFiles(result.backupDir), oldFiles);
  assert.deepEqual(profileFiles(target), sourceFiles);
  assert.equal(player(dir, undefined, target).id, id);
  assert.equal(fs.readFileSync(join(target, 'unrelated.txt'), 'utf8'), 'keep');
});

test('default paths match the browser and restore creates a missing profile directory', (t) => {
  const { dir, source, target, file } = workspace(t);
  const vars = ['ZONEM_PROFILE_DIR', 'LOCALAPPDATA'];
  const previous = vars.map((key) => process.env[key]);
  t.after(() => vars.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key];
    else process.env[key] = previous[index];
  }));
  process.env.ZONEM_PROFILE_DIR = source;
  process.env.LOCALAPPDATA = target;
  const { id, name } = player(dir, 'DefaultScout');
  assert.deepEqual(exportProfile(dir, file, password), { id, name, path: file });
  delete process.env.ZONEM_PROFILE_DIR;
  assert.deepEqual(restoreProfile(dir, file, password), { id, name, backupDir: null });
  assert.equal(player(dir).id, id);
  delete process.env.LOCALAPPDATA;
  assert.deepEqual(restoreProfile(dir, file, password), { id, name, backupDir: null });
  assert.equal(player(dir).id, id);
});

test('wrong passphrases, altered ciphertext and invalid identities leave the current profile intact', (t) => {
  const { dir, source, target, file } = workspace(t);
  player(dir, 'PortableScout', source);
  player(dir, 'OldScout', target);
  const oldFiles = profileFiles(target);
  exportProfile(dir, file, password, source);
  assert.throws(() => restoreProfile(dir, file, 'different passphrase', target), /passphrase.*damaged/i);

  const encrypted = fs.readFileSync(file);
  encrypted[encrypted.length - 1] ^= 1;
  fs.writeFileSync(file, encrypted);
  assert.throws(() => restoreProfile(dir, file, password, target), /passphrase.*damaged/i);

  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const header = Buffer.concat([Buffer.from('ZoneM profile\x01'), salt, iv]);
  const key = scryptSync(password, salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 160 * 1024 * 1024 });
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(header);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify({
    id: 'zm_' + '0'.repeat(32),
    name: 'PortableScout',
    privateKey: profileFiles(source)[0].toString('utf8'),
  })), cipher.final()]);
  fs.writeFileSync(file, Buffer.concat([header, cipher.getAuthTag(), ciphertext]));
  assert.throws(() => restoreProfile(dir, file, password, target), /identity does not match/i);
  assert.deepEqual(profileFiles(target), oldFiles);
  assert.deepEqual(fs.readdirSync(target).sort(), ['player.json', 'player.key']);
});

test('existing destinations, unsafe paths and invalid passphrases are rejected', (t) => {
  const { dir, source, target, file } = workspace(t);
  player(dir, 'PortableScout', source);
  for (const invalid of ['short', 'x'.repeat(129), undefined]) {
    assert.throws(() => exportProfile(dir, file, invalid, source), /passphrase/i);
    assert.throws(() => restoreProfile(dir, file, invalid, target), /passphrase/i);
  }
  assert.throws(() => exportProfile(dir, join(dir, 'backup.json'), password, source), /\.zonem-profile/);
  assert.throws(() => exportProfile(dir, `${dir}/../backup.zonem-profile`, password, source), /unsafe/i);
  if (process.platform === 'win32') {
    for (const name of ['NUL.zonem-profile', 'backup:stream.zonem-profile']) {
      assert.throws(() => exportProfile(dir, join(dir, name), password, source), /unsafe/i);
    }
  }
  fs.writeFileSync(file, 'unrelated');
  assert.throws(() => exportProfile(dir, file, password, source), /already exists/i);
  assert.equal(fs.readFileSync(file, 'utf8'), 'unrelated');
  assert.throws(() => restoreProfile(dir, file, password, target), /invalid or unsupported/i);
  assert.equal(fs.existsSync(target), false);
});

test('links in input and destination paths are rejected before following them', (t) => {
  const { dir, source, target, file } = workspace(t);
  player(dir, 'PortableScout', source);
  const link = join(dir, 'linked-dir');
  fs.symlinkSync(source, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => exportProfile(dir, file, password, link), /symbolic links/i);
  assert.throws(() => exportProfile(dir, join(link, basename(file)), password, source), /symbolic links/i);

  exportProfile(dir, file, password, source);
  assert.throws(() => restoreProfile(dir, file, password, link), /symbolic links/i);
  const linkedDirectory = join(dir, 'linked-directory.zonem-profile');
  fs.symlinkSync(source, linkedDirectory, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => exportProfile(dir, linkedDirectory, password, source), /symbolic links/i);
  assert.throws(() => restoreProfile(dir, linkedDirectory, password, target), /symbolic links/i);
  const linkedFile = join(dir, 'linked.zonem-profile');
  try {
    fs.symlinkSync(file, linkedFile, 'file');
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') {
      t.diagnostic('File symlinks require elevated permissions or Windows Developer Mode.');
      return;
    }
    throw error;
  }
  assert.throws(() => restoreProfile(dir, linkedFile, password, target), /symbolic links/i);
  assert.throws(() => exportProfile(dir, linkedFile, password, source), /symbolic links/i);
});

test('a failed key replacement rolls the display name back and preserves previous files', (t) => {
  const { dir, source, target, file } = workspace(t);
  player(dir, 'PortableScout', source);
  player(dir, 'OldScout', target);
  const oldFiles = profileFiles(target);
  exportProfile(dir, file, password, source);
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === join(target, 'player.key')) throw Error('simulated key replacement failure');
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => restoreProfile(dir, file, password, target), /simulated key replacement failure/);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(profileFiles(target), oldFiles);
  const files = fs.readdirSync(target);
  const backup = files.find((name) => name.startsWith('profile-backup-'));
  assert.ok(backup);
  assert.deepEqual(profileFiles(join(target, backup)), oldFiles);
  assert.deepEqual(files.sort(), ['player.json', 'player.key', backup].sort());
});
