# Stock task progression probe

This probe samples Fanatic's first training task, `task_fanat_training_1`, in a disposable Anomaly client. It uses stock Lua getters and writes observations to the ordinary engine log. The offline tool stages one additive script and verifies the recorded sequence. It has no server integration.

## What stock Lua can read

| Observation | Source | Meaning |
| --- | --- | --- |
| `in_progress` | `db.actor:get_task_state(id)` | Monolith found an active task with this ID. |
| `missing` or `inactive` | `db.actor:get_task(id, false)` after `get_task_state` returns `task.task_dummy` | The unfiltered lookup tells whether an engine record remains. It cannot distinguish a completed record from a failed one. |
| Numeric stage and Lua status | `task_manager.get_task_manager().task_info[id]` | Task-specific bookkeeping. Fanatic's tutorial starts at stage `0`. Dialogue advances through info portions without changing that number. Stock can remove the Lua record at either terminal outcome. |
| Dialogue and failure flags | `has_alife_info` | The probe reads `fanat_training_start_done`, `fanat_training_artefact_taken_done`, `fanat_training_back_to_village_done`, and `esc_2_12_stalker_fanat_death`. |

In stock `gameplay/dialogs_escape.xml`, accepting `fanat_training_start` invokes `dialogs_mlr.give_task_fanat_training_1` and sets the start flag. `misc/task/tm_escape.ltx` uses separate dialogue flags to select the PDA title and target. Returning to the village and finishing Fanatic's dialogue sets the completion condition. Fanatic's death supplies the failure condition.

Monolith runs phrase actions through `CPhraseDialog::SayPhrase` and `CDialogScriptHelper::Action` in `PhraseDialog.cpp` and `PhraseScript.cpp`. Info additions go through `TransferInfo`. The actor's inventory callback reaches `bind_stalker_ext.actor_on_info_callback`. Native task changes go through `CGameTask::ChangeStateCallback`, the actor's `callback.task_state` binder, and `bind_stalker_ext.actor_on_task_callback`. The stock task handler runs rewards, failure effects and cleanup. Its task callback has no `SendScriptCallback` dispatch for an additive observer. The probe samples after the stock manager update using the ordinary `actor_on_update` callback and marks actor lifetimes using `actor_on_first_update`. This captures stable observations and can miss transient states between the 250 ms samples.

`CScriptGameObject::GetGameTaskState` uses `HasGameTask(id, true)`, whose predicate filters out all terminal states. The stock `CGameTask` Lua binding exposes the ID, title and other fields without exposing `GetTaskState` on the returned task object. For this one tutorial, `verify … complete` treats the observed return flag, inactive native record, removed Lua record and clear death flag as completion evidence. It does not report that it read a terminal engine enum.

## Reference decisions

- **Vanilla X-Ray PvP.** `game_sv_artefacthunt.cpp` scores an objective in `OnArtefactOnBase`, sends a discrete match event, and exports snapshot state through `net_Export_State`. `game_cl_artefacthunt.cpp` imports the snapshot and handles the event for display. `game_sv_mp.cpp::OnRoundStart` resets match state. `Level.cpp` updates game tasks in single-player. Retain the distinction between an objective transition and a state snapshot. Round scores and match reset do not provide a persistent Anomaly task model.
- **xrRazom.** `xrr_rpc_pda.cpp` routes quest lists and acceptance between a peer and the host. `xrr_patch_quests.script::OnQuestAccept` uses a host actor dialogue context and `broadcast_task` sends the native stage and display data. `xrr_net_client.script::OnJoinTask` restores the stage and `OnForcedTaskState` applies an explicit outcome. `forced_task_during_load.lua` checks delivery across a level load. Retain the distinction between acceptance, a refreshed snapshot, and a terminal outcome. The patch relies on a host actor, dialogue locks and reward handling that ZoneM has yet to supply for progression.
- **ZoneM and pinned Monolith.** `launcher/controller.mjs::play` prepares a fresh native game. `src/server.mjs` uses `src/persistence.mjs::openWorld` for per-character checkpoints and restores the accepted pose and supported inventory and vitals. `dedicated/server.mjs` manages separate per-map workers and their native world snapshots. The client task manager currently lives in the client's native ALife save. `game_sv_single.cpp::restart_simulator` can reconstruct the Lua VM when loading that save, so the probe records a new `BEGIN` on ALife startup as well as actor lifetimes within each startup. The probe adds no messages or persistence. Future authority would need validated world and task keys, a specific dialogue action, and a separately committed outcome and reward.

## Offline stage and disposable client verification

1. From the repository root, run `node harness/progression-probe.mjs stage`. It prints a unique run ID and the path to a new `.local/progression-probe-*` overlay. This command neither opens nor needs a game installation.
2. Use a separate, disposable copy of the verified Anomaly 1.5.3 and Monolith MT game. With the game closed, copy just the generated `zonem_progression_probe.script` into its `gamedata/scripts` directory. Leave existing files in place. Start that game's DX11 executable directly as a stock single-player client. Start a new ordinary Loner game with story mode in Rookie Village. Let initial loading finish before talking to Fanatic.
3. Accept Fanatic's training through his normal dialogue. Wait a moment after the PDA task appears. For the completion run, follow the stock objectives through the artefact handover dialogue and the return dialogue in Rookie Village. Pause a moment after the artefact dialogue so the active task sample can capture that flag. Check the completed task in the PDA. For the reload run, save while the task is active and load that save in the same process. Wait for the PDA to show the restored task. Run completion and reload in separate fresh clients with separate run IDs.
4. Exit the client so its log is flushed. Verify the single engine log under the disposable game's configured appdata `logs` folder. Use the run ID printed by `stage`. The default check is `accept`.

