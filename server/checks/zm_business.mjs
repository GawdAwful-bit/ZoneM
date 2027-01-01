// Real module callbacks, separate simulated world/map roles. Never boot an engine.
import {readFileSync} from 'node:fs';
import {Lua} from 'wasmoon-lua5.1';
const read = path=>readFileSync(new URL(path,import.meta.url),'utf8');
const script = id => read('../../modules/packages/'+(id==='zm_estate'?id:'zm_business')+'/gamedata/scripts/'+id+'.script');
const lua=await Lua.create();
try {
 await lua.doString(`
local scripts={
${['zm_estate','zm_sites','zm_market','zm_catalog','zm_workers','zm_business','modxml_zm_business'].map(id=>id+'=[==['+script(id)+']==]').join(',\n')}
}
local cfg=[==[${read('../zonem_properties.cfg')}]==]
local tick,wall,join=1000,10000000,false
local site="rostok_bar"
local mapName,expectedWorker,sx="l05_bar","zm_east_yard_clerk",168.7
local function vector() return {set=function(_,x,y,z) return {x=x,y=y,z=z,
    distance_to_sqr=function(self,p) return (x-p.x)^2+(y-p.y)^2+(z-p.z)^2 end} end} end
local function point(c) return vector():set(unpack(c)) end
local roster,ids,body,wallet,stock,delivered,session={},{},{},{},{},{},{}
local function connect(peer,key)
  ids[peer]=key
  local id=peer+100
  wallet[key]=wallet[key] or 150000
  roster[peer]={id=peer,avatar_id=id,level=5}
  body[id]={pos=vector():set(132.55,-4.824,23.35),position=function(self) return self.pos end,id=function() return id end,
            game_vertex_id=function() return 500 end}
end
connect(1,"owner") connect(2,"buyer") connect(3,"second")
local function drop(peer) roster[peer],ids[peer],body[peer+100]=nil,nil,nil end
local fail,trade,recall=false,true,false
local busy,teleports,leaving=false,0,{}
local function add(n,who,section,condition)
    stock[n]={parent_id=who+100,id=n,condition=condition or 1,section=section or "beer",
        section_name=function(self) return self.section end}
end
local workers,spawned,released,writes={},0,0,true
local function process(map)
    local cb,env={},setmetatable({},{__index=_G})
    env._G=env
    env.vector=vector
    env.time_global=function() return tick end
    env.os={time=function() return wall end}
    env.getFS=function() return {update_path=function(_,root,name)
        assert(root=="$app_data_root$" and name=="zonem_properties.cfg") return "config" end} end
    env.io={open=function(path)
        assert(path=="config") return {read=function() return cfg end, close=function() end}
    end}
    env.RegisterScriptCallback=function(k,f) cb[k]=f end
    env.alife=function() return {
        level_name=function(_,i) return i==5 and mapName or "l01_escape" end,
        object=function(_,n) return stock[n] or workers[n] end,
        iterate_objects=function(_,f) for _,se in pairs(workers) do f(se) end end,
        set_switch_online=function(_,id,on)
            assert(map and writes)
            if on then leaving[id],body[id]=nil,workers[id].npc
            elseif body[id] then leaving[id]=2 end
        end,
        set_switch_offline=function(_,id,v) assert(map and v and workers[id]) end
    } end
    env.coop_mode={when_srv=function(f) f() end,decides_world=function() return not map end,
        follows_world=function() return map end,leads_here=function() return map end,actor_is_player=function() return false end}
    env.coop_mode.share_down=function(k,g,s) env.get,env.receive=g,s end
    env.coop_mode.share_up=function(k,g,s)
        if k=="zm_business_entry" then env.entry_report,env.entry_hear=g,s
        else assert(k=="zm_worker_shift") env.report,env.hear=g,s end
    end
    env.coop_mode.writes=function(id) return map and writes end
    env.coop_util={level_of_gvid=function() return mapName end,players=function()
        local list={} for _,p in pairs(roster) do table.insert(list,p) end return list end}
    env.coop_npc_players={standing=function() return true end}
    env.coop_bounty={position_of=function(id) return body[id] and body[id].pos,1,1,5 end}
    env.get_story_se_object=function(s)
        assert(s=="bar_visitors_barman_stalker_trader")
        return {id=800,alive=function() return true end}
    end
    local barkeep={alive=function() return true end,is_trade_enabled=function() return trade end,enable_trade=function() trade=true end,
        disable_trade=function() trade=false end,id=function() return 800 end,
        position=function() return vector():set(132.30,-4.745,21.0) end}
    if map and mapName=="l05_bar" then body[800]=barkeep end
    env.IsStalker=function(o) return o.id~=nil end
    env.IsMonster=function() return false end
    env.level={name=function() return mapName end,object_by_id=function(n) return body[n] end,
        iterate_nearest=function(pos,r,fn)
            for _,obj in pairs(body) do
                if obj:position():distance_to_sqr(pos)<r*r and fn(obj) then return end
            end
        end,
        vertex_id=function(pos) assert(pos.x==sx) return 77 end}
    env.alife_create=function(section,pos,vertex,gv)
        assert(map and section==expectedWorker and vertex==77 and gv==500)
        assert(not workers[900],"duplicate hire")
        spawned=spawned+1
        local npc={trade=true,talk=true,section=function() return section end,
            disable_talk=function(self) self.talk=false end,disable_trade=function(self) self.trade=false end,
            is_trade_enabled=function(self) return self.trade end,alive=function(self) return not self.dead end,
            position=function() return pos end,set_npc_position=function(_,p) pos=p end,id=function() return 900 end}
        workers[900]={id=900,section_name=npc.section,m_game_vertex_id=gv,npc=npc}
        cb.npc_on_net_spawn(npc)
        return workers[900]
    end
    env.coop_trade_window={host_price=function() return 1,2 end}
    env.zm_clerk={update=function(_,t)
        recall=t.rostok_bar==true
        if mapName~="l05_bar" then return end
        if recall then
            if not busy and body[800] then leaving[800]=leaving[800] or 2 end
        else leaving[800],body[800]=nil,barkeep end
    end}
    env.coop_mods_core={give=function(p,s)
        if fail then return false end
        delivered[p]=(delivered[p] or 0)+1 return true end,
        teleport=function(p,pos)
            if not map then
                for id,obj in pairs(body) do
                    assert(id==p+100 or obj:position():distance_to_sqr(pos)>=0.9^2,"teleport into occupied entry")
                end
                teleports=teleports+1
            end
            body[p+100].pos=pos
            return true
        end}
    env.alife_release=function(se)
        if map then
            assert(writes and se==workers[900] and se:section_name()==expectedWorker)
            workers[900],body[900],leaving[900],released=nil,nil,nil,released+1
        elseif se.id==135185 then return true
        elseif not fail then stock[se.id]=nil end
    end
    env.ini_sys={r_float_ex=function() return 1 end}
    env.coop={sync={
        player_digest=function(peer) assert(not map) return ids[peer] end,
        owns=function(peer,n) return stock[n] and stock[n].parent_id==peer+100 end,
        handler=function(name,f) assert(name=="zm.business") if not map then env.serve=f end return not map end,
        limit=function() end,get=function(_,k) return session[k] end,set=function(_,k,v) session[k]=v end
    },levels={carried=function(n) local t={} for _,it in pairs(stock) do if it.parent_id==n then t[#t+1]=it end end return t end},
    saving_for_join=function() return join end,
    money_of=function(p) return wallet[ids[p]] end,
    money_grant=function(p,n) assert(not map) local k=ids[p] wallet[k]=wallet[k]+n return true end}
    for name,src in pairs(scripts) do
        env[name]=setmetatable({},{__index=env})
        setfenv(assert(loadstring(src,name)),env[name])()
    end
    env.zm_business.on_game_start()
    env.modxml_zm_business.on_xml_read()
    env.cb=cb
    env.tick=function(elapsed)
        tick=tick+(elapsed or 1200)
        if map then
            for id,n in pairs(leaving) do
                leaving[id]=n-1
                if n==1 then leaving[id],body[id]=nil,nil end
            end
        end
        cb.actor_on_update()
    end
    return env
end
local w,m=process(false),process(true)
local opts=w.zm_estate.policy()
assert(opts.home_tax==0 and opts.business_tax==0 and opts.npc_commission_percent==0)
local template=cfg
cfg=template:gsub("npc_commission_percent = 0","npc_commission_percent = 17")
assert(w.zm_estate.policy().npc_commission_percent==0)
local configured=process(false)
assert(configured.zm_estate.policy().npc_commission_percent==17)
cfg=template
for _,line in ipairs({"npc_commission_percent=101","business_tax=-2","period_days=0","a=2","home_tax=2.5","home_tax=1\\nhome_tax=2"}) do
    assert(not w.zm_estate.parse(line))
end
for _,rate in ipairs({0,1,17,50,99,100}) do
    opts.npc_commission_percent=rate
    local net,c=w.zm_estate.split(101,true)
    assert(c==math.floor(101*rate/100) and net+c==101)
    assert(w.zm_estate.split(101,false)==101)
end
local xml={}
w.cb.on_xml_read([[gameplay\\dialogs.xml]],{query=function() return {} end,insertFromXMLString=function(_,s) xml[1]=s end})
assert(xml[1]:find("zm_bar_offer"))
local asked=false
w.cb.on_specific_character_dialog_list("bar_visitors_barman_stalker_trader",{has=function() return false end,
    add_first=function(_,id) asked=id=="zm_bar_offer" end})
assert(asked)
local function view(p)
    local ok,r=w.serve(p,{id=site,op="view",index=1})
    assert(ok,r) return r
end
local seq=0
local function cmd(p,op,extra)
    seq=seq+1
    local v=view(p)
    local t={id=site,op=op,revision=v.revision,index=1,unit=v.unit,version=v.version,token="1-"..seq}
    for k,x in pairs(extra or {}) do t[k]=x end
    return t
end
local function act(p,op,extra) return w.serve(p,cmd(p,op,extra)) end
local function shift()
    m.receive(w.get()) m.tick() w.hear(m.report(),5) w.entry_hear(m.entry_report(),5)
end
local function finish_entry(peer)
    local before=teleports
    shift()
    assert(teleports==before,"entry must wait for clearance")
    for _=1,3 do
        shift()
        if teleports==before+1 then break end
    end
    assert(teleports==before+1 and view(peer).staffed,"owner did not reach staffed position")
    w.entry_hear(m.entry_report(),5)
    assert(teleports==before+1,"replayed clearance sent a second teleport")
end
local request=cmd(1,"buy")
roster[1].level=1 assert(not w.serve(1,request)) roster[1].level=5
body[101].pos.x=160 assert(not w.serve(1,request)) body[101].pos.x=132.55
assert(w.serve(1,request) and not w.serve(1,request) and wallet.owner==100000)
assert(not act(2,"buy") and not act(2,"enter"))
assert(not act(2,"purchase") and not act(2,"withdraw"))
assert(view(1).count==0)
m.receive(w.get()) m.tick()
assert(not trade and not m.coop_trade_window.host_price(101,800) and m.coop_trade_window.host_price(101,801)==1)
add(20,1) add(21,2) add(22,1,"beer",0.5) add(23,1,"other")
for _,i in ipairs({21,22,23}) do assert(not act(1,"stock",{item=i})) end
fail=true assert(not act(1,"stock",{item=20}) and stock[20]) fail=false
assert(act(1,"stock",{item=20,unit=1001}) and not stock[20])
assert(not act(1,"stock",{item=20}))
assert(act(1,"price",{unit=1003}))
assert(not act(2,"purchase",{unit=1}))
busy=true
local before=teleports
local requested_at=tick
assert(act(1,"enter"))
shift()
assert(body[800] and recall and not view(1).staffed and not view(2).open and teleports==before)
assert(not act(2,"purchase"))
tick=requested_at+5999
assert(not view(2).open,"busy-clerk handoff expired early")
tick=tick+1
assert(not view(2).open,"waiting on the resident map after a timeout")
shift()
assert(body[800] and not recall and view(2).open and teleports==before)
busy=false
assert(act(1,"enter"))
finish_entry(1)
assert(not body[800] and recall)
assert(act(2,"purchase") and view(1).till==1003 and view(1).fees==0)
assert(delivered[2]==1 and wallet.buyer==148997)
add(24,1) assert(act(1,"stock",{item=24,unit=1001}))
local saved={}
w.cb.save_state(saved)
w=configured
w.cb.load_state(saved)
assert(view(1).commission==17 and view(1).till==1003)
drop(1) assert(not view(2).open and not act(2,"purchase"),"saved story record cannot serve")
shift() assert(not recall and not trade and view(2).open)
local one,last=cmd(2,"purchase",{commission=0,staffed=true}),cmd(3,"purchase")
fail=true assert(not w.serve(2,one) and wallet.buyer==148997 and view(2).count==1) fail=false
assert(w.serve(2,one) and not w.serve(3,last) and not w.serve(2,one))
assert(view(2).till==0 and view(2).fees==0 and wallet.buyer==147996 and delivered[2]==2)
local state={}
w.cb.save_state(state)
join=true w.cb.save_state(state) assert(not state.zm_business_v1) join=false
w.cb.save_state(state)
w=process(false) w.cb.load_state(state)
connect(4,"owner")
assert(not view(2).open) shift() assert(view(2).open)
assert(view(4).commission==0 and view(4).till==1834 and view(4).fees==170 and view(4).count==0)
local withdraw=cmd(4,"withdraw")
assert(w.serve(4,withdraw) and not w.serve(4,withdraw) and wallet.owner==101834 and view(4).till==0)
add(25,4) assert(act(4,"stock",{item=25}) and act(4,"reclaim") and delivered[4]==1)
wall=wall+86400*100 w.tick() assert(view(4).state=="mine")
local policy=w.zm_estate.policy()
policy.business_tax=1000 w.tick()
wall=wall+7*86400 w.tick() w.tick()
assert(wallet.owner==100834)
add(26,4) assert(act(4,"stock",{item=26,unit=200}))
assert(act(2,"purchase"))
add(27,4) assert(act(4,"stock",{item=27}))
for n=40,44 do add(n,4) assert(act(4,"stock",{item=n})) end
drop(4) wall=wall+21*86400-1 w.tick() assert(view(2).state=="occupied")
wall=wall+1 w.tick() assert(view(2).state=="available")
m.receive(w.get()) m.tick() assert(trade and not recall)
assert(act(2,"buy") and view(2).till==0 and view(2).count==0)
assert(not view(2).hireable and not act(2,"hire") and not act(2,"dismiss"))
connect(5,"owner")
fail=true w.tick()
assert(not delivered[5] and wallet.owner==101034,"returns credit the old till once when item delivery fails")
fail=false w.tick()
assert(delivered[5]==4 and wallet.owner==101034,"retry returns only one batch")
drop(5) connect(5,"different owner") w.tick()
assert(delivered[5]==4 and wallet["different owner"]==150000,"returns follow the old identity, not the recycled peer")
drop(5) connect(5,"owner") w.tick() w.tick()
assert(delivered[5]==6 and wallet.owner==101034,"old owner receives remaining stock once after reconnect")
site="rostok_east_yard"
body[105].pos=point(w.zm_sites.sites[site].outside)
assert(not act(5,"buy",{name="%%c[red]"}))
assert(act(5,"buy",{name="Scout's Market"}) and view(5).name=="Scout's Market")
assert(view(5).state=="mine" and wallet.owner==76034 and not view(5).open)
add(28,5) assert(act(5,"stock",{item=28,unit=330}))
body[102].pos=point(w.zm_sites.sites[site].outside)
assert(not act(2,"purchase") and view(2).count==1)
assert(act(5,"enter"))
finish_entry(5)
assert(view(2).open and act(2,"purchase"))
assert(view(5).fees==0 and view(5).till==330)
local yard=w.zm_sites.sites[site]
assert(view(5).hireable and not view(5).hired and not act(2,"hire"))
local hire=cmd(5,"hire")
assert(act(5,"price",{unit=1001}) and not w.serve(5,hire))
hire=cmd(5,"hire")
assert(w.serve(5,hire) and not w.serve(5,hire) and not act(5,"hire"))
assert(view(5).hired and not act(2,"dismiss") and wallet.owner==76034)
policy.npc_commission_percent=17
shift() assert(spawned==0 and view(5).staffed)
for n=29,31 do add(n,5) assert(act(5,"stock",{item=n})) end
assert(act(2,"purchase") and view(5).fees==0 and view(5).till==1331)
drop(5)
assert(not view(2).open and not act(2,"purchase"))
body[102].pos=point({20,0,20})
shift() assert(spawned==0)
body[102].pos=point(yard.outside)
body[403]={id=function() return 403 end,position=function() return point(yard.entry) end}
m.tick() assert(spawned==0,"spawned a worker inside a downed actor")
body[403]=nil
m.tick() m.tick()
local report=m.report()
assert(spawned==1 and not body[900].trade and not body[900].talk)
assert(not m.coop_trade_window.host_price(102,900))
w.hear(report,1) assert(not view(2).open)
w.hear(report,5) assert(view(2).open)
body[900].dead=true shift() assert(not view(2).open)
body[900].dead=false shift() assert(view(2).open)
body[900]:set_npc_position(point(yard.outside))
shift() assert(not view(2).open)
body[403]={id=function() return 403 end,position=function() return point(yard.entry) end}
shift() assert(body[900]:position().x==yard.outside[1],"moved worker onto a bystander")
body[403]=nil
shift() shift()
assert(view(2).open and body[900]:position().x==yard.entry[1],"displaced clerk did not return")
local initial_shift=m.report()
tick=tick+4000
assert(view(2).open)
m.tick(0)
local renewed_shift=m.report()
assert(renewed_shift.duty[site]==initial_shift.duty[site] and renewed_shift.tick>initial_shift.tick,
    "a stable shift still needs a changed heartbeat")
w.hear(renewed_shift,5)
tick=tick+4999
assert(view(2).open,"refreshed worker lease expired early")
tick=tick+1
assert(not view(2).open,"unrefreshed worker lease stayed open at its deadline")
shift()
assert(act(2,"purchase",{staffed=true,commission=0}) and view(2).count==1)
local resume={}
w.cb.save_state(resume)
w=process(false) m=process(true)
w.cb.load_state(resume)
assert(view(2).hired and not view(2).open)
m.tick() assert(released==0)
shift() assert(view(2).open and spawned==1)
connect(6,"owner") body[106].pos=point(yard.outside)
assert(view(6).till==2162 and view(6).fees==170 and act(6,"withdraw") and wallet.owner==78196)
local before=teleports
assert(act(6,"enter"))
shift()
assert(body[900] and not view(6).staffed and not view(2).open and teleports==before)
m.receive(w.get()) m.tick()
assert(not next(m.entry_report()),"reported clear while worker was leaving")
m.receive(w.get()) m.tick()
assert(not body[900] and not next(m.entry_report()),"reported clear without a quiet interval")
m.receive(w.get()) m.tick()
local ready=m.entry_report()
assert(ready[site] and teleports==before)
w.entry_hear(ready,1) assert(teleports==before,"wrong map accepted")
roster[6].level=1 w.entry_hear(ready,5) assert(teleports==before,"map transfer accepted")
roster[6].level=5
assert(act(6,"enter"))
w.entry_hear(ready,5) assert(teleports==before,"old clearance accepted for new entry")
finish_entry(6)
body[106].pos=point(yard.outside) shift() assert(body[900] and spawned==1)
local before_disconnect=teleports
assert(act(6,"enter"))
for _=1,4 do m.receive(w.get()) m.tick() end
local disconnect_ready=m.entry_report()
assert(disconnect_ready[site] and not body[900] and teleports==before_disconnect)
drop(6)
w.entry_hear(disconnect_ready,5)
assert(teleports==before_disconnect,"disconnected owner was admitted")
shift()
assert(body[900] and spawned==1 and view(2).open,"disconnect during handoff failed to resume the original worker")
connect(6,"owner") body[106].pos=point(yard.outside)
local stale=m.report()
assert(act(6,"dismiss") and not act(6,"dismiss") and not act(2,"purchase"))
local late=workers[900]
writes=false shift() assert(released==0 and not view(2).open)
writes=true shift() assert(released==1 and not workers[900])
assert(act(6,"hire"))
w.hear(stale,5) assert(not view(2).open)
shift() assert(view(2).open and spawned==2)
assert(act(2,"purchase") and view(6).till==1001 and view(6).fees==170)
w.zm_estate.policy().business_tax=1 w.tick()
drop(6) wall=wall+21*86400 w.tick() shift()
assert(released==2 and not workers[900] and view(2).state=="available")
shift()
workers[900]=late
tick=tick+11000 shift()
assert(not workers[900] and released==3,"dismissed clerk leaked into a later map transfer")
assert(act(2,"buy",{name="New shop"}) and not view(2).hired and not view(2).open)
shift() assert(spawned==2)
w.cb.load_state({zm_business_v1={v=8}}) assert(not w.serve(5,request))
for id,h in pairs(w.zm_sites.sites) do
    if h.worker then
        site,mapName,expectedWorker,sx=id,h.map,h.worker,h.entry[1]
        roster,ids,wallet,body,workers,session,leaving={},{},{},{},{},{},{}
        connect(1,"founder") connect(2,"customer")
        body[101].pos=point(h.outside) body[102].pos=point(h.outside)
        w=process(false) m=process(true)
        w.zm_estate.policy().npc_commission_percent=15
        assert(act(1,"buy",{name="Field Store"}),id)
        for _,n in ipairs({65535,4294967295}) do
            add(n,1)
            assert(not act(1,"stock",{item=n,unit=1000}) and stock[n])
            stock[n]=nil
        end
        add(135185,1)
        assert(act(1,"stock",{item=135185,unit=1000}) and view(1).count==0,id)
        assert(not act(1,"stock",{item=135185,unit=1000}) and not act(2,"purchase"),id)
        local pending={}
        w.cb.save_state(pending)
        w.cb.load_state(pending)
        assert(view(1).count==0,id)
        stock[135185]=nil
        assert(view(1).count==1 and view(1).count==1 and act(1,"hire"),id)
        drop(1) shift()
        assert(view(2).open and act(2,"purchase"),id.." coverage")
        connect(7,"founder") body[107].pos=point(h.outside)
        assert(view(7).till==850 and view(7).fees==150 and act(7,"withdraw"),id.." commission")
        assert(act(7,"enter")) finish_entry(7)
        assert(not body[900] and view(7).staffed,id.." handoff")
        assert(act(7,"dismiss")) shift()
        assert(not workers[900],id.." dismissal")
    end
end
`);
 console.log("PASS business transactions, safe clerk handoffs, map reports, commissions, dismissal, restart and tax expiry");
} finally { lua.global.close(); }
