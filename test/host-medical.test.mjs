import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';

const source = readFileSync(new URL('../dedicated/zonem_host.script', import.meta.url), 'utf8');
const fixture = String.raw`
    local objects, server_objects, definitions = {}, {}, {}
    releases = {}
    callbacks = {}
    db = {actor = {id = function() return 0 end}, storage = {}}
    level = {object_by_id = function(id) return objects[id] end}
    ini_sys = {
        r_string_ex = function(_, section, key) assert(key == 'class'); return definitions[section].class end,
        r_bool_ex = function(_, section, key) assert(key == 'quest_item'); return definitions[section].quest end,
    }
    utils_item = {is_degradable = function(_, section) return definitions[section].degradable end}
    function IsStalker(object) return object.kind == 'stalker' end
    function IsMonster(object) return object.kind == 'mutant' end
    function RegisterScriptCallback(name, fn) callbacks[name] = fn end
    function alife_object(id) return server_objects[id] end
    function alife_release(server)
        releases[#releases + 1] = server.id
        if server.on_release then server.on_release() end
        return not server.refused
    end
    function se_load_var() end
    function se_save_var() end
    function load_var(body, name) return body[name] end
    function save_var(body, name, value) body[name] = value end

    function corpse(id, kind)
        local body = {
            kind = kind or 'stalker',
            id = function() return id end,
            name = function() return 'body_' .. id end,
            alive = function(self) return self.living == true end,
            inventory = {},
            iterate_inventory = function(self, visitor, owner)
                assert(self == owner)
                for _, item in ipairs(self.inventory) do visitor(owner, item) end
            end,
        }
        objects[id], db.storage[id] = body, {}
        return body
    end

    function add(body, id, section, options)
        local data = options or {}
        local native = {
            id = function() return id end,
            section = function() return section end,
            condition = function(self) return self.durability or 1 end,
            parent = function(self) return self.owner end,
            is_ammo = function() return data.class == 'AMMO_S' end,
            ammo_get_count = function() return data.rounds end,
            is_weapon = function() return data.class == 'WP_PM' end,
            get_ammo_in_magazine = function() return data.rounds end,
            get_remaining_uses = function(self)
                self.reads = self.reads + 1
                if self.read_uses then return self:read_uses() end
                return self.uses
            end,
            uses = data.uses, durability = data.condition, owner = body, reads = 0,
        }
        local server = {id = id, parent_id = body:id()}
        objects[id], server_objects[id] = native, server
        definitions[section] = {class = data.class or 'II_FOOD', quest = data.quest, degradable = data.degradable}
        body.inventory[#body.inventory + 1] = native
        return native, server
    end

    host = assert(loadstring(source .. '\nreturn {items=body_items, release=body_release, serve=serve, commands=commands, prepare=prepare_search, wire=function(read,lookup,reply) read_file=read;worker_lookup=lookup;respond=reply end}'))()
    function by_section(body)
        local rows = {}
        for _, row in ipairs(host.items(body)) do rows[row.section] = row end
        return rows
    end
    function offered(wire, section)
        for token, name in wire:gmatch(' ([im]%-%d+%-%d+),([%w_]+),[^ ]+') do
            if name == section then return token end
        end
    end
`;

async function scenario(script) {
  const lua = await Lua.create();
  try {
    lua.ctx.source = source;
    await lua.doString(fixture);
    await lua.doString(script);
  } finally {
    lua.global.close();
  }
}

