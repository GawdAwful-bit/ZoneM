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
      local reject_gun, reject_grip
      local key = 'zonem_player_peer'
      local idle, walk, run = 'idle_0_idle_1', 'norm_walk_fwd_0', 'norm_run_fwd_0'
      local unarmed = {[idle]=true,[walk]=true,[run]=true,cr_idle_0_1=true,cr_walk_fwd_0=true}
      local gun_key = 'zonem_held_gun'
      local pm = [[dynamics\weapons\wpn_pm\wpn_pm]]
      local ak74 = [[dynamics\weapons\wpn_ak74\wpn_ak74]]
      local bm16 = [[dynamics\weapons\wpn_bm16\wpn_bm16]]
      local gun_models = {[pm]=true,[ak74]=true,[bm16]=true}
      local function noop() end
      local function xyz(x,y,z) return {x=x,y=y,z=z} end
      local function plus(a,b) return xyz(a.x+b.x,a.y+b.y,a.z+b.z) end
      local function scale(v,s) return xyz(v.x*s,v.y*s,v.z*s) end
      local function rotate(m,v) return plus(plus(scale(m.i,v.x),scale(m.j,v.y)),scale(m.k,v.z)) end
      function vector() return {set=function(_,x,y,z) return xyz(x,y,z) end} end
      function matrix()
        return {
          set=function(m,i,j,k,c) m.i,m.j,m.k,m.c=i,j,k,c end,
          setHPB=function(m,h,p,b)
            assert(math.abs(b)<0.001)
            local ch,sh,cp,sp=math.cos(h),math.sin(h),math.cos(p),math.sin(p)
            m:set(xyz(ch,0,sh),xyz(sp*sh,cp,-sp*ch),xyz(-sh*cp,sp,ch*cp),xyz(0,0,0))
          end,
          translate_over=function(m,v) m.c=v end,
          mul_43=function(m,a,b)
            m:set(rotate(a,b.i),rotate(a,b.j),rotate(a,b.k),plus(rotate(a,b.c),a.c))
          end,
          getHPB=function(m) return xyz(-math.atan2(m.k.x,m.k.z),math.asin(m.k.y),-math.atan2(m.i.y,m.j.y)) end,
        }
      end
      function getFS()
        return {
          exist=function(_,root,asset)
            assert(root=='$game_meshes$' and asset:sub(-4)=='.ogf')
            local model=asset:sub(1,-5)
            assert(gun_models[model])
            return model~=reject_gun
          end,
        }
      end
      local function attachment_visible(self) return self.visible~=false end
      local function set_visible(self,visible) self.visible=visible end
      local function collision_off(_,on) assert(on==false) end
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
            get_rotation=function(self) return xyz(self.yaw,0,0) end,
            get_visible=attachment_visible,
            get_attachment=function(self, child)
              assert(child=='body')
              return self.body
            end,
            add_attachment=function(self, child, asset)
              assert(child=='body' and (
                asset==[[actors\stalker_neutral\stalker_neutral_1]]
                or asset==[[actors\stalker_neutral\stalker_neutral_1_mask]]
                or asset==[[actors\stalker_neutral\stalker_neutral_2]]
              ))
              self.body = {
                calls={}, gun_creates=0,
                get_visible=attachment_visible,
                force_update_xform=function(_,recursive) assert(recursive==false) end,
                get_transform=function()
                  local world=matrix()
                  world:setHPB(math.rad(self.yaw),0,0)
                  world:translate_over(xyz(self.x,self.y,self.z))
                  return world
                end,
                bone_id=function(_,bone)
                  if bone=='bip01_r_finger1' then return 0 end
                  assert(bone=='bip01_r_finger11')
                  return reject_grip and 65535 or 1
                end,
                bone_visible=function(body,bone) return bone==0 or not body.hidden_tip end,
                bone_transform=function(body,bone)
                  assert(bone==0)
                  local world=body:get_transform()
                  world:translate_over(plus(world.c,xyz(0.25,1.2,0)))
                  return world
                end,
                bone_position=function(body,bone)
                  if bone=='bip01_head' then return xyz(0,self.y+1.7,0) end
                  if bone=='bip01_l_foot' then return xyz(0,self.y,0) end
                  local world=body:bone_transform(0)
                  if bone==0 or body.collapsed_tip then return world.c end
                  assert(bone==1)
                  return plus(world.c,rotate(world,xyz(body.tip_x or 0,0,body.tip_z or 0.037)))
                end,
                get_attachment=function(body,name) assert(name==gun_key); return body.gun end,
                remove_attachment=function(body,name) assert(name==gun_key); body.gun=nil end,
                add_attachment=function(body,name,model)
                  assert(name==gun_key and gun_models[model] and not body.gun)
                  body.gun_creates=body.gun_creates+1
                  body.gun={
                    model=model, rotations=0, visible=true,
                    set_visible=set_visible, get_visible=attachment_visible,
                    force_update_xform=function(_,recursive) assert(recursive==false) end,
                    set_collidable=collision_off, set_obstacle=collision_off, set_cam_collide=collision_off,
                    set_parent_bone=function(gun,bone) assert(bone==0); gun.parent=bone end,
                    set_rotation=function(gun,h,p,b)
                      gun.h,gun.p,gun.b=h,p,b
                      gun.rotations=gun.rotations+1
                    end,
                    set_position=function(gun,x,y,z) gun.position=xyz(x,y,z) end,
                    get_transform=function(gun)
                      local local_xform, world=matrix(),matrix()
                      local_xform:setHPB(math.rad(gun.h),math.rad(gun.p),math.rad(gun.b))
                      local_xform:translate_over(gun.position)
                      world:mul_43(body:bone_transform(gun.parent),local_xform)
                      return world
                    end,
                  }
                  return body.gun
                end,
                play_motion=function(body, motion, blend, rate)
                  assert(objects[name]==self and self.body==body)
                  assert((unarmed[motion] or motion:match('^[%a]+_torso_[123]_aim_[023]$')) and rate==1)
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
      local function pose(x, yaw, y, z, weapon, flags)
        return {{id='peer', x=x, y=y or 0, z=z or 0, yaw=yaw or 0, weapon=weapon, flags=flags}}
      end
      local function check_motions(...)
        local calls = objects[key].body.calls
        assert(#calls==select('#', ...), 'unexpected animation call count: ' .. #calls)
        for i=1,#calls do assert(calls[i][1]==select(i, ...), calls[i][1]) end
      end
      local function near(a, b) assert(math.abs(a-b)<0.001, a .. ' != ' .. b) end
      local function held_row()
        local rows=inspect_held()
        assert(#rows==1)
        local fields={}
        for field in rows[1]:gmatch('%S+') do fields[#fields+1]=field end
        assert(#fields==10)
        return fields
      end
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

test('renderer equips scene and pose weapons and reads the real mounted transform', () => withRenderer(`
  equip('peer','wpn_pm')
  local still=pose(10,0,2,5)
  accept(still,0)
  local body=objects[key].body
  assert(body.gun.model==pm and not body.gun.visible and body.gun.parent==0)
  frame(1)
  local gun=body.gun
  local held=held_row()
  assert(held[1]=='peer' and held[2]=='wpn_pm' and held[10]=='norm_torso_1_aim_0')
  near(tonumber(held[3]),10.229)
  near(tonumber(held[4]),3.115)
  near(tonumber(held[5]),5)
  near(tonumber(held[6]),0)
  near(tonumber(held[8]),1)
  near(tonumber(held[9]),math.sqrt(0.021^2+0.085^2))
  assert(inspect()[1]:match(' idle$'))
  equip('peer','wpn_pm')
  accept(still,50)
  frame(50)
  assert(body.gun==gun and body.gun_creates==1 and gun.rotations==1)
  check_motions(idle,'norm_torso_1_aim_0')

  accept(pose(10.5,math.pi/2,2,5,'wpn_ak74'),100)
  frame(200)
  held=held_row()
  assert(body.gun.model==ak74 and held[2]=='wpn_ak74' and held[10]=='norm_torso_2_aim_3')
  near(tonumber(held[3]),10.75)
  near(tonumber(held[6]),-1)
  near(tonumber(held[8]),0)
  near(tonumber(held[9]),math.sqrt(0.026^2+0.175^2))
  frame(360)
  assert(held_row()[10]=='norm_torso_2_aim_0')

  local crouched=pose(10.5,math.pi/2,2,5,'wpn_bm16',1)
  accept(crouched,400)
  frame(401)
  assert(objects[key].body.gun.model==bm16 and held_row()[10]=='cr_torso_3_aim_0')
  near(objects[key].body.gun.p,30)
  equip('peer',nil)
  accept(crouched,425)
  frame(426)
  assert(not objects[key].body.gun and #inspect_held()==0)
  assert(inspect()[1]:match(' crouch$'))
`));

test('renderer rejects unsupported gun data and clears equipment across peer lifetimes', () => withRenderer(`
  reject_gun=ak74
  accept(pose(0,0,0,0,'wpn_ak74'),0)
  local body=objects[key].body
  assert(not body.gun and body.gun_creates==0)
  reject_grip=true
  accept(pose(0,0,0,0,'wpn_pm'),100)
  assert(not body.gun and body.gun_creates==0)
  reject_grip=false
  accept(pose(0,0,0,0,'../../unexpected.ogf'),200)
  assert(not body.gun and body.gun_creates==0)
  equip('peer','wpn_pm')
  body.hidden_tip=true
  frame(201)
  assert(body.gun and not body.gun.visible and #inspect_held()==0)
  body.hidden_tip=false
  body.collapsed_tip=true
  frame(202)
  assert(not body.gun.visible)
  body.collapsed_tip=false
  body.tip_x,body.tip_z=0.037,0
  frame(203)
  local held=held_row()
  near(tonumber(held[6]),1)
  near(tonumber(held[8]),0)
  body.gun=nil
  local same=pose(0)
  accept(same,250)
  frame(251)
  assert(body.gun and body.gun_creates==2)
  assert(held_row()[2]=='wpn_pm')
  accept({},300)
  assert(not next(objects) and #inspect_held()==0)
  accept(pose(0),350)
  assert(not objects[key].body.gun)
  equip('peer','wpn_pm')
  frame(351)
  assert(held_row()[2]=='wpn_pm')
  clear()
  accept(pose(0),400)
  assert(not objects[key].body.gun and #inspect_held()==0)
`));

test('a rejected ready pose keeps the gun attached and preserves unarmed gait selection', () => withRenderer(`
  reject_motion='norm_torso_1_aim_0'
  accept(pose(0,0,0,0,'wpn_pm'),0)
  frame(1)
  assert(held_row()[10]==idle)
  accept(pose(0.16,0,0,0,'wpn_pm'),100)
  frame(200)
  check_motions(idle,'norm_torso_1_aim_0',walk)
  assert(held_row()[10]==walk)
  assert(inspect()[1]:match(' walk$'))
`));

test('a failed grip update removes the gun and resumes the base gait', () => withRenderer(`
  accept(pose(0,0,0,0,'wpn_pm'),0)
  frame(1)
  assert(held_row()[10]=='norm_torso_1_aim_0')
  local body=objects[key].body
  body.bone_transform=function() error('expired grip transform') end
  frame(2)
  assert(not body.gun and #inspect_held()==0)
  check_motions(idle,'norm_torso_1_aim_0',idle)
  equip('peer','wpn_pm')
  assert(not body.gun and body.gun_creates==1)
  accept(pose(0.16,0,0,0,'wpn_pm'),100)
  frame(200)
  check_motions(idle,'norm_torso_1_aim_0',idle,walk)
  near(objects[key].x,0.16)
`));
