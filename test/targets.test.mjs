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
        local pos = record.position or position()
        return {
            id = function() return record.id end,
            name = function() return record:name() end,
            section = function() return record:section_name() end,
            position = function() return pos end, alive = function() return true end,
            set_movement_hold = function(self, v) self.hold = v end,
            enable_vision = function(self, v) self.vision = v end,
            set_enemy_callback = function(self, fn) self.enemy_callback = fn end,
            take_items_enabled = function(self, v) self.take_items = v end,
            set_enable_movement_collision = function(self, v) self.movement_collision = v end,
            set_nonscript_usable = function(self, v) self.usable = v end,
            death_sound_enabled = function(self, v) self.death_sound = v end,
            set_character_community = noop,
            set_npc_position = function(_, v) pos = v end,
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
    function alife_create(section, pos, lvid, gvid)
        engine = engine + 1
        local record = entity(engine, 'spawned_' .. engine, section)
        record.position,record.lvid,record.gvid = pos,lvid,gvid
        return record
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
    function IsStalker(object) return object.stock_class == 'stalker' end
    function IsMonster(object) return object.stock_class == 'mutant' end
    function attacker(id, kind, x)
        local record = entity(id, kind .. '_' .. id, kind)
        record.position = {x = x, y = 0, z = 0}
        local npc = bind(record, false)
        npc.stock_class = kind
        return npc
    end
    hit = { fire_wound = 1, wound = 2, strike = 3 }
    function impact(source, kind, power)
        return {draftsman = source, type = kind, power = power, direction = {x = 1, y = 0, z = 0}}
    end
    stock = function(npc, event, bone)
        local flags = {ret_value = 'stock'}
        if callbacks.npc_on_before_hit then callbacks.npc_on_before_hit(npc, event, bone, flags) end
        return flags.ret_value
    end
    CAI_Stalker__BeforeHitCallback = stock
    rows = {{ id = 'guest', x = 0, y = 0, z = 0 }}
    assert(loadstring(source))()
    controller = assert(start(function() return true end, capacity))
`;

async function scenario(t, script, capacity=8, workerSource=source) {
  const lua = await Lua.create();
  t.after(() => lua.global.close());
  lua.ctx.source = workerSource;
  lua.ctx.capacity = capacity;
  await lua.doString(fixture);
  await lua.doString(script);
}

test('range comparisons distinguish vertical settlement from self-collision during horizontal motion', async t => {
  const { instrumentGunmanPose } = await import('../harness/gunman-range-pose.mjs');
  const host = readFileSync(new URL('../dedicated/zonem_host.script',import.meta.url),'utf8');
  const observe = readFileSync(new URL('../harness/gunman-range-pose.script',import.meta.url),'utf8');
  for (const mode of ['control','settle','reassert']) {
    const { targets } = instrumentGunmanPose(source,host,observe,'1'.repeat(29),mode==='settle',mode==='reassert');
    await scenario(t,`
      controller.update(rows,0)
      local proxy = assert(controller.object('guest'))
      local real, calls = proxy.set_npc_position, 0
      proxy.set_npc_position = function(self, v)
        calls = calls + 1
        real(self, {x=v.x + (self.movement_collision and 0.515 or 0),y=v.y,z=v.z})
      end
      real(proxy,{x=0,y=-0.0284,z=0})
      proxy.movement_collision = true
      controller.update(rows,100)
      assert(calls == ${mode==='settle' ? 0 : 1})
      assert(math.abs(proxy:position().x) == ${mode==='control' ? 0.515 : 0})
      rows[1].x = 1
      proxy.movement_collision = true
      controller.update(rows,200)
      assert(math.abs(proxy:position().x - ${mode==='reassert' ? 1 : 1.515}) < 1e-6)
      assert(controller.object('guest') == proxy)
      controller.update(rows,300)
      assert(calls == ${mode==='reassert' ? 2 : mode==='control' ? 3 : 2})
    `,8,targets);
  }
});

test('two separated proxies route simultaneous near and distant stalker hits and independent mutant attacks', async (t) => {
  await scenario(t, `
    local peers = {{id='near', x=4, y=0, z=0}, {id='far', x=720, y=0, z=10}}
    controller.update(peers, 0)
    local near, far = controller.object('near'), controller.object('far')
    assert(near and far and near:id() ~= far:id())
    assert(near:position().x == 4 and far:position().x == 720)
    for _, proxy in ipairs({near, far}) do
        assert(proxy.hold and proxy.vision == false and proxy.enemy_callback() == false)
        assert(proxy.take_items == false and proxy.movement_collision == false)
        assert(proxy.usable == false and proxy.death_sound == false)
    end

    local near_shooter, far_shooter = attacker(201, 'stalker', 14), attacker(202, 'stalker', 780)
    local dog, other_mutant = attacker(203, 'mutant', 5), attacker(204, 'custom_native_class', 722)
    other_mutant.is_monster = function() return true end
    assert(not IsMonster(other_mutant)) -- A native class can be absent from the stock Lua CLSID table.
    assert(CAI_Stalker__BeforeHitCallback(near, impact(near_shooter, hit.fire_wound, 0.3), 9) == false)
    assert(CAI_Stalker__BeforeHitCallback(far, impact(far_shooter, hit.fire_wound, 0.5), 11) == false)
    assert(CAI_Stalker__BeforeHitCallback(near, impact(dog, hit.wound, 0.2), 4) == false)
    assert(stock(far, impact(other_mutant, hit.strike, 0.4), 3) == false)
    assert(CAI_Stalker__BeforeHitCallback(near_shooter, impact(far_shooter, hit.fire_wound, 0.3), 7) == 'stock')

    local events, overflow = controller.update({peers[2], peers[1]}, 100)
    assert(#events == 4 and overflow == 0)
    local targets, sources, types = {'near','far','near','far'}, {201,202,203,204}, {1,1,2,3}
    for i, event in ipairs(events) do
        assert(event.seq == i and event.target == targets[i] and event.source == sources[i] and event.hitType == types[i])
        assert(event.direction[1] == 1 and event.direction[2] == 0 and event.direction[3] == 0)
    end
    assert(events[1].bone == 9 and events[2].bone == 11)
    assert(events[1].power == 0.3 and events[4].power == 0.4)
    assert(#controller.update(peers, 110) == 0)

    -- Crossing the distance order must move the same objects with their own keys.
    peers[1].x, peers[2].x = 730, 15
    far.enemy_callback = function() return true end
    controller.update(peers, 200)
    assert(controller.object('near') == near and near:position().x == 730)
    assert(controller.object('far') == far and far:position().x == 15 and far.enemy_callback() == false)
    assert(CAI_Stalker__BeforeHitCallback(near, impact(far_shooter, hit.fire_wound, 0.5), 9) == false)
    events = controller.update(peers, 300)
    assert(#events == 1 and events[1].target == 'near' and events[1].source == 202 and events[1].seq == 5)
  `);
});

test('a retiring target suppresses late hits without transferring them to another connection', async (t) => {
  await scenario(t, `
    local a, b, c = {id='old_handle', x=10, y=0, z=0}, {id='other', x=100, y=0, z=0}, {id='new_handle', x=10, y=0, z=0}
    controller.update({a,b}, 0)
    local old, other = controller.object(a.id), controller.object(b.id)
    local shooter = attacker(201, 'stalker', 15)
    local defender = servers[old:id()]
    controller.update({b,c}, 100)
    assert(not controller.object(a.id) and not controller.object(c.id) and controller.object(b.id) == other)
    assert(CAI_Stalker__BeforeHitCallback(old, impact(shooter, hit.fire_wound, 0.5), 3) == false)
    assert(CAI_Stalker__BeforeHitCallback(other, impact(shooter, hit.fire_wound, 0.2), 3) == false)
    local events = controller.update({b,c}, 200)
    assert(#events == 1 and events[1].target == b.id)

    callbacks.npc_on_net_destroy(old)
    clients[old:id()], db.storage[old:id()] = nil, nil
    controller.update({b,c}, 300)
    assert(not controller.object(c.id))
    callbacks.server_entity_on_unregister(defender)
    servers[old:id()] = nil
    controller.update({b,c}, 400)
    assert(not controller.object(c.id))
    controller.update({b,c}, 500)
    local newcomer = assert(controller.object(c.id))
    assert(newcomer:id() ~= old:id() and controller.object(b.id) == other)
    assert(CAI_Stalker__BeforeHitCallback(newcomer, impact(shooter, hit.fire_wound, 0.5), 3) == false)
    events = controller.update({b,c}, 600)
    assert(#events == 1 and events[1].target == c.id and events[1].seq == 2)
  `);
});

test('an off-graph target recovers after retirement and a failed refresh leaves the other target active', async (t) => {
  await scenario(t, `
    local a, b = {id='recovering', x=10, y=0, z=0}, {id='steady', x=100, y=0, z=0}
    level.vertex_id = function(pos) return pos.x == 20 and 4294967295 or 42 end
    controller.update({a,b}, 0)
    local original, steady = assert(controller.object(a.id)), assert(controller.object(b.id))
    local id = original:id()
    a.x = 20
    controller.update({a,b}, 100)
    assert(controller.status(a.id).error == 'invalid_vertex' and not controller.object(a.id))
    a.x = 30
    controller.update({a,b}, 200)
    assert(not controller.object(a.id) and controller.object(b.id) == steady)
    clients[id], db.storage[id] = nil, nil
    controller.update({a,b}, 300)
    callbacks.server_entity_on_unregister(servers[id])
    servers[id] = nil
    controller.update({a,b}, 400)
    controller.update({a,b}, 500)
    local replacement = assert(controller.object(a.id))
    assert(replacement:id() ~= id and replacement:position().x == 30)

    replacement.set_enemy_callback = function() error('native game object lost during refresh') end
    b.x = 120
    controller.update({a,b}, 600)
    assert(controller.status(a.id).error == 'suppression_api' and not controller.object(a.id))
    assert(controller.object(b.id) == steady and steady:position().x == 120)
  `);
});

test('stale wrappers and malformed, actor, or proxy sources cannot bypass proxy suppression', async (t) => {
  await scenario(t, `
    local peers = {{id='first', x=0, y=0, z=0}, {id='second', x=1, y=0, z=0}}
    controller.update(peers, 0)
    local first, second = controller.object('first'), controller.object('second')
    db.actor.stock_class = 'stalker'
    second.is_stalker = function() return true end
    local shooter = attacker(201, 'stalker', 8)
    local malformed = impact(shooter, hit.fire_wound, 0.3)
    malformed.direction = {x = 0/0, y = 0, z = 0}
    local stale_source = {id = function() error('destroyed game object') end}
    for _, event in ipairs({malformed, impact(stale_source, hit.wound, 0.3), impact(db.actor, hit.strike, 0.3),
        impact(second, hit.wound, 0.3), impact(shooter, 255, 0.3)}) do
        assert(CAI_Stalker__BeforeHitCallback(first, event, 0) == false)
    end
    assert(#controller.update(peers, 100) == 0)
    assert(CAI_Stalker__BeforeHitCallback(first, impact(shooter, hit.fire_wound, 0.3), 0) == false)
    assert(#controller.update(peers, 200) == 1)
  `);
});

test('a different client object on a temporarily reused engine ID remains native', async (t) => {
  await scenario(t, `
    local peers = {{id='first', x=1, y=0, z=0}, {id='second', x=4, y=0, z=0}}
    controller.update(peers, 0)
    local id = controller.object('first'):id()
    local replacement = attacker(id, 'stalker', 25)
    controller.update(peers, 100)
    assert(not controller.object('first') and not controller.owns(id) and replacement:position().x == 25)
    assert(replacement.enemy_callback == nil and replacement.hold == nil)
    local second = assert(controller.object('second'))
    local event = impact(replacement, hit.fire_wound, 0.3)
    assert(CAI_Stalker__BeforeHitCallback(second, event, 0) == false)
    assert(CAI_Stalker__BeforeHitCallback(replacement, event, 0) == 'stock')
    local events = controller.update(peers, 200)
    assert(#events == 1 and events[1].source == id and events[1].target == 'second')
  `);
});

test('eight available targets stay separately addressable at the existing capacity', async (t) => {
  await scenario(t, `
    local peers = {}
    for i = 9, 1, -1 do peers[#peers + 1] = {id='player' .. i, x=i*150, y=0, z=0} end
    controller.update(peers, 0)
    local seen = {}
    for i=1,8 do
        local proxy = assert(controller.object('player' .. i))
        assert(proxy:position().x == i*150 and not seen[proxy:id()])
        seen[proxy:id()] = true
        local shooter = attacker(200+i, 'stalker', i*150+10)
        assert(CAI_Stalker__BeforeHitCallback(proxy, impact(shooter, hit.fire_wound, 0.2), 0) == false)
    end
    assert(not controller.object('player9'))
    local events = controller.update(peers, 100)
    assert(#events == 8)
    for i, event in ipairs(events) do assert(event.seq == i and event.target == 'player' .. i and event.source == 200+i) end
  `);
});

test('live-save cleanup drains both targets and nested equipment before a fresh controller can route hits', async (t) => {
  await scenario(t, `
    local peers = {{id='near', x=0, y=0, z=0}, {id='far', x=700, y=0, z=0}}
    controller.update(peers, 0)
    local near, far = controller.object('near'), controller.object('far')
    local a, b = near:id(), far:id()
    local weapon = entity(301, 'far_weapon', 'wpn_pm', b)
    local addon = entity(302, 'far_addon', 'wpn_addon_silencer', 301)
    servers[301], servers[302] = weapon, addon
    bind(weapon)
    bind(addon)
    local shooter = attacker(201, 'stalker', 6)
    assert(CAI_Stalker__BeforeHitCallback(near, impact(shooter, hit.fire_wound, 0.2), 0) == false)
    assert(not controller.clear(100))
    assert(not controller.object('near') and not controller.object('far'))
    assert(not controller.safe_to_save() and #offline_calls == 2 and #item_releases == 1)
    assert(item_releases[1] == 301)
    assert(not start(function() return true end))
    assert(CAI_Stalker__BeforeHitCallback(far, impact(shooter, hit.fire_wound, 0.2), 0) == false)
    assert(#controller.update(peers, 150) == 0 and engine == b)

    clients[a], db.storage[a], clients[b], db.storage[b] = nil, nil, nil, nil
    servers[301], servers[302], clients[301], db.storage[301] = nil, nil, nil, nil
    assert(not controller.clear(200) and #release_calls == 2)
    servers[a], servers[b] = nil, nil
    assert(not controller.clear(300))
    assert(not controller.clear(500) and not controller.safe_to_save())
    clients[302], db.storage[302] = nil, nil
    assert(not controller.clear(600))
    assert(not controller.clear(700))
    assert(controller.clear(800) and controller.safe_to_save())
    assert(CAI_Stalker__BeforeHitCallback == stock and next(callbacks) == nil)

    local next_controller = assert(start(function() return true end))
    assert(#next_controller.update(peers, 900) == 0)
    local next_far = assert(next_controller.object('far'))
    assert(next_far:id() ~= b and next_far:position().x == 700)
    assert(CAI_Stalker__BeforeHitCallback(next_far, impact(shooter, hit.fire_wound, 0.2), 0) == false)
    local events = next_controller.update(peers, 1000)
    assert(#events == 1 and events[1].target == 'far')
  `);
});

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

test('target spawns use the private stock cross table and skip truncated cells', async t => {
  await scenario(t, `
    function getFS() return {update_path=function(_,_,name) return name end} end
    level.vertex_id=function(pos) return pos.x end
    local closed=0
    io.open=function(name,mode)
        assert(name=='zonem/level-graph.bin' and mode=='rb')
        local at
        return {seek=function(_,whence,n) assert(whence=='set'); at=n; return n end,
            read=function(_,n)
                assert(n==2)
                if at==4 then return string.char(188,1) end
                if at==1300 then return string.char(195,1) end
                return string.char(0)
            end,close=function() closed=closed+1 end}
    end
    controller.update({{id='a',x=2,y=0,z=0},{id='b',x=650,y=0,z=0},{id='c',x=700,y=0,z=0}},0)
    assert(servers[101].lvid==2 and servers[101].gvid==444)
    assert(servers[102].lvid==650 and servers[102].gvid==451)
    assert(servers[103]==nil and closed==3)
  `)
});

test('experimental 32-target worker keeps unique ownership and one distinct strike per peer',async t=>{
  await scenario(t,`
    local peers, ids = {}, {}
    for i=1,33 do peers[i]={id='guest'..i,x=i*10,y=0,z=0} end
    controller.update(peers,0)
    for i=1,32 do
        local target=assert(controller.object(peers[i].id))
        assert(not ids[target:id()])
        ids[target:id()]=true
        local shooter=attacker(500+i,'stalker',i*10+5)
        assert(CAI_Stalker__BeforeHitCallback(target,impact(shooter,hit.fire_wound,0.1),0)==false)
    end
    assert(not controller.object(peers[33].id))
    local events=controller.update(peers,100)
    assert(#events==32)
    for i,e in ipairs(events) do assert(e.target==peers[i].id and e.source==500+i) end
  `,32);
});
