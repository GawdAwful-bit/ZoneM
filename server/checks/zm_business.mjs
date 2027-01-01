// Real module callbacks, separate simulated world/map roles. Never boot an engine.
import {readFileSync} from 'node:fs';
import {Lua} from 'wasmoon-lua5.1';
const read = path=>readFileSync(new URL(path,import.meta.url),'utf8');
const script = id => read('../../modules/packages/'+(id==='zm_estate'?id:'zm_business')+'/gamedata/scripts/'+id+'.script');
const lua=await Lua.create();
try {
 await lua.doString(`
local scripts={
${['zm_estate','zm_sites','zm_market','zm_catalog','zm_business','modxml_zm_business'].map(id=>id+'=[==['+script(id)+']==]').join(',\n')}
}
local cfg=[==[${read('../zonem_properties.cfg')}]==]
local tick,wall,join=1000,10000000,false
local site="rostok_bar"
local function vector() return {set=function(_,x,y,z) return {x=x,y=y,z=z} end} end
local function point(c) return vector():set(unpack(c)) end
local roster,ids,body,wallet,stock,delivered,session={},{},{},{},{},{},{}
local function connect(peer,key)
  ids[peer]=key
  local id=peer+100
  wallet[key]=wallet[key] or 150000
  roster[peer]={id=peer,avatar_id=id,level=5}
  body[id]={pos=vector():set(132.55,-4.824,23.35),position=function(self) return self.pos end}
end
connect(1,"owner") connect(2,"buyer") connect(3,"second")
local function drop(peer) roster[peer],ids[peer]=nil,nil end
local fail,trade,recall=false,true,false
local function add(n,who,section,condition)
    stock[n]={parent_id=who+100,id=n,condition=condition or 1,section=section or "beer",
        section_name=function(self) return self.section end}
end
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
        level_name=function(_,i) return i==5 and "l05_bar" or "l01_escape" end,
        object=function(_,n) return stock[n] end
    } end
    env.coop_mode={when_srv=function(f) f() end,decides_world=function() return not map end,
        follows_world=function() return map end,leads_here=function() return map end,actor_is_player=function() return false end}
    env.coop_mode.share_down=function(k,g,s) env.get,env.receive=g,s end
    env.coop_util={level_of_gvid=function() return "l05_bar" end,players=function()
        local list={} for _,p in pairs(roster) do table.insert(list,p) end return list end}
    env.coop_npc_players={standing=function() return true end}
    env.coop_bounty={position_of=function(id) return body[id].pos,1,1,5 end}
    env.get_story_se_object=function(s)
        assert(s=="bar_visitors_barman_stalker_trader")
        return {id=800,alive=function() return true end}
    end
    body[800]={is_trade_enabled=function() return trade end,enable_trade=function() trade=true end,disable_trade=function() trade=false end}
    env.level={name=function() return "l05_bar" end,object_by_id=function(n) return body[n] end}
    env.coop_trade_window={host_price=function() return 1,2 end}
    env.zm_clerk={update=function(_,t) recall=t[site]==true end}
    env.coop_mods_core={give=function(p,s)
        if fail then return false end
        delivered[p]=(delivered[p] or 0)+1 return true end,
        teleport=function(p,pos) body[p+100].pos=pos return true end}
    env.alife_release=function(se) if not fail then stock[se.id]=nil end end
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
    env.tick=function() tick=tick+1200 cb.actor_on_update() end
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
assert(act(1,"enter"))
m.receive(w.get()) m.tick() assert(recall and view(1).staffed)
assert(act(2,"purchase") and view(1).till==1003 and view(1).fees==0)
assert(delivered[2]==1 and wallet.buyer==148997)
add(24,1) assert(act(1,"stock",{item=24,unit=1001}))
local saved={}
w.cb.save_state(saved)
w=configured
w.cb.load_state(saved)
assert(view(1).commission==17 and view(1).till==1003)
drop(1) m.receive(w.get()) m.tick() assert(not recall and not trade)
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
drop(4) wall=wall+21*86400-1 w.tick() assert(view(2).state=="occupied")
wall=wall+1 w.tick() assert(view(2).state=="available")
m.receive(w.get()) m.tick() assert(trade and not recall)
assert(act(2,"buy") and view(2).till==0 and view(2).count==0)
connect(5,"owner") w.tick() w.tick()
assert(delivered[5]==1 and wallet.owner==101034)
site="rostok_east_yard"
body[105].pos=point(w.zm_sites.sites[site].outside)
assert(not act(5,"buy",{name="%%c[red]"}))
assert(act(5,"buy",{name="Scout's Market"}) and view(5).name=="Scout's Market")
assert(view(5).state=="mine" and wallet.owner==76034 and not view(5).open)
add(28,5) assert(act(5,"stock",{item=28,unit=330}))
body[102].pos=point(w.zm_sites.sites[site].outside)
assert(not act(2,"purchase") and view(2).count==1)
assert(act(5,"enter") and view(2).open and act(2,"purchase"))
assert(view(5).fees==0 and view(5).till==330)
w.cb.load_state({zm_business_v1={v=8}}) assert(not w.serve(5,request))
`);
 console.log("PASS business founding, purchase, occupancy, native trade guard, stock, sale races, refunds, clerk split, withdrawal, restart and taxes");
} finally { lua.global.close(); }
