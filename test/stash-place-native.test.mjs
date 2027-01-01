import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { parseNativeStashOwner, planNativeStashPlacement } from '../harness/stash-place-native.mjs';

const request = 'a'.repeat(32);
const challenge = 'b'.repeat(32);
const generation = '11111111-1111-4111-8111-111111111111';
const expected = {request,challenge,generation};
const frame = `PLACE1 ${challenge} ${generation} l01_escape 1.25 0 -2.2e1 1 1 1 0\n`;

test('native placement requires explicit live opt-in and a fresh directory outside the source', t => {
  const root = mkdtempSync(join(process.cwd(),'.stash-place-native-test-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const source = join(root,'source'), destination = join(root,'output');
  mkdirSync(source);
  assert.throws(()=>planNativeStashPlacement({source,destination}),/--live/);
  assert.throws(()=>planNativeStashPlacement({source,destination:join(source,'bad'),live:true}),/outside/);
  assert.deepEqual(planNativeStashPlacement({source,destination,live:true}),{game:source,root:destination});
  mkdirSync(destination);
  assert.throws(()=>planNativeStashPlacement({source,destination,live:true}),/new run directory/);
});

test('the owner frame requires an exact generation, challenge and complete native output', () => {
  const intent = `stash-intent ${request} 0 21 itm_backpack0021`;
  assert.deepEqual(parseNativeStashOwner(`${frame}${intent}\nEND\n`,expected),{
    position:{level:'l01_escape',x:1.25,y:0,z:-22},count:1,matched:true,pressed:true,placed:0,row:intent,
  });
  assert.equal(parseNativeStashOwner(`${frame}${intent}\nEND`,expected),undefined);
  assert.equal(parseNativeStashOwner(frame+'END\n',{...expected,generation:'22222222-2222-4222-8222-222222222222'}),undefined);
  assert.throws(()=>parseNativeStashOwner(frame.replace('1.25','NaN')+'END\n',expected),/evidence/);
  assert.throws(()=>parseNativeStashOwner(frame+'stash-ack '+challenge+'\nEND\n',expected),/frame/);
});

test('the Lua driver calls the real managed dialog entry for only the tagged, parented bag', async t => {
  const lua = await Lua.create();
  t.after(()=>lua.global.close());
  lua.ctx.driver = readFileSync(new URL('../harness/stash-place-native.script',import.meta.url),'utf8');
  lua.ctx.managed = readFileSync(new URL('../client/gamedata/scripts/zonem_stash.script',import.meta.url),'utf8');
  Object.assign(lua.ctx,{request,challenge,generation});
  await lua.doString(String.raw`
    local function load(source)
        local namespace = setmetatable({}, {__index=_G})
        assert(setfenv(assert(loadstring(source)), namespace))()
        return namespace
    end
    USE_MARSHAL = true
    local files, updates = {}, {}
    local prefix = 'zonem/stash-place-native-'
    function getFS() return {update_path=function(_, _, path) return path end} end
    io = {open=function(path, mode)
        if mode == 'rb' and files[path] then
            return {read=function() return files[path] end,close=function() return true end}
        elseif mode == 'wb' then
            return {write=function(_, ...) files[path]=table.concat({...}); return true end,close=function() return true end}
        end
    end}
    function RegisterScriptCallback(name, fn) updates[name] = fn end
    function UnregisterScriptCallback(name) updates[name] = nil end
    local actor = {id=function() return 0 end, alive=function() return true end,
        position=function() return {x=1,y=0,z=-22} end,get_current_holder=function() end}
    local entity={id=21,parent_id=7,name=function() return 'itm_backpack0021' end,section_name=function() return 'itm_backpack' end}
    local bag={id=function() return 21 end,name=entity.name,section=entity.section_name,parent=function() return actor end}
    actor.iterate_inventory=function(_, fn) if bag then fn(nil,bag) end end
    db={actor=actor}
    function alife() return {object=function(_,id) if id==21 then return entity end end} end
    level={name=function() return 'l01_escape' end,object_by_id=function(id) if id==21 then return bag end end}
    local opens, closes, notices = 0,0,0
    game={translate_string=function(key) return key end}
    actor_menu={set_msg=function(_, key) assert(key=='st_stash_created'); notices=notices+1 end}
    item_backpack={UICreateStash={OnAccept=function() error('Fallback stock mutation must stay blocked') end},
        actor_on_item_use=function() end}
    function item_backpack.func_stash(value)
        assert(value==bag); opens=opens+1
        item_backpack.GUI=setmetatable({id=21,section='itm_backpack',IsShown=function() return true end,
            Close=function() closes=closes+1 end},{__index=item_backpack.UICreateStash})
    end
    zonem_stash=load(managed)
    load(driver).on_game_start()
    local scope='stash-session '..generation..' '..string.rep('a',32)..' 22222222-2222-4222-8222-222222222222 l01_escape'
    function command(nonce, gesture, extra)
        files[prefix..'input.txt']='PLACE1 '..nonce..' '..generation..' 21 itm_backpack0021 '..gesture..'\n'..
            generation..' 0 0 0 0\n'..scope..'\n'..(extra and extra..'\n' or '')..'END\n'
        updates.actor_on_update()
        return files[prefix..'output.txt']
    end
    assert(not command(challenge,'1'))
    files[prefix..'test.flag']=request..'\n'
    local realLevel = level.name
    level.name = function() return 'fake_start' end
    assert(not command(challenge,'1') and opens==0)
    level.name = realLevel
    assert(command(challenge,'1'):match(' 1 0 0 0\nEND\n$'))
    assert(opens==0)
    entity.parent_id=0
    assert(command(string.rep('c',32),'1'):find('stash-intent '..request..' 0 21 itm_backpack0021',1,true))
    assert(opens==1 and closes==1)
    assert(command(string.rep('d',32),'1'):find('stash-intent',1,true))
    assert(opens==1 and notices==0)
    entity,bag=nil,nil
    local lot='33333333-3333-4333-8333-333333333333'
    assert(command(string.rep('e',32),'0','stash-arm '..request..' 0 21 itm_backpack0021 '..lot..' 0'):
        find('stash-payload '..request..' '..lot..' 0',1,true))
    local row='stash-result '..request..' placed '..string.rep('a',32)..' l01_escape '..lot..' 0 1 0 -22'
    assert(command(string.rep('f',32),'0',row):find('stash-ack '..request,1,true))
    assert(command(string.rep('0',32),'0',row):find('stash-ack '..request,1,true))
    assert(notices==1)
  `);
});
