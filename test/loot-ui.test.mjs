import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Lua } from 'wasmoon-lua5.1';

const source = readFileSync(new URL('../client/gamedata/scripts/zonem_loot.script', import.meta.url), 'utf8');

async function withLoot(checks) {
  const lua = await Lua.create();
  try {
    lua.ctx.source = source;
    await lua.doString(String.raw`
      local module = setmetatable({}, {__index=_G})
      _G.zonem_loot = module
      local registrations, events, sent = {}, {}, {}
      local available, busy, fail_xml, fail_show, fail_grid = true
      local sender, throw_guard
      local function noop() end
      local function forbidden() error("loot UI must not modify native inventory") end
      alife_create, alife, GiveItem = forbidden, forbidden, forbidden
      ui_events = {BUTTON_CLICKED=1, WINDOW_KEY_PRESSED=2, WINDOW_KEY_RELEASED=3}
      DIK_keys = {DIK_ESCAPE=27}
      local function vec() return {set=function(_,...) return {...} end} end
      Frect, vector2 = vec, vec
      local icon_sections = {wpn_pm=true, medkit=true, oversized=true}
      local sections = {sim_stalker=true, boar_normal=true, wpn_pm=true, medkit=true, oversized=true}
      ini_sys = {
        section_exist=function(_,sec) return sections[sec] == true end,
        line_exist=function(_,sec,line) return icon_sections[sec] == true and line=='inv_weight' end,
        r_string_ex=function(_,sec,line) assert(line=='inv_name'); return 'name_' .. sec end,
      }
      game = {translate_string=function(text) return 'T:' .. text end}

      local knife, condition, tier, equipped_only = nil, 1, true, false
      local worn_kit, bag_kit
      local function item(section) return {section=function() return section end} end
      local actor = {
        living=true, alive=function(self) return self.living end,
        active_item=function() return knife end,
        item_in_slot=function(_,slot) assert(slot==13); return worn_kit end,
        object=function(_,name) assert(name=='kit_hunt'); return bag_kit end,
        transfer_item=forbidden,
      }
      db = {actor=actor}
      item_knife = {
        is_equipped=function() return knife ~= nil end,
        get_condition=function() return condition end,
        can_loot=function(sec) assert(sec=='boar_normal'); return tier end,
        degradate=forbidden,
      }
      ui_options = {get=function(key)
        assert(key=='gameplay/general/need_equipped_hkit')
        return equipped_only
      end}

      CUIScriptWnd = {
        SetWndRect=function(_,rect) assert(rect[3]==1024 and rect[4]==768) end,
        SetAutoDelete=function(_,value) assert(value==true) end,
        Register=function(w,button,name) w.names[name]=button end,
        AddCallback=function(w,name,event,callback,receiver)
          assert(w.names[name] and event==ui_events.BUTTON_CLICKED and receiver==w)
          w.buttons[name]=callback
        end,
        ShowDialog=function(w,modal)
          assert(modal and not w.shown and module.GUI==w)
          w.shown=true
          if fail_show then error('show failed') end
        end,
        HideDialog=function(w) assert(module.GUI~=w); w.shown=false; w.hides=(w.hides or 0)+1 end,
        Update=function(w) w.native_updates=(w.native_updates or 0)+1 end,
        OnKeyboard=function(_,key) return key==99 end,
      }
      function class(name)
        return function(base)
          assert(base==CUIScriptWnd)
          local methods = {}
          setmetatable(methods, {__index=base, __call=function(cls,controller)
            local window=setmetatable({names={},buttons={}}, {__index=cls})
            window:__init(controller)
            return window
          end})
          module[name]=methods
        end
      end
      super = noop
      CScriptXmlInit = function()
        return {
          ParseFile=function(_,path) assert(path=='ui_mutant_loot.xml'); if fail_xml then error('missing XML') end end,
          InitStatic=function(_,path,parent)
            assert(parent and path:match('^mutant_loot:'))
            return {
              SetWndPos=noop, SetWndSize=noop, GetWidth=function() return 244 end,
              TextControl=function(self) return self end,
              SetText=function(self,text) self.text=text end,
            }
          end,
          Init3tButton=function(_,path,panel)
            assert(panel and path:match('^mutant_loot:btn_'))
            return {}
          end,
        }
      end
      utils_ui = {
        UICellContainer=function(id,owner,unused,path,panel)
          assert(id=='zonem_corpse_slots' and unused==nil and path=='mutant_loot:cont_loot' and panel)
          return {
            cell={}, scroll_pos=0, resets=0,
            SetGridSpecs=function(c,size,margin)
              assert(size==35 and margin==2 and c.showcase and c.disable_stack and c.disable_drag)
            end,
            Reset=function(c) c.cell={}; c.scroll_pos=0; c.resets=c.resets+1 end,
            AddItem=function(c,obj,section)
              assert(obj==nil and c.showcase and c.disable_stack and c.ignore_scroll)
              if fail_grid then error("cell construction failed") end
              if section=='oversized' then return end
              local index=#c.cell+1
              c.cell[index]={
                section=section, IsCursorOverWindow=function() return false end,
                Highlight=function(cell,selected,color) cell.selected,cell.color=selected,color end,
              }
              return index
            end,
            Scroll_Reinit=function(c) assert(not c.ignore_scroll) end,
            Scroll_SetPos=function(c,pos,force) assert(force); c.scroll_pos=pos end,
            Update=function() return false end,
            OnKeyboard=function(c,key,action)
              if key==1 and action==ui_events.WINDOW_KEY_RELEASED then owner:On_CC_Mouse1(id,c.hover) end
            end,
          }
        end,
        UIInfoItem=function(_,width)
          assert(width==1000)
          return {Update=function(info) info.updated=true end}
        end,
      }
      function Register_UI(name,path)
        assert(name=='ZoneMCorpseLoot' and _G[path]==module and module.GUI.shown)
        assert(not registrations[name])
        registrations[name]=path
        events[#events+1]='show'
      end
      function Unregister_UI(name)
        registrations[name]=nil
        events[#events+1]='hide'
      end
      function Check_UI() return busy or next(registrations)~=nil end
      local function eligible(id)
        if throw_guard then error('scene disappeared') end
        return available and id=='corpse-1'
      end
      local function send(id,revision,tokens,tool,request)
        assert(id=='corpse-1' and type(revision)=='number' and type(request)=='number')
        sent[#sent+1]={id=id, revision=revision, tokens=tokens, tool=tool, request=request}
        return not sender or sender()
      end
      setfenv(assert(loadstring(source)),module)()
      local function start() return assert(module.start(eligible,send)) end
      local function body(revision,kind)
        return {id='corpse-1', revision=revision or 0, kind=kind or 'stalker',
          section=kind=='mutant' and 'boar_normal' or 'sim_stalker'}
      end
      local function row(token,section,count,ammo,quality)
        return {token=token,section=section or 'wpn_pm',count=count or 1,ammo=ammo,condition=quality}
      end
      local function press(name)
        local w=assert(module.GUI)
        w.buttons[name](w)
      end
      local function click(index)
        local w=assert(module.GUI)
        w.cells.hover=index
        w:OnKeyboard(1,ui_events.WINDOW_KEY_RELEASED)
        if module.GUI then w:Update() end
      end
      ${checks}
    `);
  } finally {
    lua.global.close();
  }
}

