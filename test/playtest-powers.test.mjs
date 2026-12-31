import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';

const source = readFileSync(new URL('../client/gamedata/scripts/zonem_admin.script', import.meta.url), 'utf8');
const fixture = String.raw`
  local app = 'zonem/'
  files, pressed, reads, grants, inventory, callbacks, commands = {}, {}, {}, {}, {}, {}, {}
  local time, next_id = 0, 100
  local r = { cam_dir = {x=0,y=0,z=1}, cam_right = {x=1,y=0,z=0}, is_paused = function() return paused == true end }
  current_map, native_god, capture, paused, demo, seated = 'l01_escape', false, false, false, false, false
  native_available = true
  local sections = { medkit = 'II_FOOD', wpn_pm = 'WP_PM', ammo_9x18_fmj = 'AMMO_S', actor = 'O_ACTOR' }
  local function new_actor(x)
    return {
      coordinates = {x=x,y=2,z=0}, moves = 0,
      alive = function() return not dead end,
      get_current_holder = function() if seated then return {} end end,
      position = function(self) return self.coordinates end,
      set_actor_position = function(self, pos, bypass, keep)
        assert(bypass == true and keep == false)
        self.coordinates, self.moves = pos, self.moves + 1
      end,
      id = function() return 0 end,
    }
  end
  db = {actor=new_actor(0)}
  function replace_actor() db.actor = new_actor(5) end
  function vector() return {set=function(_,x,y,z) return {x=x,y=y,z=z} end} end
  function device() return r end
  function look(x, z) r.cam_dir = {x=x,y=0,z=z} end
  level = {
    name=function() return current_map end,
    is_input_captured=function() return capture end,
    is_demo_record=function() return demo end,
  }
  function getFS()
    return {update_path=function(_, alias, file) assert(alias == '$app_data_root$'); return file end}
  end
  io = {open=function(path, mode)
    assert(path == app .. 'mod.txt' or path == app .. 'mod-ack.txt')
    local data = files[path]
    if mode == 'rb' and not data then return end
    if mode == 'wb' and refuse_ack then return end
    return {
      read=function(_, length) return data:sub(1, length) end,
      write=function(_, text) files[path] = text; return true end,
      close=function() return true end,
    }
  end}
  function get_console()
    return {
      get_string=function(_, name)
        assert(name == 'g_god')
        if native_available then return native_god and 'on' or 'off' end
      end,
      get_bool=function(_, name) assert(name == 'g_god'); return native_god end,
      execute=function(_, command)
        assert(native_available and (command == 'g_god on' or command == 'g_god off'))
        commands[#commands+1] = command
        if not ignore_god then native_god = command == 'g_god on' end
      end,
    }
  end
  function RegisterScriptCallback(name, handler)
    assert(name == 'actor_on_before_hit' and not callbacks[name])
    callbacks[name] = handler
  end
  function UnregisterScriptCallback(name, handler)
    assert(callbacks[name] == handler)
    callbacks[name] = nil
  end
  function allow_hit()
    local flags = {ret_value=true}
    local callback = callbacks.actor_on_before_hit
    if callback then callback({}, 3, flags) end
    return flags.ret_value
  end
  key_bindings = { kFWD=1, kBACK=2, kR_STRAFE=3, kL_STRAFE=4, kJUMP=5, kCROUCH=6 }
  function bind_to_dik(action, index)
    assert(index == 0 or index == 1)
    return action * 10 + index
  end
  function key_state(code) reads[#reads+1] = code; return pressed[code] and 1 or 0 end
  function system_ini()
    return {
      section_exist=function(_, section) return sections[section] ~= nil end,
      line_exist=function(_, section) return sections[section] ~= nil end,
      r_string=function(_, section, key) assert(key == 'class'); return sections[section] end,
    }
  end
  function alife() return {object=function(_,id) return inventory[id] end} end
  function alife_create_item(section, owner)
    assert(owner == db.actor and sections[section] ~= nil)
    grants[#grants+1] = section
    if fail_at == #grants then return nil end
    local id = next_id
    next_id = next_id + 1
    local item = {id=id,parent_id=owner:id(),section_name=function() return section end}
    inventory[id] = item
    return item
  end
  function alife_release(item)
    assert(inventory[item.id] == item)
    inventory[item.id] = nil
    return true
  end
  function tick(ms, active)
    time = time + ms
    admin.frame(time, active ~= false)
  end
  function request(uuid, fields)
    files[app .. 'mod.txt'] = uuid .. ' ' .. fields .. '\n'
    tick(100)
  end
  function ack(uuid, result)
    assert(files[app .. 'mod-ack.txt'] == uuid .. ' ' .. result .. '\n')
  end
  function new_module()
    admin = setmetatable({}, {__index = _G})
    local module = assert(loadstring(source))
    setfenv(module, admin)
    module()
  end
  function close_to(value, expected) assert(math.abs(value-expected)<0.0001) end
  a, b, c, d, e, f, g = 'fa000000-0000-4000-8000-000000000001',
    'fa000000-0000-4000-8000-000000000002', 'fa000000-0000-4000-8000-000000000003',
    'fa000000-0000-4000-8000-000000000004', 'fa000000-0000-4000-8000-000000000005',
    'fa000000-0000-4000-8000-000000000006', 'fa000000-0000-4000-8000-000000000007'
  new_module()
`;

async function check(code) {
  const lua = await Lua.create();
  try {
    lua.ctx.source = source;
    await lua.doString(fixture);
    await lua.doString(code);
  } finally {
    lua.global.close();
  }
}