test('stock kits expose one or two native doses and ordinary loot retains its existing wire units', async () => {
  await scenario(`
    local body = corpse(1)
    local medkit = add(body, 101, 'medkit', {uses=1, condition=0.5})
    add(body, 102, 'medkit_army', {uses=2})
    add(body, 103, 'medkit_scientic', {uses=1})
    local bandage = add(body, 104, 'bandage', {uses=2})
    add(body, 105, 'ammo_9x18_fmj', {class='AMMO_S', rounds=12})
    add(body, 106, 'wpn_pm', {class='WP_PM', rounds=6})
    add(body, 107, 'stock_quest_item', {quest=true})
    add(body, 108, 'nondegradable_food', {condition=0.5})
    local rows = by_section(body)
    assert(rows.medkit.ammo == 1 and rows.medkit.count == 1 and rows.medkit.condition == 0.5)
    assert(rows.medkit_army.ammo == 2 and rows.medkit_scientic.ammo == 1)
    assert(rows.ammo_9x18_fmj.ammo == 12 and rows.wpn_pm.ammo == 6 and rows.bandage.ammo == 0)
    local wire = host.serve('inspect', body, '-')
    assert(wire:find(rows.medkit.token .. ',medkit,1,0.5,1', 1, true))
    assert(wire:find(rows.medkit_army.token .. ',medkit_army,1,1,2', 1, true))
    assert(wire:find(rows.medkit_scientic.token .. ',medkit_scientic,1,1,1', 1, true))
    assert(not offered(wire, 'wpn_pm') and not offered(wire, 'stock_quest_item') and not offered(wire, 'nondegradable_food'))
    assert(host.serve('claim', body, rows.medkit.token) == 'item medkit 1 0.5 1')
    assert(host.serve('claim', body, rows.medkit_army.token) == 'item medkit_army 1 1 2')
    assert(host.serve('claim', body, rows.medkit_scientic.token) == 'item medkit_scientic 1 1 1')
    assert(host.serve('claim', body, rows.ammo_9x18_fmj.token) == 'item ammo_9x18_fmj 1 1 12')
    assert(host.serve('claim', body, rows.bandage.token) == 'item bandage 1 1 0')
    assert(medkit.reads > 1 and bandage.reads == 0 and #releases == 5)
  `);
});

test('invalid, missing and throwing native dose getters leave kits unlisted and unconsumed', async () => {
  await scenario(`
    local body = corpse(1)
    for i, invalid in ipairs({0, 3, -1, 1.5, '1', false, 0/0, math.huge}) do
        add(body, i + 100, 'medkit', {uses=invalid})
    end
    add(body, 201, 'medkit_army')
    local no_api = add(body, 202, 'medkit_scientic', {uses=2})
    no_api.get_remaining_uses = nil
    local throwing = add(body, 203, 'medkit_scientic', {uses=2})
    throwing.read_uses = function() error('native object unavailable') end
    assert(#host.items(body) == 0 and host.serve('inspect', body, '-') == 'none')
    assert(host.serve('claim', body, 'i-101-1') == 'none')
    assert(#releases == 0)
  `);
});

test('a changed dose or condition invalidates the exposed token before native release', async () => {
  await scenario(`
    local body = corpse(1)
    local kit = add(body, 101, 'medkit', {uses=2})
    local first = offered(host.serve('inspect', body, '-'), 'medkit')
    kit.uses = 1
    assert(host.serve('claim', body, first) == 'none' and #releases == 0)
    local second = offered(host.serve('inspect', body, '-'), 'medkit')
    assert(second and second ~= first)
    kit.durability = 0.75
    assert(host.release(body, second) == nil and #releases == 0)
    local third = offered(host.serve('inspect', body, '-'), 'medkit')
    assert(third and third ~= second)

    -- Allow the claim scan to see the old dose, then change it at release.
    local read_at = kit.reads
    kit.read_uses = function(self) return self.reads == read_at + 1 and 1 or 0 end
    assert(host.serve('claim', body, third) == 'none' and #releases == 0)
    kit.read_uses, kit.uses = nil, 1
    assert(host.serve('claim', body, third) == 'none')
    local fresh = offered(host.serve('inspect', body, '-'), 'medkit')
    assert(fresh and fresh ~= third)
    assert(host.serve('claim', body, fresh) == 'item medkit 1 0.75 1')
    assert(host.serve('claim', body, fresh) == 'none' and #releases == 1)
  `);
});