test('stock loot slots preserve token identity, selection and scroll across snapshots', () => withLoot(`
  local loot=start()
  local items={row('token-b','wpn_pm',2,0,0.8),row('token-a'),row('hidden','oversized')}
  assert(loot.open(body(10),items) and loot.is_open())
  local w=assert(module.GUI)
  assert(w.shown and #w.slots==2 and w.cells.cell[1].section==w.cells.cell[2].section)
  items[1].token='caller-mutated'
  click(1)
  assert(w.cells.cell[1].selected and w.cells.cell[1].color=='green' and w.info.updated)
  assert(w.caption.text=='T:name_wpn_pm x2 | 0 rounds | 80% condition')
  w.cells.scroll_pos=31
  local same={row('token-b','wpn_pm',2,0,0.8),row('token-a'),row('hidden','oversized')}
  assert(loot.refresh(body(10),same) and w.cells.resets==1 and w.cells.scroll_pos==31)
  press('claim_selected')
  assert(#sent==1 and #sent[1].tokens==1 and sent[1].tokens[1]=='token-b' and not next(sent[1].tool))
  press('claim_all')
  assert(#sent==1)
  assert(not loot.refresh(body(9),same))
  assert(not loot.resolved('corpse-1',sent[1].request+1,'token-b',true))
  assert(loot.resolved('corpse-1',sent[1].request,'token-b',true))
  assert(#w.slots==1 and w.slots[1].token=='token-a' and w.cells.scroll_pos==31)
  assert(loot.refresh(body(11),same) and #w.slots==1 and w.cells.resets==2)
  press('claim_all')
  assert(#sent==2 and sent[2].revision==11 and #sent[2].tokens==1 and sent[2].tokens[1]=='token-a')
  assert(loot.resolved('corpse-1',sent[2].request,'token-a',false))
  assert(#w.slots==1 and w.caption.text=='Loot unavailable')
  press('claim_all')
  assert(#sent==3 and loot.resolved('corpse-1',sent[3].request,'token-a',true))
  assert(not next(w.slots))
`));

