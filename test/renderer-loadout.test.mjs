import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { inspectModel } from '../harness/renderer-loadout-audit.mjs';

const source = readFileSync(new URL('../client/gamedata/scripts/zonem_loadout.script', import.meta.url), 'utf8');
const mocks = String.raw`
local meshes = {}
local reads = 0
function getFS()
    return {exist=function(_,root,path)
        assert(root=='$game_meshes$')
        reads=reads+1
        return meshes[path]
    end}
end
local function gun()
    local object = {visible={[4]=true,[5]=true,[3]=true},writes=0, bone_calls=0,
        bones={wpn_scope=4,wpn_silencer=5,wpn_launcher=3}}
    function object:bone_id(name) self.bone_calls=self.bone_calls+1;return self.bones[name] or 65535 end
    function object:bone_visible(id) return self.visible[id] end
    function object:set_bone_visible(id, value, recursive)
        assert(self.visible[id]~=nil and recursive==true)
        self.visible[id],self.writes=value,self.writes+1
    end
    return object
end
`;

async function withLua(check) {
  const lua = await Lua.create();
  try {
    return await lua.doString(`${source}\n${mocks}\n${check}`);
  } finally {
    lua.global.close();
  }
}

test('exact stock outfit and weapon sections resolve only to present local assets', () => withLua(String.raw`
    local novice=[[actors\stalker_neutral\stalker_neutral_1]]
    local clear_sky=[[actors\stalker_nebo\stalker_nebo_r]]
    local plain=[[dynamics\weapons\wpn_ak74\wpn_ak74]]
    meshes[novice..'.ogf']=true
    meshes[clear_sky..'.ogf']=true
    meshes[plain..'_1p29_sk3.ogf']=true
    meshes[plain..'_sk2.ogf']=true
    assert(outfit_model('novice_outfit_camo')==novice)
    assert(outfit_model('cs_novice_outfit')==clear_sky)
    assert(outfit_model('stalker_outfit')==nil)
    assert(weapon_spec('wpn_ak74')==nil)
    local alt=weapon_spec('wpn_ak74_alt_1p29')
    assert(alt.model==plain..'_1p29_sk3' and alt.optic=='1p29' and alt.slot==2 and alt.pitch==0)
    assert(alt.offset[1]==-0.026 and alt.offset[2]==-0.175 and alt.offset[3]==0)
    local pso=weapon_spec('wpn_ak74_modern_ps01')
    assert(pso.model==plain..'_sk2' and pso.optic=='ps01')
    local before=reads
    assert(outfit_model('../novice_outfit')==nil and weapon_spec('wpn_ak74_old_kobra')==nil)
    assert(outfit_model({})==nil and weapon_spec(plain)==nil and reads==before)
`));

test('reacquiring a native gun never invokes an unsupported wrapper equality operator', () => withLua(`
    local native={__eq=function() error('no equality binding') end}
    local first, second=setmetatable(gun(),native),setmetatable(gun(),native)
    local state={section='wpn_ak74'}
    assert(sync_weapon_addons(first,state,'wpn_ak74',0))
    assert(sync_weapon_addons(second,state,'wpn_ak74',0))
    assert(second.writes==3 and not second.visible[4] and not second.visible[5] and not second.visible[3])
`));

test('plain rifles hide embedded equipment and scope forms distinguish a bone from baked geometry', () => withLua(`
    local item=gun()
    local state={section='wpn_ak74'}
    local ok, mask=sync_weapon_addons(item,state,'wpn_ak74',nil)
    assert(ok and mask==0 and item.writes==3)
    assert(not item.visible[4] and not item.visible[5] and not item.visible[3])
    assert(sync_weapon_addons(item,state,'wpn_ak74_alt',7) and item.writes==3)
    assert(item.bone_calls==3)
    assert(weapon_mask('wpn_ak74','wpn_ak74',1)==0)
    assert(weapon_mask('wpn_ak74','wpn_ak74',7,false)==2)
    assert(weapon_mask('wpn_ak74','wpn_ak74',4,true)==4)
    assert(weapon_mask('wpn_ak74','wpn_ak74',4)==4)
    assert(weapon_mask('wpn_ak74','wpn_ak74',4,'unknown')==0)
    assert(weapon_mask('wpn_ak74','wpn_ak74',8)==0 and weapon_mask('wpn_ak74','wpn_ak74',0/0)==0)
    assert(weapon_mask('wpn_ak74_ps01',nil,nil)==1)
    assert(weapon_mask('wpn_ak74_1p29',nil,nil)==1)
    assert(weapon_mask('wpn_ak74_kobra','wpn_ak74_kobra',1)==0)
    assert(sync_weapon_addons(item,state,'wpn_ak74',2))
    assert(not item.visible[4] and item.visible[5] and not item.visible[3])
    assert(sync_weapon_addons(item,state,'wpn_ak74',0))
    assert(not item.visible[5])
`));

