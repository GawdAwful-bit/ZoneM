import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Lua } from 'wasmoon-lua5.1';

test('native owner menu filters both lists, binds exact targets and closes on stale input',async()=>{
  const lua=await Lua.create();
  try{
    lua.ctx.source=readFileSync(new URL('../client/gamedata/scripts/zonem_menu.script',import.meta.url),'utf8');
    await lua.doString(String.raw`
      local now=1000
      local files={}
      local token=string.rep("b",32)
      local function snapshot(rev,ack)
        files["zonem/ui-ready.txt"]=token.."\n"
        files["zonem/ui-state.txt"]="ZMUI1 "..token.." "..rev.." 8 "..ack.." queued\n"..
          "p zm_11 0 0 1 Alex\np zm_12 0 1 1 Rex\n"..
          "i medkit First aid\ni wpn_ak74 AK-74N\ni ammo_5.45x39_fmj 5.45x39 mm FMJ rounds\nEND\n"
      end
      function getFS() return {update_path=function(_,_,name)return name end} end
      io.open=function(file,mode)
        if mode=="rb" and not files[file] then return end
        return {read=function()return files[file]end,write=function(_,text) files[file]=text;return true end,close=function()end}
      end
      function time_global()return now end
      db={actor={alive=function() return true end}}
      local function noop()end
      super=noop
      CUIScriptWnd={Update=noop,ShowDialog=noop,HideDialog=noop,OnKeyboard=noop}
      DIK_keys={DIK_F8=66,DIK_ESCAPE=1}
      ui_events={WINDOW_KEY_PRESSED=1}
      local active=false
      function Check_UI() return active end
      function Register_UI()active=true end
      function Unregister_UI()active=false end
      function class(name)
        return function(base)
          local methods={}
          setmetatable(methods,{__index=base,__call=function(_,state)
            local obj=setmetatable({},{__index=methods})
            obj:__init(state)
            return obj
          end})
          _G[name]=methods
        end
      end
      local buttons={}
      zonem_ui={init=noop,background=noop,label=function()return {}end,
        text=function(w,t)w.caption=t end,
        edit=function()return {GetText=function(s)return s.text or '' end} end,
        button=function(w,n,t,x,y,width,height,fn)
          buttons[n]=fn
          return {Show=function(s,visible)s.shown=visible end}
        end}
      assert(loadstring(source))()
      assert(not key(66) and not GUI)
      snapshot(1,0)
      assert(not key(65) and key(66))
      assert(GUI and active and GUI.user==nil)
      GUI.lists.users.edit.text="reX"
      GUI.lists.items.edit.text="5.45"
      GUI:Update()
      assert(#GUI.lists.users.visible==1 and #GUI.lists.items.visible==1)
      buttons.users1();buttons.items1();buttons.zm_more()
      buttons.zm_give()
      local expected="ZMUI1 "..token.." 1 give zm_12 ammo_5.45x39_fmj 2\n"
      assert(files["zonem/ui-command.txt"]==expected)
      buttons.zm_god()
      assert(files["zonem/ui-command.txt"]==expected)
      snapshot(2,1)
      now=1300;GUI:Update()
      GUI.lists.items.edit.text="wpn_AK"
      GUI:Update()
      assert(GUI.lists.items.visible[1].id=="wpn_ak74" and GUI.item=="wpn_ak74")
      GUI.lists.items.edit.text="no match"; GUI:Update(); assert(GUI.item==nil)
      GUI.lists.items.edit.text="ak74"; GUI:Update(); assert(GUI.item=="wpn_ak74")
      buttons.zm_god()
      assert(files["zonem/ui-command.txt"]=="ZMUI1 "..token.." 2 god zm_12 on 0\n")
      now=5000; GUI:Update()
      assert(not GUI and not active)
      now=6000; snapshot(3,2);assert(key(66))
      now=6300; snapshot(4,2)
      files["zonem/ui-state.txt"]=files["zonem/ui-state.txt"]:gsub("0 0 1 Alex","0 0 0 Alex")
      GUI:Update();buttons.users1()
      local before=files["zonem/ui-command.txt"]
      buttons.zm_god()
      assert(files["zonem/ui-command.txt"]==before and GUI.feedback.caption:find("Waiting for player sync"))
      assert(GUI.lists.users.buttons[1].caption:find("not ready"))
      snapshot(5,2)
      now=6600;GUI:Update()
      assert(GUI.feedback.caption=="" and GUI.user=="zm_11")
      buttons.zm_god()
      assert(files["zonem/ui-command.txt"]=="ZMUI1 "..token.." 3 god zm_11 on 0\n")
      GUI:OnKeyboard(1,1)
      assert(not GUI and not active and not key(66))
    `);
  } finally {lua.global.close();}
});
