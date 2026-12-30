import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Lua } from 'wasmoon-lua5.1';

const source = readFileSync(new URL('../client/gamedata/scripts/zonem_render.script', import.meta.url), 'utf8');

async function withRenderer(checks) {
  const lua = await Lua.create();
  try {
    lua.ctx.source = source;
    await lua.doString(String.raw`
      local objects, reject_motion = {}, nil
      local key = 'zonem_player_peer'
      local idle, walk, run = 'idle_0_idle_1', 'norm_walk_fwd_0', 'norm_run_fwd_0'
      local function noop() end
      level = {
        get_attachment=function(name) return objects[name] end,
        remove_attachment=function(name) objects[name]=nil end,
        add_attachment=function(name, model)
          assert(not objects[name])
          assert(model==[[dynamics\devices\dev_bolt\dev_bolt]])
          local object = {
            ph_freeze=noop, set_collidable=noop, set_obstacle=noop, set_cam_collide=noop,
            set_ph_contact_callback=noop,
            set_position=function(self, x, y, z) self.x, self.y, self.z=x, y, z end,
            set_rotation=function(self, yaw) self.yaw=yaw end,
            get_attachment=function(self, child)
              assert(child=='body')
              return self.body
            end,
            add_attachment=function(self, child, asset)
              assert(child=='body' and asset==[[actors\stalker_neutral\stalker_neutral_1]])
              self.body = {
                calls={},
                play_motion=function(body, motion, blend, rate)
                  assert(objects[name]==self and self.body==body)
                  assert((motion==idle or motion==walk or motion==run) and rate==1)
                  assert(blend or motion==idle)
                  body.calls[#body.calls+1] = {motion, blend}
                  if motion==reject_motion then error('motion rejected') end
                  return 0
                end
              }
              return self.body
            end
          }
          objects[name]=object
          return object
        end
      }
      assert(loadstring(source))()
      local function pose(x, yaw, y, z)
        return {{id='peer', x=x, y=y or 0, z=z or 0, yaw=yaw or 0}}
      end
      local function check_motions(...)
        local calls = objects[key].body.calls
        assert(#calls==select('#', ...), 'unexpected animation call count: ' .. #calls)
        for i=1,#calls do assert(calls[i][1]==select(i, ...), calls[i][1]) end
      end
      local function near(a, b) assert(math.abs(a-b)<0.001, a .. ' != ' .. b) end
      ${checks}
    `);
  } finally {
    lua.global.close();
  }
}

test('renderer blends gait changes without restarting cycles on repeated poses or threshold jitter', () => withRenderer(`
  accept(pose(0), 0)
  local object = objects[key]
  assert(object.body.calls[1][2]==false)
  local walking = pose(0, 0, 0, 0.15)
  accept(walking, 100)
  assert(object.body.calls[2][2]==true)
  accept(walking, 180)
  frame(200)
  accept(pose(0, 0, 0, 0.15), 200)
  accept(pose(0, 0, 0, 0.45), 300)
  check_motions(idle, walk)
  frame(400)
  accept(pose(0, 0, 0, 0.85), 400)
  check_motions(idle, walk, run)
  accept(pose(0, 0, 0, 1.06), 500)
  accept(pose(0, 0, 0, 1.26), 600)
  check_motions(idle, walk, run)
  accept(pose(0, 0, 0, 1.37), 700)
  check_motions(idle, walk, run, walk)
  accept(pose(0, 1, 0.5, 1.37), 800)
  frame(959)
  check_motions(idle, walk, run, walk)
  frame(960)
  check_motions(idle, walk, run, walk, idle)
  assert(object.body.calls[5][2]==true)
  frame(1300)
  check_motions(idle, walk, run, walk, idle)
`));

test('renderer follows the shortest yaw arc, redirects from the last drawn pose and snaps teleports', () => withRenderer(`
  accept(pose(1, 3.1), 0)
  accept(pose(3, -3.1), 100)
  frame(150)
  local object = objects[key]
  near(object.x, 2)
  near(object.yaw, 180)
  accept(pose(4, -3.1), 150)
  frame(150)
  near(object.x, 2)
  frame(200)
  near(object.x, 3)
  frame(250)
  near(object.x, 4)
  accept(pose(20), 300)
  frame(301)
  near(object.x, 20)
  check_motions(idle, run, idle)
  accept(pose(20, 2, 1), 400)
  frame(500)
  check_motions(idle, run, idle)
  accept(pose(20.15), 500)
  accept(pose(2), 10)
  frame(11)
  near(object.x, 2)
  check_motions(idle, run, idle, walk, idle)
`));

test('renderer starts at idle after removal, missing attachments or clear', () => withRenderer(`
  accept(pose(0), 0)
  accept(pose(0.5), 100)
  check_motions(idle, run)
  local old = objects[key]
  objects[key] = nil
  frame(150)
  accept(pose(10), 200)
  assert(objects[key]~=old and objects[key].x==10)
  check_motions(idle)
  old = objects[key]
  old.body = nil
  accept(pose(20), 300)
  assert(objects[key]~=old and objects[key].x==20)
  check_motions(idle)
  accept({}, 400)
  assert(not next(objects))
  accept(pose(2), 500)
  near(objects[key].x, 2)
  check_motions(idle)
  clear()
  frame(600)
  assert(not next(objects))
`));

test('renderer falls back to idle after a Lua animation error and keeps interpolating', () => withRenderer(`
  accept(pose(0), 0)
  accept(pose(0.15), 100)
  frame(200)
  reject_motion = run
  accept(pose(0.65), 200)
  check_motions(idle, walk, run, idle)
  assert(objects[key].body.calls[4][2]==false)
  frame(250)
  near(objects[key].x, 0.4)
  accept(pose(1.15), 300)
  frame(400)
  near(objects[key].x, 1.15)
  check_motions(idle, walk, run, idle)
  accept({}, 450)
  reject_motion = nil
  accept(pose(0), 500)
  accept(pose(0.5), 600)
  check_motions(idle, run)
`));