test('native god is acknowledged after readback and restored on disable and disconnect', async () => {
  await check(String.raw`
    request(a, '1 0 - 0')
    ack(a, 'ok')
    assert(admin.god() and native_god and #commands == 1)
    request(b, '0 0 - 0')
    ack(b, 'ok')
    assert(not admin.god() and not native_god and #commands == 2)
    request(c, '1 0 - 0')
    tick(1, false)
    assert(not admin.god() and not native_god and #commands == 4)
    tick(300)
    assert(not admin.god() and #commands == 4)

    native_god = true
    request(d, '1 0 - 0')
    ack(d, 'ok')
    admin.reset()
    assert(not admin.god() and native_god and #commands == 4)

    native_god, ignore_god = false, true
    request(e, '1 0 medkit 2')
    ack(e, 'failed')
    assert(not admin.god() and #grants == 0)
  `);
});

test('God mode holds measured HP across ongoing drain, preserves healing and clears on teardown', async () => {
  await check(String.raw`
    for _, mode in ipairs({false,true}) do
      native_available = mode
      new_module()
      db.actor.health = 0.39
      request(a, '1 0 - 0')
      assert(admin.protected_health() == 0.39)
      db.actor.health = 0.35
      tick(1)
      assert(db.actor.health == 0.39)
      db.actor.health = 0.52
      tick(1)
      db.actor.health = 0.51
      tick(1)
      assert(db.actor.health == 0.52 and admin.protected_health() == 0.52)
      request(b, '0 0 - 0')
      db.actor.health = 0.42
      tick(1)
      assert(db.actor.health == 0.42 and admin.protected_health() == nil)
      request(c, '1 0 - 0')
      replace_actor()
      db.actor.health = 0.26
      tick(1)
      assert(db.actor.health == 0.26 and admin.protected_health() == nil)
    end
  `);
});

test('God fallback uses the stock hit callback and releases it on actor replacement', async () => {
  await check(String.raw`
    native_available = false
    request(a, '1 0 - 0')
    ack(a, 'ok')
    assert(admin.god() and not allow_hit() and #commands == 0)
    replace_actor()
    assert(allow_hit())
    tick(100)
    assert(not admin.god() and not callbacks.actor_on_before_hit)
    request(b, '1 0 - 0')
    assert(not allow_hit())
    tick(1, false)
    assert(allow_hit() and not admin.god() and not callbacks.actor_on_before_hit)
  `);
});

test('flight moves the actual actor along the bound axes and stops without touching binds', async () => {
  await check(String.raw`
    request(a, '0 1 - 0')
    ack(a, 'ok')
    local player = db.actor
    assert(admin.noclip())
    pressed[11] = true -- secondary forward bind
    tick(50)
    close_to(player.coordinates.z, 0.3)
    pressed[11], pressed[50] = nil, true
    tick(50)
    close_to(player.coordinates.y, 2.3)
    pressed[50], pressed[60] = nil, true
    tick(500)
    close_to(player.coordinates.y, 2)
    pressed[60], pressed[30] = nil, true
    look(1, 0)
    tick(50)
    close_to(player.coordinates.z, 0)
    capture = true
    tick(50)
    close_to(player.coordinates.z, 0)
    capture = false
    demo = true
    tick(50)
    close_to(player.coordinates.z, 0)
    demo = false
    player.coordinates.y = -1
    tick(50)
    close_to(player.coordinates.y, 2)
    request(b, '0 0 - 0')
    ack(b, 'ok')
    local moves, key_reads = player.moves, #reads
    tick(100)
    assert(not admin.noclip() and player.moves == moves and #reads == key_reads)
    assert(pressed[30] and #commands == 0)
  `);
});

test('map changes, mount and inactive frames retire flight without replaying the mailbox', async () => {
  await check(String.raw`
    request(a, '1 1 - 0')
    current_map = 'l02_garbage'
    tick(100)
    assert(not admin.noclip() and not admin.god() and not native_god)
    seated = true
    request(b, '0 1 - 0')
    ack(b, 'failed')
    seated = false
    request(c, '0 1 - 0')
    assert(admin.noclip())
    seated = true
    tick(50)
    assert(not admin.noclip())
    seated = false
    files['zonem/mod.txt'] = d .. ' 1 1 medkit 1\n'
    tick(100, false)
    ack(d, 'failed')
    tick(100)
    assert(not admin.noclip() and not admin.god() and #grants == 0)
  `);
});

test('bounded stock grants are idempotent across retries and fail safely on an incomplete batch', async () => {
  await check(String.raw`
    refuse_ack = true
    request(a, '0 0 medkit 2')
    assert(#grants == 2 and files['zonem/mod-ack.txt'] == nil)
    refuse_ack = false
    tick(100)
    ack(a, 'ok')
    assert(#grants == 2)
    new_module() -- a surviving receipt fences the current UUID on reload
    tick(100)
    assert(#grants == 2)
    files['zonem/mod-ack.txt'] = nil -- bridge consumed prior receipt
    request(a:upper(), '1 1 wpn_pm 10')
    ack(a:upper(), 'ok')
    assert(#grants == 2 and not admin.god() and not admin.noclip())

    fail_at = 4
    request(b, '1 1 wpn_pm 3')
    ack(b, 'failed')
    assert(#grants == 4 and inventory[100] and inventory[101] and not inventory[102])
    assert(not admin.god() and not admin.noclip() and not native_god)
    request(b, '0 0 wpn_pm 1')
    assert(#grants == 4)
    request(c, '1 1 actor 1')
    ack(c, 'failed')
    request(d, '1 1 wpn_pm 11')
    ack(d, 'failed')
    request(e, '1 1 wpn_pm 0')
    ack(e, 'failed')
    request(f, '1 1 unavailable 1')
    ack(f, 'failed')
    request(g, '1 1 - 0\nunexpected')
    ack(g, 'failed')
    assert(#grants == 4 and not admin.god() and not admin.noclip())
  `);
});
