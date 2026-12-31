import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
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
  for (const [name, content] of Object.entries({
    ...stockFiles,
    ...privateFiles,
    '.zonem-host': 'Old source marker',
  }))
    assert.equal(readFileSync(join(source, name), 'utf8'), content);
  assert.throws(() => provisionWorker(source, destination), { code: 'EEXIST' });
  assert.equal(
    readFileSync(join(destination, 'gamedata/configs/axr_options.ltx'), 'utf8'),
    'Worker settings',
  );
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
  assert.equal(
    readFileSync(join(destination, 'appdata/zonem'), 'utf8'),
    'File in place of mailbox directory',
  );
});

test('startup rejects unsupported levels before touching the destination', async (t) => {
  const { destination } = fixture(t);
  await assert.rejects(startWorker(destination, { level: 'l03_agroprom' }), /l01_escape or l02_garbage/);
  assert.equal(existsSync(destination), false);
});

for (const assigned of ['l01_escape', 'l02_garbage']) {
  test(`host publishes population and services the mailbox only in ${assigned}`, async () => {
    const lua = await Lua.create();
    try {
      lua.ctx.assigned = assigned;
      lua.ctx.source = readFileSync(new URL('../dedicated/zonem_host.script', import.meta.url), 'utf8');
      await lua.doString(String.raw`
        local now, current, files, callbacks = 0, assigned, {}, {}
        local other = assigned == 'l01_escape' and 'l02_garbage' or 'l01_escape'
        local radius = 750
        local sim = {switch_distance=function(_,value) radius=value or radius; return radius end,
          object=function() return nil end}
        function alife() return sim end
        ini_sys = {r_float_ex=function() return 2000 end}
        function time_global() return now end
        function RegisterScriptCallback(name, fn) callbacks[name] = fn end
        function getFS() return { update_path = function(_, _, name) return name end } end
        io.open = function(name, mode)
          if mode == 'rb' then
            if not files[name] then return nil end
            return { read = function() return files[name] end, close = function() return true end }
          end
          return {
            write = function(_, ...) files[name] = table.concat({...}); return true end,
            close = function() return true end
          }
        end
        db = { actor = { id = function() return 1 end }, storage = {[2] = {}} }
        local npc = {
          id = function() return 2 end,
          is_stalker = function() return true end,
          name = function() return 'test_stalker' end,
          section = function() return 'stalker' end,
          position = function() return {x=1,y=2,z=3} end,
          direction = function() return nil end,
          alive = function() return true end,
          health = 1,
          get_visual_name = function() return 'actors/stalker' end
        }
        level = {
          name = function() return current end,
          object_by_id = function(id) if id == 2 then return npc end end
        }
        assert(loadstring(source))()
        on_game_start()
        local function update(map)
          current, now = map, now + 250
          callbacks.actor_on_update()
          assert(not files['zonem/worker-error.txt'], files['zonem/worker-error.txt'])
        end
        update(assigned)
        assert(not files['zonem/population-out.txt'])

        files['zonem/worker-level.txt'] = assigned .. '\n'
        files['zonem/commands.txt'] = '1 probe e2 -\n'
        update(other)
        assert(not files['zonem/population-out.txt'] and not files['zonem/results.txt'])
        update(assigned)
        assert(radius==2000)
        local frame = assert(files['zonem/population-out.txt'])
        assert(frame:match('^1\nn e2_') and frame:match('actors/stalker %-\nEND\n$'), frame)
        assert(files['zonem/results.txt'] == '1 none\n')

        files['zonem/commands.txt'] = '2 probe e2 -\n'
        files['zonem/worker-level.txt'] = other .. '\n'
        update(other)
        assert(files['zonem/population-out.txt'] == frame and files['zonem/results.txt'] == '1 none\n')
        update(assigned)
        assert(files['zonem/population-out.txt']:match('^2\n'))
        assert(files['zonem/results.txt'] == '2 none\n')
      `);
    } finally {
      lua.global.close();
    }
  });
}
