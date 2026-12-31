# Native menu widgets

Use `zonem_ui` from a Lua class derived from `CUIScriptWnd`. Call
`init(self)` after `super()`, then build the background before the
interactive controls. All positions and sizes use Anomaly's 1024 × 768
dialog coordinates. The game scales that canvas to the current display.

~~~lua
class "ExampleWindow" (CUIScriptWnd)

function ExampleWindow:__init()
    super()
    zonem_ui.init(self)
    zonem_ui.background(self, 180, 120, 664, 528)
    self.status = zonem_ui.label(self, "Item section", 210, 150, 280, 30, true)
    self.input = zonem_ui.edit(self, "item", 210, 200, 280, 32)
    self.apply = zonem_ui.button(self, "apply", "Apply", 500, 200, 96, 32, function(wnd)
        zonem_ui.text(wnd.status, wnd.input:GetText())
    end)
end
~~~

| Helper | Behavior |
| --- | --- |
| `init(wnd)` | Sets the dialog rectangle and loads the stock XML templates once for that dialog. Returns `wnd`. |
| `background(wnd, x, y, w, h)` | Returns a passive dark panel using Anomaly's stock PDA texture. |
| `label(wnd, text, x, y, w, h, accent)` | Returns a passive text widget. A truthy `accent` uses a larger, warm caption. |
| `text(widget, text)` | Replaces label or button text with a literal string. |
| `button(wnd, name, text, x, y, w, h, fn)` | Returns a registered native button. On click, calls `fn(wnd)`. |
| `edit(wnd, name, x, y, w, h)` | Returns a registered `CUIEditBox` with `GetText()`, `SetText(value)`, and native focus. |

Use distinct names for buttons and edits within a dialog. Widget
factories attach each child to the dialog and give the parent ownership.
Keep the window's open and close paths in the calling module. Preserve
`CUIScriptWnd.OnKeyboard(self, dik, action)` and
`CUIScriptWnd.Update(self)` when overriding them. For initial keyboard
focus, call `input:CaptureFocus(true)` after showing the dialog.

## Reference decisions

| Area | Original PvP | xrRazom and ZoneM |
| --- | --- | --- |
| Widget registration and clicks | `CUISpawnWnd` initializes native XML buttons and handles `BUTTON_CLICKED`. The generic `CUIDialogWndEx` connects a registered control to its message target and finds callbacks by name and event. [Match selector](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ui/UISpawnWnd.cpp#L67-L99) · [Script dialog dispatch](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ui/UIScriptWnd.cpp#L15-L58) | The map-mark dialog uses a derived `CUIScriptWnd`, named buttons, and `AddCallback`. ZoneM follows that pattern. It uses a stock-textured `CUIButton` for arbitrary dimensions because Monolith's Lua size setter leaves an XML `CUI3tButton`'s separate texture child at its original size. [xrRazom map-mark dialog](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/xrRazom/gamedata/scripts/xrr_map_marks.script#L17-L76) · [Monolith size binding](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/ui/UIWindow.h#L264-L267) · [Native button drawing](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/ui/UIButton.cpp#L91-L121) |
| Text input | `CUICustomEdit` captures the keyboard on mouse focus and passes input to the native editor. [CoP edit focus](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ui/UICustomEdit.cpp#L112-L162) | xrRazom's chat forwards base keyboard handling and uses `CaptureFocus` on its XML editbox. ZoneM uses the same native input path and refreshes the stock edit texture after resizing its rectangle. [xrRazom chat](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/xrRazom/gamedata/scripts/xrr_chat.script#L39-L92) · [Monolith edit frame sizing](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/ui/UIEditBox.cpp#L15-L43) |

The stock Anomaly paths are `dbg_main_console:ln`,
`dbg_spawn_name_i:cap_name`, and `dbg_spawn_name_i:input_name` in
`ui_debug_launcher.xml`. Both normal and widescreen templates contain
these nodes. The stock debug launcher and backpack dialogs use the
same edit texture. See [references.md](references.md) for the Git pins.

## Verification

~~~powershell
node --test test/native-ui.test.mjs test/loot-ui.test.mjs
~~~

The Lua mocks check dialog bounds, passive decoration, independent
callback names, and edit sizing and text. In a disposable live
client, check widescreen layout, button hitboxes, multiple input fields,
typing and clipboard behavior, and close/reopen focus. The [live dialog test](owner-ui.md#live-dialog-check) verifies the rendered layout and programmatic filtering. Physical input still needs review.
