import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Lua } from 'wasmoon-lua5.1';

const source = readFileSync(new URL('../client/gamedata/scripts/zonem_render.script', import.meta.url), 'utf8');

async function withRenderer(checks) {
  const lua = await Lua.create();
  try {
    lua.ctx.source = source;
    lua.ctx.loadout = readFileSync(new URL('../client/gamedata/scripts/zonem_loadout.script',import.meta.url),'utf8');
    await lua.doString(String.raw`
      local objects, reject_motion = {}, nil
      local reject_gun, reject_grip, reject_spine, reject_outfit_asset, reject_outfit_mount
      local reject_visual_body, throw_body
      local stock_roots, visual_roots = 0, 0
      local key = 'zonem_player_peer'
      local idle, walk, run = 'idle_0_idle_1', 'norm_walk_fwd_0', 'norm_run_fwd_0'
      local unarmed = {[idle]=true,[walk]=true,[run]=true,cr_idle_0_1=true,cr_walk_fwd_0=true}
      local gun_key = 'zonem_held_gun'
      local pm = [[dynamics\weapons\wpn_pm\wpn_pm]]
      local ak74 = [[dynamics\weapons\wpn_ak74\wpn_ak74]]
      local bm16 = [[dynamics\weapons\wpn_bm16\wpn_bm16]]
      local gun_models = {[pm]=true,[ak74]=true,[bm16]=true}
      local novice = [[actors\stalker_neutral\stalker_neutral_1]]
      local novice_mask = [[actors\stalker_neutral\stalker_neutral_1_mask]]
      local sunrise = [[actors\stalker_neutral\stalker_neutral_2]]
      local nbc = [[actors\stalker_neutral\stalker_neutral_2_gp5]]
      local body_models = {[novice]=true,[novice_mask]=true,[sunrise]=true,[nbc]=true}
      local checks_by_asset = {}
      local bandit = [[actors\stalker_bandit\stalker_bandit1a]]
      local dog = [[monsters\dog\dog_brown]]
      local zero_motion
      local one_shots = {norm_torso_1_reload_0=2733,norm_torso_1_attack_0=367,cr_torso_1_attack_0=533,norm_torso_2_attack_0=533,cr_torso_2_attack_0=367,
        norm_torso_2_reload_0=3067,cr_torso_2_reload_0=3067,norm_torso_3_reload_0=5000,norm_torso_9_attack_0=533,
        norm_torso_8_attack_0=533,cr_torso_8_attack_0=367,norm_torso_8_reload_0=3067,cr_torso_8_reload_0=3067,
        norm_torso_9_reload_0=533,norm_torso_9_reload_1=0,norm_torso_9_reload_2=300,
        cr_torso_10_reload_0=700,cr_torso_10_reload_1=0,cr_torso_10_reload_2=367,
        norm_torso_3_attack_0=533,norm_critical_hit_torso_0=2033,norm_death_0=1367,
        stand_attack_0=417,critical_hit_torso_0=667,death_init=333,
        idle_to_wounded_0=1017,wounded_idle_0=6033,wounded_to_idle_0=2033}
      local mutant_cycles = {stand_idle_0=true,stand_walk_fwd_0=true,stand_run_0=true}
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
            assert(gun_models[model] or body_models[model] or model==bandit or model==dog)
            checks_by_asset[model]=(checks_by_asset[model] or 0)+1
            return model~=reject_gun and model~=reject_outfit_asset
          end,
        }
      end
      local function attachment_visible(self) return self.visible~=false end
      local function set_visible(self,visible) self.visible=visible end
      local function collision_off(_,on) assert(on==false) end
      local function root_physics(method, expected)
        return function(self, value)
          assert(not self.visual_only, method)
          if method=='set_ph_contact_callback' then assert(type(value)=='function' and value()==false)
          else assert(value==expected) end
          self.physics_calls[#self.physics_calls+1]=method
        end
      end
      level = {
        get_attachment=function(name) return objects[name] end,
        remove_attachment=function(name) objects[name]=nil end,
        add_attachment=function(name, model)
          assert(not objects[name])
          assert(model==[[dynamics\devices\dev_bolt\dev_bolt]])
          local object = {
            physics_calls={},
            ph_freeze=root_physics('ph_freeze',true),
            set_collidable=root_physics('set_collidable',false),
            set_obstacle=root_physics('set_obstacle',false),
            set_cam_collide=root_physics('set_cam_collide',false),
            set_ph_contact_callback=root_physics('set_ph_contact_callback'),
            set_position=function(self, x, y, z) self.x, self.y, self.z=x, y, z end,
            set_rotation=function(self, yaw) self.yaw=yaw end,
            get_rotation=function(self) return xyz(self.yaw,0,0) end,
            get_visible=attachment_visible,
            get_attachment=function(self, child)
              assert(child=='body')
              return self.body
            end,
            add_attachment=function(self, child, asset)
              assert(child=='body' and (body_models[asset] or asset==bandit or asset==dog))
              if name==throw_body then error('body binding threw') end
              if self.visual_only and name==reject_visual_body then return nil end
              if asset==reject_outfit_mount then error('outfit mount failed') end
              if self.body then self.body.gun=nil end
              self.body = {
                asset=asset, calls={}, gun_creates=0,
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
                  if bone=='bip01_head' then return 2 end
                  if bone=='bip01_spine2' then return reject_spine and 65535 or 3 end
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
                  if bone==2 then return xyz(0,self.y+(body.head_y or 1.7),0) end
                  if bone==3 then
                    local world=body:get_transform()
                    return plus(world.c,rotate(world,xyz(0.25,0.32,0.45)))
                  end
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
                    model=model, rotations=0, visible=true, addons={true,true,true},
                    bone_id=function(_,name)
                      return ({wpn_scope=1,wpn_silencer=2,wpn_launcher=3})[name] or 65535
                    end,
                    bone_visible=function(gun,bone) return gun.addons[bone] end,
                    set_bone_visible=function(gun,bone,on,recursive)
                      assert(recursive and bone>=1 and bone<=3)
                      gun.addons[bone]=on
                    end,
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
                play_motion=function(body, motion, blend, rate, callback)
                  assert(objects[name]==self and self.body==body)
                  local slot, action = motion:match('^norm_torso_(%d+)_(%a+)_0$')
                  local armed = {['1']=true,['2']=true,['3']=true,['8']=true,['9']=true,['10']=true}
                  local ready = armed[slot] and (action=='idle' or action=='walk' or action=='run')
                  local aim_slot = motion:match('^[%a]+_torso_(%d+)_aim_[023]$')
                  assert((unarmed[motion] or mutant_cycles[motion] or one_shots[motion] or ready or
                    armed[aim_slot]) and rate==1, motion)
                  assert(blend or motion==idle or one_shots[motion])
                  body.calls[#body.calls+1] = {motion, blend, callback}
                  if motion==reject_motion then error('motion rejected') end
                  return motion~=zero_motion and (one_shots[motion] or 0) or 0
                end
              }
              return self.body
            end
          }
          objects[name]=object
          return object
        end
      }
      local make_root=level.add_attachment
      level.add_attachment=function(name,model)
        stock_roots=stock_roots+1
        return make_root(name,model)
      end
      local function enable_visual_roots(reject)
        local warmed={}
        game={prefetch_model=function(asset) warmed[asset]=true end, model_prefetched=function(asset) return warmed[asset] end}
        level.add_visual_attachment=function(name,model)
          assert(warmed[model], 'cold carrier must enter the model pool first')
          visual_roots=visual_roots+1
          local failure=reject and reject[name]
          if failure=='raise' then error('visual constructor failed') end
          if failure=='nil' then return nil end
          local root=make_root(name,model)
          root.visual_only=true
          return root
        end
      end
      zonem_loadout=setmetatable({}, {__index=_G})
      setfenv(assert(loadstring(loadout)),zonem_loadout)()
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
      local function combat_row(kind, id)
        for _,row in ipairs(inspect_combat()) do
          local fields={}
          for field in row:gmatch('%S+') do fields[#fields+1]=field end
          assert(#fields==11)
          if fields[1]==kind and fields[2]==id then return fields end
        end
        error('no combat diagnostic for '..kind..' '..id)
      end
      local function peer_row(x, aim, attack, flags, held)
        local rows=pose(x,0,0,0,nil,flags or 0)
        rows[1].held,rows[1].aim,rows[1].attack=held or 'wpn_pm',aim,attack
        return rows
      end
      local function stock_weapon_assets()
        for _, section in ipairs({'wpn_fal','wpn_toz34','wpn_mp153','wpn_protecta'}) do
          gun_models['dynamics\\weapons\\'..section..'\\'..section] = true
        end
      end
      local function npc_row(kind, x, aim, attack, impact, hp)
        return {{id='npc', kind=kind, x=x, y=0, z=0, yaw=0, hp=hp or 1,
          model=kind=='s' and bandit or dog, held='wpn_ak74', aim=aim, attack=attack, impact=impact}}
      end
      ${checks}
    `);
  } finally {
    lua.global.close();
  }
}

