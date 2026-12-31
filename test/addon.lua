-- Run from the repository root with Lua 5.1: lua test/addon.lua
local files, callbacks, commands = {}, {}, {}
local clock, fail_write = 0, false
local hud_text
local old_open = io.open
io.open = function(name, mode)
    if mode == 'rb' then
        local data = files[name]
        if data == nil then return nil end
        return { read = function(_, n) if #data == 0 then return nil end return data:sub(1, n) end, close = function() return true end }
    elseif mode == 'wb' then
        if fail_write then return nil end
        return { write = function(_, data) files[name] = data return true end, close = function() return true end }
    end
    error('unexpected mode: ' .. tostring(mode))
end
function getFS() return { update_path = function(_, root, name) assert(root == '$app_data_root$') return name end } end
function RegisterScriptCallback(name, fn) assert(not callbacks[name]) callbacks[name] = fn end
function time_global() return clock end
db = { actor = { position = function() return { x = 1, y = 2, z = 3 } end } }
level = { name = function() return 'l01_escape' end }
function get_console() return { execute = function(_, cmd)
    assert(files['zonem/actor.txt']:match(' ' .. zonem.last_command_id .. ' %d+\n$'), 'ack must be written before execution')
    commands[#commands + 1] = cmd
end } end
local overlay
function get_hud() return {
    AddCustomStatic = function()
        local text = { SetText = function(_, s) hud_text = s end }
        local window = { TextControl = function() return text end }
        overlay = { wnd = function() return window end }
    end,
    GetCustomStatic = function() return overlay end,
    RemoveCustomStatic = function() hud_text = nil overlay = nil end
} end
zonem = {}
setmetatable(zonem, { __index = _G })
local chunk = assert(loadfile('client/gamedata/scripts/zonem.script'))
setfenv(chunk, zonem)
chunk()
zonem.on_game_start()
zonem.on_game_start()
local tick = assert(callbacks.actor_on_update)
local function step(ms) clock = clock + (ms or 100); tick() end
local function actor() return assert(files['zonem/actor.txt']) end
local function world(s) files['zonem/world.txt'] = s end
step()
assert(actor() == 'ZM1 1 l01_escape 1.000000 2.000000 3.000000 0 0\n')
world('ZM1 1 probe\nalice 4 2 3\nbob 1 2 10\nEND\n')
step()
assert(actor():match('^ZM1 2 l01_escape .+ 1 2\n$'))
assert(#zonem.peers == 2 and zonem.peers[1].id == 'alice' and zonem.last_command_id == 1)
step(1000)
assert(hud_text == 'Nearby player  alice (3 m)')
-- A partial or malformed snapshot never changes state or acknowledges.
for _, bad in ipairs({ 'ZM1 2 probe\nalice 1 2 3\n', 'ZM1 2 probe\na 1 2 3\nEND', 'ZM1 2 probe\na 1 2 3\na 4 5 6\nEND\n', 'ZM1 2 run\nEND\n', 'ZM1 2 probe\na nan 2 3\nEND\n', 'ZM1 2 probe\nEND\njunk\n' }) do
    world(bad); step(); assert(zonem.last_command_id == 1 and #zonem.peers == 2)
end
-- Same ID can update peers, but never re-executes a command.
world('ZM1 2 screenshot\nbob 1 2 4\nEND\n'); step()
assert(zonem.last_command_id == 1 and #commands == 0 and #zonem.peers == 1)
files['zonem/test.flag'] = ''
step()
assert(zonem.last_command_id == 2 and commands[1] == 'screenshot 1')
step(); assert(#commands == 1)
world('ZM1 1 quit\nEND\n'); step(); assert(#commands == 1 and #zonem.peers == 1)
world('ZM1 3 quit\nEND\n'); fail_write = true; step()
assert(zonem.last_command_id == 2 and #commands == 1)
fail_write = false; step()
assert(zonem.last_command_id == 3 and commands[2] == 'quit')
step(); assert(#commands == 2)
files['zonem/test.flag'] = nil
world('ZM1 4 quit\nEND\n'); step(); assert(zonem.last_command_id == 3 and #commands == 2)
world('ZM1 4 probe\nEND\n'); step(); assert(zonem.last_command_id == 4 and #commands == 2)
local before = actor(); step(50); assert(actor() == before)
io.open = old_open
print('ZoneM addon tests passed')