```powershell
$log = 'C:/Test/DisposableAnomaly/appdata/logs/engine.log'
$run = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' # Replace with the staged run ID.
node harness/progression-probe.mjs verify $log $run accept
node harness/progression-probe.mjs verify $log $run complete
node harness/progression-probe.mjs verify $log $run reload
```

The verifier emits matching snapshots as JSON and exits nonzero for missing or inconsistent evidence. `reload` checks the first stable snapshot of the next observed actor lifetime against the active task before it. Supply a single process log since the verifier cannot establish process identity from concatenated logs. The probe does not record dialogue text, task targets, credentials or item details. Remove the probe script from the disposable copy when finished.

Offline tests cover the parser, required evidence, and handler behavior in Lua 5.1 with stubbed stock APIs. The disposable-client procedure still needs a live run. It can establish local task observability and native save restoration. It leaves shared dialogue, authoritative rewards, and reconnect across ZoneM worker or client restarts open.

## Unattended worker acceptance

On Windows with Node 24, use a closed, verified launcher `Game` directory as the source. The second path must be new and outside that game, with an existing parent. The checkout also needs the pinned Anomaly `itms_manager.script` at `.local/unpacker/scripts/scripts/itms_manager.script`.

```powershell
node harness/progression-worker.mjs C:/Test/ZoneM/Game C:/Test/FanaticWorker --live
```

The runner uses `provisionWorker` to create a fresh disposable Cordon copy, then starts it with `persist: false`. An armed, single-use Lua driver waits for the observer's clean baseline, stock starting equipment, and the living, online Fanatic story actor. It checks the stock Loner and novice conditions. Monolith exposes `run_talk_dialog` without a Lua phrase-selection binding. The driver dispatches phrase 3's stock info transfer and its companion, task and ammo callbacks in engine order. It does not navigate dialogue menus. The callback receives the native speakers, dialogue ID and phrase ID. The stock task manager supplies the task and models the normal acceptance side effects inside this copy.

The worker acknowledges only after the independent observer samples stage `0`, Lua status `selected`, native `in_progress`, and the acceptance flag. The runner requests the normal worker quit, verifies the flushed engine log and checks for a clean exit, a released worker lock and an empty save directory. A 90-second acceptance timeout uses the same worker shutdown path. The pinned stock startup equipment overlay suppresses its unconditional first autosave while preserving the equipment code. The runner removes its staged scripts and arm file after exit and retains the disposable worker and logs for inspection. The unattended path tests acceptance only.

For this step, vanilla `PhraseScript.cpp::CDialogScriptHelper::Action` and Monolith both transfer info before invoking the phrase's actions with the speaker objects. PvP's `OnArtefactOnBase` remains a match event and supplies no Lua acceptance entry point. xrRazom's `xrr_dialog_delegate.script` can run named stock effects on a host with the peer's locked NPC, and `xrr_patch_quest_story_dialogs.script` uses that path for Fanatic's second training task. We use the named-stock-action pattern locally on a disposable actor. Host routing, synthetic talk state and peer-controlled action identifiers are outside this harness.

Run `node --test test/progression*.test.mjs` for the offline checks. They exercise the Lua dispatcher, pinned autosave overlay, copied game fixture, log verification and timeout shutdown using stubs. The live DX11 run verified a clean baseline followed by the stock task at stage 0, selected and in progress. It also exposed the engine's private move from fake_start into Cordon. That move wrote and immediately reloaded one autosave pair before the first Cordon sample. The runner now checks both log events and their order before removing that exact pair from the fresh test worker. Unexpected or later saves fail the test. The repeated run shut down cleanly with zero saves remaining. Client interaction, completion and durable progress on reconnect are separate checks.

## Character-bound acceptance and reconnect

The optional [training observer](../src/training.mjs) binds the worker's single native actor to one persistent Cordon character before the phrase runs. A second reservation for the same worker or character fails, including after an interruption. The controller must observe the original active task and the matching initial state restored under a different worker epoch. It then confirms the checkpoint once. A repeated confirmation for that exact checkpoint returns the previous decision. No player message can reserve or confirm a task.

The server exposes only the initial stock task ID, stage and status to the authenticated owner on join and in scene updates when the observer is explicitly attached. Other characters and other worlds receive nothing. The defaults stay unchanged. This narrow import does not implement a quest giver, shared rewards, task completion or subsequent updates. An unresolved reservation needs native reconciliation before the dialogue can be retried.

CoP's `OnArtefactOnBase` and `net_Export_State` separate the authoritative event from state sent on join. xrRazom's `xrr_patch_quests.script::broadcast_task` publishes from one host actor. Monolith's `CDialogScriptHelper::Action` can run side effects. ZoneM therefore sends a read-only task snapshot, without replaying phrase actions, adding ammo or recruiting a companion on reconnect. [Focused tests](../test/training.test.mjs) use SQLite and real loopback TCP with fixture observations. They cover duplicate reservations across connections, stale worker epochs, conflicting reports, a new server instance and two separate accounts.
