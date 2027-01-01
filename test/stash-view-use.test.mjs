import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';

const files = Object.fromEntries(['view','projection','menu'].map(name => [name,readFileSync(new URL(
  `../client/gamedata/scripts/zonem_stash_${name}.script`,import.meta.url),'utf8')]));
const worldId = 'a'.repeat(32), generation = randomUUID(), characterId = randomUUID();
const level = 'l01_escape', first = randomUUID(), second = randomUUID(), item = randomUUID();
const stockXML = new URL('../.local/unpacker/config/configs/ui/ui_inventory.xml',import.meta.url);

function scene({ serial = 1, reply = '', two = false, revision = 0, down = 0 } = {}) {
  return [
    `${generation} 0 ${down} 0 0`,
    `stash-session ${generation} ${worldId} ${characterId} ${level}`,
    `stashv-state ${generation} ${worldId} ${characterId} ${level} ${serial}`,
    `stashv-box ${first} ${revision} 0 0 2`,
    ...(two ? [`stashv-box ${second} 0 0 0 1.4`] : []),
    ...(reply ? reply.split('\n') : []),
    'END','',
  ].join('\n');
}

const snapshot = (seq,id = first,revision = 0) =>
  `stashv-open ${seq} ${id} ${revision} 0 0 2 1\nstashv-item ${item} 1 0.75 bandage`;

async function fixture(t) {
  const lua = await Lua.create();
  t.after(() => lua.global.close());
  lua.ctx.projection = files.projection;
  lua.ctx.view = files.view;
  lua.ctx.generation = generation;
  await lua.doString(String.raw`
    function namespace(source)
        local env=setmetatable({},{__index=_G})
        assert(setfenv(assert(loadstring(source)),env))()
        return env
    end
    zonem_stash_projection = namespace(projection)
    zonem_stash_projection.new = function()
        local boxes={}
        return {
            update=function(text)
                boxes={}
                for id,x,y,z in text:gmatch('box ([a-f0-9%-]+) %d+ ([^ ]+) ([^ ]+) ([^\n]+)') do
                    boxes[id]={x=tonumber(x),y=tonumber(y),z=tonumber(z)}
                end
                return {status=visible and 'ok' or 'blocked'}
            end,
            aim_point=function(id) return visible and boxes[id] end,
            reset=function() boxes={} end,
        }
    end
    local alive,holder=true,false
    clock,linked,visible,angle,open,closes=100,true,true,1,0,0
    db={actor={alive=function() return alive end,get_current_holder=function() return holder end}}
    level={name=function() return 'l01_escape' end,get_target_obj=function() return competitor end,
        ray_pick=function(_,_,_,mode) return obstruction==mode end}
    rq_target={rqtBoth=1,rqtObject=2}
    function rq_result() return {} end
    function device() return {cam_pos={x=0,y=0,z=0},cam_dir={x=0,y=0,z=angle}} end
    function vector() return {set=function(_,x,y,z) return {x=x,y=y,z=z} end} end
    function time_global() return clock end
    key_bindings={kUSE=1}
    function dik_to_bind(key) return key end
    function system_ini() return {section_exist=function(_,name) return name=='bandage' end,
        line_exist=function(_,_,key) return key=='inv_weight' end} end
    function alife_create() error('local object creation') end
    function alife_create_item() error('local item creation') end
    zonem_stash_menu={idle=function() return not busy end,open=function(rows)
        assert(#rows==1 and rows[1].section=='bandage' and rows[1].condition==0.75)
        open=open+1
        return {close=function() closes=closes+1 end,shown=function() return true end}
    end}
    local module=namespace(view)
    assert(not module.new({enabled=false}))
    ctl=assert(module.new({enabled=true,online=function() return linked end}))
    function step() ctl.update(incoming) end
    function use(key) return ctl.use(key or 1) end
    function outbound()
        local lines={generation..' 10 0 wpn_pm 8 32'}
        ctl.append(lines)
        return lines[2]
    end
  `);
  return {
    run: (code) => lua.doString(code),
    async step(frame) { lua.ctx.incoming = frame; await lua.doString('step()'); },
  };
}

test('bound Use selects only one clear verified projection and opens its matching scene snapshot', async t => {
  const f = await fixture(t);
  await f.step(scene({two:true}));
  assert.equal(await f.run('return use()'),false);
  await f.step(scene({serial:2}));
  for (const [set,reset] of [['obstruction=1','obstruction=nil'],['obstruction=2','obstruction=nil'],
    ['competitor=true','competitor=nil'],['busy=true','busy=nil'],['angle=0.9','angle=1']]) {
    assert.equal(await f.run(`${set}; local accepted=use(); ${reset}; return accepted`),false);
  }
  assert.equal(await f.run('return use(2)'),false);
  assert.equal(await f.run('return use()'),true);
  assert.equal(await f.run('return use()'),false);
  assert.equal(await f.run('return outbound()'),`stashv-use 1 ${first}`);
  await f.step(scene({serial:2,reply:snapshot(2)}));
  assert.equal(await f.run('return open'),0);
  await f.step(scene({serial:2,reply:snapshot(1)}));
  assert.equal(await f.run('return open'),1);
  await f.step(scene({serial:3,revision:1}));
  assert.equal(await f.run('return closes'),1);
  assert.equal(await f.run('return outbound()'),null);
});

