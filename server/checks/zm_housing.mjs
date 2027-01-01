// Drive the shipped ZoneM code with independent world, map and player Lua states.
import { Lua } from 'wasmoon-lua5.1';
import { readFileSync } from 'node:fs';
const src = name => readFileSync(new URL('../../modules/packages/zm_housing/gamedata/scripts/'+name+'.script',import.meta.url),'utf8');
const lua = await Lua.create();
try {
  await lua.doString(`
    local props = [==[${src('zm_properties')}]==]
    local estate = [==[${readFileSync(new URL('../../modules/packages/zm_estate/gamedata/scripts/zm_estate.script',import.meta.url),'utf8')}]==]
    local script = [==[${src('zm_housing')}]==]
    local repairs = [==[${src('zm_repairs')}]==]
    local function run(env,body) setfenv(assert(loadstring(body)),env)() end
    local function point(x,y,z) return {x=x,y=y,z=z} end
    local now,wall=1000,1000000
    local function vector() return {set=function(_,...) return point(...) end} end
    local id="rookie_west"
    local mapName="l01_escape"
    local actors,peer,keys,objects,balance={},{},{}, {},{}
    local function add(p,n,key)
        local a={pos=point(-207.9,-20.27,-158.9),level=1,standing=true,character=n}
        function a:position() return self.pos end
        function a:alive() return self.standing end
        function a:game_vertex_id() return 1 end
        actors[n]=a peer[p]=a keys[p]=key balance[key]=balance[key] or 40000
    end
    add(1,11,"A") add(2,12,"B")
    local function simobj(sec,pos,n)
        objects[n]={id=n,section_name=function() return sec end,position=pos,m_game_vertex_id=1}
        return objects[n]
    end
    local sealed={}
    local sim={
        set_switch_online=function(_,n,on) assert(not on) sealed[n]=true end,
        set_switch_offline=function(_,n,on) assert(on and sealed[n]) end,
        level_name=function(_,n) return n==1 and mapName or "l02_garbage" end,
        object=function(_,id) return objects[id] end,
        iterate_objects=function(_,f) for _,v in pairs(objects) do f(v) end end
    }
    local money_calls,boxes,trips,join,fail=0,0,{},false,nil
    local panels,removed=0,0
    local world
    local function process(role)
        local w,m,c=role=="world",role=="map",role=="client"
        local env=setmetatable({callbacks={},zm_properties={},key_bindings={kUSE=40},vector=vector,db={actor=peer[1]}},{__index=_G})
        env._G=env
        env.alife=function() return sim end
        env.system_ini=function() return {section_exist=function(_,section) return section=="zm_home_box" and not env.no_box end} end
        env.time_global=function() return now end
        env.RegisterScriptCallback=function(name,f) assert(not env.callbacks[name]) env.callbacks[name]=f end
        env.level={name=function() return mapName end,object_by_id=function(n) return actors[n] end,vertex_id=function() return 1 end}
        env.coop_mode={
            writes=function() return m end,
            when_srv=function(f) f() end, decides_world=function() return w end, follows_world=function() return not w end,
            leads_here=function() return m end, actor_is_player=function() return c end,
            share_down=function(name,get,set) assert(name=="zm_homes_v1") env.get,env.receive=get,set return true end
        }
        env.coop_util={players=function()
            local list={}
            for i,a in pairs(peer) do table.insert(list,{id=i,avatar_id=a.character,level=a.level}) end
            return list
        end,level_of_gvid=function() return mapName end}
        env.coop_npc_players={player=function(p) return peer[p] end}
        env.coop_bounty={position_of=function(n) return actors[n].pos,1,1,actors[n].level end}
        env.coop_mods_move_limits={add_rule=function(k,f) env.rule=f return true end}
        env.coop_mods_core={teleport=function(p,pos) table.insert(trips,p) peer[p].pos=pos return true end}
        env.coop={
            is_live=function() return true end,saving_for_join=function() return join end,
            money_of=function(p) assert(w) return balance[keys[p]] end,
            money_grant=function(p,n)
                assert(w and n<0) money_calls=money_calls+1
                if fail=="before" then return false end
                balance[keys[p]]=balance[keys[p]]+n
                if fail=="after" then error("lost reply") end
                return true
            end,
            peer_of_avatar=function(n) for p,a in pairs(peer) do if a.character==n then return p end end end,
            sync={
                player_digest=function(p) assert(w) return keys[p] end,
                handler=function(k,fn) assert(k=="zm.housing") if w then env.serve=fn end return w end,
                limit=function(k,b,r) assert(b>0 and r>0) end,
                request=function(k,a,cb) assert(c) cb(world.serve(1,a)) return true end
            }
        }
        env.alife_create=function(sec,pos)
            if sec~="zm_home_box" then
                assert(m and (sec=="zm_home_door" or sec=="zm_home_shutter" or sec=="zm_home_cladding" or sec=="zm_home_beam" or sec=="zm_home_patch"))
                panels=panels+1
                return simobj(sec,pos,200+panels)
            end
            assert(m and sec=="zm_home_box") boxes=boxes+1 return simobj(sec,pos,90)
        end
        env.alife_release=function(se)
            assert(m and se.id>200 and se:section_name():find("^zm_home_"))
            removed=removed+1 objects[se.id]=nil
        end
        local ui={set=function() return {} end,Enable=function() end,SetWndRect=function() end,
            ParseFile=function() end,InitStatic=function() end,AddDialogToRender=function() end,
            RemoveDialogToRender=function() env.text=nil end,
            InitTextWnd=function() return {SetText=function(_,s) env.text=s end} end}
        env.CUIScriptWnd=function() return ui end
        env.get_hud,env.Frect,env.CScriptXmlInit=env.CUIScriptWnd,env.CUIScriptWnd,env.CUIScriptWnd
        env.dik_to_bind=function(n) return n end
        env.bind_to_dik=env.dik_to_bind
        env.dik_to_keyname=function() return "F" end
        env.dir=point(1,0,0) env.device=function() return {cam_dir=env.dir} end
        env.os={time=function() return wall end}
        env.getFS=function() return {update_path=function() return "config" end} end
        env.io={open=function() end}
        env.zm_estate=setmetatable({},{__index=env})
        run(env.zm_estate,estate)
        env.zm_repairs=setmetatable({},{__index=env}) run(env.zm_repairs,repairs)
        run(env.zm_properties,props) run(env,script) env.on_game_start()
        env.tick=function() now=now+200 env.callbacks.actor_on_update() end
        return env
    end
    world=process("world")
    local map=process("map")
    local ui=process("client")
    local price=world.zm_properties.homes[id].price
    local buy={id=id,op="buy",revision=price,token="10-1",owner="B",price=1}
    local view={id=id,op="view"}
    assert(not world.serve(3,buy))
    world.no_box=true assert(not world.serve(1,buy)) world.no_box=nil
    peer[1].level=2 assert(not world.serve(1,buy)) peer[1].level=1
    peer[1].standing=false assert(not world.serve(1,buy)) peer[1].standing=true
    peer[1].pos.x=-220 assert(not world.serve(1,buy)) peer[1].pos.x=-207.9
    balance.A=1 assert(not world.serve(1,buy)) balance.A=40000
    buy.revision=42 assert(not world.serve(1,buy)) buy.revision=price
    assert(money_calls==0)
    fail="before" assert(not world.serve(1,buy)) fail=nil
    assert(balance.A==40000)
    ui.tick() assert(ui.text:find("View property"))
    local function press() ui.callbacks.on_key_press(40) ui.callbacks.on_key_release(40) end
    press() assert(ui.text:find("Confirm purchase"))
    ui.dir.x=-1 ui.tick() assert(not ui.text and balance.A==40000)
    ui.dir.x=1 ui.tick()
    ui.callbacks.on_key_press(40) ui.callbacks.on_key_press(40)
    assert(balance.A==40000) ui.callbacks.on_key_release(40)
    fail="after" press() fail=nil
    assert(balance.A==40000-price and money_calls==2)
    assert(not world.serve(2,buy) and balance.B==40000)
    local state={}
    world.callbacks.save_state(state)
    local receipt=state.zm_housing_v1.deeds[id]
    assert(receipt.owner=="A" and receipt.cost==price and not receipt.pending)
    buy.token=receipt.token
    assert(world.serve(1,buy) and money_calls==2)
    join=true world.callbacks.save_state(state) assert(not state.zm_housing_v1) join=false
    world.callbacks.save_state(state)
    local packet=world.get()
    assert(not packet.homes[id].owner and packet.homes[id].avatar==11)
    map.receive(packet)
    assert(not world.serve(2,{op="enter",id=id}))
    assert(world.serve(1,{op="enter",id=id}))
    peer[2].pos=peer[1].pos
    map.tick()
    assert(boxes==1 and trips[2]==2 and peer[2].pos.x< -206)
    local count=#world.zm_properties.homes[id].repairs
    assert(panels==count and objects[201]:section_name()=="zm_home_door")
    assert(math.abs(objects[201].angle.y-math.pi/2)<0.0001)
    assert(not world.serve(2,{op="exit",id=id}))
    ui.dir.x=-1 now=now+4500 ui.tick() ui.tick()
    assert(ui.text:find("Leave home")) press() assert(peer[1].pos.x< -206)
    assert(world.serve(1,{op="enter",id=id}))
    assert(map.rule(90,31,0,0,11) and map.rule(11,31,0,0,90))
    assert(map.rule(90,31,0,0,12)==false and map.rule(12,31,0,0,90)==false)
    simobj("inv_backpack",objects[90].position,91)
    assert(map.rule(12,31,0,0,91)==nil and map.rule(91,31,0,0,12)==nil)
    map=process("map") assert(map.rule(11,31,0,0,90)==false)
    map.receive(packet) map.tick() assert(boxes==1 and panels==count)
    -- The old ID now belongs to stock scenery. Do not overwrite or delete it.
    local original=simobj("physic_door",objects[201].position,201)
    peer[2].pos=original.position
    now=now+1200 map.tick() assert(panels==count)
    peer[2].pos=point(-210,-20,-159)
    now=now+1200 map.tick() assert(panels==count+1)
    -- New peer and avatar, same RayLink identity. Reuse the old slot with a different identity.
    add(1,15,"C") add(7,17,"A")
    assert(map.rule(15,31,0,0,90)==false)
    world=process("world") world.callbacks.load_state(state)
    assert(select(2,world.serve(7,view)).state=="mine" and select(2,world.serve(1,view)).state=="occupied")
    assert(world.serve(7,buy) and money_calls==2)
    map.receive(world.get()) assert(world.serve(7,{op="enter",id=id}))
    assert(map.rule(17,31,0,0,90))
    -- An interrupted receipt resolves only against the corresponding ledger snapshot.
    receipt=state.zm_housing_v1.deeds[id]
    receipt.pending=true world.callbacks.load_state(state)
    assert(world.serve(7,buy) and money_calls==2 and balance.A==40000-price)
    receipt.pending=true balance.A=40000 world.callbacks.load_state(state)
    peer[7].pos=peer[1].pos
    assert(select(2,world.serve(7,view)).state=="available")
    world.callbacks.load_state({zm_housing_v1={version=4}})
    assert(not world.serve(7,buy))
    world.callbacks.load_state({})
    assert(select(2,world.serve(7,view)).state=="available")
    -- Migrate legacy deeds without a retroactive bill. Foreclose only after grace.
    receipt.pending=false receipt.taxPlan=nil receipt.due=nil
    world.callbacks.load_state(state)
    world.zm_estate.policy().home_tax=500
    world.tick()
    wall=wall+7*86400 now=now+1200 world.tick()
    assert(balance.A==39500)
    peer[7]=nil
    wall=wall+21*86400-1 now=now+1200 world.tick()
    assert(world.get().homes[id] and not sealed[90])
    wall=wall+1 now=now+1200 world.tick()
    assert(not world.get().homes[id] and sealed[90] and not sealed[91])
    map.receive(world.get()) map.tick()
    assert(removed==count and objects[201]==original and objects[91])
    assert(not world.serve(1,buy))
    buy.revision=select(2,world.serve(1,view)).revision
    assert(world.serve(1,buy))
    map.receive(world.get())
    peer[1].pos=objects[90].position
    assert(map.rule(15,31,0,0,90)==false,"new owner opened former owner's locker")
    world.zm_estate.policy().home_tax=0
    now=now+1200 world.tick() wall=wall+86400*1000 now=now+1200 world.tick()
    assert(balance.C==40000-price and world.get().homes[id])
    -- Exercise the actual module for every reviewed home. Each scenario gets
    -- a clean map and two separate identities, with the entry facing the door.
    for key,h in pairs(world.zm_properties.homes) do
        mapName=h.map
        objects,actors,peer,keys,balance,trips={},{},{},{},{},{}
        panels,boxes,removed=0,0,0
        add(1,11,"Owner") add(2,12,"Guest")
        balance.Owner=h.price
        peer[1].pos=point(unpack(h.outside))
        peer[2].pos=point(unpack(h.outside))
        world=process("world") map=process("map") ui=process("client")
        local function aim()
            local x,z=h.door[1]-peer[1].pos.x,h.door[3]-peer[1].pos.z
            local len=math.sqrt(x*x+z*z)
            ui.dir=point(x/len,0,z/len)
            now=now+4500 ui.tick() ui.tick()
        end
        aim() assert(ui.text and ui.text:find("View property"),key.." exterior")
        press() press()
        assert(world.get().homes[key] and balance.Owner==0,key.." purchase")
        map.receive(world.get())
        assert(not world.serve(2,{op="enter",id=key}))
        aim() press() assert(peer[1].pos.x==h.entry[1],key.." entry")
        peer[2].pos=point(unpack(h.entry))
        map.tick()
        assert(boxes==1 and peer[2].pos.x==h.outside[1] and peer[2].pos.z==h.outside[3],key.." permissions")
        assert(map.rule(90,31,0,0,11) and not map.rule(90,31,0,0,12))
        aim() assert(ui.text and ui.text:find("Leave home"),key.." interior") press()
        peer[1].pos=point(h.outside[1]+10,h.outside[2],h.outside[3]+10)
        peer[2].pos=peer[1].pos
        now=now+1500 map.tick()
        assert(panels==#h.repairs,key.." missing panel")
        map=process("map") map.receive(world.get()) map.tick()
        assert(panels==#h.repairs,key.." duplicated panel")
        map.receive({homes={},ok=true})
        now=now+1500 map.tick() assert(removed==panels,key.." panel leak")
    end
  `);
  console.log('PASS housing UI, host checks, interrupted payments, exclusive purchase, reconnect, map entry and native locker rules');
} finally { lua.global.close(); }
