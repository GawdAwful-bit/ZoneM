import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {Lua} from 'wasmoon-lua5.1';
const source=readFileSync(new URL('../client/gamedata/scripts/zonem.script',import.meta.url),'utf8');

async function check(start,end,prefix,body){
  const lua=await Lua.create();
  try {
    const begin=source.indexOf(start),stop=source.indexOf(end,begin);
    if(begin<0 || stop<=begin)throw Error('Missing client function');
    await lua.doString(prefix+'\n'+source.slice(begin,stop)+'\n'+body);
  }finally{lua.global?.close?.();lua.close?.()}
}

test('stock save/load input veto leaves launch, settings, worker and transition paths available',()=>check(
'local function restrict_saves()', 'local function travel_point(',`
local managed=false
local function replica_mode() return managed end
local handlers={}
function RegisterScriptCallback(k,f) handlers[k]=f end
function exec_console_cmd(cmd) return cmd end
ui_main_menu={main_menu={OnButton_load_clicked=function() error('dialog opened') end}}
`,`
restrict_saves()
assert(exec_console_cmd('save example')=='save example' and not next(handlers))
managed=true
restrict_saves()
for _,cmd in ipairs({'save demo',' LOAD test','load_last_save','start server(old/single/alife/load) client(localhost)'}) do assert(not exec_console_cmd(cmd)) end
for _,cmd in ipairs({'cfg_save','cfg_load file','quit','start server(all/single/alife/new) client(localhost)'}) do assert(exec_console_cmd(cmd)==cmd) end
local flags={}
handlers.on_before_save_input(flags,2)
assert(flags.ret)
flags.ret=false
handlers.on_before_load_input(nil,nil,flags)
assert(flags.ret)
ui_main_menu.main_menu:OnButton_load_clicked()
`));

test('first aid prompt follows aim and range with a rebound key, obstructions and native interactions',()=>check(
'aid=(function()', 'local strike_ack',`
local scene_key,refreshed,downed=true,0,false
local stash_view={focus=function()return nil end,use=function()return false end}
local peers={{id='closer',x=0,y=0,z=1},{id='chosen',x=0,y=0,z=2.5,label='Bravo'}}
local ally_hp={closer=0,chosen=0}
local origin={x=0,y=0,z=0}
local point={closer={x=0.3,y=0,z=1},chosen={x=0,y=0,z=2.5}}
local clear,object,kit=true,nil,true
local hint
function time_global()return 200 end
db={actor={position=function()return origin end}}
function device()return {cam_pos=origin,cam_dir={x=0,y=0,z=1}} end
function vector()return {set=function()return {} end} end
function rq_result()return {} end
rq_target={rqtStatic=1}
zonem_render={aid_point=function(id) return point[id] end}
level={ray_pick=function()return not clear end,get_target_obj=function()return object end}
actor_menu={is_hud_free=function()return true end,set_msg=function(_,msg)hint=msg end}
function GetARGB()return 0 end
key_bindings={kUSE=1}
function bind_to_dik()return 20 end
function dik_to_keyname(k)assert(k==20);return 'T' end
function read_file()return nil end
dialogs={actor_have_medkit=function()return kit end}
`,`
aid.hint(100)
assert(hint=='Give first aid to Bravo (T)')
kit=false
aid.hint(200)
assert(hint=='First aid kit required to help Bravo')
hint=nil
peers[2].z=2.501
aid.hint(300)
assert(not hint)
peers[2].z=2.5
object={}
aid.hint(400)
assert(not hint)
object=nil
clear=false
aid.hint(500)
assert(not hint)
clear=true
point.closer.x=0
aid.hint(600)
assert(not hint)
point.closer.x=0.3
ally_hp.chosen=1
aid.hint(700)
assert(not hint)
`));

