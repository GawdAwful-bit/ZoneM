// Exercise ZoneM's pre-join presentation with RayLink's Lua entry points and local engine stubs.
import { readFileSync } from 'node:fs';
import { Lua } from 'wasmoon-lua5.1';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const native = process.argv[2]
  ? readFileSync(process.argv[2], 'utf8')
  : source('../RayLink/gamedata/scripts/coop_menu_char.script');
const module = source('../../modules/packages/zm_character/gamedata/scripts/modxml_zm_character.script');
const lua = await Lua.create();
try {
  await lua.doString(String.raw`
    local function load_script(body)
      local env = setmetatable({}, {__index = _G})
      setfenv(assert(loadstring(body)), env)()
      return env
    end

    local callbacks, disconnects, notifications, creations = {}, 0, 0, 0
    local now, nick, command, xml_name = 1000, 'Original', '', [[ui\ui_coop_menu_char_16.xml]]
    local function noop() end
    function time_global() return now end
    function command_line() return command end
    function printf(...) error('unexpected hook failure: ' .. tostring(...)) end
    function RegisterScriptCallback(name, callback) callbacks[name] = callback end
    function alife_create_item() error('local item grant') end
    function se_save_var() error('local character save') end
    function GetARGB() return 0 end
    Frect = function() return {set = noop} end
    CUIScriptWnd = {}
    ui_events = {BUTTON_CLICKED = 1}
    local last_log
    coop_util = {logger = function() return function(fmt, ...) last_log = string.format(fmt, ...) end end}
    coop_allies = {color = function() return 1, 2, 3 end}
    coop_main = {add_event_handler = noop}
    game = {translate_string = function(id) return id == 'ui_st_cordon' and 'Cordon' or id end}
    coop_menu = {tr = function(id, ...) return table.concat({id, ...}, ' ') end}
    coop = {
      players = function() return {{is_self = true, nick = nick}} end,
      disconnect = function() disconnects = disconnects + 1 end,
      stash_set = function(key, value)
        assert(key == 'coop_char_joined' and (value == 'dolg' or value == 'freedom'))
        notifications = notifications + 1
      end,
      send_event = function() error('unexpected gameplay event') end,
    }

    local widgets = {
      SetText = function(self, text) self.text = text end,
      TextControl = function(self) return self end,
      Show = function(self, show) self.shown = show end,
      Enable = function(self, enable) self.enabled = enable end,
      IsShown = function(self) return self.shown end,
      InitTexture = function(self, name) self.texture = name end,
      SetStretchTexture = noop,
      SetTextureColor = noop,
      AddWindow = noop,
      SetAutoDelete = noop,
    }
    local function widget() return setmetatable({shown = true, enabled = true}, {__index = widgets}) end
    function CScriptXmlInit()
      return setmetatable({ParseFile = function(_, name)
        if callbacks.on_xml_read then
          callbacks.on_xml_read(name == 'ui_coop_menu_char.xml' and xml_name or name)
        end
      end}, {__index = function() return widget end})
    end
    utils_ui = {UIInfoItem = widget, UIHint = widget}
    function utils_ui.UICellContainer()
      local grid = widget()
      grid.cell = {}
      grid.SetGridSpecs = noop
      function grid:Reinit(sections, prices)
        self.cell = {}
        for i, section in ipairs(sections) do
          local cell = widget()
          cell.section, cell.flags, cell.CountChilds = section, {info = prices[i]}, function() return 0 end
          self.cell[i] = cell
        end
      end
      function grid:TransferItem(other, _, section)
        for i, cell in ipairs(self.cell) do
          if cell.section == section then
            other.cell[#other.cell + 1] = table.remove(self.cell, i)
            return
          end
        end
      end
      return grid
    end
    function class(name)
      return function(_)
        local methods = {}
        getfenv(2)[name] = setmetatable(methods, {__call = function()
          creations = creations + 1
          local view = setmetatable({buttons = {}, shown = false}, {__index = methods})
          view.SetWndRect, view.Enable, view.Register = noop, noop, noop
          view.IsShown = widgets.IsShown
          view.ShowDialog, view.HideDialog = function(self) self.shown = true end, function(self) self.shown = false end
          function view:AddCallback(key, event, callback, receiver)
            assert(event == ui_events.BUTTON_CLICKED and receiver == self and not self.buttons[key])
            self.buttons[key] = function() return callback(self) end
          end
          methods.__init(view)
          return view
        end})
      end
    end
    super = noop

    local function load_native()
      local script = load_script([====[${native}]====])
      script.UICoopNewChar.UpdateDescr = noop -- Decorative engine text and relation measurements.
      script.faction_money = function() return 1000 end
      script.read_kit = function()
        return {free = {'bandage'}, buy_order = {'rifle', 'medkit'},
          buy = {rifle = {count = 1, cost = 60}, medkit = {count = 1, cost = 20}}}
      end
      script.faction_starts = function() return {{image = 'l01_escape', id = 'cordon'}} end
      return script
    end

    local package_source = [====[${module}]====]
    local function connect(faction, buy)
      local actual_faction, actual_buy = coop_menu_char.join_choice()
      assert(actual_faction == faction and actual_buy == buy)
      assert(coop_menu_char.join_choice() == nil)
    end
    local function offer(points, refusal, faction, flags)
      local shown = coop_menu_char.join_offer(2, points, 'l01_escape', refusal or '', flags or 0, faction or 'dolg')
      assert(shown, last_log)
      local view = coop_menu_char.GUI
      assert(view:IsShown())
      return view
    end
    local function click(view, button)
      view.buttons[button or 'btn_start']()
    end
    local function confirm(view)
      click(view)
      assert(view.btn_start.text == 'Enter Zone')
      click(view) -- A second click from the Review transition cannot confirm it.
      assert(coop_menu_char.join_choice() == nil)
      now = now + 351
      click(view)
      click(view)
    end

    local package = load_script(package_source)
    local api = coop
    coop = nil
    package.on_xml_read()
    assert(next(callbacks) == nil)
    coop = api
    coop_menu_char = load_native()
    package.on_xml_read()
    local native_offer = coop_menu_char.join_offer
    assert(callbacks.main_menu_on_init and callbacks.on_xml_read)
    callbacks.main_menu_on_init()
    local installed_offer = coop_menu_char.join_offer
    callbacks.main_menu_on_init()
    assert(installed_offer ~= native_offer and installed_offer == coop_menu_char.join_offer)

    -- A returning player loads a world with no offer. Nickname changes and travel do not create a form.
    coop_menu_char.join_closed('world')
    nick = 'Returning'
    assert(not coop_menu_char.GUI and creations == 0 and notifications == 0)

    local view = offer(100)
    assert(view.faction == 'dolg' and view.info.text:find('^Faction') and not view.CC.loadout:IsShown())
    assert(view.box_faction.texture == 'ui_new_game_flair_dolg' and view.where.text:find('Cordon'))
    click(view)
    assert(view.CC.loadout:IsShown() and view.info.text:find('^Starting gear'))
    view:On_CC_Mouse1('loadout', 1)
    assert(view.points_left == 40)
    nick = 'Renamed'
    assert(offer(100) == view and view.points_left == 40 and view.name.text == nick)
    click(view, 'btn_back')
    assert(view.info.text:find('^Faction') and not view.CC.loadout:IsShown())
    click(view)
    assert(view.CC.loadout:IsShown() and view.points_left == 40)
    click(view)
    assert(not view.CC.loadout:IsShown() and view.text_points_left.text == '40')
    view:On_CC_Mouse1('inventory', 2)
    click(view, 'check_reset')
    assert(view.points_left == 40)
    click(view, 'btn_back')
    assert(view.CC.loadout:IsShown() and view.points_left == 40)
    confirm(view)
    assert(offer(100) == view and not view.btn_start.enabled) -- Pending response survives an identical replay.
    connect('dolg', 'rifle')

    assert(offer(50, 'points') == view and view.points_left == 50 and view.btn_start.enabled)
    assert(view.status.text:find('st_coop_char_reason_points'))
    view:On_CC_Mouse1('loadout', 1)
    assert(view.points_left == 50)
    view:On_CC_Mouse1('loadout', 2)
    assert(view.points_left == 30)
    confirm(view)
    assert(offer(50, 'points') == view and not view.btn_start.enabled)
    connect('dolg', 'medkit')
    assert(offer(50, 'points') == view and view.btn_start.enabled)
    assert(offer(50, 'items') == view and view.status.text:find('st_coop_char_reason_items'))
    assert(#view:Bought() == 0 and view.points_left == 50)
    view:On_CC_Mouse1('loadout', 2)
    assert(offer(50, 'items') == view and view.points_left == 30)
    coop_menu_char.join_closed('disconnected')
    click(view)
    assert(not view:IsShown() and coop_menu_char.join_choice() == nil)

    assert(offer(100, '', 'freedom') == view and #view:Bought() == 0)
    click(view)
    view:On_CC_Mouse1('loadout', 1)
    assert(view.points_left == 40)
    assert(offer(70, '', 'freedom') == view and view.points_left == 70 and #view:Bought() == 0)
    click(view)
    confirm(view)
    click(view, 'btn_back') -- Leave after confirmation, before the engine takes the choice.
    assert(disconnects == 1 and not view:IsShown() and coop_menu_char.join_choice() == nil)
    coop_menu_char.join_closed('disconnected')

    assert(offer(0, '', 'freedom') == view and view.offer.bare and not view.offer.story)
    click(view)
    assert(view.info.text:find('st_coop_char_world_info_bare'))
    assert(not view.CC.loadout:IsShown() and #view.CC.inventory.cell == 0 and view.points_left == 0)
    confirm(view)
    connect('freedom', '')
    coop_menu_char.join_closed('disconnected')
    click(view)
    assert(coop_menu_char.join_choice() == nil and creations == 1 and notifications == 3)

    -- Cold direct connection: if the menu callback has not run, native character XML still installs the hook.
    coop_menu_char = load_native()
    package = load_script(package_source)
    package.on_xml_read()
    local cold_view = offer(80, '', 'dolg', 1)
    assert(cold_view.offer.story and cold_view.info.text:find('^Faction'))
    assert(cold_view.btn_start.text == 'Next' and not cold_view.CC.loadout:IsShown())
    click(cold_view)
    assert(cold_view.info.text:find('^Starting gear') and coop_menu_char.join_choice() == nil)
    coop_menu_char.join_closed('world')

    command = '-coop_autochoose dolg'
    assert(coop_menu_char.join_offer(2, 80, 'l01_escape', '', 0, 'freedom'))
    assert(not cold_view:IsShown())
    connect('freedom', '')
  `);
  console.log('PASS ZoneM character pre-join hooks, native offers, kit review, refusals and one-shot choices');
} finally {
  lua.global.close();
}