test('lost aim, an expired catalogue and an unavailable projection fail closed', async t => {
  const f = await fixture(t);
  await f.step(scene());
  assert(await f.run('return use()'));
  await f.run('angle=0.9');
  await f.step(scene({reply:snapshot(1)}));
  assert.equal(await f.run('return open'),0);
  await f.run('angle=1; clock=3000');
  await f.step(scene());
  await f.step(scene());
  assert.equal(await f.run('return use()'),false);
  await f.step(scene({serial:2}));
  assert(await f.run('return use()'));
  await f.step(scene({serial:2,reply:snapshot(2)}));
  assert.equal(await f.run('return open'),1);
  await f.run('visible=false');
  await f.step(scene({serial:3}));
  assert.equal(await f.run('return closes'),1);
  await f.step(scene({serial:4,down:1}));
  assert.equal(await f.run('return use()'),false);
});

test('the loot panel uses only section showcase cells and participates in the stock Close lifecycle', async t => {
  const lua = await Lua.create();
  t.after(() => lua.global.close());
  lua.ctx.source = files.menu;
  const result = await lua.doString(String.raw`
    CUIScriptWnd={
        SetWndRect=function() end,SetAutoDelete=function() end,Update=function() end,
        ShowDialog=function(self) self.shown=true end,HideDialog=function(self) self.shown=false end,
        IsShown=function(self) return self.shown end,
    }
    function class(name)
        return function(parent)
            local class=setmetatable({},{__index=parent,__call=function(c,...)
                local self=setmetatable({},{__index=c}); self:__init(...); return self
            end})
            getfenv(2)[name]=class
        end
    end
    function super() end
    function Frect() return {set=function(self) return self end} end
    local registered, inputs, count=nil,0,0
    function Register_UI(name,path) assert(path=='zonem_stash_menu'); registered=name end
    function Unregister_UI(name) assert(registered==name); registered=nil end
    function Check_UI() return registered~=nil end
    function GetActorMenu() return {IsShown=function() return false end} end
    level={is_input_captured=function() return false end}
    function CScriptXmlInit()
        return {ParseFile=function(_,file) assert(file=='ui_inventory.xml') end,
            InitStatic=function(_,node) assert(node=='npc' or node=='npc:background'); return {} end}
    end
    utils_ui={UICellContainer=function(id, owner, _, node)
        assert(id=='npc_bag' and node=='npc:cont_bag')
        return {AddItem=function(self,obj,section)
            assert(obj==nil and section=='bandage' and self.showcase and self.disable_drag and self.disable_stack)
            assert(not owner.On_CC_Trasfer and not owner.Action_Use)
            count=count+1; return count
        end,Scroll_Reinit=function() end,Update=function() return false end,
            OnKeyboard=function() inputs=inputs+1 end}
    end,UIInfoItem=function() return {Update=function() end} end}
    DIK_keys={DIK_ESCAPE=1}
    ui_events={WINDOW_KEY_PRESSED=2}
    local env=setmetatable({},{__index=_G})
    assert(setfenv(assert(loadstring(source)),env))()
    local menu=assert(env.open({{section='bandage'},{section='bandage'}},function() return true end))
    assert(menu.shown() and count==2 and not env.idle())
    env.GUI:OnKeyboard(32,2)
    assert(menu.shown() and inputs==0)
    env.GUI:Close()
    assert(not menu.shown() and not registered and not env.GUI)
    local still_valid=true
    local again=assert(env.open({},function() return still_valid end))
    still_valid=false
    env.GUI:Update()
    assert(not again.shown() and not registered and not env.GUI)
    again=assert(env.open({},function() return true end))
    env.GUI:OnKeyboard(1,2)
    return not again.shown() and not registered and not env.GUI
  `);
  assert.equal(result,true);
});

test('the menu nodes match the extracted stock inventory layout', {skip:!existsSync(stockXML)}, () => {
  const xml = readFileSync(stockXML,'latin1');
  const panel = xml.match(/<npc [^>]*>([\s\S]*?)<\/npc>/)?.[1];
  assert.match(panel,/<background\b/);
  assert.match(panel,/<cont_bag\b/);
});
