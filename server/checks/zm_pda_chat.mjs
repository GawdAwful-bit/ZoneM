import { readFileSync } from 'node:fs';
import { Lua } from 'wasmoon-lua5.1';

const pkg = new URL('../../modules/packages/zm_pda_chat/', import.meta.url);
const script = id => readFileSync(new URL(`gamedata/scripts/${id}.script`, pkg), 'utf8');
const lua = await Lua.create();
try {
  await lua.doString(String.raw`
    local function load_script(source)
      local env = setmetatable({}, { __index = _G })
      setfenv(assert(loadstring(source)), env)()
      return env
    end

    local callbacks = {}
    function RegisterScriptCallback(name, handler)
      assert(not callbacks[name], 'duplicate registration: ' .. name)
      callbacks[name] = handler
    end

    local active, dedicated, map_server, host_plays, self_peer = true, false, false, false, 2
    coop = {
      is_active = function() return active end,
      is_dedicated = function() return dedicated end,
      is_map_server = function() return map_server end,
      self_id = function() return self_peer end,
      server_link = function() return { plays = host_plays } end,
    }
    coop_util = { tr = function(_, fallback) return fallback end }
    level = {
      present = function() return true end,
      get_time_hours = function() return 8 end,
      get_time_minutes = function() return 4 end,
    }
    printf = function(...) error(string.format(...)) end

    CUIScriptWnd = {
      SetWindowName = function(self, name) self.name = name end,
      SetWndRect = function() end,
      SetAutoDelete = function(self, value) self.auto_delete = value end,
      Register = function(self, control, id) control.id = id end,
      AddCallback = function(self, id, event, fn, owner)
        assert(event == ui_events.BUTTON_CLICKED and self.write.id == id)
        self.click_write = function() fn(owner) end
      end,
      Update = function() end,
    }
    function class(name)
      return function(base)
        local methods = {}
        _G[name] = setmetatable(methods, { __index = base, __call = function()
          local instance = setmetatable({}, { __index = methods })
          instance:__init()
          return instance
        end })
      end
    end
    super = function() end
    Frect = function() return { set = function(_, ...) return {...} end } end
    ui_events = { BUTTON_CLICKED = 1 }
    local function text_window()
      return {
        SetText = function(self, text) self.text = text end,
        AdjustHeightToText = function() end,
        SetAutoDelete = function() end,
      }
    end
    function CScriptXmlInit()
      return {
        ParseFile = function(_, file) assert(file == 'zm_pda_chat.xml') end,
        InitTextWnd = function(_, name, parent)
          assert((name == 'title' and parent) or (name == 'row' and not parent))
          return text_window()
        end,
        InitFrameLine = function(_, name, parent) assert(name == 'divider' and parent) end,
        InitScrollView = function(_, name, parent)
          assert(name == 'history' and parent)
          return {
            Clear = function(self) self.items = {} end,
            AddWindow = function(self, row, auto_delete)
              assert(auto_delete and row.text)
              self.items[#self.items + 1] = row.text
            end,
            ScrollToEnd = function(self) self.scrolled = true end,
          }
        end,
        Init3tButton = function(_, name, parent)
          assert(name == 'write' and parent)
          local text = text_window()
          return {
            TextControl = function() return text end,
            Enable = function(self, value) self.enabled = value end,
          }
        end,
      }
    end

    local function new_logs(patched)
      local children = { zm_pda_chat_news_list = patched }
      return {
        FindChild = function(_, name) return children[name] end,
        AttachChild = function(_, child)
          assert(child.auto_delete and not children[child.name])
          children[child.name] = child
        end,
      }
    end
    local logs, section, shown = new_logs(true), 'eptLogs', true
    local menu = {
      GetActiveDialog = function() return logs end,
      GetActiveSection = function() return section end,
      IsShown = function() return shown end,
    }
    ActorMenu = { get_pda_menu = function() return menu end }
    local custom = {}
    pda = { set_active_subdialog = function(id) if id == 'custom' then return custom end end }

    local sent, fallback, opened, feed, notices = {}, 0, 0, 0, 0
    local input_owner, display_mode = 'pda', true
    coop_core_chat = {
      on_line = function()
        if display_mode == 'error' then error('native chat UI failed') end
        if display_mode then feed = feed + 1 end
        return display_mode
      end,
      open = function()
        assert(input_owner == 'pda')
        opened, input_owner = opened + 1, 'composer'
        return true
      end,
    }
    local function echo(nick, text, from)
      -- Model b102's ordering. Its native fallback runs before the module event.
      local ok, displayed = pcall(coop_core_chat.on_line, nick, text, from)
      if not ok or displayed ~= true then fallback = fallback + 1 end
      callbacks.coop_on_chat(nick, text, from)
    end
    local function composer_key(key, text)
      assert(input_owner == 'composer')
      input_owner = 'pda'
      if key ~= 'Enter' then return end
      if text:sub(1, 1) == '/' then
        notices = notices + 1
      else
        sent[#sent + 1] = text
      end
    end

    local mod = load_script([====[${script('zm_pda_chat')}]====])
    local dxml = load_script([====[${script('modxml_zm_pda_chat')}]====])
    dedicated = true
    mod.on_game_start()
    dxml.on_xml_read()
    assert(next(callbacks) == nil)
    dedicated, map_server = false, true
    mod.on_game_start()
    dxml.on_xml_read()
    assert(next(callbacks) == nil)
    map_server = false
    mod.on_game_start()
    mod.on_game_start()
    dxml.on_xml_read()
    dxml.on_xml_read()

    local docs = {
      logs_list = { name = 'logs_list', attr = { x = '36', y = '176', width = '749', height = '523' }, kids = {} },
      pda_logs = { name = 'pda_logs', attr = { height_v = '524' }, kids = {
        { name = 'down_arrow', attr = { y = '521' } }, { name = 'back_v', attr = { height = '476' } },
      } },
    }
    local xml = {
      query = function(_, name) return { assert(docs[name]) } end,
      getElementName = function(_, el) return el.name end,
      getElementAttr = function(_, el) return el.attr end,
      setElementAttr = function(_, el, values)
        for k, v in pairs(values) do el.attr[k] = v end
      end,
      insertElement = function(_, node, parent, pos) table.insert(parent.kids, pos, node) return node end,
      setText = function(_, node, text) node.text = text end,
    }
    callbacks.on_xml_read([[ui\unrelated.xml]], xml)
    callbacks.on_xml_read([[ui\scroll_bar.xml]], xml)
    assert(docs.logs_list.attr.height == '523')
    assert(docs.pda_logs.attr.height_v == '524')
    callbacks.on_xml_read([[ui\pda_logs_16.xml]], xml)
    callbacks.on_xml_read([[ui\pda_logs_16.xml]], xml)
    assert(docs.logs_list.attr.height == 352 and #docs.logs_list.kids == 1)
    assert(docs.logs_list.kids[1].name == 'window_name' and docs.logs_list.kids[1].text == 'zm_pda_chat_news_list')
    callbacks.on_xml_read([[ui\scroll_bar.xml]], xml)
    assert(docs.pda_logs.attr.height_v == 352 and docs.pda_logs.kids[2].attr.height == 306)
    docs.logs_list.attr.height = 523
    docs.logs_list.attr.width = 700
    callbacks.on_xml_read([[ui\pda_logs.xml]], xml)
    assert(docs.logs_list.attr.height == 523, 'custom layout was changed')

    assert(pda.set_active_subdialog('custom') == custom)
    assert(not logs:FindChild('zm_pda_chat_panel'))
    local function messages()
      pda.set_active_subdialog('eptLogs')
      local view = assert(logs:FindChild('zm_pda_chat_panel'))
      view:Update()
      return view
    end
    local view = messages()
    assert(#view.history.items == 0)
    view.click_write()
    composer_key('Enter', 'hello')
    view:Update()
    assert(opened == 1 and #sent == 1 and input_owner == 'pda' and #view.history.items == 0)
    echo('Me', sent[1], 2)
    echo('Same', 'identical', 3)
    echo('Same', 'identical', 3)
    echo('World server', 'world notice', 0)
    echo('No sender', 'system', nil)
    echo('Player', '/help', 3)
    echo('%c[red]Sa\1m', '%c[default]try\\nthis\127', 3)
    echo('World server', 'a player using the same name', 4)
    view:Update()
    assert(#view.history.items == 5)
    assert(view.history.items[1] == '08:04  Me: hello')
    assert(view.history.items[2] == view.history.items[3])
    assert(view.history.items[4] == '08:04  Sa m: try this')
    assert(view.history.items[5] == '08:04  World server: a player using the same name')
    assert(feed == 8 and fallback == 0)

    view.click_write()
    composer_key('Escape', 'cancel this')
    view.click_write()
    composer_key('Enter', '/players')
    assert(#sent == 1 and notices == 1 and input_owner == 'pda')
    section = 'eptTasks'
    view.click_write()
    section, shown = 'eptLogs', false
    view.click_write()
    assert(opened == 3, 'Write opened outside Messages')
    shown = true
    assert(messages() == view and #view.history.items == 5, 'reopening replayed rows')

    display_mode = false
    echo('Player', 'fallback', 3)
    display_mode = 'error'
    echo('Player', 'fallback on error', 3)
    display_mode = true
    host_plays = true
    echo('Host', 'listen host', 0)
    view:Update()
    assert(fallback == 2 and #view.history.items == 6)
    host_plays, self_peer = false, 0
    echo('Host', 'local host echo', 0)
    self_peer = 2

    callbacks.coop_on_world_leaving(2)
    callbacks.actor_on_net_destroy()
    logs = new_logs(true)
    callbacks.actor_on_first_update()
    mod.on_game_start()
    view = messages()
    assert(#view.history.items == 7, 'same-world load lost or replayed rows')
    echo('New map', 'next', 5)
    view:Update()
    assert(#view.history.items == 8)
    for i = 1, 45 do echo('Player', tostring(i), 3) end
    view:Update()
    assert(#view.history.items == 40 and view.history.items[1] == '08:04  Player: 6')
    callbacks.actor_on_net_destroy()
    assert(#messages().history.items == 0, 'new world inherited chat')
    active = false
    echo('Player', 'inactive', 3)
    assert(not messages().write.enabled and #view.history.items == 0)
    logs = new_logs(false)
    pda.set_active_subdialog('eptLogs')
    assert(not logs:FindChild('zm_pda_chat_panel'), 'attached to an unsupported view')
  `);
  console.log('PASS ZoneM PDA Messages projection, native composer handoff, reload and layout guards');
} finally {
  lua.global.close();
}
