# PDA Messages global chat

Add `"zm_pda_chat": "1.0.0"` to an opt-in ZoneM module set for RayLink b102. Open **PDA → Messages** to view Global below regular news. Each line displays the local in-game receipt time and the sender supplied by RayLink. **Write** opens RayLink’s composer. Press Enter to send or Escape to return to Messages. RayLink’s regular chat key, slash commands and HUD feed setting still apply.

The panel keeps up to 40 player lines in client Lua memory. It adds each accepted `coop_on_chat` echo once, including successive identical lines. It checks the native chat display result to avoid a second entry when RayLink uses its news fallback. World notices and command output stay in RayLink chat. A continuing-world load retains rows while the Lua state survives. A fresh Lua state starts with an empty Global panel.

The stock `give_game_news` path uses the actor’s news registry and invokes the HUD. The module uses the stock PDA subdialog callback and a small DXML layout adjustment to place the temporary Global panel underneath the news list. Stock date and category controls continue to apply to news. PDA skins that change the stock Messages list geometry may require a layout adapter.

Run `node server/checks/zm_pda_chat.mjs` from the repository root with the check dependencies installed. The check exercises ZoneM callbacks, DXML changes and simulated composer handoff. The shipped b102 DXML parser also applied the layout patch to the unpacked Messages and scrollbar XML in an offline check. Visual fit and keyboard focus still need confirmation in the released client with both 2D and interactive 3D PDA enabled. Check that typing stays in the composer, Enter sends once, Escape returns to Messages, and the regular news scrollbar remains usable.