test('stock peer and NPC roots retain the original physics setup in order', () => withRenderer(`
  local setup='ph_freeze,set_collidable,set_obstacle,set_cam_collide,set_ph_contact_callback'
  accept(pose(1), 0)
  accept_population(npc_row('s', 2), 0)
  assert(stock_roots==2 and visual_roots==0)
  assert(table.concat(objects[key].physics_calls, ',')==setup)
  assert(table.concat(objects.zonem_population_npc.physics_calls, ',')==setup)
  assert(objects[key].body.calls[1][1]==idle)
  assert(objects.zonem_population_npc.body.asset==bandit)
`));

test('visual-only roots retain the body carrier, animation, held gear and teardown', () => withRenderer(String.raw`
  enable_visual_roots()
  accept(peer_row(1, true, 0), 0)
  local npc=npc_row('s', 2)
  local invalid=npc_row('s', 3)[1]
  invalid.id,invalid.model='invalid',[[actors\..\bad]]
  npc[2]=invalid
  accept_population(npc, 0)
  local peer, replica=objects[key],objects.zonem_population_npc
  assert(stock_roots==0 and visual_roots==2 and not objects.zonem_population_invalid)
  assert(peer.visual_only and replica.visual_only)
  assert(#peer.physics_calls==0 and #replica.physics_calls==0)
  near(peer.x,1)
  near(replica.x,2)
  assert(peer.body.calls[1][1]==idle and peer.body.gun.model==pm)
  assert(replica.body.asset==bandit and replica.body.gun.model==ak74 and #replica.body.calls>0)
  assert(checks_by_asset[bandit]==1)
  clear()
  assert(not next(objects))
`));

