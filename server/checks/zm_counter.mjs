// Exercise the shipped native window with stub widgets, native inventory, and RayLink replies.
import { Lua } from 'wasmoon-lua5.1';
import { readFileSync } from 'node:fs';

const packageRoot = new URL('../../modules/packages/zm_business/gamedata/', import.meta.url);
const source = name => readFileSync(new URL(name, packageRoot), 'utf8');
const lua = await Lua.create();
try {
  await lua.doString(`
    local env = setmetatable({}, {__index = _G})
    local function run(name, body)
        local module = name and setmetatable({}, {__index = env}) or env
        setfenv(assert(loadstring(body, name)), module)()
        return module
    end
    local layout = [==[${source('configs/ui/zm_counter.xml')}]==]
    local function noop() end
    local widgets, callbacks, requests = {}, {}, {}
    local registered, now, immediate_failure = false, 1000
    env.time_global = function() return now end
    env.Frect = function() return {set = noop} end
    env.CUIScriptWnd = {
        SetWndRect = noop, AllowMovement = noop, AllowCursor = noop, Update = noop, OnKeyboard = noop,
        ShowDialog = function(self) self.shown = true end,
        HideDialog = function(self) self.shown = false end,
        IsShown = function(self) return self.shown or false end,
        Register = function(_, widget, name) assert(widget == widgets[name]) end,
        AddCallback = function(_, name, event, fn, self)
            assert(event == env.ui_events.BUTTON_CLICKED and fn)
            callbacks[name] = function() fn(self) end
        end,
    }
    env.super = noop
    env.class = function(name)
        return function(base)
            env[name] = setmetatable({}, {__index = base, __call = function(class)
                local window = setmetatable({}, {__index = class})
                window:__init()
                return window
            end})
        end
    end
    env.ui_events = {BUTTON_CLICKED = 1, WINDOW_KEY_PRESSED = 2}
    env.DIK_keys = {DIK_ESCAPE = 1}
    env.Register_UI = function(name, module)
        assert(name == "UIZoneMBusinessCounter" and module == "zm_counter" and not registered)
        registered = true
    end
    env.Unregister_UI = function() registered = false end
    local function widget(_, path)
        local name = path:match("[^:]+$")
        assert(layout:find("<" .. name .. "[%s>]"), "missing XML node " .. path)
        local control = {
            Show = function(self, visible) assert(type(visible) == "boolean") self.visible = visible end,
            Enable = function(self, enabled) assert(type(enabled) == "boolean") self.enabled = enabled end,
            SetText = function(self, value) assert(type(value) == "string") self.text = value end,
            GetText = function(self) return self.text end,
            CaptureFocus = function(self, focused) self.focused = focused end,
        }
        widgets[name] = control
        return control
    end
    env.CScriptXmlInit = function()
        local function button(xml, path)
            local control = widget(xml, path)
            local setText = control.SetText
            control.SetText = nil
            control.TextControl = function()
                return {SetText = function(_, label) setText(control, label) end}
            end
            return control
        end
        return {ParseFile = function(_, path) assert(path == "zm_counter.xml") end,
            InitStatic = widget, InitTextWnd = widget, InitEditBox = widget, Init3tButton = button}
    end
    local inventory = {}
    local function item(id, section, condition)
        return {id = function() return id end, section = function() return section end,
            condition = function() return condition end}
    end
    env.db = {actor = {iterate_inventory = function(self, visit)
        for _, entry in ipairs(inventory) do visit(self, entry) end
    end}}
    env.coop = {
        to_host_id = function(id) return id + 100 end,
        sync = {request = function(event, args, reply)
            assert(event == "zm.business")
            requests[#requests + 1] = {args = args, reply = reply}
            if immediate_failure then return false, immediate_failure end
            return true
        end},
    }
    env.zm_catalog = run("zm_catalog", [==[${source('scripts/zm_catalog.script')}]==])
    run(nil, [==[${source('scripts/zm_counter.script')}]==])

    local function click(name)
        assert(widgets[name].visible ~= false and widgets[name].enabled ~= false, name .. " disabled")
        callbacks[name]()
    end
    local function latest(op, index)
        local request = requests[#requests]
        assert(request.args.op == op and request.args.index == index, op)
        return request
    end
    local function reply(op, index, ok, result)
        latest(op, index).reply(ok, result)
    end
    local function view(fields)
        local payload = {id = "bar", state = "available", name = "100 Rads", price = 50000,
            revision = 7, tax = 1500, days = 7, grace = 3, remaining = 9000,
            count = 0, unit = 1349, version = 3, till = 0, staffed = false}
        for key, value in pairs(fields or {}) do payload[key] = value end
        return payload
    end
    local tokens = {}
    local function mutation(op, index, id)
        local args = latest(op, index).args
        assert(args.id == id and args.revision == 7 and args.version == 3)
        assert(args.token:match("^%d+%-%d+$") and not tokens[args.token])
        tokens[args.token] = true
        return args
    end
    local function escape()
        assert(env.GUI:OnKeyboard(env.DIK_keys.DIK_ESCAPE, env.ui_events.WINDOW_KEY_PRESSED))
    end
    local bar, yard = {name = "100 Rads", clerk = "bar_barman"}, {name = "East Yard"}
    assert(env.open("bar", bar) and env.is_open() and registered)
    assert(env.open("bar", bar) and not env.open("yard", yard))
    assert(#requests == 1 and not widgets.next.enabled and not widgets.refresh.enabled)
    reply("view", 1, true, view({commission = 17}))
    assert(widgets.commission.text:find("17%%") and not widgets.purchase.visible)
    assert(widgets.title.text == "100 Rads" and widgets.acquisition.text:find("50 000 RU", 1, true))
    assert(widgets.tax.text:find("1 500 RU every 7 days", 1, true) and not widgets.name_input.visible)
    click("acquire")
    assert(#requests == 1 and widgets.status.text:find("50 000 RU", 1, true))
    escape()
    assert(env.is_open() and not widgets.confirm.visible and #requests == 1)
    click("acquire")
    click("confirm")
    assert(mutation("buy", 1, "bar").name == nil)
    callbacks.confirm()
    assert(#requests == 2 and not widgets.next.enabled)
    reply("buy", 1, false, "Insufficient funds")
    reply("view", 1, true, view({state = "occupied", count = 2, open = false}))
    assert(widgets.role.text == "Counter closed" and not widgets.purchase.enabled)
    local closed = #requests
    callbacks.purchase()
    assert(#requests == closed)
    assert(not widgets.acquire.visible and widgets.status.text == "Insufficient funds")
    assert(widgets.commission.text == "")
    click("next")
    reply("view", 2, true, view({state = "occupied", count = 3, unit = 610, staffed = true}))
    assert(widgets.product.text:find("Energy drink", 1, true))
    click("purchase")
    assert(mutation("purchase", 2, "bar").unit == 610)
    reply("purchase", 2, true, "Bought energy drink")
    reply("view", 2, true, view({state = "occupied", count = 0, unit = 610}))
    assert(not widgets.purchase.enabled and widgets.status.text == "Bought energy drink")
    click("close")
    assert(not env.is_open() and not registered)

    assert(env.open("yard", yard))
    reply("view", 1, true, view({name = "East Yard", tax = 0}))
    assert(widgets.tax.text == "No business tax" and widgets.name_input.visible)
    click("acquire")
    assert(not widgets.confirm.visible and widgets.name_input.focused)
    widgets.name_input:SetText("  East Yard Tap  ")
    click("acquire")
    assert(widgets.status.text:find("East Yard Tap", 1, true))
    click("confirm")
    assert(mutation("buy", 1, "yard").name == "East Yard Tap")
    reply("buy", 1, true, "Business founded")
    local owner = view({name = "East Yard Tap", state = "mine", count = 3, till = 9000,
        commission = 8, fees = 0, remaining = -50, hireable = true, hired = false, open = false})
    reply("view", 1, true, owner)
    assert(widgets.till.text:find("9 000 RU", 1, true) and widgets.due.text:find("Tax due now", 1, true))
    assert(widgets.commission.text:find("8%%") and widgets.staffing.text == "Hire clerk")
    assert(widgets.role.text:find("Counter closed", 1, true))
    assert(not widgets.purchase.visible and widgets.unit_input.text == "1349")
    click("staffing")
    local hire = mutation("hire", 1, "yard")
    assert(hire.unit == nil and hire.item == nil and not widgets.staffing.enabled)
    local hiring = #requests
    callbacks.staffing()
    assert(#requests == hiring)
    reply("hire", 1, false, "No clerk available")
    reply("view", 1, true, owner)
    assert(widgets.staffing.enabled and widgets.status.text == "No clerk available")
    click("staffing")
    mutation("hire", 1, "yard")
    reply("hire", 1, true, "Clerk hired")
    owner.hired = true
    reply("view", 1, true, owner)
    assert(widgets.staffing.text == "Dismiss clerk")
    assert(widgets.role.text == "Counter closed. Waiting for clerk shift.")
    click("refresh")
    owner.open, owner.fees = true, 240
    reply("view", 1, true, owner)
    assert(widgets.role.text == "Your clerk is serving at this counter")
    assert(widgets.till.text:find("9 000 RU", 1, true) and widgets.commission.text:find("240 RU", 1, true))
    click("stock")
    assert(widgets.status.text:find("inventory", 1, true) and latest("view", 1).args.id == "yard")
    inventory = {item(6, "bread", 1), item(7, "beer", 0.5), item(8, "beer", 1), item(9, "beer", 1)}
    widgets.unit_input:SetText("1400")
    click("stock")
    local stock = mutation("stock", 1, "yard")
    assert(stock.item == 108 and stock.unit == 1400)
    reply("stock", 1, true, "Stocked one Beer")
    reply("view", 1, true, owner)
    widgets.unit_input:SetText("0")
    click("price")
    assert(widgets.status.text:find("whole unit price", 1, true))
    widgets.unit_input:SetText("1401")
    click("price")
    local price = mutation("price", 1, "yard")
    assert(price.unit == 1401 and price.item == nil)
    reply("price", 1, true, "Updated Beer price")
    reply("view", 1, true, owner)

    for _, action in ipairs({"reclaim", "withdraw", "enter"}) do
        click(action)
        mutation(action, 1, "yard")
        reply(action, 1, true, "Done")
        reply("view", 1, true, owner)
    end
    owner.staffed = true
    click("refresh")
    reply("view", 1, true, owner)
    assert(not widgets.enter.enabled and widgets.role.text:find("Clerk covers when you leave", 1, true))
    click("staffing")
    mutation("dismiss", 1, "yard")
    reply("dismiss", 1, true, "Clerk dismissed")
    owner.hired = false
    reply("view", 1, true, owner)
    assert(widgets.staffing.text == "Hire clerk" and widgets.commission.text:find("240 RU", 1, true))
    assert(widgets.role.text == "You are serving at this counter")

    click("withdraw")
    local late = latest("withdraw", 1)
    now = now + 33000
    env.GUI:Update()
    assert(latest("view", 1) ~= late)
    late.reply(true, "Late reply")
    reply("view", 1, true, owner)
    assert(widgets.status.text:find("No transaction reply", 1, true))

    immediate_failure = "not connected"
    click("refresh")
    assert(widgets.refresh.enabled and widgets.status.text:find("not connected", 1, true))
    immediate_failure = nil
    click("refresh")
    local stale = latest("view", 1)
    escape()
    assert(not env.is_open() and not registered)
    assert(env.open("bar", bar))
    stale.reply(true, owner)
    assert(widgets.title.text == "100 Rads" and not widgets.refresh.enabled)
    reply("view", 1, false, "Rate limited")
    assert(widgets.refresh.enabled and widgets.status.text:find("Rate limited", 1, true))
    click("refresh")
    reply("view", 1, true, view({state = "mine", commission = 8, fees = 240, hireable = true}))
    assert(widgets.commission.text:find("8%%") and widgets.commission.text:find("240 RU", 1, true))
    assert(not widgets.staffing.visible)
    local no_barkeep_change = #requests
    callbacks.staffing()
    assert(#requests == no_barkeep_change)
    env.close()
    assert(env.open("yard", yard))
    reply("view", 1, true, view({state = "occupied", count = 3, hireable = true, hired = true, open = false}))
    assert(not widgets.staffing.visible and widgets.role.text == "Counter closed" and not widgets.purchase.enabled)
    local no_customer_change = #requests
    callbacks.staffing()
    assert(#requests == no_customer_change)
    env.close()
    assert(not env.is_open() and not registered)
  `);
  console.log('ZoneM business counter UI checks passed.');
} finally {
  lua.global.close();
}
