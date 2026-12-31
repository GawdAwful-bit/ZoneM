import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';

const stockFiles = {
  'bin/AnomalyDX11.exe': 'Fixture text, not an executable',
  'db/configs/configs.db0': 'Stock archive fixture',
  'fsgame.ltx': '$app_data_root$ = true | false | $fs_root$ | appdata\\\n',
  'gamedata/configs/axr_options.ltx': 'Stock settings',
  'gamedata/scripts/stock.script': 'Stock script',
};
const privateFiles = {
  'AppData/zonem/commands.txt': 'Launcher mailbox',
  'AppData/savedgames/example.scop': 'Launcher save',
  'gamedata/scripts/ZoneM.script': 'Launcher script',
  'gamedata/scripts/zonem_render.script': 'Launcher render script',
  'gamedata/scripts/zonem_host.script': 'Old host script',
  'zonem-fs.ltx': 'Old ZoneM layout',
  '.zonem-host.lock': 'Source lock',
};

function write(root, name, content) {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function fixture(t) {
  const sandbox = mkdtempSync(join(tmpdir(), 'zonem-worker-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const source = join(sandbox, 'Launcher Game');
  const destination = join(sandbox, 'workers', 'Private Game');
  for (const [name, content] of Object.entries({ ...stockFiles, ...privateFiles }))
    write(source, name, content);
  return { sandbox, source, destination };
}

test('provisioning copies stock files, skips launcher state, and isolates mutable settings', (t) => {
  const { source, destination } = fixture(t);
  write(source, '.zonem-host', 'Old source marker');
  assert.equal(provisionWorker(source, destination), realpathSync(destination));
  for (const [name, content] of Object.entries(stockFiles))
    assert.equal(readFileSync(join(destination, name), 'utf8'), content);
  for (const name of Object.keys(privateFiles))
    assert.equal(existsSync(join(destination, name)), false, name);
  assert.equal(existsSync(join(destination, 'AppData')), false);
  assert.equal(readFileSync(join(destination, '.zonem-host'), 'utf8'), 'ZoneM host worker\n');

  write(destination, 'gamedata/configs/axr_options.ltx', 'Worker settings');
  for (const [name, content] of Object.entries({ ...stockFiles, ...privateFiles, '.zonem-host': 'Old source marker' }))
    assert.equal(readFileSync(join(source, name), 'utf8'), content);
  assert.throws(() => provisionWorker(source, destination), { code: 'EEXIST' });
  assert.equal(readFileSync(join(destination, 'gamedata/configs/axr_options.ltx'), 'utf8'), 'Worker settings');
});

test('provisioning refuses a launcher settings backup without creating a worker', (t) => {
  const { source, destination } = fixture(t);
  const backup = 'gamedata/configs/axr_options.ltx.zonem-backup';
  write(source, backup, 'Original launcher settings');
  assert.throws(() => provisionWorker(source, destination), /restore its settings/);
  assert.equal(existsSync(destination), false);
  assert.equal(readFileSync(join(source, backup), 'utf8'), 'Original launcher settings');
  assert.equal(readFileSync(join(source, 'gamedata/configs/axr_options.ltx'), 'utf8'), 'Stock settings');
});

test('provisioning rejects a destination inside the source, including through an alias', (t) => {
  const { sandbox, source } = fixture(t);
  const alias = join(sandbox, 'Game alias');
  symlinkSync(source, alias, process.platform === 'win32' ? 'junction' : 'dir');
  for (const destination of [source, join(source, 'nested', 'worker'), join(alias, 'nested', 'worker')])
    assert.throws(() => provisionWorker(source, destination), /outside the launcher Game directory/);
  assert.equal(existsSync(join(source, 'nested')), false);
});

test('startup rejects an unmarked game and preserves a worker lock and its mailboxes', async (t) => {
  const { source, destination } = fixture(t);
  await assert.rejects(startWorker(source), /\.zonem-host/);
  provisionWorker(source, destination);
  write(destination, '.zonem-host.lock', 'Other worker');
  write(destination, 'appdata/zonem/commands.txt', 'Other worker command');
  await assert.rejects(startWorker(destination), { code: 'EEXIST' });
  assert.equal(readFileSync(join(destination, '.zonem-host.lock'), 'utf8'), 'Other worker');
  assert.equal(readFileSync(join(destination, 'appdata/zonem/commands.txt'), 'utf8'), 'Other worker command');
});

test('startup releases its own lock when the mailbox directory cannot be created', async (t) => {
  const { source, destination } = fixture(t);
  provisionWorker(source, destination);
  write(destination, 'appdata/zonem', 'File in place of mailbox directory');
  await assert.rejects(startWorker(destination), /Expected a real directory/);
  assert.equal(existsSync(join(destination, '.zonem-host.lock')), false);
  assert.equal(readFileSync(join(destination, 'appdata/zonem'), 'utf8'), 'File in place of mailbox directory');
});
