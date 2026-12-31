import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';

const source = readFileSync(new URL('../client/gamedata/scripts/zonem_ui.script', import.meta.url), 'utf8');
const fixture = String.raw`
  function vector2() return {set=function(_, x, y) return {x=x, y=y} end} end
  function Frect() return {set=function(_, x, y, r, b) return {x, y, r, b} end} end
  function GetARGB(a, r, g, b) return a*16777216+r*65536+g*256+b end
  local font = {}
  function GetFontLetterica16Russian() return font end
  ui_events = { BUTTON_CLICKED = 42 }
  local function widget(kind)
    return {
      kind=kind, enabled=true,
      SetWndPos=function(self, pos) self.pos=pos end,
      SetWndSize=function(self, size) self.size=size end,
      SetText=function(self, value) self.value=value end,
      GetText=function(self) return self.value end,
      SetVTextAlignment=function(self, value) self.align=value end,
      SetEllipsis=function(self, value) self.ellipsis=value end,
      SetTextColor=function(self, value) self.color=value end,
      SetAutoDelete=function(self, value) self.autoDelete=value end,
      Enable=function(self, value) self.enabled=value end,
      InitTexture=function(self, value)
        assert(self.size)
        self.texture, self.textureWidth, self.textureHeight=value, self.size.x, self.size.y
      end,
      SetStretchTexture=function(self, value) self.stretch=value end,
      SetTextureColor=function(self, value) self.tint=value end,
    }
  end
  function CUIStatic() return widget('static') end
  function CUIButton()
    local button=widget('button')
    button.SetText=nil
    local caption={
      SetFont=function(self, font) self.font=font end,
      SetTextColor=function(self, value) self.color=value end,
      SetText=function(self, value) self.value=value end,
      SetElipsis=function(self, value) self.ellipsis=value end,
    }
    function button:TextControl() return caption end
    return button
  end
  local function xml_widget(kind, node, parent)
    local child=widget(kind)
    child.node=node
    child.size={x=314,y=40} -- initial XML geometry
    if kind == 'edit' then child:InitTexture('ui_inGame2_edit_box_2') end
    child:SetAutoDelete(true)
    parent:AttachChild(child)
    return child
  end
  parsers=0
  function CScriptXmlInit()
    parsers=parsers+1
    return {
      ParseFile=function(self, file)
        assert(file == 'ui_debug_launcher.xml')
        self.parsed=true
      end,
      InitTextWnd=function(self, node, parent)
        assert(self.parsed and (node == 'dbg_main_console:ln' or node == 'dbg_spawn_name_i:cap_name'))
        return xml_widget('label', node, parent)
      end,
      InitEditBox=function(self, node, parent)
        assert(self.parsed and node == 'dbg_spawn_name_i:input_name')
        return xml_widget('edit', node, parent)
      end,
    }
  end
  function native_dialog()
    local dialog={children={}, registered={}, callbacks={}}
    function dialog:SetWndRect(rect) self.rect=rect end
    function dialog:AttachChild(child)
      assert(not child.parent)
      child.parent=self
      self.children[#self.children+1]=child
    end
    function dialog:Register(child, name)
      assert(child.parent == self and not self.registered[name])
      self.registered[name]=child
    end
    function dialog:AddCallback(name, event, callback, receiver)
      assert(self.registered[name].kind == 'button' and event == ui_events.BUTTON_CLICKED and receiver == self)
      self.callbacks[name]=function() callback(receiver) end
    end
    return dialog
  end
  function rect(widget, x, y, width, height)
    assert(widget.pos.x==x and widget.pos.y==y and widget.size.x==width and widget.size.y==height)
  end
  zonem_ui=setmetatable({}, {__index=_G})
  local load=assert(loadstring(source))
  setfenv(load, zonem_ui)
  load()
`;

async function check(code) {
  const lua = await Lua.create();
  try {
    lua.ctx.source = source;
    await lua.doString(fixture);
    await lua.doString(code);
  } finally {
    lua.global.close();
  }
}

