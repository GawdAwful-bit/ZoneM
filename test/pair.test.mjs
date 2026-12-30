import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Lua } from 'wasmoon-lua5.1';
import { parseActor } from '../client/bridge.mjs';
import { readRender, matches } from '../harness/pair.mjs';

test('paired harness requires a fresh standing model, correct ID, yaw and position', () => {
  const actor = parseActor('ZM2 10 l01_escape -1 2 3 0 1 3.141593\n');
  const other = { id: 'bravo', actor: { ...actor, x: 1 } };
  const state = { ack: 9, players: [{ ...other.actor, id: 'bravo' }] };
  const visible = (row, seq = 10) =>
    matches({ actor, state, render: readRender('ZM2 ' + seq + '\n' + row + '\nEND\n') }, other);
  const row = 'bravo 1 2 3 -3.141592 1.52';
  assert.ok(visible(row));
  for (const bad of [
    'alpha 1 2 3 3.14 1.5',
    'bravo 1 2 3 3.14 0.15',
    'bravo 8 2 3 3.14 1.5',
    'bravo 1 2 3 0 1.5',
    row + '\n' + row,
  ])
    assert.ok(!visible(bad));
  assert.ok(!visible(row, 9));
  assert.equal(parseActor('ZM2 10 l01_escape -1 2 3 0 1 8\n'), undefined);
  assert.equal(readRender('ZM2 10\nbravo 1'), undefined);
  assert.throws(() => readRender('ERR bad asset\n'));
});

test('Monolith interpolation takes shortest yaw arc and removes stale actors', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.source = readFileSync('client/gamedata/scripts/zonem_render.script', 'utf8');
    await lua.doString(`
      local objects, count = {}, 0
      level = {
        get_attachment=function(key) return objects[key] end,
        remove_attachment=function(key) objects[key]=nil end,
        add_attachment=function(key,model)
          assert(not objects[key])
          count=count+1
          local function noop() end
          local object={
            ph_freeze=noop,set_collidable=noop,set_obstacle=noop,set_cam_collide=noop,
            set_ph_contact_callback=noop,
            set_position=function(self,x,y,z) self.x=x end,
            set_rotation=function(self,yaw) self.yaw=yaw end,
            add_attachment=function() return {play_motion=noop} end
          }
          objects[key]=object
          return object
        end
      }
      assert(loadstring(source))()
      local function pose(x,yaw) return {{id='peer',x=x,y=0,z=0,yaw=yaw}} end
      accept(pose(1,3.1),0)
      accept(pose(3,-3.1),100)
      frame(150)
      local a=objects.zonem_player_peer
      assert(a.x==2 and math.abs(a.yaw-180)<0.01 and count==1)
      frame(200)
      assert(a.x==3)
      accept(pose(20,0),300)
      frame(301)
      assert(a.x==20)
      accept({},400)
      assert(not objects.zonem_player_peer)
      accept(pose(1,0),500)
      assert(count==2)
      clear()
      assert(not next(objects))
    `);
  } finally {
    lua.global.close();
  }
});
