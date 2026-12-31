# Native two-zone combat run

Use Node.js 24 on Windows with a closed, provisioned worker as the source. Give the run a fresh directory outside the source. The run creates two worker copies, a private loopback TLS listener, a fresh SQLite database and two fixture accounts. Provisioning excludes the source worker's `appdata`, including its saves. The new worlds start from their stock Cordon and Garbage starts.

```powershell
node harness/zone-combat-live.mjs --live --source E:/Test/stopped-worker --root E:/Test/zone-combat-01
```

An optional `--spawn PATH` supplies the extracted stock `all.spawn` to the production worker's cross-table loader. Omitting it uses the production fallback. The runner refuses a source with a worker lock, a reused run directory and execution without `--live`. `report.json` records evidence or failure. The output is private and includes the two new worker saves. The runner handles Ctrl+C with an orderly stop.

## What it verifies

- The admin preflight sends `god` to the traveller and `noclip` to the observer through the production owner interface. The fixture TCP controllers confirm their own commands. The probe checks that the other controller's flags stay clear, that the combat target keys stay unchanged through the toggles, and that both players and their keys leave before combat begins.
- On each visit, the Lua hook binds one stock `dog_weak` in a stock `simulation_dog` squad to the current ready native proxy. It limits that fixture dog's enemy choice to the intended proxy. Neither the worker actor nor another active player's proxy is accepted as the intended victim. The hook uses stock navigation vertices, the stock squad member API and native enemy selection. It does not construct damage or write `attacks.txt`. The Node side waits for a production melee hit carrying the selected proxy's key and the native dog's engine ID. It checks that the worker actor and the attacked proxy are absent from NPC replication and that the dog appears as a native NPC.
- The runner invokes the [TCP transfer probe](zone-combat.md) for Cordon to Garbage, Garbage reconnect and the Cordon return. It requires the probe to consume the same hit sequence and source recorded from each worker's attack mailbox. Native setup runs while scene requests keep the combat target alive. Each worker then removes its fixture squad through the stock release path and confirms it is gone before production shutdown saves the fresh world. The report records the committed generation and normal process exit for each map.

The admin test covers server control routing and the fixture controllers' acknowledgements. The combat test covers a native hit to a server-owned proxy and delivery to the corresponding synthetic TCP player. Damage application and admin effects on a rendered player actor require a separate native client test. A blocked spawn lane, hostile acquisition delay, or failed native cleanup fails the run with its last completed evidence. The runner does not exercise the synthetic startup-failure injections or restart the workers mid-run.

## References and verification

- CoP PvP and pinned Monolith queue `GE_HIT` as a delayed game event. The probe follows the native damage source and victim through ZoneM's worker attack receipt. Monolith's `CScriptGameObject::set_enemy_callback` sets the native enemy usefulness filter. The hook limits that filter to its one stock dog, and production combat code still handles every hit. [CoP hit event](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event.cpp#L130) · [CoP enemy selection](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/enemy_manager.cpp#L58) · [Monolith hit event](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/xrServer_process_event.cpp#L145) · [Monolith enemy callback](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_game_object_use.cpp#L190)
- xrRazom releases the proxy and prunes its AI state on peer departure. Its level transition clears group readiness as the host leaves the old world. This run keeps independent workers on both maps, so each visit binds the dog's filter to the new current target, while departure and save remain on the stock worker path. [xrRazom peer departure](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_manager.cpp#L402-L427) · [xrRazom transition](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L684-L706)
- The stock Anomaly `simulation_dog` and `dog_weak` sections come from `squad_descr_default_mutants.ltx` and `m_dog.ltx`. The fixture uses `sim_squad_scripted:add_squad_member`, `SIMBOARD:setup_squad_and_group`, and `sim_squad_scripted:remove_squad`. The existing duel harness supplied the worker mailbox and encounter evidence pattern. [Native duel harness](../harness/native-duel.mjs)

```powershell
node --test --test-concurrency=1 test/zone-combat-live.test.mjs test/admin-playtest.test.mjs test/zone-combat.test.mjs
```

The targeted tests exercise root guards, hit and receipt matching, real TLS admin routing, the Lua hook with mocked stock APIs, and the existing deterministic TCP transfer fixture. Eleven tests passed across these three suites.

## Native run

The enemy usefulness callback filters eligible targets. It did not reliably provoke stationary dog encounters. The disposable workers now enable the managed combat vision path. Once the fixture is online the harness may fire one PM round from the ready proxy via the production simulation ray and damage path, only if the healthy fixture dog is the verified first contact. Each new visit requires the previous fixture and its squad to leave the simulation before a replacement is created.

Two Windows DX11 workers with two TLS controllers passed four visits. Cordon and Garbage each produced melee sequence 1, followed by sequence 2 in Garbage after a fresh login and in Cordon after returning. All four consumed the expected source and destination. Both workers saved and exited normally. This proves retaliation and isolation under controlled targeting. Passive acquisition, player-side weapon use, visual feedback, rollback and a process restart are outside this run.