test('initializes native coordinates once per dialog and creates passive stock-backed decoration', async () => {
  await check(String.raw`
    local ui=zonem_ui
    local wnd=native_dialog()
    assert(not pcall(ui.background, wnd, 0, 0, 1024, 768))
    assert(ui.init(wnd) == wnd and ui.init(wnd) == wnd)
    assert(parsers == 1 and #wnd.children == 0)
    assert(wnd.rect[1]==0 and wnd.rect[2]==0 and wnd.rect[3]==1024 and wnd.rect[4]==768)
    local panel=ui.background(wnd, 180, 120, 664, 528)
    rect(panel, 180, 120, 664, 528)
    assert(panel.texture=='ui_icons_PDA_tooltips_back' and panel.stretch and panel.autoDelete and not panel.enabled)
    assert(panel.tint==GetARGB(244, 28, 32, 36))
    local heading=ui.label(wnd, 'Admin', 210, 144, 240, 30, true)
    local status=ui.label(wnd, 'Ready', 210, 180, 240, 24)
    rect(heading, 210, 144, 240, 30)
    assert(heading.node ~= status.node and heading.color ~= status.color)
    assert(heading.align==1 and status.align==1 and status.ellipsis)
    assert(status.autoDelete and not status.enabled and #wnd.children == 3)
    ui.text(status, 'Player 100%')
    assert(status:GetText() == 'Player 100%' and heading:GetText() == 'Admin')
  `);
});

test('native buttons size their visible face to the hitbox and route distinct callbacks', async () => {
  await check(String.raw`
    local ui=zonem_ui
    local wnd=ui.init(native_dialog())
    local other=ui.init(native_dialog())
    local calls={}
    local function add(owner, name, text, width)
      return ui.button(owner, name, text, 52, 180, width, 32, function(dialog)
        assert(dialog == owner)
        calls[#calls+1]=name
      end)
    end
    local apply=add(wnd, 'apply', 'Apply', 144)
    local close=add(wnd, 'close', 'Close', 76)
    add(other, 'apply', 'Continue', 230)
    assert(parsers == 2 and #wnd.children == 2)
    rect(apply, 52, 180, 144, 32)
    assert(apply.texture=='ui_button_ordinary_e' and apply.textureWidth==144 and apply.textureHeight==32)
    assert(close.textureWidth==76 and close.autoDelete and close.stretch)
    assert(apply:TextControl().font and apply:TextControl().ellipsis)
    assert(not pcall(add, wnd, 'apply', 'Duplicate', 160) and #wnd.children == 2)
    wnd.callbacks.close()
    wnd.callbacks.apply()
    other.callbacks.apply()
    assert(table.concat(calls, ',') == 'close,apply,apply')
    ui.text(apply, 'Give item')
    assert(apply:TextControl().value=='Give item' and close:TextControl().value=='Close')
  `);
});

test('stock editboxes resize their native frame, preserve text and reserve a control name', async () => {
  await check(String.raw`
    local ui=zonem_ui
    local wnd=ui.init(native_dialog())
    local item=ui.edit(wnd, 'item', 32, 150, 250, 32)
    local qty=ui.edit(wnd, 'qty', 300, 150, 52, 32)
    assert(item.kind == 'edit' and item.autoDelete and item.enabled)
    assert(wnd.registered.item == item and wnd.registered.qty == qty)
    assert(item.textureWidth == 250 and qty.textureWidth == 52 and qty.textureHeight == 32)
    item:SetText('ammo_5.45x39_fmj')
    qty:SetText('10')
    assert(item:GetText() == 'ammo_5.45x39_fmj' and qty:GetText() == '10')
    assert(not pcall(ui.button, wnd, 'item', 'Duplicate', 0, 0, 1, 1, function() end))
    assert(not pcall(ui.edit, wnd, 'qty', 0, 0, 1, 1))
    assert(#wnd.children == 2)
  `);
});