test('loot UI rejects invalid snapshots and tears down the native modal cleanly', () => withLoot(`
  local loot=start()
  assert(not module.start(eligible,send))
  busy=true
  local ok,reason=loot.open(body(),{})
  assert(not ok and reason=='ui_busy')
  busy=false
  assert(not loot.open(body(),{[1]=row('one'),[3]=row('three')}))
  assert(not loot.open(body(),{row('same'),row('same')}))
  assert(not loot.open(body(),{row('not-item','sim_stalker')}))
  assert(not loot.open(body(),{row('bad-condition','medkit',1,0,0/0)}))
  assert(not loot.open(body(),{row('bad-count','medkit',0)}))
  assert(not loot.open(body(-1),{}))
  assert(not loot.open(body(1,'invalid'),{}))
  fail_xml=true
  ok,reason=loot.open(body(),{})
  assert(not ok and reason=='ui_unavailable' and not Check_UI())
  fail_xml=false
  fail_show=true
  ok,reason=loot.open(body(),{})
  assert(not ok and reason=='ui_unavailable' and not module.GUI and not Check_UI())
  fail_show=false

  assert(loot.open(body(),{}))
  local w=module.GUI
  assert(w.caption.text=='T:st_body_useless')
  assert(loot.refresh(body(1),{row('new','medkit')}) and w.caption.text=='Select loot')
  w:OnKeyboard(27,ui_events.WINDOW_KEY_RELEASED)
  assert(module.GUI==w)
  assert(w:OnKeyboard(27,ui_events.WINDOW_KEY_PRESSED))
  assert(not loot.is_open() and not module.GUI and w.hides==1 and not Check_UI())
  loot.close()
  assert(w.hides==1)

  assert(loot.open(body(),{}))
  w=module.GUI
  fail_grid=true
  ok,reason=loot.refresh(body(1),{row('bad-widget')})
  assert(not ok and reason=='ui_unavailable' and w.hides==1 and not next(registrations))
  fail_grid=false
  assert(loot.open(body(),{}))
  w=module.GUI
  db.actor={alive=function() return true end}
  w:Update()
  assert(not loot.is_open() and not Check_UI() and w.hides==1 and not w.native_updates)
  db.actor=actor
  assert(loot.open(body(),{}))
  module.GUI=nil -- stock DestroyAll_UI may clear the registered instance
  assert(not loot.update() and not Check_UI())
  assert(loot.open(body(),{}))
  throw_guard=true
  assert(not loot.update() and not module.GUI and not Check_UI())
  loot.stop()
  assert(not loot.open(body(),{}))
  throw_guard=false
  assert(start().open(body(),{}))
`));

test('mutant claims recheck stock knife eligibility and report deterministic claim batches', () => withLoot(`
  local loot=start()
  local mutant=body(4,'mutant')
  local items={row('z-part','medkit'),row('a-part','medkit')}
  local ok,reason=loot.open(mutant,items)
  assert(not ok and reason=='knife_needed')
  knife=item('wpn_knife2')
  condition=0.14
  ok,reason=loot.open(mutant,items)
  assert(not ok and reason=='knife_condition')
  condition,tier=0.15,false
  ok,reason=loot.open(mutant,items)
  assert(not ok and reason=='knife_tier')
  knife,tier=item('wpn_knife3'),true
  bag_kit, equipped_only=item('kit_hunt'),true
  assert(not module.check_tool(mutant).huntKit)
  assert(loot.open(mutant,items))
  condition=0.1
  press('claim_all')
  assert(#sent==0 and module.GUI.caption.text=='T:st_body_knife_bad')

  condition,equipped_only=0.35,false
  sender=function() error('bridge unavailable') end
  press('claim_all')
  assert(#sent==1 and module.GUI.caption.text=='Loot request was not queued')
  assert(sent[1].tokens[1]=='a-part' and sent[1].tokens[2]=='z-part')
  assert(sent[1].tool.knifeSection=='wpn_knife3' and sent[1].tool.knifeCondition==0.35 and sent[1].tool.huntKit)
  assert(not loot.resolved('corpse-1',sent[1].request,'a-part',true))
  sender=nil
  press('claim_all')
  local old=sent[2].request
  press('exit')
  loot.stop()
  loot=start()
  assert(loot.open(mutant,items))
  press('claim_all')
  local new=sent[3].request
  assert(new>old and not loot.resolved('corpse-1',old,'a-part',true))
  assert(loot.resolved('corpse-1',new,'a-part',true) and module.GUI.caption.text=='Waiting for server')
  assert(loot.resolved('corpse-1',new,'z-part',false) and module.GUI.caption.text=='Loot unavailable')
  assert(#module.GUI.slots==1 and module.GUI.slots[1].token=='z-part')
`));

test('medkit selection shows actual remaining doses',()=>withLoot(`
  local loot=start()
  assert(loot.open(body(10),{row('half','medkit',1,1),row('full','medkit',1,2)}))
  local w=assert(module.GUI)
  click(1)
  assert(w.caption.text=='T:name_medkit x1 | 1 use',w.caption.text)
  click(2)
  assert(w.caption.text=='T:name_medkit x1 | 2 uses',w.caption.text)
`));
