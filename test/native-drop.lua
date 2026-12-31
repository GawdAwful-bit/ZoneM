-- Run in the same Lua chunk as the addon to exercise its local drop callbacks.
local function position() return {x=0,y=0,z=0} end
local function section() return 'ammo_9x18_fmj' end
local function yes() return true end
local calls, releases = 0, 0
local server = {id=3, parent_id=12, section_name=section, name=function() return 'ammo_3' end}
local item = {id=function() return 3 end, position=position, section=section,
    parent=function() return nil end, ammo_get_count=function() return 16 end}
db={actor={alive=yes,position=position}}
function time_global() return 0 end
function alife_object() return server end
function alife_release() releases=releases+1; return true end
function vector() return {set=position} end
function RegisterScriptCallback() end
function UnregisterScriptCallback() end
level={ray_pick=yes,object_by_id=function() return item end}
rq_target={rqtStatic=1}
rq_result=yes
bind_stalker_ext={actor_on_item_before_pickup=yes}
assert(drops_start(function(action, source, count, pos)
    assert(action=='drop' and count==16 and pos.x==0)
    calls=calls+1
    return calls
end))

-- The item was moved into a container before the callback settled.
drop_on_native_drop(item)
drops_update({},400,0)
drops_update({},700,0)
drops_update({},4100,0)
assert(calls==0 and releases==0)
assert(bind_stalker_ext.actor_on_item_before_pickup(item))

server.parent_id=65535
drop_on_native_drop(item)
drops_update({},400,0)
drops_update({},700,0)
assert(calls==1 and releases==0)
assert(not bind_stalker_ext.actor_on_item_before_pickup(item))
drops_update({},900,1)
assert(bind_stalker_ext.actor_on_item_before_pickup(item))
assert(releases==0)

drop_on_native_drop(item)
drops_update({},400,1)
drops_update({},700,1)
assert(calls==2)
drops_clear()
assert(releases==0 and bind_stalker_ext.actor_on_item_before_pickup(item))
