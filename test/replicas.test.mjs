import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Lua } from 'wasmoon-lua5.1';

const source = readFileSync(new URL('../client/gamedata/scripts/zonem_render.script', import.meta.url), 'utf8');

async function withReplicas(checks) {
  const lua = await Lua.create();
  try {
    lua.ctx.source = source;
    await lua.doString(String.raw`
      local objects, paths = {}, {}
      local human = [[actors\stalker_bandit\stalker_bandit1a]]
      local dog = [[monsters\dog\dog]]
      local flat = [[actors\not_a_skeleton]]
      local bad = [[actors\broken]]
      local mesh_types = {[human..'.ogf']=3,[dog..'.ogf']=3,[flat..'.ogf']=0,[bad..'.ogf']=10}
      function getFS()
        return {
          exist=function(self, root, path)
            assert(root=='$game_meshes$')
            paths[#paths+1]=path
            return mesh_types[path] ~= nil
          end,
          r_open=function() error('Raw mesh readers are unavailable in Monolith') end
        }
      end
      local function get_visible(self) return self.visible end
      level = {
        get_attachment=function(name) return objects[name] end,
        remove_attachment=function(name) objects[name]=nil end,
        add_attachment=function(name, model)
          assert(not objects[name] and model==[[dynamics\devices\dev_bolt\dev_bolt]])
          local object={
            visible=true, root={x=0,y=0,z=0},
            get_visible=get_visible,
            ph_freeze=function(_,value) assert(value) end,
            set_collidable=function(_,value) assert(not value) end,
            set_obstacle=function(_,value) assert(not value) end,
            set_cam_collide=function(_,value) assert(not value) end,
            set_ph_contact_callback=function(_,callback) assert(not callback()) end,
            set_position=function(self,x,y,z) self.root={x=x,y=y,z=z} end,
            set_rotation=function(self,yaw,pitch,bank) self.yaw,self.pitch,self.bank=yaw,pitch,bank end,
            get_attachment=function(self,child) return self[child] end,
            add_attachment=function(self,child,asset)
              assert(child=='body' and mesh_types[asset..'.ogf']==3)
              self.body={
                visible=true, get_visible=get_visible, model=asset, motions={},
                play_motion=function(body,clip) body.motions[#body.motions+1]=clip; return body.duration or 0 end,
                force_update_xform=function(body) body.read_xform=true end,
                get_transform=function(body) assert(body.read_xform); return {c=self.root} end
              }
              return self.body
            end
          }
          objects[name]=object
          return object
        end
      }
      assert(loadstring(source))()
      local function row(id,x,y,yaw,hp,kind,model)
        return {id=id,x=x,y=y,z=3,yaw=yaw,hp=hp,kind=kind,model=model,section='stock',target='-'}
      end
      local function near(a,b) assert(math.abs(a-b)<0.001, a .. ' != ' .. b) end
      ${checks}
    `);
  } finally {
    lua.global.close();
  }
}

test('population normalizes native visual paths and rejects traversal and unsafe local visuals', () => withReplicas(String.raw`
  accept_population({
    row('ok',0,2,0,1,'s','Actors/Stalker_Bandit/Stalker_Bandit1a.OGF'),
    row('dog',0,2,0,1,'m',dog),
    row('traversal',0,2,0,1,'s',[[actors\..\thing]]),
    row('absolute',0,2,0,1,'s',[[C:\actors\thing]]),
    row('double',0,2,0,1,'s',[[actors\\thing]]),
    row('wrong_root',0,2,0,1,'m',human),
    row('wrong_type',0,2,0,1,'s',flat),
    row('short',0,2,0,1,'s',bad),
    row('missing',0,2,0,1,'s',[[actors\not_present]])
  },0)
  assert(objects.zonem_population_ok.body.model==human)
  assert(objects.zonem_population_dog.body.model==dog)
  assert(#inspect_population()==2 and #paths==2)
  accept_population({row('ok',0,2,0,1,'s',human)},100)
  assert(#paths==2 and not objects.zonem_population_dog)
  clear()
  assert(not next(objects))
`));

test('population eases over 200 ms, reads live attachment transforms and keeps prone corpses', () => withReplicas(`
  accept_population({row('bandit',0,2,3.1,1,'s',human),row('dog',0,2,0,1,'m',dog)},0)
  local bandit,dog_object=objects.zonem_population_bandit,objects.zonem_population_dog
  accept_population({row('bandit',2,2,-3.1,0.5,'s',human),row('dog',0,2,0,0,'m',dog)},100)
  frame(200)
  near(bandit.root.x,1)
  near(bandit.yaw,180)
  assert(bandit.body.motions[2]=='norm_run_fwd_0')
  assert(dog_object.bank==90 and dog_object.pitch==0)
  near(dog_object.root.y,2.32)
  frame(300)
  near(bandit.root.x,2)
  bandit.root.x=2.1
  local rows=inspect_population()
  assert(rows[1]=='bandit 2.100000 2.000000 3.000000 0.500000 s')
  assert(rows[2]=='dog 0.000000 2.320000 3.000000 0.000000 m')
  accept_population({row('bandit',2,2,-3.1,0,'s',human),row('dog',0,2,0,1,'m',dog)},400)
  assert(bandit.pitch==90 and dog_object.bank==0)
  near(bandit.root.y,2.29)
  near(dog_object.root.y,2)
  dog_object.body.visible=false
  assert(#inspect_population()==1)
  accept_population({},600)
  assert(not next(objects))
`));

