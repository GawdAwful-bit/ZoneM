# Bootstrapping Anomaly 1.5.3

The harness runs the stock executable from the installation root with temporary settings for 1280×720 windowed video and `keypress_on_start off`. The `-start` switch comes last because the engine parses the remainder as a console command.

Fresh runs use a temporary `gamedata/configs/axr_options.ltx`. The character settings follow the developer quick-start path in the installed game's `ui_main_menu.script` with difficulty and economy set to 1, the stalker faction and a PDA. The harness also sets `new_game_map = rookie_village`, following the location selection in `ui_mm_faction_select.script` and `plugins/new_game_start_locations.ltx`. Without this setting the actor can remain in the temporary `fake_start` level. The bridge ignores samples from that level.

The fresh-world command is `-start server(all/single/alife/new) client(localhost)`. The save path uses `-start server(NAME/single/alife/load) client(localhost)`. These start the local Anomaly simulation. ZoneM runs independently in the harness and receives the actor's position over TCP.

See the [upstream startup parser](https://github.com/themrdemonized/xray-monolith/blob/937ea5b148244f151f7c1189b165d173fb83f166/src/xrEngine/x_ray.cpp#L642-L650) and [script discovery](https://github.com/themrdemonized/xray-monolith/blob/937ea5b148244f151f7c1189b165d173fb83f166/gamedata/scripts/axr_main.script#L722-L761) for related Monolith code. Stock scripts and configuration files stay local.
