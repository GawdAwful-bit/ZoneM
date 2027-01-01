import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { withStashViews } from '../client/stash-view.mjs';

const scope = {worldId:'a'.repeat(32),characterId:randomUUID(),level:'l01_escape',generation:randomUUID()};
const container = {worldId:scope.worldId,level:scope.level,containerId:randomUUID(),revision:3};
const item = {id:randomUUID(),revision:4,section:'bandage',count:1,ammo:0,condition:0.75};
const position = {level:scope.level,x:0,y:0,z:2};
const intent = `stashv-take 2 1 ${container.containerId} 3 ${item.id} 4`;
const data = (row) => `${scope.generation} 1 1 wpn_pm 8 32\n${row ? row+'\n' : ''}END\n`;

function fixture(take) {
  const stash = withStashViews(undefined,{interaction:true,take});
  stash.session(scope);
  function send(row, allowed=true) {
    const frame = {type:'scene'};
    stash.attach(data(row),frame,performance.now(),allowed);
    return frame.stash;
  }
  const result = (action,request,fields) => ({type:'stash-result',action,request,ok:true,...fields});
  assert(stash.receive(result('nearby',send().request,{stashes:[{container,position}]})));
  const view = send(`stashv-use 1 ${container.containerId}`);
  assert(stash.receive(result('view',view.request,{container,position,items:[item]})));
  const taken = {...container,revision:4};
  const moved = {...item,revision:5};
  return {stash,send,result,taken,moved};
}

test('private Take sends exactly one revision-bound request and refreshes after a matched receipt', () => {
  const {stash,send,result,taken,moved} = fixture(true);
  assert(stash.rows().includes('stashv-take-enabled'));
  assert.equal(send(intent.replace(' 3 ',' 2 ')),undefined);
  assert.equal(send(intent.replace(' 2 1 ',' 2 9 ')),undefined);
  const take = send(intent);
  assert.deepEqual(take,{action:'take',request:take.request,containerId:container.containerId,containerRevision:3,itemId:item.id,itemRevision:4});
  assert.equal(send(intent),undefined);
  const receipt = result('take',take.request,{container:taken,item:moved});
  assert.equal(stash.receive({...receipt,request:randomUUID()}),undefined);
  assert.equal(stash.receive({...receipt,replayed:true}),undefined);
  assert.equal(stash.receive({...receipt,item:{...moved,revision:4}}),undefined);
  assert.equal(stash.receive({...receipt,container:{...taken,level:'l02_garbage'}}),undefined);
  assert.equal(stash.receive(receipt).item.id,item.id);
  assert.equal(stash.receive(receipt),undefined);
  const refresh = send(intent);
  assert.equal(refresh.action,'view');
  assert.equal(stash.receive(result('view',refresh.request,{container,position,items:[]})),undefined);
  assert.equal(stash.receive(result('view',refresh.request,{container:taken,position,items:[item]})),undefined);
  assert(stash.receive(result('view',refresh.request,{container:taken,position,items:[]})));
  assert(stash.rows().some(row=>row.startsWith(`stashv-open 2 ${container.containerId} 4 `)));
  assert.notEqual(send(intent)?.action,'take');
});

test('read-only is default and refused or invalidated claims do not project inventory', () => {
  assert.throws(()=>withStashViews(undefined,{take:true}),/Invalid stash interaction/);
  const readonly = fixture();
  assert(!readonly.stash.rows().includes('stashv-take-enabled'));
  assert.equal(readonly.send(intent),undefined);
  const {stash,send,result,taken,moved} = fixture(true);
  const take = send(intent);
  const receipt = result('take',take.request,{container:taken,item:moved});
  assert.equal(stash.receive({...receipt,ok:false,code:'unexpected'}),undefined);
  assert.equal(stash.receive({...receipt,ok:false,code:'CONTAINER_CHANGED'}).code,'CONTAINER_CHANGED');
  assert.equal(send().action,'view');
  const lost = fixture(true);
  const sent = lost.send(intent);
  lost.send(intent,false);
  assert.equal(lost.stash.receive({...receipt,request:sent.request}),undefined);
});

