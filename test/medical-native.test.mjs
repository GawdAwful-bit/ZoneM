import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {Lua} from 'wasmoon-lua5.1';

const client=readFileSync(new URL('../client/gamedata/scripts/zonem.script',import.meta.url),'utf8');
const fragment=client.split('local medical=(function()')[1].split('end)()')[0];
const mocks = `
  medical = assert(loadstring(fragment))()
  function fixture()
    local f = { now=0, fresh=true, calls={}, inventory={}, entities={}, spawned={}, seq=100 }
    local actor = {
      id=function() return 0 end,
      alive=function() return not f.dead end,
      iterate_inventory=function(_, fn)
        f.iterating = true
        for _, item in pairs(f.inventory) do fn(nil, item) end
        f.iterating = false
      end,
    }
    db = {actor=actor}
    function alife() return true end
    function time_global() return f.now end
    function alife_object(id) return f.entities[id] end
    function system_ini() return {
      section_exist=function() return true end,
      r_string=function() return 'II_FOOD' end,
      r_bool=function() return true end,
      r_u32=function() return f.bad_config and 3 or 2 end,
    } end
    function IsItem() return 2 end
    function f.item(section, count, approved)
      f.seq=f.seq+1
      local id=f.seq
      local item={ count=count, id=function() return id end, section=function() return section end,
        get_max_uses=function() return 2 end, get_remaining_uses=function(self) return self.count end }
      local entity={ id=id, parent_id=0, section_name=function() return section end,
        name=function() return section..'_'..id end }
      f.entities[id]=entity
      if approved then f.spawned[#f.spawned+1]={item=item, entity=entity, wanted=approved}
      else f.inventory[id]=item end
      return item, entity
    end
    function alife_create_item(section, owner, data)
      assert(not f.iterating and owner==actor and (data.uses==1 or data.uses==2))
      f.calls[#f.calls+1]={section=section, uses=data.uses}
      local _, entity=f.item(section, 2, data.uses)
      if f.spawn_error then error('native exception after allocating the object') end
      if f.spawn_nil then return nil end
      return entity
    end
    function f.publish(n, settle)
      local grant=f.spawned[n]
      f.inventory[grant.entity.id]=grant.item
      if settle then grant.item.count=grant.wanted end
    end
    f.restore=medical.new_medical_restore(function(candidate) return f.fresh and candidate==actor end)
    return f
  end
  function doses(basic, army, scientific)
    return {medkit=basic, medkit_army=army, medkit_scientic=scientific}
  end
  function expect(restore, approved, success, reason)
    local ok, status=restore(approved)
    assert(ok==success and status==reason, tostring(ok)..' / '..tostring(status))
  end
`;

async function run(body) {
  const lua = await Lua.create();
  try {
    lua.ctx.fragment = fragment;
    await lua.doString(mocks + body);
  } finally {
    lua.global.close();
  }
}

test('zero approved stock is verified without granting anything', async () => {
  await run(`
    local f=fixture()
    f.item('medkit_script',1)
    f.item('device_pda_1',1)
    expect(f.restore,doses(0,0,0),true,nil)
    expect(f.restore,doses(0,0,0),true,'already-applied')
    expect(f.restore,doses(1,0,0),nil,'fresh-restore-already-complete')
    assert(#f.calls==0)
    local native=medical.medical_inventory()
    assert(native.medkit==0 and native.medkit_army==0 and native.medkit_scientic==0)
  `);
});

test('all stock variants are granted by explicit remaining uses with one unverified kit at a time', async () => {
  await run(`
    local f=fixture()
    local target=doses(3,2,1)
    expect(f.restore,target,nil,'pending')
    assert(#f.calls==1 and f.calls[1].section=='medkit' and f.calls[1].uses==2)
    expect(f.restore,target,nil,'pending')
    assert(#f.calls==1)
    f.publish(1,true)
    expect(f.restore,target,nil,'pending')
    assert(#f.calls==2 and f.calls[2].section=='medkit' and f.calls[2].uses==1)
    f.publish(2,false)
    assert(medical.medical_inventory().medkit==4)
    expect(f.restore,target,nil,'pending')
    assert(#f.calls==2)
    f.publish(2,true)
    expect(f.restore,target,nil,'pending')
    assert(#f.calls==3 and f.calls[3].section=='medkit_army' and f.calls[3].uses==2)
    f.publish(3,true)
    expect(f.restore,target,nil,'pending')
    assert(#f.calls==4 and f.calls[4].section=='medkit_scientic' and f.calls[4].uses==1)
    f.publish(4,true)
    expect(f.restore,target,true,nil)
    local verified=medical.medical_inventory()
    assert(verified.medkit==3 and verified.medkit_army==2 and verified.medkit_scientic==1)
    f.inventory[f.spawned[4].entity.id]=nil
    expect(f.restore,target,true,'already-applied')
    assert(medical.medical_inventory().medkit_scientic==0 and #f.calls==4)
  `);
});

