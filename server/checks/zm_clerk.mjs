import { readFileSync } from 'node:fs';
import { Lua } from 'wasmoon-lua5.1';

const script = readFileSync(new URL('../../modules/packages/zm_business/gamedata/scripts/zm_clerk.script', import.meta.url), 'utf8');
const lua = await Lua.create();
try {
  await lua.doString(`
    local map, now, map_server = "l05_bar", 1000, false
    local records, stories, bodies, pins, recalls = {}, {}, {}, {}, {}
    local talk, local_talk
    local sim = {object = function(_, id) return records[id] end}
    function alife() return sim end
    function get_story_se_object(story) return stories[story] end
    function time_global() return now end
    level = {name = function() return map end, object_by_id = function(id) return bodies[id] end}
    coop_util = {level_of_gvid = function(id, as_name)
        assert(as_name)
        return id == 1 and "l05_bar" or "l02_garbage"
    end}
    local reject, inventory = false, {"quest item", "stock item"}
    local function clerk(story, id, squad_id, vertex)
        local record = {
            id = id, group_id = squad_id, m_game_vertex_id = vertex,
            alive = function(self) return not self.dead end, inventory = inventory, quest = "offered"
        }
        local squad = {id = squad_id, members = {{id = id}}}
        function squad:squad_members()
            local i = 0
            return function() i = i + 1 return self.members[i] end
        end
        stories[story], records[squad_id] = record, squad
        bodies[id] = {is_talking = function() return local_talk == id end, record = record}
        return record, squad
    end
    local bar, squad = clerk("bar_visitors_barman_stalker_trader", 12, 54, 1)
    local guard = clerk("guard", 15, 55, 1)
    local other = clerk("other", 16, 56, 2)
    coop = {
        is_map_server = function() return map_server end,
        talk_holder = function(id) return talk == id and 0 or nil end,
        levels = {recall = function(id, ms)
            assert(map_server and records[id])
            table.insert(recalls, {id = id, ms = ms})
            if reject then return false end
            pins[id] = ms > 0 and now + ms or nil
            return true
        end}
    }
    -- Model the engine's next switch after processing recall or lifting its pin.
    local function switch_clerk()
        if pins[54] and now < pins[54] then bodies[12] = nil
        else bodies[12] = {is_talking = function() return local_talk == 12 end, record = bar} end
    end
    local ms = {
        bar = {map = "l05_bar", clerk = "bar_barman", counter = {1, 2, 3}},
        no_clerk = {map = "l05_bar"},
        wrong_map = {map = "l05_bar", clerk = "other"},
        guard = {map = "l05_bar", clerk = "guard"},
    }
    local clerk_module = setmetatable({}, {__index = _G})
    setfenv(assert(loadstring([==[${script}]==])), clerk_module)()
    local function tick(staffed, elapsed)
        now = now + (elapsed or 0)
        clerk_module.update(ms, staffed)
    end
    local staffed = {bar = true, no_clerk = true, wrong_map = true}
    tick(staffed) assert(#recalls == 0) -- players and the world server delegate switching to the map
    map_server = true
    tick({}) assert(#recalls == 0)
    talk = 12 tick(staffed) assert(#recalls == 0 and bodies[12]) -- native talk lock, including peer zero
    talk = nil local_talk = 12 tick(staffed) assert(#recalls == 0 and bodies[12])
    local_talk = nil
    bar.dead = true tick(staffed) assert(#recalls == 0) bar.dead = false
    squad.members[2] = {id = guard.id}
    tick(staffed) assert(#recalls == 0) -- a squad containing another NPC is ineligible
    squad.members[2] = nil
    reject = true tick(staffed) assert(#recalls == 1 and not pins[54])
    reject = false tick(staffed) assert(#recalls == 2 and recalls[2].id == 54 and recalls[2].ms == 3000)
    switch_clerk() assert(not bodies[12] and bodies[15] and bodies[16])
    tick(staffed, 999) assert(#recalls == 2)
    tick(staffed, 1) assert(#recalls == 3 and pins[54] == now + 3000) -- renew even without a live body
    tick({}) assert(#recalls == 4 and recalls[4].ms == 0)
    switch_clerk()
    assert(bodies[12].record == bar and bar.inventory == inventory and bar.quest == "offered")
    tick(staffed) switch_clerk() assert(not bodies[12])
    clerk_module.reset() assert(not pins[54] and recalls[#recalls].ms == 0)
    switch_clerk() assert(bodies[12].record == bar)
    tick(staffed) switch_clerk() assert(not bodies[12])
    local before = #recalls
    bar.group_id = 55
    tick({}) assert(#recalls == before and not pins[55]) -- never release a pin by an unrelated or reused squad ID
    tick({}, 3000) switch_clerk() assert(bodies[12].record == bar) -- orphaned pins expire without save changes
    bar.group_id = 54
    tick(staffed) switch_clerk() assert(not bodies[12])
    map = "l02_garbage"
    tick(staffed) assert(not pins[54] and recalls[#recalls].ms == 0)
    switch_clerk() assert(bodies[12].record == bar)

    map = "l05_bar"
    tick(staffed) switch_clerk()
    local deadline = pins[54]
    reject = true
    local before_renewal = #recalls
    tick(staffed, 1000) switch_clerk()
    assert(#recalls == before_renewal + 1 and pins[54] == deadline and not bodies[12],
        "a refused renewal changed the engine pin")
    reject = false
    tick(staffed, 1) switch_clerk()
    assert(#recalls == before_renewal + 2 and pins[54] == now + 3000 and not bodies[12],
        "a refused renewal delayed the retry")

    map_server = false
    local before_cleanup = #recalls
    clerk_module.reset()
    tick({}, 2999) switch_clerk()
    assert(#recalls == before_cleanup and not bodies[12], "map loss tried to write or lifted the pin early")
    tick({}, 1) switch_clerk()
    assert(bodies[12].record == bar and bar.inventory == inventory and bar.quest == "offered",
        "map loss prevented pin expiry from restoring the original clerk")
  `);
  console.log('ZoneM clerk coverage passed');
} finally {
  lua.global.close();
}