test('a present unusable visual-only constructor never falls back to stock physics', () => withRenderer(`
  local reject={[key]='nil',zonem_population_npc='raise'}
  enable_visual_roots(reject)
  local peers=pose(1)
  peers[2]=pose(2)[1]
  peers[2].id='other'
  local npcs=npc_row('s', 3)
  npcs[2]=npc_row('m', 4)[1]
  npcs[2].id='dog'
  accept(peers, 0)
  accept_population(npcs, 0)
  assert(not objects[key] and not objects.zonem_population_npc)
  assert(objects.zonem_player_other and objects.zonem_population_dog)
  assert(stock_roots==0 and visual_roots==4)
  reject[key],reject.zonem_population_npc=nil,nil
  accept(peers, 100)
  accept_population(npcs, 100)
  assert(objects[key] and objects.zonem_population_npc)
  assert(stock_roots==0 and visual_roots==6)
  clear()
  level.add_visual_attachment=false
  accept(peers, 200)
  accept_population(npcs, 200)
  assert(stock_roots==0 and visual_roots==6 and not next(objects))
`));

for (const visual of [true, false]) test('throwing NPC body frees only its own root and retries, visual=' + visual, () => withRenderer(`
  ${visual ? 'enable_visual_roots()' : ''}
  local npcs=npc_row('s', 2)
  local other=npc_row('s', 4)[1]
  other.id='other'
  npcs[2]=other
  throw_body='zonem_population_npc'
  accept_population(npcs, 0)
  local kept=objects.zonem_population_other
  assert(not objects.zonem_population_npc and kept.body)
  throw_body=nil
  accept_population(npcs, 100)
  assert(objects.zonem_population_npc.body and objects.zonem_population_other==kept)
  clear()
  assert(not objects.zonem_population_npc and not objects.zonem_population_other)
`));

test('a rejected render-only body removes the partial root and retries cleanly', () => withRenderer(`
  enable_visual_roots()
  local npcs=npc_row('s', 2)
  reject_visual_body=key
  accept(pose(1), 0)
  assert(not objects[key])
  reject_visual_body='zonem_population_npc'
  accept_population(npcs, 0)
  assert(not objects.zonem_population_npc)
  reject_visual_body=nil
  accept(pose(1), 100)
  accept_population(npcs, 100)
  assert(objects[key].body and objects.zonem_population_npc.body)
  assert(stock_roots==0 and visual_roots==4)
`));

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

