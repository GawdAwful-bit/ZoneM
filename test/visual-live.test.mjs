import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Lua } from 'wasmoon-lua5.1';
import { parseVisualReceipt, runVisualProbe, validateVisualRoot } from '../harness/visual-only.mjs';

const nonce = '0123456789abcdef0123456789abcdef';
const receipt = 'ZM_VISUAL_1 ' + nonce + '\nPASS 1367 0.730000\nEND\n';
const config = [
  ['$app_data_root$', '$fs_root$', 'appdata'],
  ['$arch_dir$', '$fs_root$', 'db'],
  ['$game_data$', '$fs_root$', 'gamedata'],
  ['$game_scripts$', '$game_data$', 'scripts'],
  ['$game_config$', '$game_data$', 'configs'],
  ['$logs$', '$app_data_root$', 'logs'],
  ['$screenshots$', '$app_data_root$', 'screenshots'],
  ['$game_saves$', '$app_data_root$', 'savedgames'],
].map(([alias, parent, child]) => `${alias} = true | false | ${parent} | ${child}\\`).join('\r\n');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-visual-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'db'));
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'bin', 'AnomalyDX11.exe'), 'mock only');
  writeFileSync(join(root, 'fsgame.ltx'), config);
  return root;
}

test('requires clean disposable roots and stock layout with no linked paths', (t) => {
  const root = fixture(t);
  assert.throws(() => validateVisualRoot(), /explicit/);
  assert.equal(validateVisualRoot(root), root);
  writeFileSync(join(root, 'fsgame.ltx'), config.replace('appdata\\', '..\\other\\'));
  assert.throws(() => validateVisualRoot(root), /\$app_data_root\$/);
  writeFileSync(join(root, 'fsgame.ltx'), config);
  mkdirSync(join(root, 'appdata'));
  writeFileSync(join(root, 'appdata', 'existing.ltx'), 'do not touch');
  assert.throws(() => validateVisualRoot(root), /empty disposable appdata/);
  assert.equal(readFileSync(join(root, 'appdata', 'existing.ltx'), 'utf8'), 'do not touch');
  symlinkSync(join(root, 'bin'), join(root, 'db', 'linked'), 'junction');
  assert.throws(() => validateVisualRoot(root), /empty disposable appdata/);
  rmSync(join(root, 'appdata'), { recursive: true });
  assert.throws(() => validateVisualRoot(root), /plain asset/);
  symlinkSync(join(root, 'bin'), join(root, 'appdata'), 'junction');
  assert.throws(() => validateVisualRoot(root), /plain directory/);
});

test('accepts only a complete receipt for the current run', () => {
  assert.deepEqual(parseVisualReceipt(receipt, nonce), { motionMs: 1367, headDropMeters: 0.73 });
  assert.equal(parseVisualReceipt(receipt, 'other'), undefined);
  assert.equal(parseVisualReceipt(receipt.slice(0, -2), nonce), undefined);
  assert.throws(() => parseVisualReceipt(receipt.replace('0.730000', '0.010000'), nonce), /Malformed/);
});

for (const failure of [false, true]) {
  test('stages a private probe and cleans it after ' + (failure ? 'a failed assertion' : 'success'), async (t) => {
    const root = fixture(t);
    const app = join(root, 'appdata');
    const overlay = join(root, 'gamedata', 'scripts', 'zonem_visual_only_probe.script');
    const sidecar = join(app, 'zonem-visual-only');
    const gameDirectory = join(app, 'zonem');
    const game = async (values, task, report) => {
      t.after(() => rmSync(report, { recursive: true, force: true }));
      assert.equal(values.root, root);
      assert.equal(values.exe, 'AnomalyDX11.exe');
      assert.equal(values.screenshot, false);
      assert.match(readFileSync(overlay, 'utf8'), /add_visual_attachment/);
      const token = readFileSync(join(sidecar, 'request.txt'), 'utf8');
      assert.match(token, /^[0-9a-f]{32}\n$/);
      mkdirSync(gameDirectory);
      const flag = join(gameDirectory, 'test.flag');
      writeFileSync(flag, '');
      const sky = join(gameDirectory, 'sky.txt');
      writeFileSync(sky, '');
      const expected = (failure ? receipt.replace('PASS 1367 0.730000', 'FAIL shell present') : receipt)
        .replace(nonce, token.trim());
      const resultFile = join(sidecar, 'result.txt');
      writeFileSync(resultFile, expected.slice(0, -2));
      const controller = new AbortController();
      const scenario = task(gameDirectory, { timeout: 2000, signal: controller.signal, log() {} });
      scenario.catch(() => {});
      try {
        await sleep(40);
        assert.equal(existsSync(join(sidecar, 'quit.txt')), false);
        writeFileSync(resultFile, expected);
        for (let attempt = 0; attempt < 30 && !existsSync(join(sidecar, 'quit.txt')); attempt++) await sleep(20);
        assert.equal(readFileSync(join(sidecar, 'quit.txt'), 'utf8'), token);
        assert.equal(existsSync(flag), false);
        writeFileSync(join(sidecar, 'quit-ack.txt'), token);
        if (failure) await assert.rejects(scenario, /shell present/);
        else assert.deepEqual(await scenario, { probe: { motionMs: 1367, headDropMeters: 0.73 } });
        assert.equal(existsSync(sky), false);
        assert.equal(readFileSync(join(report, 'visual-probe.txt'), 'utf8'), expected);
        if (failure) await scenario;
        return { ok: true };
      } finally {
        controller.abort();
        await scenario.catch(() => {});
      }
    };
    if (failure) await assert.rejects(runVisualProbe(root, game), /shell present/);
    else assert.equal((await runVisualProbe(root, game)).ok, true);
    assert.equal(existsSync(overlay), false);
    assert.equal(existsSync(sidecar), false);
    assert.equal(readFileSync(join(root, 'bin', 'AnomalyDX11.exe'), 'utf8'), 'mock only');
  });
}

