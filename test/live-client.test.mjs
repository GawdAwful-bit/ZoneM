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