test('the stock cell callback takes only a double-click on the same admitted showcase row', async t => {
  const lua = await Lua.create();
  t.after(()=>lua.global.close());
  lua.ctx.source = readFileSync(new URL('../client/gamedata/scripts/zonem_stash_menu.script',import.meta.url),'utf8');
  await lua.doString(String.raw`
    CUIScriptWnd = {SetWndRect=function() end,SetAutoDelete=function() end,Update=function() end,
      ShowDialog=function(self) self.shown=true end,HideDialog=function(self) self.shown=false end,
      IsShown=function(self) return self.shown end}
    function class(name) return function(parent)
      getfenv(2)[name] = setmetatable({},{__index=parent,__call=function(c,...)
        local self=setmetatable({},{__index=c}); self:__init(...); return self
      end})
    end end
    function super() end
    function Frect() return {set=function(self) return self end} end
    function Check_UI() return false end
    function GetActorMenu() return {IsShown=function() return false end} end
    level = {is_input_captured=function() return false end}
    function Register_UI() end
    function Unregister_UI() end
    function CScriptXmlInit() return {ParseFile=function() end,InitStatic=function() return {} end} end
    function alife_create_item() error('must not mutate inventory') end
    utils_ui = {UIInfoItem=function() return {} end,UICellContainer=function()
      local idx=10
      return {AddItem=function(self,obj,section)
        assert(not obj and section=='bandage' and self.showcase and self.disable_stack and self.disable_drag)
        idx=idx+10; return idx
      end,Scroll_Reinit=function() end}
    end}
    local env=setmetatable({},{__index=_G})
    assert(setfenv(assert(loadstring(source)),env))()
    local allowed, took = true, {}
    local rows = {{id='first',section='bandage'},{id='second',section='bandage'}}
    local view=assert(env.open(rows,function() return allowed end))
    assert(not env.GUI.On_CC_Mouse1_DB)
    view.close()
    view=assert(env.open(rows,function() return allowed end,function(row) took[#took+1]=row.id end))
    local window=env.GUI
    window:On_CC_Mouse1('npc_bag',20)
    assert(window:On_CC_Mouse1_DB('npc_bag',30)==false and #took==0)
    window:On_CC_Mouse1('npc_bag',30)
    window:On_CC_Mouse1_DB('npc_bag',30)
    assert(#took==1 and took[1]=='second')
    assert(window:On_CC_Mouse1_DB('npc_bag',30)==false)
    window:On_CC_Mouse1('npc_bag',20)
    allowed=false
    window:On_CC_Mouse1_DB('npc_bag',20)
    assert(#took==1)
  `);
});

test('the Lua view reopens only a correlated fresh snapshot after the guarded Take', async t => {
  const lua = await Lua.create();
  t.after(()=>lua.global.close());
  lua.ctx.source = readFileSync(new URL('../client/gamedata/scripts/zonem_stash_view.script',import.meta.url),'utf8');
  for (const [key,value] of Object.entries(scope)) lua.ctx[key] = value;
  await lua.doString(String.raw`
    obstruction = false
    db = {actor={alive=function() return true end,get_current_holder=function() return nil end}}
    level = {name=function() return 'l01_escape' end,get_target_obj=function() return nil end,
      ray_pick=function() return obstruction end}
    function device() return {cam_pos={x=0,y=0,z=0},cam_dir={x=0,y=0,z=1}} end
    function vector() return {set=function(_,x,y,z) return {x=x,y=y,z=z} end} end
    function time_global() return 100 end
    function rq_result() return {} end
    rq_target={rqtBoth=1,rqtObject=2}
    key_bindings={kUSE=1}
    function dik_to_bind(k) return k end
    function system_ini() return {section_exist=function() return true end,line_exist=function() return true end} end
    zonem_stash_projection = {
      scene_scope=function() return {generation=generation,worldId=worldId,characterId=characterId,level='l01_escape'} end,
      new=function() return {update=function() return {status='ok'} end,
        aim_point=function() return {x=0,y=0,z=2} end,reset=function() end} end
    }
    zonem_stash_menu={idle=function() return true end,open=function(rows,keep,take)
      display, callback = rows, take
      local open=true
      return {close=function() open=false end,shown=function() return open end}
    end}
    assert(loadstring(source))()
    ctl=assert(new({enabled=true,online=function() return true end}))
    function outbound()
      local lines={generation..' 10 0 wpn_pm 8 32'}
      ctl.append(lines)
      return lines[2]
    end
  `);
  function frame(response = [], revision = 3) {
    return [`${scope.generation} 0 0 0 0`,
      `stashv-state ${scope.generation} ${scope.worldId} ${scope.characterId} ${scope.level} ${revision-2}`,
      `stashv-box ${container.containerId} ${revision} 0 0 2`, 'stashv-take-enabled', ...response,'END',''].join('\n');
  }
  async function update(value) { lua.ctx.input = value; await lua.doString('ctl.update(input)'); }
  await update(frame());
  assert.equal(await lua.doString('return ctl.use(1)'),true);
  await update(frame([`stashv-open 1 ${container.containerId} 3 0 0 2 1`, `stashv-item ${item.id} 4 0.75 bandage`]));
  await lua.doString('obstruction=true; callback(display[1])');
  assert.equal(await lua.doString('return outbound()'),null);
  await lua.doString('obstruction=false; callback(display[1]); callback(display[1])');
  assert.equal(await lua.doString('return outbound()'),intent);
  await update(frame([`stashv-open 5 ${container.containerId} 4 0 0 2 0`],4));
  assert.equal(await lua.doString('return #display'),1);
  await update(frame([`stashv-open 2 ${container.containerId} 4 0 0 2 0`],4));
  assert.equal(await lua.doString('return #display'),0);
  assert.equal(await lua.doString('return outbound()'),null);
});
