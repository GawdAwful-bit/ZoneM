import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { Lua } from 'wasmoon-lua5.1';

const source = readFileSync(new URL('../dedicated/zonem_targets.script', import.meta.url), 'utf8');

const fixture = `
    callbacks, servers, clients = {}, {}, {}
    release_calls, item_releases, offline_calls, switches = {}, {}, {}, {}
    now, engine, counts, actor_alive = 0, 100, 0, true
    registration_fails, release_fails, item_release_fails = false, false, false
    current_level = 'l01_escape'
    local function position() return { x = 0, y = 0, z = 0 } end
    local function noop() end
    local function native(record, is_target)
        return {
            id = function() return record.id end,
            name = function() return record:name() end,
            section = function() return record:section_name() end,
            position = position, alive = function() return true end,
            set_movement_hold = noop, enable_vision = noop, set_enemy_callback = noop,
            take_items_enabled = noop, set_enable_movement_collision = noop,
            set_nonscript_usable = noop, death_sound_enabled = noop,
            set_character_community = noop, set_npc_position = noop,
            is_target = is_target,
        }
    end
    function entity(id, name, section, parent)
        return {
            id = id, online = true, parent_id = parent or 65535,
            name = function() return name end,
            section_name = function() return section end,
            brain = function() return { can_choose_alife_tasks = noop } end,
            switch_offline = function(self)
                offline_calls[#offline_calls + 1] = self.id
                self.online = false
            end,
        }
    end
    db = { storage = {}, actor = {
        id = function() return 0 end, alive = function() return actor_alive end,
        character_community = function() return 'actor_stalker' end,
        game_vertex_id = function() return 42 end, position = position,
    } }
    function bind(record, is_target)
        local client = native(record, is_target)
        clients[record.id] = client
        db.storage[record.id] = { object = client }
        return client
    end
    level = {
        name = function() return current_level end,
        object_by_id = function(id) return clients[id] end,
        vertex_id = function() return 42 end,
    }
    local sim = {
        object = function(_, id) return servers[id] end,
        get_children = function(_, owner)
            local ids = {}
            for id, record in pairs(servers) do
                if record.parent_id == owner.id then ids[#ids + 1] = id end
            end
            local index = 0
            return function() index = index + 1; return ids[index] end
        end,
        register = function(_, record)
            if registration_fails then error('registration failure') end
            servers[record.id] = record
            callbacks.npc_on_net_spawn(bind(record, true), record)
        end,
        set_switch_offline = function(_, id, enabled) switches[#switches + 1] = { id, 'offline', enabled } end,
        set_switch_online = function(_, id, enabled) switches[#switches + 1] = { id, 'online', enabled } end,
        release = function(_, record)
            release_calls[#release_calls + 1] = record.id
            if release_fails then error('native release failed') end
        end,
    }
    function alife() return sim end
    function alife_create(section)
        engine = engine + 1
        return entity(engine, 'spawned_' .. engine, section)
    end
    function alife_record(_, add) counts = counts + (add and 1 or -1) end
    function alife_release(record)
        item_releases[#item_releases + 1] = record.id
        if item_release_fails then error('item release failed') end
        return true
    end
    function vector() return { set = function(_, x, y, z) return { x = x, y = y, z = z } end } end
    function time_global() return now end
    function RegisterScriptCallback(name, callback) callbacks[name] = callback end
    function UnregisterScriptCallback(name, callback)
        assert(callbacks[name] == callback)
        callbacks[name] = nil
    end
    function IsStalker(object) return not object.is_target end
    function IsMonster() return false end
    hit = { fire_wound = 1, wound = 2, strike = 3 }
    stock = function() return 'stock' end
    CAI_Stalker__BeforeHitCallback = stock
    rows = {{ id = 'guest', x = 0, y = 0, z = 0 }}
    assert(loadstring(source))()
    controller = assert(start(function() return true end))
`;

async function scenario(t, script) {
  const lua = await Lua.create();
  t.after(() => lua.global.close());
  lua.ctx.source = source;
  await lua.doString(fixture);
  await lua.doString(script);
}

test('save waits for offline transition, binder destruction, and confirmed ALife release', async (t) => {
  await scenario(t, `
    assert(not controller.safe_to_save())
    controller.update(rows, 0)
    assert(controller.status('guest').ready)
    local proxy = servers[101]
    assert(controller.object('guest') == clients[101])
    assert(not controller.clear(100))
    assert(not controller.safe_to_save() and not controller.object('guest'))
    assert(controller.owns(101) and #offline_calls == 1 and #release_calls == 0)
    assert(switches[#switches - 1][2] == 'online' and switches[#switches - 1][3] == false)
    assert(switches[#switches][2] == 'offline' and switches[#switches][3] == true)
    assert(CAI_Stalker__BeforeHitCallback(clients[101], nil, 0) == false)
    local batch = controller.update(rows, 120)
    assert(#batch == 0 and engine == 101)
    clients[101] = nil
    assert(not controller.clear(200) and #release_calls == 0)
    db.storage[101] = nil
    assert(not controller.clear(300) and #release_calls == 1)
    assert(not controller.clear(700) and #release_calls == 1 and counts == 0)
    callbacks.server_entity_on_unregister(proxy)
    assert(not controller.clear(800)) -- CSE is still visible after unregister begins.
    servers[101] = nil
    assert(not controller.clear(900) and controller.owns(101))
    assert(not controller.clear(1000) and not controller.owns(101))
    assert(controller.clear(1100) and controller.safe_to_save() and counts == -1)
    assert(controller.clear(1200) and counts == -1)
    assert(next(callbacks) == nil and CAI_Stalker__BeforeHitCallback == stock)
    assert(start(function() return true end))
  `);
});