test('a medical token is corpse-owned and can grant only after a successful release', async () => {
  await scenario(`
    local first, second = corpse(1), corpse(2)
    local native, server = add(first, 101, 'medkit_army', {uses=2})
    add(second, 201, 'medkit_army', {uses=2})
    local token = by_section(first).medkit_army.token
    assert(by_section(second).medkit_army.token ~= token)
    assert(host.release(second, token) == nil and #releases == 0)
    native.owner = second
    assert(host.release(first, token) == nil and #releases == 0)
    native.owner = first
    token = by_section(first).medkit_army.token
    server.parent_id = second:id()
    assert(host.release(first, token) == nil and #releases == 0)
    server.parent_id = first:id()
    token = by_section(first).medkit_army.token
    first.living = true
    assert(host.release(first, token) == nil and #releases == 0)
    first.living = false

    server.on_release = function() assert(host.release(first, token) == nil) end
    server.refused = true
    assert(host.release(first, token) == nil and #releases == 1)
    server.refused = false
    local row = assert(host.release(first, token))
    assert(row.ammo == 2 and row.token == token and #releases == 2)
    assert(host.release(first, token) == nil and #host.items(first) == 0 and #releases == 2)
  `);
});

test('virtual loot cannot stand in for native medical doses', async () => {
  await scenario(`
    local body = corpse(1, 'mutant')
    body.loot = {medkit = {count=1}, mutant_part = {count=1}}
    local rows = by_section(body)
    assert(rows.medkit == nil and rows.mutant_part.ammo == 0)
    assert(host.release(body, 'm-1-1') == nil)
    assert(body.loot.medkit.count == 1 and #releases == 0)
  `);
});

test('native medical results still enforce the stock class and quest filter', async () => {
  await scenario(`
    local body = corpse(1)
    add(body, 101, 'medkit', {uses=2, quest=true})
    add(body, 102, 'medkit_army', {uses=2, class='II_ATTCH'})
    add(body, 103, 'medkit_scientic', {uses=2})
    local rows = by_section(body)
    local wire = host.serve('inspect', body, '-')
    assert(not offered(wire, 'medkit') and not offered(wire, 'medkit_army'))
    assert(offered(wire, 'medkit_scientic') == rows.medkit_scientic.token)
    assert(host.serve('claim', body, rows.medkit.token) == 'none')
    assert(host.serve('claim', body, rows.medkit_army.token) == 'none' and #releases == 0)
  `);
});

test('stock first search waits for native attachments and does not reroll an empty body or repeated inspect', async () => {
  await scenario(`
    local victim=corpse(11)
    local markers, calls, replies={},0,{}
    function se_load_var(id,name,key)
        assert(name=='body_'..id and key=='death_dropped')
        return markers[id]
    end
    death_manager={create_release_item=function(obj)
        calls=calls+1
        assert(obj==victim and not markers[obj:id()])
        markers[obj:id()]=true
    end}
    local line='1 inspect e11_2 -\\n'
    host.wire(function() return line end, function() return victim end,
        function(reply) replies[#replies+1]=reply end)
    host.commands(100)
    host.commands(180)
    assert(calls==1 and #replies==0)
    add(victim,23,'ammo_9x18_fmj',{class='AMMO_S',rounds=3})
    host.commands(260)
    assert(offered(replies[1],'ammo_9x18_fmj'))
    line='2 inspect e11_2 -\\n'
    host.commands(340)
    assert(calls==1 and replies[1]:sub(2)==replies[2]:sub(2))
    victim=corpse(12)
    line='3 inspect e12_2 -\\n'
    host.commands(430)
    host.commands(600)
    assert(calls==2 and replies[3]=='3 none')
    line='4 inspect e12_2 -\\n'
    host.commands(680)
    assert(calls==2 and replies[4]=='4 none')
    victim=corpse(13)
    line='5 inspect e13_2 -\\n'
    host.commands(780)
    victim=corpse(14)
    host.commands(950)
    assert(calls==3 and replies[5]=='5 error')
    victim.living=true
    assert(not host.prepare(victim))
    assert(not host.prepare(corpse(15,'mutant')))
    assert(calls==3)
  `);
});

test('a failing native first search cannot reroll partially prepared loot', async () => {
  await scenario(`
    local body=corpse(21)
    local calls=0
    death_manager={create_release_item=function() calls=calls+1;error('aborted') end}
    assert(not pcall(host.prepare,body))
    assert(not pcall(host.prepare,body))
    assert(calls==1)
  `);
});