test('a new attachment forces bone setup and rejected native calls cannot cache success', () => withLua(`
    local item, replacement=gun(),gun()
    local state={section='wpn_ak74'}
    assert(sync_weapon_addons(item,state,'wpn_ak74',0))
    assert(sync_weapon_addons(replacement,state,'wpn_ak74',0) and replacement.writes==3)
    local invalid=gun()
    invalid.bones.wpn_scope=invalid.bones.wpn_launcher
    assert(not sync_weapon_addons(invalid,state,'wpn_ak74',0))
    assert(invalid.writes==0 and state.loadout_gun==nil)
    invalid.bones.wpn_scope=65535
    assert(not sync_weapon_addons(invalid,state,'wpn_ak74',0) and invalid.writes==0)
    local failed=gun()
    local setter=failed.set_bone_visible
    failed.set_bone_visible=function() error('setter failed') end
    assert(not sync_weapon_addons(failed,state,'wpn_ak74',0) and state.loadout_mask==nil)
    failed.set_bone_visible=setter
    assert(sync_weapon_addons(failed,state,'wpn_ak74',0) and state.loadout_mask==0)
    failed.set_bone_visible=function() end
    assert(not sync_weapon_addons(failed,state,'wpn_ak74',2) and state.loadout_mask==nil)
`));

test('read-only local inspection reports the exact section, native addon checks and upgrade IDs separately', () => withLua(`
    local item={name='wpn_ak74', gl=false, ids={}}
    item.is_weapon=function() return true end
    item.section=function(self) return self.name end
    item.weapon_is_scope=function() return false end
    item.weapon_is_silencer=function() return false end
    item.weapon_is_grenadelauncher=function(self) return self.gl end
    item.iterate_installed_upgrades=function(self, read)
        for _,id in ipairs(self.ids) do if read(id) then return end end
    end
    local basic=inspect_weapon(item)
    assert(basic.section=='wpn_ak74' and #basic.upgrades==0 and basic.addons==0 and basic.visual_mask==0)
    assert(basic.launcher_upgrade==false and basic.optic==nil)
    item.name, item.ids='wpn_ak74_custom_kobra', {'up_thirda_ak74','up_fiftha_ak74','up_firsta_ak74'}
    local custom=inspect_weapon(item)
    assert(custom.optic=='kobra' and custom.addons==0 and custom.visual_mask==0 and custom.launcher_upgrade)
    assert(table.concat(custom.upgrades,',')=='up_fiftha_ak74,up_firsta_ak74,up_thirda_ak74')
    item.gl=true
    assert(inspect_weapon(item).visual_mask==4)
    item.iterate_installed_upgrades=nil
    assert(inspect_weapon(item).upgrades==nil and inspect_weapon(item).launcher_upgrade==nil)
    item.weapon_is_grenadelauncher=nil
    assert(inspect_weapon(item).addons==nil)
    item.name='wpn_unsupported'
    assert(inspect_weapon(item)==nil)
`));

test('offline OGF inspector rejects broken chunks and reads the actual bone used by an addon surface', () => {
  const dword = (n) => { const result = Buffer.alloc(4); result.writeUInt32LE(n); return result; };
  const chunk = (id, block) => Buffer.concat([dword(id), dword(block.length), block]);
  const bone = (name, parent) => Buffer.concat([Buffer.from(`${name}\0${parent}\0`), Buffer.alloc(60)]);
  const vertices = Buffer.concat([dword(0x12071980), dword(1), Buffer.alloc(56), dword(1)]);
  const child = Buffer.concat([chunk(2, Buffer.from('wpn\\wpn_addon_scope_pso1\0shader\0')), chunk(3, vertices)]);
  const model = Buffer.concat([chunk(1, Buffer.from([4, 10])),
    chunk(13, Buffer.concat([dword(2), bone('wpn_body', ''), bone('wpn_scope', 'wpn_body')])),
    chunk(9, chunk(0, child))]);
  assert.deepEqual(inspectModel(model).addonGeometry, [{ texture: 'wpn_addon_scope_pso1', bones: ['wpn_scope'] }]);
  assert.throws(() => inspectModel(model.subarray(0, -1)), /Invalid OGF chunk/);
});