test('basic rifle hides all optional parts and changes them on the same mounted gun', () => withRenderer(`
  equip('peer','wpn_ak74',0,false,0,false,0)
  accept(pose(0,0,0,0),0)
  frame(10)
  local body=objects[key].body
  local gun=body.gun
  for _,mask in ipairs({0,1,2,4,7,0,8}) do
    equip('peer','wpn_ak74',0,false,100,false,mask)
    assert(body.gun==gun)
    for i=1,3 do
      assert(gun.addons[i]==(i~=1 and math.floor(mask/(2^(i-1)))%2==1))
    end
  end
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
  assert(inspect_grip('peer')=='bones')
  body.hidden_tip=false
  body.collapsed_tip=true
  frame(202)
  assert(not body.gun.visible)
  body.collapsed_tip=false
  body.tip_x,body.tip_z=0.037,0
  frame(203)
  body.gun.visible=false
  assert(inspect_grip('peer')=='visibility')
  frame(204)
  assert(body.gun.visible)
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

test('remote PM aims, shoots once per new serial, and recovers to the latest gait and aim state', () => withRenderer(`
  accept(peer_row(0,false,10),0)
  local body=objects[key].body
  check_motions(idle,'norm_torso_1_idle_0')
  accept(peer_row(0,true,10),50)
  accept(peer_row(0,true,11),100)
  check_motions(idle,'norm_torso_1_idle_0','norm_torso_1_aim_0','norm_torso_1_attack_0')
  assert(body.calls[4][2]==false and type(body.calls[4][3])=='function')
  accept(peer_row(0.15,false,12),300)
  body.tip_x,body.tip_z=0.018,0.028
  frame(350)
  local row=combat_row('peer','peer')
  assert(row[3]=='wpn_pm' and row[4]=='0' and row[5]=='shot' and row[7]=='11')
  assert(tonumber(row[10])>0.01 and row[11]=='1')
  frame(466)
  check_motions(idle,'norm_torso_1_idle_0','norm_torso_1_aim_0','norm_torso_1_attack_0')
  frame(467)
  assert(combat_row('peer','peer')[6]=='norm_torso_1_walk_0')
  accept(peer_row(0.15,true,12),500)
  assert(combat_row('peer','peer')[6]=='norm_torso_1_aim_2')
  accept(peer_row(0.15,true,13,1),520)
  assert(combat_row('peer','peer')[6]=='cr_torso_1_attack_0')
  accept(peer_row(0.15,false,14,1,'-'),550)
  assert(not body.gun and combat_row('peer','peer')[5]=='gait')
  assert(tonumber(combat_row('peer','peer')[7])==13)
`));

test('a shot received during a late-walk blend keeps its immediate clip and pose timing', () => withRenderer(`
  accept(peer_row(0,false,1),0)
  frame(100)
  accept(peer_row(0.16,false,1),100)
  frame(300)
  accept(peer_row(0.48,false,1),300)
  frame(405)
  assert(objects[key].x>0.45 and objects[key].x<0.48)
  local shot=peer_row(0.64,true,2)
  shot[1].yaw=math.pi/2
  accept(shot,405)
  local action=combat_row('peer','peer')
  assert(action[5]=='shot' and action[7]=='2')
  frame(505)
  near(objects[key].x,0.64)
  near(objects[key].yaw,90)
  assert(combat_row('peer','peer')[5]=='shot')
`));

test('scene equipment can deliver PM fire metadata and skips a missing one-shot', () => withRenderer(`
  equip('peer','wpn_pm',4,false,0)
  accept(pose(0),0)
  local body=objects[key].body
  assert(combat_row('peer','peer')[7]=='0')
  zero_motion='norm_torso_1_attack_0'
  equip('peer','wpn_pm',5,true,100)
  check_motions(idle,'norm_torso_1_idle_0','norm_torso_1_attack_0','norm_torso_1_aim_0')
  assert(combat_row('peer','peer')[5]=='gait')
  zero_motion=nil
  equip('peer','wpn_pm',6,true,200)
  frame(201)
  assert(body.gun and combat_row('peer','peer')[7]=='0')
`));

test('fresh fire metadata can advance on a reused peer pose row', () => withRenderer(`
  local same=peer_row(0,false,0)
  accept(same,0)
  same[1].aim,same[1].attack=true,1
  accept(same,100)
  check_motions(idle,'norm_torso_1_idle_0','norm_torso_1_attack_0')
  accept(same,200)
  frame(467)
  check_motions(idle,'norm_torso_1_idle_0','norm_torso_1_attack_0','norm_torso_1_aim_0')
`));

test('an armed human NPC uses its stock firing cycle while flinch wins overlapping events', () => withRenderer(`
  accept_population(npc_row('s',0,false,10,3),0)
  local body=objects.zonem_population_npc.body
  assert(body.gun.model==ak74 and body.calls[1][1]=='norm_torso_2_idle_0')
  accept_population(npc_row('s',0,true,10,3),50)
  assert(body.calls[2][1]=='norm_torso_2_aim_0')
  accept_population(npc_row('s',0,true,11,3),100)
  assert(body.calls[3][1]=='norm_torso_2_attack_0' and body.calls[3][2]==false)
  body.tip_x,body.tip_z=0.02,0.031
  frame(150)
  local row=combat_row('npc','npc')
  assert(row[5]=='shot' and row[7]=='11' and tonumber(row[10])>0.01 and row[11]=='1')
  accept_population(npc_row('s',0,true,12,4),200)
  assert(body.calls[4][1]=='norm_critical_hit_torso_0' and body.calls[4][2]==false)
  body.head_y=1.5
  frame(250)
  assert(inspect_population()[1]:match(' 4 norm_critical_hit_torso_0 %d+ 0.20000 1 hit$'))
  accept_population(npc_row('s',0.15,false,13,5),300)
  assert(#body.calls==4 and combat_row('npc','npc')[5]=='hit')
  accept_population(npc_row('s',0.30,false,12,4),780)
  frame(850)
  assert(body.calls[5][1]=='norm_torso_2_idle_0')
  accept_population(npc_row('s',0.30,false,13,5),900)
  assert(#body.calls==5)
  accept_population(npc_row('s',0.30,false,14,5),950)
  assert(body.calls[6][1]=='norm_torso_2_attack_0')
  accept_population(npc_row('s',0.30,false,15,6,0),1000)
  assert(not body.gun and body.calls[7][1]=='norm_death_0')
`));

test('mutant attacks remain native cycles and never mount a firearm', () => withRenderer(`
  accept_population(npc_row('m',0,true,1,0),0)
  local body=objects.zonem_population_npc.body
  accept_population(npc_row('m',0,true,2,0),100)
  assert(not body.gun and body.calls[2][1]=='stand_attack_0')
  accept_population(npc_row('m',0,true,3,1),150)
  assert(body.calls[3][1]=='critical_hit_torso_0')
  frame(800)
  assert(body.calls[4][1]=='stand_idle_0')
  accept_population(npc_row('m',0,true,3,1),900)
  assert(#body.calls==4)
`));

test('remote equipment uses the stock mapping and cannot use NPC-only local weapon data',()=>withRenderer(String.raw`
  local fort=[[dynamics\weapons\wpn_fort\wpn_fort]]
  local custom=[[dynamics\weapons\wpn_custom\wpn_custom]]
  gun_models[fort],gun_models[custom]=true,true
  local config={visual=custom..'.ogf',position='-0.021, -0.1, 0',orientation='0, 0, 0',animation_slot='1',hand_dependence='1'}
  local ini_reads=0
  ini_sys={section_exist=function() return true end, r_string_ex=function(_,section,name)
      ini_reads=ini_reads+1
      return config[name]
  end}
  accept(pose(0,0,0,0,'wpn_fort'),0)
  frame(20)
  assert(objects[key].body.gun.model==fort and ini_reads==0)
  local rows=npc_row('s',0,true,0,0)
  rows[1].held='wpn_custom'
  accept_population(rows,30)
  assert(objects.zonem_population_npc.body.gun.model==custom and ini_reads>0)
  local previous=ini_reads
  equip('peer','wpn_custom',1,true,100)
  assert(not objects[key].body.gun and ini_reads==previous)
  accept(pose(0,0,0,0,'dynamics/weapons/wpn_fort/wpn_fort'),200)
  assert(not objects[key].body.gun and ini_reads==previous)
`));

test('PM swaps through stock compact weapons, crouched reload, and holster without replaying an old shot',()=>withRenderer(String.raw`
  local mp5=[[dynamics\weapons\wpn_mp5\wpn_mp5]]
  local beretta=[[dynamics\weapons\wpn_beretta92fs\wpn_beretta92fs]]
  local actor_pm=[[dynamics\weapons\wpn_pm\wpn_pm_actor]]
  gun_models[mp5],gun_models[beretta],gun_models[actor_pm]=true,true,true
  equip('peer','wpn_pm',10,false,0,false)
  accept(pose(0,0,0,0,nil,0),0)
  local body=objects[key].body
  assert(body.gun.model==pm and combat_row('peer','peer')[6]=='norm_torso_1_idle_0')
  equip('peer','wpn_mp5',10,true,100,false)
  assert(body.gun.model==mp5 and combat_row('peer','peer')[6]=='norm_torso_8_aim_0')
  accept(pose(0,0,0,0,nil,1),125)
  assert(combat_row('peer','peer')[6]=='cr_torso_8_aim_0')
  equip('peer','wpn_mp5',11,true,150,false)
  assert(combat_row('peer','peer')[6]=='cr_torso_8_attack_0')
  equip('peer','wpn_mp5',11,false,200,true)
  assert(combat_row('peer','peer')[6]=='cr_torso_8_reload_0')
  equip('peer','wpn_beretta',11,true,250,false)
  assert(body.gun.model==beretta and combat_row('peer','peer')[6]=='cr_torso_1_aim_0')
  frame(400)
  assert(combat_row('peer','peer')[6]=='cr_torso_1_aim_0')
  equip('peer','wpn_pm_actor',11,true,450,false)
  assert(body.gun.model==actor_pm and combat_row('peer','peer')[6]=='cr_torso_1_aim_0')
  equip('peer','-',11,false,500,false)
  assert(not body.gun and combat_row('peer','peer')[6]=='cr_idle_0_1')
  equip('peer','wpn_pm',11,true,550,false)
  assert(body.gun.model==pm and combat_row('peer','peer')[6]=='cr_torso_1_aim_0')
`));

test('reload follows a native state edge and releases the gait when interrupted',()=>withRenderer(`
  accept(pose(0,0,0,0,'wpn_pm'),0)
  equip('peer','wpn_pm',0,false,100,true)
  local body=objects[key].body
  assert(body.calls[#body.calls][1]=='norm_torso_1_reload_0')
  local n=#body.calls
  equip('peer','wpn_pm',0,false,300,true)
  assert(#body.calls==n)
  equip('peer','wpn_pm',0,false,600,false)
  assert(body.calls[#body.calls][1]=='norm_torso_1_idle_0')
`));

test('remote peer enters and holds the stock wounded pose, then rises before resuming current equipment', () => withRenderer(`
  accept(peer_row(0,true,1),0)
  equip('peer','wpn_pm',2,true,50)
  wounded('peer',true,100)
  check_motions(idle,'norm_torso_1_aim_0','norm_torso_1_attack_0','idle_to_wounded_0')
  local body=objects[key].body
  assert(not body.gun and type(body.calls[4][3])=='function')
  wounded('peer',true,200)
  equip('peer','wpn_ak74',3,false,250,true)
  accept(peer_row(3,false,3,1,'wpn_ak74'),300)
  frame(450)
  assert(#body.calls==4 and not body.gun)
  frame(1117)
  assert(body.calls[5][1]=='wounded_idle_0')
  assert(combat_row('peer','peer')[5]=='wounded')
  frame(7150)
  assert(body.calls[6][1]=='wounded_idle_0')
  wounded('peer',false,7200)
  assert(body.calls[7][1]=='wounded_to_idle_0' and not aid_point('peer'))
  equip('peer','wpn_ak74',4,false,7300)
  wounded('peer',false,7350)
  assert(#body.calls==7 and not body.gun)
  frame(9233)
  assert(body.calls[8][1]=='cr_idle_0_1' and body.gun.model==ak74)
  equip('peer','wpn_ak74',4,false,9300)
  assert(#body.calls==8)
  equip('peer','wpn_ak74',5,false,9400)
  assert(body.calls[9][1]=='cr_torso_2_attack_0')
`));

test('downed snapshots enter on creation and expose the actual world-space torso', () => withRenderer(`
  equip('peer','wpn_pm',4,true,0)
  wounded('peer',true,0)
  assert(not aid_point('peer'))
  accept(pose(10,math.pi/2,20,30,'wpn_pm'),10)
  check_motions(idle,'wounded_idle_0')
  local point=aid_point('peer')
  near(point.x,9.55); near(point.y,20.32); near(point.z,30.25)
  reject_spine=true
  assert(not aid_point('peer'))
  reject_spine=false
  objects[key].body.visible=false
  assert(not aid_point('peer'))
  objects[key].body.visible=true
  -- A new model from a pose snapshot still starts on the ground.
  accept(pose(10,math.pi/2,20,30,'wpn_pm',2),100)
  check_motions(idle,'wounded_idle_0')
  assert(aid_point('peer'))
  accept({},200)
  assert(not aid_point('peer'))
  accept(pose(10,math.pi/2,20,30),300)
  check_motions(idle)
  assert(not aid_point('peer'))
`));

test('missing wounded transitions fall through and a new down interrupts recovery', () => withRenderer(`
  accept(pose(0),0)
  zero_motion='idle_to_wounded_0'
  wounded('peer',true,100)
  check_motions(idle,'idle_to_wounded_0','wounded_idle_0')
  zero_motion=nil
  wounded('peer',false,200)
  wounded('peer',true,300)
  frame(1317)
  check_motions(idle,'idle_to_wounded_0','wounded_idle_0','wounded_to_idle_0','idle_to_wounded_0','wounded_idle_0')
  reject_motion='wounded_to_idle_0'
  wounded('peer',false,1400)
  local calls=objects[key].body.calls
  assert(calls[#calls][1]==idle and not aid_point('peer'))
`));

test('stock battle rifle and break-action shotgun use their own models and reload slots', () => withRenderer(String.raw`
  stock_weapon_assets()
  accept(peer_row(0,false,1,0,'wpn_fal'),0)
  local body=objects[key].body
  assert(body.gun.model==[[dynamics\weapons\wpn_fal\wpn_fal]])
  equip('peer','wpn_fal',1,true,100,false)
  assert(combat_row('peer','peer')[6]=='norm_torso_2_aim_0')
  equip('peer','wpn_fal',1,false,200,true)
  assert(combat_row('peer','peer')[6]=='norm_torso_2_reload_0')
  equip('peer','wpn_fal',2,false,400,true)
  check_motions(idle,'norm_torso_2_idle_0','norm_torso_2_aim_0','norm_torso_2_reload_0')
  equip('peer','wpn_fal',2,true,3267,false)
  assert(combat_row('peer','peer')[6]=='norm_torso_2_aim_0')
  equip('peer','wpn_toz34',2,true,3400,false)
  assert(body.gun.model==[[dynamics\weapons\wpn_toz34\wpn_toz34]])
  assert(combat_row('peer','peer')[6]=='norm_torso_3_aim_0')
  equip('peer','wpn_toz34',2,false,3500,true)
  assert(combat_row('peer','peer')[6]=='norm_torso_3_reload_0')
  equip('peer','wpn_toz34',2,true,8500,false)
  assert(combat_row('peer','peer')[6]=='norm_torso_3_aim_0')
`));

test('MP-153 uses stock loading loop until the reload flag clears', () => withRenderer(String.raw`
  stock_weapon_assets()
  equip('peer','wpn_mp153',9,false,0,true)
  accept(pose(0),10)
  local body=objects[key].body
  assert(body.gun.model==[[dynamics\weapons\wpn_mp153\wpn_mp153]])
  check_motions(idle,'norm_torso_9_reload_0')
  frame(543)
  check_motions(idle,'norm_torso_9_reload_0','norm_torso_9_reload_1')
  equip('peer','wpn_mp153',10,false,900,true)
  frame(1800)
  check_motions(idle,'norm_torso_9_reload_0','norm_torso_9_reload_1')
  equip('peer','wpn_mp153',10,true,2000,false)
  assert(combat_row('peer','peer')[6]=='norm_torso_9_reload_2')
  equip('peer','wpn_mp153',10,true,2100,false)
  frame(2300)
  check_motions(idle,'norm_torso_9_reload_0','norm_torso_9_reload_1','norm_torso_9_reload_2','norm_torso_9_aim_0')
  equip('peer','wpn_mp153',11,true,2400,false)
  assert(combat_row('peer','peer')[6]=='norm_torso_9_attack_0')
`));

test('crouched Protecta reload closes early and yields to a weapon change or wounds', () => withRenderer(String.raw`
  stock_weapon_assets()
  accept(peer_row(0,true,1,1,'wpn_protecta'),0)
  local body=objects[key].body
  assert(body.gun.model==[[dynamics\weapons\wpn_protecta\wpn_protecta]])
  equip('peer','wpn_protecta',1,false,100,true)
  equip('peer','wpn_protecta',1,true,200,false)
  check_motions(idle,'cr_torso_10_aim_0','cr_torso_10_reload_0','cr_torso_10_reload_2')
  equip('peer','wpn_fal',1,true,300,false)
  frame(600)
  assert(combat_row('peer','peer')[6]=='cr_torso_2_aim_0')
  equip('peer','wpn_protecta',2,false,700,true)
  frame(1400)
  assert(combat_row('peer','peer')[6]=='cr_torso_10_reload_1')
  wounded('peer',true,1500)
  equip('peer','wpn_protecta',2,false,1550,false)
  frame(2517)
  assert(combat_row('peer','peer')[6]=='wounded_idle_0' and not body.gun)
`));

test('a verified outfit replaces only the body and preserves the interpolated pose and held weapon', () => withRenderer(`
  assert(outfit('peer','novice_outfit_camo'))
  local first=peer_row(0,true,5,2,'wpn_pm')
  accept(first,0)
  local root=objects[key]
  local original=root.body
  assert(original.asset==novice and original.gun.model==pm)
  assert(inspect_outfits()[1]=='peer novice_outfit_camo '..novice)
  local second=peer_row(1,true,5,2,'wpn_pm')
  accept(second,100)
  frame(140)
  near(root.x,0.4)
  assert(outfit('peer','nbc_outfit'))
  accept(second,140)
  assert(objects[key]==root and root.body~=original and root.body.asset==nbc)
  assert(not original.gun and root.body.gun.model==pm and root.body.gun.parent==0)
  assert(combat_row('peer','peer')[6]=='norm_torso_1_aim_3')
  near(root.x,0.4)
  frame(200)
  near(root.x,1)
  local body=root.body
  assert(outfit('peer','nbc_outfit'))
  accept(second,200)
  assert(root.body==body and body.gun_creates==1 and checks_by_asset[nbc]==1)
  equip('peer','wpn_pm',5,true,210)
  assert(body.calls[#body.calls][1]=='norm_torso_1_aim_3')
  equip('peer','wpn_pm',6,true,220)
  assert(body.calls[#body.calls][1]=='norm_torso_1_attack_0')
`));

test('unknown, missing and rejected outfits fall back to the existing appearance', () => withRenderer(`
  local row=pose(0,0,0,0,nil,2)
  accept(row,0)
  local root=objects[key]
  assert(root.body.asset==sunrise)
  assert(not outfit('peer','actors/stalker_neutral/stalker_neutral_2_gp5'))
  assert(not outfit('peer','scientific_outfit'))
  accept(row,25)
  assert(root.body.asset==sunrise and not checks_by_asset[nbc])
  reject_outfit_asset=nbc
  assert(not outfit('peer','nbc_outfit'))
  accept(row,50)
  assert(root.body.asset==sunrise and checks_by_asset[nbc]==1)
  assert(outfit('peer','novice_outfit'))
  reject_outfit_mount=novice
  accept(row,75)
  assert(root.body.asset==sunrise and not outfit('peer','novice_outfit'))
  reject_outfit_mount=nil
  reject_outfit_asset=nil
  clear()
  assert(outfit('peer','nbc_outfit'))
  accept(row,100)
  assert(objects[key].body.asset==nbc)
  assert(not outfit('peer',nil))
  accept(row,125)
  assert(objects[key].body.asset==sunrise)
  assert(outfit('peer','novice_outfit_tourist'))
  accept(row,150)
  assert(objects[key].body.asset==novice)
  accept({},175)
  accept(row,200)
  assert(objects[key].body.asset==sunrise)
`));

test('outfit changes wait through reload and wound transitions, then keep the grounded aid pose', () => withRenderer(`
  stock_weapon_assets()
  local row=peer_row(0,true,1,0,'wpn_mp153')
  accept(row,0)
  local root=objects[key]
  equip('peer','wpn_mp153',1,false,100,true)
  frame(633)
  assert(outfit('peer','stalker_outfit'))
  local original=root.body
  accept(row,700)
  assert(root.body==original and combat_row('peer','peer')[6]=='norm_torso_9_reload_1')
  equip('peer','wpn_mp153',1,true,750,false)
  accept(row,800)
  assert(root.body==original and combat_row('peer','peer')[6]=='norm_torso_9_reload_2')
  frame(1050)
  accept(row,1050)
  assert(root.body.asset==sunrise and combat_row('peer','peer')[6]=='norm_torso_9_aim_0')
  wounded('peer',true,1100)
  assert(outfit('peer','nbc_outfit'))
  accept(row,1200)
  assert(root.body.asset==sunrise and combat_row('peer','peer')[6]=='idle_to_wounded_0')
  frame(2117)
  accept(row,2117)
  assert(root.body.asset==nbc and not root.body.gun and aid_point('peer'))
  assert(combat_row('peer','peer')[6]=='wounded_idle_0')
  wounded('peer',false,2200)
  assert(not outfit('peer','-'))
  accept(row,2300)
  assert(root.body.asset==nbc and not aid_point('peer'))
  frame(4233)
  accept(row,4233)
  assert(root.body.asset==novice_mask and root.body.gun)
`));

test('stock AK optic follows the exact model and an unsafe accessory mask hides the child until retry',()=>withRenderer(`
  equip('peer','wpn_ak74_ps01',0,false,0,false,0)
  accept(pose(0,0,0,0),0)
  frame(10)
  local body=objects[key].body
  local gun=body.gun
  assert(gun.model==ak74 and gun.visible and gun.addons[1] and not gun.addons[2])
  local original=gun.set_bone_visible
  gun.set_bone_visible=function() end
  equip('peer','wpn_ak74_ps01',0,false,100,false,2)
  frame(110)
  assert(not gun.visible)
  gun.set_bone_visible=original
  equip('peer','wpn_ak74_ps01',0,false,120,false,2)
  frame(130)
  assert(body.gun==gun and gun.visible and gun.addons[1] and gun.addons[2])
  equip('peer','wpn_ak74',0,false,140,false,1)
  frame(150)
  assert(not body.gun.addons[1] and body.gun.visible)
`));

test('stock outfit variants resolve the local verified mesh while arbitrary paths fall back',()=>withRenderer(String.raw`
  local garment=[[actors\stalker_neutral\stalker_neutral2b]]
  body_models[garment]=true
  assert(outfit('peer','stalker_graphite_outfit'))
  accept(pose(0),0)
  frame(10)
  assert(objects[key].body.asset==garment)
  assert(not outfit('peer',garment))
  accept(pose(0),20)
  frame(25)
  assert(objects[key].body.asset~=garment)
`));
