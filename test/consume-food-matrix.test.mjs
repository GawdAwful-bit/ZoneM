import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { singleUseFood } from '../src/food.mjs';
import { parseConsumeReply, parseFoodOffer, renderConsumeProbe, runConsumeLive } from '../harness/consume-live.mjs';

test('matrix mode requires online authorization and section-bound offers and replies', async () => {
  await assert.rejects(runConsumeLive({ allFoods: true, live: true }), /requires --online/);
  const key = '52b41f76-af99-4ebe-96a4-ab0d53052b93';
  const nonce = 'a'.repeat(32), token = 'b'.repeat(32);
  const offer = key + ' 0 0 0 0\nu chocolate_p ' + token + '\nEND\n';
  assert.deepEqual(parseFoodOffer(offer,'chocolate_p'), { key,token });
  assert.equal(parseFoodOffer(offer,'chocolate'),undefined);
  assert.equal(parseFoodOffer(offer.replace('\nEND','\nu chocolate_p malformed\nEND'),'chocolate_p'),undefined);
  const reply = 'CONSUME2 ' + nonce + ' chocolate_p\nONLINE 0 21 chocolate_p0021 1 0 ' + token + ' 1\nEND\n';
  assert.equal(parseConsumeReply(reply,nonce,'chocolate_p').token,token);
  assert.equal(parseConsumeReply(reply,nonce,'nuts'),undefined);
  assert.equal(parseConsumeReply(reply,nonce),undefined);
});

test('the Lua gate and probe use each reviewed food once and respect stock veto and effect pacing', async () => {
  const lua = await Lua.create();
  const client = readFileSync(new URL('../client/gamedata/scripts/zonem.script',import.meta.url),'utf8');
  const food = client.slice(client.indexOf('local native_food ='),client.indexOf('local scene_interval ='));
  const eligible = /local eligible = \{([^}]+)\}/.exec(food)?.[1];
  assert.deepEqual([...eligible.matchAll(/([a-z0-9_]+)=true/g)].map(match => match[1]),singleUseFood);
  try {
    await lua.doString(renderConsumeProbe());
    await lua.doString(String.raw`
local sections = {${singleUseFood.map(section => '"' + section + '"').join(',')}}
local files,hooks = {},{}
local scene_key,downed = "52b41f76-af99-4ebe-96a4-ab0d53052b93",false
local output,command = "zonem/consume-live-output.txt","zonem/consume-live-command.txt"
local snapshot,native = "zonem/scene.txt","zonem/native.txt"
local clock,seq,uses,stock_veto = 100,0,0,false
local item,entity,online,held
local actor = {id=function() return 0 end,alive=function() return true end}
actor.iterate_inventory=function(_,fn) if held then fn(nil,item) end end
actor.eat=function(_,object) assert(object==item); uses=uses+1; hooks.actor_on_item_use(item) end
db={actor=actor}
alife=function() return {object=function(_,id) if item and id==item:id() then return entity end end} end
level={name=function() return "l01_escape" end,object_by_id=function(id) if item and id==item:id() then return online end end}
time_global=function() return clock end
RegisterScriptCallback=function(name,fn) hooks[name]=fn end
getFS=function() return {update_path=function(_,_,path) return path end} end
io.open=function(path,mode)
    if mode=="rb" and not files[path] then return end
    return {read=function() return files[path] end,close=function() return true end,
        write=function(_,...) files[path]=table.concat({...});return true end}
end
printf=function(...) error(string.format(...)) end
_G.CInventory__eat=function() return not stock_veto end
local function read_file(name) return files["zonem/" .. name] end
${food}
local function scene(row)
    files[snapshot]=scene_key.." 0 0 0 0\n"..row.."\nEND\n"
    native_food.step(files[snapshot],clock)
end
local function update()
    seq=seq+1
    files[native]=scene_key.." "..seq.." 1 - 0 0\nEND\n"
    hooks.actor_on_update()
end
local function command_for(index,section,body)
    local nonce=string.format("%032x",index)
    files[output]=nil
    files[command]="CONSUME2 "..nonce.." "..section.." "..body.."\nEND\n"
    update()
end
local function item_for(section,id)
    local name=section.."_"..id
    item={id=function() return id end,name=function() return name end,section=function() return section end,
        parent=function() return actor end,get_remaining_uses=function() return 1 end}
    entity={parent_id=0,name=item.name,section_name=item.section}
    online,held=item,true
end
local function pending()
    local lines={}
    native_food.append(lines,{items={}})
    return lines[1]
end
files["zonem/test.flag"]=""
files["zonem/replica.txt"]="client"
files["zonem/link.txt"]="online"
on_game_start()

item_for("mre",1)
scene("u mre "..string.rep("e",32))
assert(_G.CInventory__eat(item)==true and not pending() and uses==0)
command_for(1,"mre","online 1 mre_1 "..string.rep("e",32).." "..scene_key)
assert(files[output]==nil)

for i,section in ipairs(sections) do
    local token=string.format("%032x",100+i)
    local id=i+20
    item_for(section,id)
    scene("u "..section.." "..token.."junk")
    assert(_G.CInventory__eat(item)==true and not pending())
    scene("u "..section.." "..token)
    stock_veto=true
    assert(_G.CInventory__eat(item)==false and not pending())
    stock_veto=false
    command_for(200+i,section,"online "..id.." "..item:name().." "..token.." "..scene_key)
    update()
    if i>1 then
        assert(not pending() and uses==i-1)
        clock=clock+10001
        scene("u "..section.." "..token)
        update()
        update()
    end
    assert(pending()=="u "..token and uses==i-1)
    scene("U "..token.." 1")
    assert(uses==i and not pending())
    scene("U "..token.." 1")
    assert(uses==i)
    clock=clock+1
    held=false
    update()
    assert(files[output]==nil)
    online=nil
    update()
    assert(files[output]==nil)
    entity=nil
    update()
    assert(files[output]:find("ONLINE 0 "..id.." "..item:name().." 1 0 "..token.." 1",1,true))
    command_for(300+i,section,"sample - -")
    assert(files[output]:find("SAMPLE 0 0 - -",1,true))
end
hooks.actor_on_item_use(item)
command_for(499,sections[#sections],"sample - -")
assert(files[output]:find("DENIED",1,true))
`);
  } finally {
    lua.global.close();
  }
});