const script = readFileSync(new URL('../harness/visual-only.script', import.meta.url), 'utf8');

for (const mode of ['pass', 'flags', 'motion', 'stock']) {
  test('Lua actor callback with ' + mode + ' engine behavior', async () => {
    const lua = await Lua.create();
    try {
      lua.ctx.probeSource = script;
      lua.ctx.mode = mode;
      lua.ctx.nonce = nonce;
      await lua.doString(String.raw`
        local callback, now, quit = nil, 1000, false
        local base = 'zonem-visual-only/'
        local files = {[base .. 'request.txt'] = nonce .. '\n'}
        function getFS() return {update_path=function(_, alias, path)
          assert(alias == '$app_data_root$')
          return path
        end} end
        io = {open=function(path, operation)
          if operation == 'rb' and files[path] == nil then return nil end
          return {
            read=function(_, limit)
              if files[path] ~= '' then return files[path]:sub(1, limit) end
            end,
            write=function(_, data) files[path] = data; return true end,
            close=function() return true end,
          }
        end}
        db = {actor={position=function() return {x=4,y=0,z=9} end}}
        function alife() return {iterate_objects=function(_, visit)
          assert(visit({name=function() return 'stock actor' end}) == false)
        end} end
        function time_global() return now end
        function get_console() return {execute=function(_, action)
          assert(action == 'quit'); quit = true
        end} end
        function RegisterScriptCallback(event, fn)
          assert(event == 'actor_on_update'); callback = fn
        end
        local function attachment(parent)
          local a = {x=0}
          local function disabled() return false end
          a.get_physics_shell = function() return nil end
          a.get_collidable = function() return a.collidable == true end
          a.get_cam_collide, a.get_obstacle, a.get_use_ph_shapes = disabled, disabled, disabled
          a.get_visible = function() return true end
          a.get_toplevel_parent = function() return nil end
          a.set_collidable = function(_, value)
            assert(value); a.collidable = mode == 'flags'
          end
          a.set_cam_collide, a.set_obstacle, a.set_use_ph_shapes = function() end, function() end, function() end
          a.ph_freeze, a.set_ph_contact_callback, a.set_parent = function() end, function() end, function() end
          a.set_rotation = function(_, yaw) assert(yaw == 45) end
          a.set_position = function(_, x) a.x = x end
          a.force_update_xform = function() end
          a.get_transform = function() return {c={x=parent and parent.x or a.x,y=0,z=9}} end
          a.bone_id = function(_, name) assert(name == 'bip01_head'); return 10 end
          a.bone_position = function(_, id)
            assert(id == 10)
            local lowered = a.death and now > a.death and mode ~= 'motion'
            return {y=lowered and 0.92 or 1.65}
          end
          a.play_motion = function(_, clip)
            if clip == 'norm_death_0' then a.death=now; return 1367 end
            assert(clip == 'idle_0_idle_1'); return 0
          end
          a.add_attachment = function(_, key, model)
            assert(model == [[actors\stalker_bandit\stalker_bandit1a]])
            a.child = attachment(a); a.child_key = key; return a.child
          end
          a.get_attachment = function(_, key) if key == a.child_key then return a.child end end
          a.remove_attachment = function(_, key) assert(a.child_key == key); a.child = nil end
          return a
        end
        local roots, created = {}, 0
        level = {
          name=function() return 'l01_escape' end,
          get_attachment=function(key) return roots[key] end,
          remove_attachment=function(key) assert(roots[key]); roots[key] = nil end,
        }
        if mode ~= 'stock' then
          local heated={}
          game={prefetch_model=function(path) heated[path]=true end}
          level.add_visual_attachment = function(key, model)
            assert(heated[model] and heated[ [[actors\stalker_bandit\stalker_bandit1a]] ])
            assert(model == [[dynamics\devices\dev_bolt\dev_bolt]] and roots[key] == nil)
            created = created + 1; roots[key] = attachment(); return roots[key]
          end
        end
        assert(loadstring(probeSource))()
        on_game_start()
        callback()
        assert(created == 0 and files[base .. 'result.txt'] == nil)
        files['zonem/test.flag'] = ''
        files[base .. 'request.txt'] = nonce .. '\nx'
        callback()
        assert(created == 0 and files[base .. 'result.txt'] == nil)
        files[base .. 'request.txt'] = nonce .. '\n'
        callback()
        if mode == 'pass' or mode == 'motion' then
          assert(files[base .. 'result.txt'] == nil)
          now = mode == 'pass' and 1600 or 6000
          callback()
        end
        local result = assert(files[base .. 'result.txt'])
        assert(result:find('ZM_VISUAL_1 ' .. nonce, 1, true) == 1 and result:sub(-4) == 'END\n')
        if mode == 'pass' then
          assert(created == 2 and result:find('PASS 1367 0.730000', 1, true))
        elseif mode == 'flags' then
          assert(result:find('root after setters is collidable', 1, true))
        elseif mode == 'stock' then
          assert(result:find('patched constructor unavailable', 1, true))
        else
          assert(result:find('stock motion did not lower', 1, true))
        end
        assert(next(roots) == nil)
        files['zonem/test.flag'] = nil
        files[base .. 'quit.txt'] = 'wrong\n'
        callback()
        assert(not quit)
        files[base .. 'quit.txt'] = nonce .. '\n'
        callback()
        assert(quit and files[base .. 'quit-ack.txt'] == nonce .. '\n')
      `);
    } finally {
      lua.global.close();
    }
  });
}
