// Exercise ZoneM's menu integration without opening the game or any network socket.
import { readFileSync } from 'node:fs';
import { Lua } from 'wasmoon-lua5.1';

const source = readFileSync(new URL('../../launcher/ui/modxml_zm_return.script', import.meta.url), 'utf8');
const menuSource = readFileSync(new URL('../RayLink/gamedata/scripts/coop_menu.script', import.meta.url), 'utf8');
const callbacks = menuSource.match(/local function stop_session_first\(\)[\s\S]*?function on_quit_win\(menu\)[\s\S]*?\nend/);
if (!callbacks) throw new Error('Check the RayLink menu callback signatures');
const lua = await Lua.create();
try {
  await lua.doString(String.raw`
    local function run(args)
        local state = {updates = 0, quit = 0, goodbye = 0}
        local function text() return {SetText=function(self,t) self.text=t end} end
        local function view()
            return {in_level=true, rows={{title=text(),sub=text()}}, items={{name='btn_quit_to_mm'}},
                bind_list=function(self) self.items[1].caption='old' end}
        end
        local class = {Update=function() state.updates=state.updates+1 end}
        ui_main_menu={main_menu=class}
        ui_events={MESSAGE_BOX_QUIT_GAME_CLICKED=42}
        coop={is_active=function() return state.active end, session_info=function() return state end}
        coop.disconnect=function()
            state.goodbye=state.goodbye+1
            state.active=false
        end
        coop_menu=setmetatable({api=coop,log=function() end}, {__index=_G})
        setfenv(assert(loadstring([====[${callbacks[0]}]====])),coop_menu)()
        coop_main_menu={attach=function(menu) menu.coop_view=view() return true end}
        function command_line() return args end
        function printf() end
        local ui = setmetatable({}, {__index=_G})
        setfenv(assert(loadstring([====[${source}]====])),ui)()
        local menu={OnMessageQuitWin=function() assert(not state.active) state.quit=state.quit+1 end,
            AddCallback=function(self,id,event,cb,receiver)
                assert(id=='msg_box' and event==42 and self==receiver)
                state.confirm=cb
            end}
        ui.on_xml_read()
        ui.on_xml_read()
        assert(coop_main_menu.attach(menu))
        state.update=function() class.Update(menu) end
        return state,menu
    end

    for _,args in ipairs({'-coop_connect localhost', '-coop_dedicated 49379','-zonem_launcher',
                          '-coop_connect localhost -zonem_launcher_extra'}) do
        local s = run(args)
        s.last_by_user=true
        s.update()
        assert(not s.confirm and s.quit==0 and s.updates==1)
    end
    local args='-coop_connect localhost -zonem_launcher'
    local s,menu=run(args)
    s.active=true
    s.update() -- opening the menu or canceling its confirmation
    assert(s.quit==0 and s.goodbye==0)
    menu.coop_view:bind_list(5)
    assert(menu.coop_view.rows[1].title.text=='Return to ZoneM')
    s.confirm(menu)
    assert(s.quit==1 and s.goodbye==1)
    s=run(args)
    s.active=true
    s.last_by_user=true
    s.update() -- active session
    s.active=false
    s.last_by_user=false
    s.last_error='connection refused'
    s.update()
    assert(s.quit==0 and s.updates==2)
    s.last_by_user=true
    s.update()
    s.update()
    assert(s.quit==1)
  `);
  console.log('PASS ZoneM return after Leave and confirmed quit, pause, refusal and stock isolation');
} finally {
  lua.global.close();
}