test('loose proxy equipment and failed cleanup attempts keep the save gate closed', async (t) => {
  await scenario(t, `
    controller.update(rows, 0)
    local stock_item = entity(201, 'stock_item', 'wpn_pm', 777)
    local proxy_item = entity(202, 'proxy_item', 'wpn_pm', 101)
    servers[201], servers[202] = stock_item, proxy_item
    bind(proxy_item)
    callbacks.npc_on_item_drop(clients[101], clients[202])
    proxy_item.parent_id = 777 -- The drop is currently in unrelated inventory.
    assert(not controller.clear(0) and #item_releases == 0)
    clients[101], db.storage[101] = nil, nil
    release_fails = true
    assert(not controller.clear(200) and #release_calls == 1)
    assert(not controller.clear(300) and #release_calls == 1)
    release_fails = false
    proxy_item.parent_id = 65535
    item_release_fails = true
    assert(not controller.clear(500) and #release_calls == 2 and #item_releases == 1)
    servers[101] = nil
    item_release_fails = false
    assert(not controller.clear(800) and #item_releases == 2)
    servers[202] = nil
    clients[202] = nil
    assert(not controller.clear(900) and not controller.safe_to_save())
    assert(not controller.clear(1200)) -- Only the item binder remains.
    db.storage[202] = nil
    assert(not controller.clear(1300))
    assert(not controller.clear(1400))
    assert(controller.clear(1500) and controller.safe_to_save())
    assert(servers[201] == stock_item and #item_releases == 2)
    assert(item_releases[1] == 202 and item_releases[2] == 202)
  `);
});

test('cleanup preserves a replacement entity on an engine ID used by a former target', async (t) => {
  await scenario(t, `
    controller.update(rows, 0)
    assert(not controller.clear(0))
    local proxy = servers[101]
    callbacks.server_entity_on_unregister(proxy)
    local replacement = entity(101, 'native_replacement', 'stock_monster')
    servers[101] = replacement
    bind(replacement)
    assert(not controller.clear(100))
    assert(not controller.clear(200))
    assert(controller.clear(300))
    assert(servers[101] == replacement and #release_calls == 0 and counts == 0)
    assert(CAI_Stalker__BeforeHitCallback(clients[101], nil, 0) == 'stock')
  `);
});

test('an indeterminate spawn cannot yield a safe save', async (t) => {
  await scenario(t, `
    registration_fails = true
    controller.update(rows, 0)
    assert(controller.status('guest').error == 'spawn_failed')
    assert(not controller.clear(100))
    assert(not controller.clear(1000) and not controller.safe_to_save())
    local restarted, reason = start(function() return true end)
    assert(not restarted and reason == 'already_running')
  `);
});

test('cleanup cannot act on a replacement actor in a reloaded world', async (t) => {
  await scenario(t, `
    controller.update(rows, 0)
    local original = db.actor
    db.actor = { id = original.id, alive = original.alive }
    local done, reason = controller.clear(100)
    assert(not done and reason == 'world_unavailable' and not controller.safe_to_save())
    assert(#offline_calls == 0 and #release_calls == 0 and servers[101].online)
  `);
});

test('a dropped item is tracked even before its ALife object is published', async (t) => {
  await scenario(t, `
    controller.update(rows, 0)
    local item = entity(202, 'late_item', 'ammo_9x18_fmj')
    callbacks.npc_on_item_drop(clients[101], bind(item))
    assert(not controller.clear(100) and #item_releases == 0)
    servers[202] = item
    assert(not controller.clear(200) and #item_releases == 1 and item_releases[1] == 202)
    clients[101], db.storage[101] = nil, nil
    assert(not controller.clear(300) and #release_calls == 1)
    servers[101], servers[202], clients[202], db.storage[202] = nil, nil, nil, nil
    assert(not controller.clear(400))
    assert(not controller.clear(500))
    assert(controller.clear(600) and controller.safe_to_save())
  `);
});

test('recursive native equipment release still waits for a nested item binder', async (t) => {
  await scenario(t, `
    controller.update(rows, 0)
    local weapon = entity(202, 'proxy_weapon', 'wpn_pm', 101)
    local addon = entity(203, 'proxy_addon', 'wpn_addon_silencer', 202)
    servers[202], servers[203] = weapon, addon
    bind(weapon)
    bind(addon)
    assert(not controller.clear(100))
    assert(#item_releases == 1 and item_releases[1] == 202)
    servers[202], servers[203], clients[202], db.storage[202] = nil, nil, nil, nil
    clients[101], db.storage[101] = nil, nil
    assert(not controller.clear(200) and #release_calls == 1)
    servers[101], clients[203] = nil, nil
    assert(not controller.clear(300))
    assert(not controller.clear(500) and not controller.safe_to_save())
    db.storage[203] = nil
    assert(not controller.clear(600))
    assert(not controller.clear(700))
    assert(controller.clear(800) and controller.safe_to_save())
  `);
});
