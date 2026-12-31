import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lua } from 'wasmoon-lua5.1';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { scenario } from '../harness/scenario.mjs';
import { parseActor } from '../client/bridge.mjs';

const source = readFileSync('client/gamedata/scripts/zonem.script', 'utf8');

test('Lua 5.1 addon callbacks and fail-closed command parser', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.source = source;
    await lua.doString('function loadfile() return loadstring(source) end');
    await lua.doString(readFileSync('test/addon.lua', 'utf8'));
  } finally {
    lua.global.close();
  }
});

test('partial or invalid actor frames do not move the player', () => {
  for (const s of ['', 'ZM1 1 test 1 2 3 0 0', 'ZM1 1 test NaN 1 2 0 0\n', 'ZM1 0 test 1 2 3 0 0\n']) {
    assert.equal(parseActor(s), undefined);
  }
});

test('Lua actor -> files -> TCP server -> peer -> Lua probe and quit', { timeout: 12000 }, async () => {
  const lua = await Lua.create();
  const dir = mkdtempSync(join(tmpdir(), 'zonem-addon-'));
  let timer;
  try {
    writeFileSync(join(dir, 'test.flag'), '');
    lua.ctx.source = source;
    lua.ctx.read = (name) => {
      try {
        return readFileSync(join(dir, name), 'utf8');
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        return null;
      }
    };
    lua.ctx.write = (name, data) => writeFileSync(join(dir, name), data);
    await lua.doString(`
      function getFS() return {update_path=function(_,_,name) return name:sub(7) end} end
      function io.open(name,mode)
        if mode=='rb' then
          local data=read(name)
          if type(data)~='string' then return nil end
          return {read=function() return data end,close=function() return true end}
        end
        return {write=function(_,data) write(name,data) return true end,close=function() return true end}
      end
      clock=0
      function time_global() return clock end
      function RegisterScriptCallback(_,fn) callback=fn end
      function get_console() return {execute=function(_,cmd) last_console=cmd end} end
      local pos={x=1,y=2,z=-3}
      function vector() return {set=function(_,x,y,z) return {x=x,y=y,z=z} end} end
      db={actor={position=function() return pos end,set_actor_position=function(_,p) pos=p end}}
      level={name=function() return 'l01_escape' end}
      zonem=setmetatable({},{__index=_G})
      setfenv(assert(loadstring(source)),zonem)()
      zonem.on_game_start()
      function step() clock=clock+100 callback() end
    `);
    const step = lua.ctx.step;
    timer = setInterval(() => step(), 100);
    const result = await scenario(dir, { timeout: 8000 });
    assert.equal(result.quitAcknowledged, true);
    assert.equal(result.remoteSeen, true);
    assert.equal(result.actorSeenByBot, true);
    assert.equal(result.probed, true);
    assert.equal(result.stepSeenByBot, true);
    assert.equal(result.restoreSeenByBot, true);
    assert.equal(result.departureSeen, true);
    assert.equal(result.replacementSeen, true);
    assert.equal(lua.ctx.last_console, 'quit');
  } finally {
    clearInterval(timer);
    lua.global.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('stock stash, declined drop and interrupted offer keep the original ammo box', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.source = source + '\n' + readFileSync('test/native-drop.lua', 'utf8');
    await lua.doString('assert(loadstring(source))()');
  } finally {
    lua.global.close();
  }
});