test('corpse hint uses stock search text, live Use key and the same target as opening the panel',()=>check(
'aid=(function()', 'local strike_ack',`
local scene_key,refreshed,downed=true,0,false
local stash_view={focus=function()return nil end,use=function()return false end}
local peers,ally_hp={},{}
local nearest_body,object,opened,hint,free='body',nil,nil,nil,true
local loot_request,loot_queue,loot_ui
function time_global()return 200 end
db={actor={position=function()return {} end}}
function device() return {} end
level={get_target_obj=function()return object end}
actor_menu={is_hud_free=function()return free end,set_msg=function(t,msg)assert(t==1);hint=msg end}
function GetARGB()return 0 end
key_bindings={kUSE=1}
function bind_to_dik()return 20 end
function dik_to_keyname(k)assert(k==20);return 'T' end
function dik_to_bind(k)return k==20 and 1 or 0 end
game={translate_string=function(k)assert(k=='dead_character_use');return 'Search body ($$ACTION_USE$$)' end}
function read_file() return nil end
function loot_current(id) return id=='body' and not downed end
function loot_nearest()opened=nearest_body end
`,`
aid.hint(100)
assert(hint=='Search body (T)')
aid.use(20)
assert(opened=='body')
hint,opened=nil,nil
object={}
aid.hint(200)
aid.use(20)
assert(not hint and not opened)
object,downed=nil,true
aid.hint(300)
assert(not hint)
downed,free=false,false
aid.hint(400)
assert(not hint)
free,loot_request=true,{}
aid.hint(500)
assert(not hint)
loot_request,loot_ui=nil,{is_open=function()return true end}
aid.hint(600)
assert(not hint)
loot_ui,nearest_body=nil,nil
aid.hint(700)
assert(not hint)
`));

test('confirmed remote shots play verified weapon samples at each visible peer without replay',()=>check(
'local shot_sound_files =', 'local function before_death(', String.raw`
local alpha={id='alpha',x=3,y=2,z=1}
local bravo={id='bravo',x=8,y=4,z=6}
local peers={alpha,bravo}
local sound_seen={}
local played,loaded,checked={},{},{}
local missing
local function vector()return {set=function(_,x,y,z)return {x,y,z} end} end
function getFS()return {exist=function(_,root,path)
  assert(root=='$game_sounds$')
  checked[path]=(checked[path] or 0)+1
  return path~=missing
end} end
sound_object=setmetatable({s3d=0},{__call=function(_,path)
  loaded[path]=(loaded[path] or 0)+1
  return {play_no_feedback=function(_,actor,mode,delay,pos,volume,frequency)
    assert(actor==nil and mode==0 and delay==0 and volume==1 and frequency==1)
    played[#played+1]={path,pos}
  end}
end})
`,String.raw`
local pm=[[weapons\pm\pm_shoot1]]
local mp5=[[weapons\mp5\mp5_shoot]]
local p90=[[weapons\p90\p90_shoot]]
local positions=shot_sound_positions()
native_sound(positions.alpha,'wpn_pm',10)
native_sound(positions.bravo,'wpn_pb',2)
assert(#played==0 and not next(loaded))
native_sound(positions.alpha,'wpn_pm',11)
native_sound(positions.bravo,'wpn_pb',3)
native_sound(positions.alpha,'wpn_pm',11)
native_sound(positions.alpha,'wpn_pm',10)
native_sound(positions.alpha,'wpn_pm',11)
assert(#played==2 and loaded[pm]==1 and played[1][1]==pm and played[2][1]==pm)
assert(played[1][2][1]==3 and played[1][2][2]==3.4 and played[1][2][3]==1)
assert(played[2][2][1]==8 and played[2][2][2]==5.4 and played[2][2][3]==6)
native_sound(positions.alpha,'wpn_mp5',12) -- The swap and the shot are in the same snapshot.
native_sound(positions.alpha,'wpn_mp5',15) -- One pulse for a coalesced counter advance.
native_sound(positions.alpha,'wpn_mp5',15)
assert(#played==3 and played[3][1]==mp5 and loaded[mp5]==1)
native_sound(positions.alpha,'../../bad',15)
native_sound(positions.alpha,'../../bad',16)
native_sound(positions.alpha,'wpn_mp5',16)
native_sound(positions.alpha,'wpn_mp5',16.1)
assert(#played==3 and not checked['weapons\\../../bad.ogg'])

missing=p90..'.ogg'
native_sound(positions.bravo,'wpn_p90',3)
native_sound(positions.bravo,'wpn_p90',4)
native_sound(positions.bravo,'wpn_p90',5)
assert(#played==3 and not loaded[p90] and checked[missing]==1)
peers={bravo}
positions=shot_sound_positions()
assert(not sound_seen.alpha)
native_sound(positions.alpha,'wpn_mp5',17)
peers={alpha,bravo}
positions=shot_sound_positions()
native_sound(positions.alpha,'wpn_mp5',0)
native_sound(positions.alpha,'wpn_mp5',1)
assert(#played==4 and played[4][1]==mp5 and loaded[mp5]==1)
`));