test('stalkers and blind dogs react once to each host hit and resume locomotion', () => withReplicas(`
  for _, kind in ipairs({'s','m'}) do
    local function sample(serial,hp,x)
      local target=row('target',x or 0,0,0,hp,kind,kind=='s' and human or dog)
      target.impact=serial
      return {target}
    end
    accept_population(sample(5,0.95),0)
    local model=objects.zonem_population_target.body
    assert(#model.motions==1)
    accept_population(sample(5,0.91),100)
    assert(#model.motions==1)
    accept_population(sample(6,0.70),200)
    local expected=kind=='s' and 'norm_critical_hit_torso_0' or 'critical_hit_torso_0'
    assert(#model.motions==2 and model.motions[2]==expected)
    accept_population(sample(6,0.69,0.5),400)
    frame(500)
    assert(#model.motions==2)
    frame(600)
    assert(#model.motions==3 and model.motions[3]~=expected)
    accept_population(sample(7,0.47,0.5),750)
    assert(#model.motions==4 and model.motions[4]==expected)
    accept_population(sample(8,0,0.5),850)
    frame(2000)
    assert(model.motions[5]==(kind=='s' and 'norm_death_0' or 'critical_hit_torso_0'))
    if kind=='m' then assert(model.motions[6]=='death_init') end
    clear()
  end
`));

test('mutant attack and death transitions only play for fresh host events',()=>withReplicas(`
  local p=row('dog',0,2,0,1,'m',dog)
  p.attack=1
  accept_population({p},0)
  local obj=objects.zonem_population_dog
  obj.body.duration=300
  local q=row('dog',0,2,0,1,'m',dog)
  q.attack=2
  accept_population({q},250)
  assert(obj.body.motions[2]=='stand_attack_0')
  accept_population({q},350)
  assert(#obj.body.motions==2)
  frame(600)
  local corpse=row('dog',0,2,0,0,'m',dog)
  accept_population({corpse},700)
  assert(obj.body.motions[4]=='death_init' and obj.bank==0)
  frame(850)
  assert(obj.bank>0 and obj.bank<90)
  local half=obj.bank
  accept_population({corpse},865)
  frame(925)
  assert(obj.bank>half and obj.bank<90)
  frame(1050)
  assert(obj.bank==90)
  clear()
  accept_population({corpse},1300)
  assert(objects.zonem_population_dog.bank==90 and #objects.zonem_population_dog.body.motions==1)
  clear()
`));

test('mutant locomotion selects stock model-specific cycles and never idles on a corpse',()=>withReplicas(String.raw`
  for _,variant in ipairs({
    {[[monsters\cat\cat_normal]],'stand_walk_fwd_0','stand_run_fwd_0'},
    {[[monsters\chimera\chimera]],'stand_walk_0','stand_run_fwd_0'},
    {[[monsters\snork\snork]],'stand_walk_fwd_0','stand_run_0'},
    {[[monsters\tushkano\tushkano]],'stand_walk_fwd_0','stand_run_0'},
    {[[monsters\psevdogigant\psevdogigant]],'stand_walk_fwd_0','stand_walk_fwd_0'}
  }) do
    local model=variant[1]
    mesh_types[model..'.ogf']=3
    local function sample(x,hp) return {row('target',x,2,0,hp,'m',model)} end
    accept_population(sample(0,1),0)
    local clips=objects.zonem_population_target.body.motions
    assert(clips[#clips]=='stand_idle_0',model)
    accept_population(sample(0.2,1),200)
    assert(clips[#clips]==variant[2],model)
    accept_population(sample(1.2,1),400)
    assert(clips[#clips]==variant[3],model)
    accept_population(sample(1.2,0),500)
    frame(2200)
    assert(clips[#clips]=='death_init',model)
    clear()
  end
`));

test('boar lethal impact uses the verified head cycle once before the handoff pose',()=>withReplicas(String.raw`
  local boar=[[monsters\mutant_boar\mutant_boar]]
  mesh_types[boar..'.ogf']=3
  local function sample(hp,impact)
    local target=row('target',0,2,0,hp,'m',boar)
    target.impact=impact
    return {target}
  end
  accept_population(sample(1,2),0)
  local body=objects.zonem_population_target.body
  body.duration=1634
  accept_population(sample(0,3),200)
  assert(body.motions[2]=='critical_hit_head_0')
  frame(650)
  assert(body.motions[3]=='death_init')
  accept_population(sample(0,3),700)
  frame(2900)
  assert(#body.motions==3)
  clear()
  accept_population(sample(0,3),3000)
  assert(objects.zonem_population_target.body.motions[1]=='death_init')
`));
