-- Fresh Lua VM, and in-memory files and engine bindings only.
local files = {['replica.txt']='client', ['link.txt']='online'}
local writable = {['actor.txt']=true, ['native.txt']=true, ['sync-error.txt']=true, ['sync-status.txt']=true}
local callbacks, roots, forbidden = {}, {}, {}
local now, legacy, visual, checks, shots, sounds, aidQueries = 0, 0, 0, 0, 0, 0, 0
local actor_id, current_target = 65534, nil
local body_failure = mode
local carrier = [[dynamics\devices\dev_bolt\dev_bolt]]
local gun_name = 'zonem_held_gun'
local pm_mesh = [[dynamics\weapons\wpn_pm\wpn_pm]]
local pm_sound = [[weapons\pm\pm_shoot1]]

local function deny(name)
    return function()
        forbidden[#forbidden+1] = name
        error('forbidden engine call: '..name)
    end
end

local function strict(object, category)
    return setmetatable(object, {__index=function(_, method)
        return deny(category..'.'..method)
    end})
end

function time_global() return now end
function RegisterScriptCallback(event, handler)
    callbacks[event] = callbacks[event] or {}
    table.insert(callbacks[event], handler)
end
local function emit(event, ...)
    assert(callbacks[event], 'missing callback '..event)
    for _, handler in ipairs(callbacks[event]) do handler(...) end
end

function getFS()
    return {update_path=function(_, root, path)
        assert(root == '$app_data_root$' and path:match('^zonem/[%w_.%-]+$'))
        return path:sub(7)
    end, exist=function(_, root, path)
        if (root~='$game_meshes$' or path~=pm_mesh..'.ogf')
            and (root~='$game_sounds$' or path~=pm_sound..'.ogg') then
            deny('asset lookup outside fixture')()
        end
        return true
    end}
end
function io.open(name, flags)
    if flags == 'rb' then
        local data = files[name]
        if not data then return end
        return {read=function(_, count) return data:sub(1, count) end, close=function() return true end}
    end
    if flags~='wb' or not writable[name] then deny('unexpected mailbox write '..name)() end
    files[name] = ''
    return {write=function(_, ...)
        files[name] = files[name]..table.concat({...})
        return true
    end, close=function() return true end}
end

local function noop() end
function vector()
    return {set=function(self,x,y,z) self.x,self.y,self.z=x,y,z;return self end}
end
local point = {x=0,y=0,z=0}
local basis = {c=point,i={x=1,y=0,z=0},j={x=0,y=1,z=0},k={x=0,y=0,z=1}}
function matrix() return {setHPB=noop, translate_over=noop, set=noop, mul_43=noop,
    getHPB=function() return point end, c=point} end
function device() return {cam_dir={x=0,y=0,z=1,getH=function() return 0 end}, cam_pos=point} end
function IsMoveState() return false end
db = {actor=strict({id=function() return actor_id end, position=function() return point end,
    alive=function() return true end, health=1, active_item=noop, item_in_slot=noop,
    iterate_inventory=noop}, 'actor')}
local registry = strict({}, 'ALife registry')
function alife() return registry end
alife_create, alife_create_item, alife_release = deny('alife_create'), deny('alife_create_item'), deny('alife_release')
get_console, ChangeLevel = deny('get_console'), deny('ChangeLevel')
sim_board = {simulation_board={}}
key_bindings = {kUSE=18}
function dik_to_bind(key) return key end
callback = {weapon_fired=1}
zonem_loot = {start=deny('zonem_loot.start')}
dialogs = {actor_have_medkit=function() aidQueries=aidQueries+1;return false end,
    relocate_item_section=deny('dialogs.relocate_item_section')}
ui_dyn_msg_box = {msg_box_ui=deny('ui_dyn_msg_box.msg_box_ui')}
rq_target = {rqtStatic=1}
function rq_result() return {} end

local console = {}
function exec_console_cmd(command) console[#console+1] = command end
ui_save_dialog = {UISaveDialog={SaveFile=deny('SaveFile')}}
ui_load_dialog = {UILoadDialog={load_game_internal=deny('load_game_internal')}}
ui_main_menu = {main_menu={OnButton_load_clicked=deny('menu load'), OnButton_save_clicked=deny('menu save'),
    OnButton_last_save=deny('menu last save'), LoadLastSave=deny('LoadLastSave')}}

sound_object = setmetatable({s3d=1},{__call=function(_,path)
    if path~=pm_sound then deny('unexpected sound')() end
    return {play_no_feedback=function() sounds=sounds+1 end}
end})

local function make_attachment(name, model, kind)
    local object = {name=name, model=model, kind=kind, children={}, visible=true,
        collidable=kind=='stock', obstacle=kind=='stock', camera=kind=='stock'}
    object.set_position = function(self,x,y,z) self.pos={x=x,y=y,z=z} end
    object.set_rotation = noop
    object.ph_freeze = function(self,value) assert(value);self.frozen=true end
    object.set_collidable = function(self,value) assert(not value);self.collidable=false end
    object.set_obstacle = function(self,value) assert(not value);self.obstacle=false end
    object.set_cam_collide = function(self,value) assert(not value);self.camera=false end
    object.set_ph_contact_callback = function(self,handler)
        assert(handler({}) == false); self.contact=handler
    end
    object.get_visible = function(self) return self.visible end
    object.set_visible = function(self,value) self.visible=value end
    object.get_attachment = function(self,child) return self.children[child] end
    object.remove_attachment = function(self,child) self.children[child]=nil end
    object.add_attachment = function(self,child,asset)
        local body_asset=asset==[[actors\stalker_neutral\stalker_neutral_1]]
            or asset==[[actors\stalker_neutral\stalker_neutral_1_mask]]
        if not ((child=='body' and body_asset) or (child==gun_name and asset==pm_mesh)) then
            deny('unexpected attachment child or model')()
        end
        if child=='body' and body_failure=='throwing-body' then error('body constructor threw') end
        if child=='body' and body_failure=='missing-body' then return end
        local created=make_attachment(child,asset,self.kind)
        self.children[child]=created
        return created
    end
    object.play_motion = function(_,clip)
        if clip:find('_attack_',1,true) then shots=shots+1 end
        return 100
    end
    object.bone_id = function(_,bone)
        if bone:match('^wpn_') then return 65535 end
        return bone=='bip01_r_finger11' and 2 or 1
    end
    object.bone_visible = function() return true end
    object.bone_position = function() return {x=0,y=0,z=1.5} end
    object.bone_transform = function() return basis end
    object.set_parent_bone = noop
    object.force_update_xform = noop
    object.get_transform = function() return basis end
    return strict(object, 'attachment')
end

level = {name=function() return 'l01_escape' end,
    ray_pick=function(_,_,_,kind) assert(kind==rq_target.rqtStatic);return false end,
    get_target_obj=function() checks=checks+1;return current_target end,
    get_attachment=function(name) return roots[name] end,
    remove_attachment=function(name) assert(roots[name]);roots[name]=nil end,
    add_attachment=function(name,model)
        legacy=legacy+1;assert(model==carrier and not roots[name]);roots[name]=make_attachment(name,model,'stock')
        return roots[name]
    end}
if mode ~= 'stock' then
    level.add_visual_attachment=function(name,model)
        visual=visual+1;assert(model==carrier and not roots[name])
        if mode=='unavailable' then return end
        roots[name]=make_attachment(name,model,'visual')
        return roots[name]
    end
    game={model_prefetched=function() return true end, prefetch_model=deny('game.prefetch_model')}
end

zonem_render = setmetatable({}, {__index=_G})
local client = setmetatable({}, {__index=_G})
setfenv(assert(loadstring(rendererSource)),zonem_render)()
setfenv(assert(loadstring(clientSource)),client)()
client.on_game_start()

local function count()
    local n=0
    for _ in pairs(roots) do n=n+1 end
    return n
end
local function render_error()
    local update=callbacks.actor_on_update[#callbacks.actor_on_update]
    for i=1,100 do
        local key,value=debug.getupvalue(update,i)
        if key=='render_error' then return value end
        if not key then break end
    end
end
local function tick(ms)
    now=now+ms
    emit('actor_on_update')
end
local function frame(serial,first,last)
    local rows={'ZM2 0 idle '..serial}
    for id=first,last do
        rows[#rows+1]=string.format('p%03d 0 0 %.1f 0 Peer_%03d @4',id,id==10 and 1.5 or id,id)
    end
    rows[#rows+1]='END\n'
    files['world.txt']=table.concat(rows,'\n')
end

local save,load={},{}
emit('on_before_save_input',save)
emit('on_before_load_input','slot',true,load)
assert(save.ret and load.ret)
for _, command in ipairs({'SaVe sample',' Load sample','load_last_save','START server(slot/single/load)'}) do
    exec_console_cmd(command)
end
exec_console_cmd('start server(new/single/alife)')
assert(#console==1 and console[1]=='start server(new/single/alife)')
ui_save_dialog.UISaveDialog:SaveFile()
ui_load_dialog.UILoadDialog:load_game_internal()
ui_main_menu.main_menu:OnButton_save_clicked()
ui_main_menu.main_menu:OnButton_load_clicked()
ui_main_menu.main_menu:OnButton_last_save()
ui_main_menu.main_menu:LoadLastSave()
result('savePathsChecked',12)

if mode=='visual' or mode=='stock' then
    local function peer_scene(shot, hp, weapon)
        files['scene.txt']=string.format('abc 0 0 0 0\np p010 %s %d %s 1 0 - 0\nEND\n', hp,shot,weapon)
    end
    frame(1,1,47);peer_scene(0,1,'wpn_pm');tick(100)
    assert(not files['sync-error.txt'], files['sync-error.txt'])
    assert(count()==47 and #client.peers==47, render_error() or ('roots '..count()..', poses '..#client.peers))
    local remote=roots.zonem_player_p010
    local body=assert(remote.children.body)
    local gun=assert(body.children[gun_name])
    for _, root in pairs(roots) do
        assert(root.children.body and root.children.body.kind==root.kind)
        assert(not root.collidable and not root.obstacle and not root.camera)
        if mode=='stock' then assert(root.frozen and root.contact({})==false) end
    end
    assert(gun.kind==remote.kind and not gun.collidable and not gun.obstacle and not gun.camera)
    peer_scene(1,1,'wpn_pm');tick(200)
    assert(shots==1 and sounds==1, 'remote combat animation/sound counts '..shots..'/'..sounds)
    tick(200)
    assert(shots==1 and sounds==1, 'duplicate remote combat replayed')
    peer_scene(1,0,'wpn_pm');tick(200)
    assert(not body.children[gun_name] and zonem_render.aid_point('p010'))
    emit('on_key_press',key_bindings.kUSE)
    current_target={id=function() return 70 end}
    emit('on_key_press',key_bindings.kUSE)
    current_target=nil
    assert(checks==2 and aidQueries==1 and db.actor.health==1 and not files['native.txt']:find('\na ',1,true))
    local remote_shooter={id=function() return 1010 end}
    emit('actor_on_weapon_fired', remote_shooter, strict({},'remote weapon'))
    peer_scene(2,1,'../../invalid');tick(200)
    assert(not body.children[gun_name] and db.actor.health==1)
    assert(not files['native.txt']:find('\na ',1,true), 'remote shot entered the local action feed')

    frame(2,25,71);tick(200)
    assert(count()==47 and #client.peers==47 and not roots.zonem_player_p010 and roots.zonem_player_p071)
    frame(3,1,257);tick(100)
    assert(count()==47 and #client.peers==47 and roots.zonem_player_p071)
    for _, bad in ipairs({
        'ZM2 0 idle 3\np071 0 0 0 0\np071 1 0 0 0\nEND\n',
        'ZM2 0 idle 3\n../../escape 0 0 0 0\nEND\n',
        'ZM2 0 idle 3\np071 inf 0 0 0\nEND\n',
        'ZM2 0 idle 3\np071 0 0 0 0\n',
    }) do
        files['world.txt']=bad;tick(100)
        assert(count()==47 and roots.zonem_player_p071)
    end
    tick(2010)
    assert(count()==0 and #client.peers==0, 'expired crowd was retained')
    frame(4,1,47);tick(100)
    assert(count()==47)
    emit('actor_on_net_destroy')
    assert(count()==0 and #client.peers==0, 'level teardown retained a crowd')
    result('crowdSlots',47)
    result('shotsAnimated',shots)
    result('shotsPlayed',sounds)
    result('useChecks',checks)
    result('malformedFrames',5)
else
    frame(1,1,1);tick(100)
    assert(visual==1 and legacy==0)
    emit('actor_on_net_destroy')
    if mode~='throwing-body' then assert(count()==0, 'failed visual construction left a root') end
    result('orphanedRoots',count())
    if mode=='throwing-body' then
        -- Model the engine destroying its level-owned registry, then a fresh actor/frame.
        roots={};body_failure=nil
        frame(2,2,2);tick(100)
        assert(#client.peers==1)
        result('recoveredAfterLevelReset',count()==1)
    end
end

assert(#forbidden==0, table.concat(forbidden,', '))
assert(#console==1, 'remote representation forwarded a console command')
result('forbiddenCalls',#forbidden)
result('stockRootsCreated',legacy)
result('visualRootsCreated',visual)