test('partial failure after an earlier verified grant never repeats creation on reentry', async () => {
  await run(`
    for _, mode in ipairs({'spawn_error','spawn_nil'}) do
      local f=fixture()
      local target=doses(3,0,0)
      expect(f.restore,target,nil,'pending')
      f.publish(1,true)
      f[mode]=true
      expect(f.restore,target,nil,'native-grant-uncertain')
      assert(#f.calls==2 and #f.spawned==2)
      f[mode]=false
      f.publish(2,true)
      expect(f.restore,target,nil,'native-grant-uncertain')
      assert(#f.calls==2)
    end
  `);
});

test('timeouts, wrong ownership and unexpected items do not authorize replacement grants', async () => {
  await run(`
    local target=doses(1,0,0)
    local f=fixture()
    expect(f.restore,target,nil,'pending')
    f.now=5000
    expect(f.restore,target,nil,'native-grant-timeout')
    f.publish(1,true)
    expect(f.restore,target,nil,'native-grant-timeout')
    assert(#f.calls==1)

    f=fixture()
    expect(f.restore,target,nil,'pending')
    f.publish(1,true)
    f.spawned[1].entity.parent_id=9
    expect(f.restore,target,nil,'native-owner-mismatch')
    assert(#f.calls==1)

    f=fixture()
    expect(f.restore,target,nil,'pending')
    f.item('medkit',1)
    expect(f.restore,target,nil,'unexpected-native-kit')
    assert(#f.calls==1)
  `);
});

test('changing a verified kit during a later grant halts the entire fresh restore', async () => {
  await run(`
    local target=doses(3,2,0)
    local f=fixture()
    expect(f.restore,target,nil,'pending')
    f.publish(1,true)
    expect(f.restore,target,nil,'pending')
    assert(#f.calls==2)
    f.spawned[1].item.count=1
    f.publish(2,true)
    expect(f.restore,target,nil,'verified-kit-changed')
    f.spawned[1].item.count=2
    expect(f.restore,target,nil,'verified-kit-changed')
    assert(#f.calls==2)
  `);
});

test('fresh scope, layout, explicit balances and a genuinely empty medical inventory are required', async () => {
  await run(`
    local f=fixture()
    expect(f.restore,{},nil,'invalid-approved-doses')
    expect(f.restore,doses(-1,0,0),nil,'invalid-approved-doses')
    expect(f.restore,doses(0,0,4097),nil,'invalid-approved-doses')
    local unknown=doses(0,0,0); unknown.medkit_script=1
    expect(f.restore,unknown,nil,'invalid-approved-doses')
    local target=doses(1,0,0)
    f.fresh=false
    expect(f.restore,target,nil,'fresh-player-gate-closed')
    f.fresh=true
    f.bad_config=true
    expect(f.restore,target,nil,'unexpected-stock-layout')
    f.bad_config=false
    local item=f.item('medkit',0)
    expect(f.restore,target,nil,'expected-empty-native-medical-inventory')
    f.inventory[item:id()]=nil
    expect(f.restore,target,nil,'expected-empty-native-medical-inventory')
    assert(#f.calls==0)

    f=fixture()
    expect(f.restore,target,nil,'pending')
    f.fresh=false
    expect(f.restore,target,nil,'fresh-player-context-changed')
    f.fresh=true
    expect(f.restore,target,nil,'fresh-player-context-changed')
    assert(#f.calls==1)

    f=fixture()
    expect(f.restore,target,nil,'pending')
    expect(f.restore,doses(2,0,0),nil,'approved-snapshot-changed')
    expect(f.restore,target,nil,'approved-snapshot-changed')
    assert(#f.calls==1)
  `);
});
