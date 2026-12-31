# Render-only Monolith level attachments

`native/visual-only.patch` adds an opt-in Lua constructor to the pinned
Windows Monolith engine at `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12`.
ZoneM can use it for the existing remote-player and NPC attachment trees.
The patch does not change the ZoneM renderer or its network protocol.

## Build and use

Check the patch before applying it to a private checkout at the pin.

```powershell
node native/visual-only.mjs .local/engine9
node native/visual-only.mjs E:\path\to\private-monolith --apply
```

The helper matches the three engine source files to their pinned Git
blobs and runs `git apply --check`. Only the explicit `--apply` form
writes files, and it refuses the `.local/engine9` reference. It does not
stage changes. Run it on sources that have not already been patched.
Build the usual Monolith DX11 target from that private checkout.

Use `level.add_visual_attachment(name, model)` from an active game level.
It returns a `ScriptAttachment` or `nil` for an unavailable level,
duplicate root name, or missing or incompatible model. Use the renderer's
verified stock model resolver before calling it. Paths below illustrate
the call shape and should come from that local resolver in production.

```lua
if type(level.add_visual_attachment) == "function" then
    local name = "zonem_population_example"
    local proxy = level.add_visual_attachment(name, [[actors\stalker_neutral\stalker_neutral_1]])
    if proxy then
        proxy:set_position(10, 0, 20)
        proxy:set_rotation(90, 0, 0)
        proxy:play_motion("idle", false, 1)
        assert(proxy:get_physics_shell() == nil)
        assert(not proxy:get_collidable())
        assert(not proxy:get_obstacle())
        assert(not proxy:get_cam_collide())
        -- Call level.remove_attachment(name) when the replica leaves.
    end
end
```

For the current bolt-root and body-child layout, replace just the level
root constructor. `root:add_attachment("body", model)` and equipment
children inherit render-only mode. Keep the existing scene transforms,
animation and teardown. On an unpatched engine the constructor is absent,
so keep the existing attachment setup for that engine. If a patched
constructor returns `nil`, skip that replica or select another verified
local model. Remove and recreate a render-only attachment to change its
model or root name.

## Scope and guards

The attachment registers its renderable spatial entry and uses ordinary
attachment drawing, bones and transforms. It never creates a `CGameObject`
or CSE and never enters the native network-object list or ALife registry.
It skips both the attachment collision-form allocation and every call to
the physics-shell constructor. Collision queries receive no collidable
cast. The collision and obstacle setters cannot set collision, camera
or AI visibility flags for the new mode.

The mode is fixed at creation. A render-only attachment can be parented
only to a render-only attachment or the level. Parenting to a live game
object, adopting its model through `model_instance`, and attachment cycles
are rejected. The constructor preflights local model existence and accepts
skeletal render visuals. Corrupt or untrusted meshes remain outside this
interface's contract. Ordinary `level.add_attachment` still uses its stock
physics path. No pose streaming is included.

## Verification

```powershell
git -C .local/engine9 apply --check E:/ZoneM/native/visual-only.patch
node --test test/visual-only.test.mjs
```

The tests check the pinned reference and apply the patch to a disposable
CRLF worktree. They cover missing arguments, wrong pins, modified source,
linked directories and refusal to write the reference. They also check
the patch applies without staging and can be reverse-checked. The separate live results appear below.

## Live probe

Stage a disposable Windows Anomaly 1.5.3 directory with the stock
`db/` and `fsgame.ltx`, the usual `bin/` runtime files, and the patched
`bin/AnomalyDX11.exe`. Leave `appdata/` and `gamedata/` empty or absent.
Use ordinary directories and files throughout the staged layout. Run from
the ZoneM checkout root.

```powershell
node harness/visual-only.mjs --live --root 'E:\path\to\disposable-game'
```

The game harness boots a fresh Cordon session and writes its usual
`appdata/zonem/test.flag`. A temporary Lua overlay needs both that marker
and a per-run request. It checks that the bolt carrier and stock stalker
child have no physics shell, collidable flag, camera collision, obstacle
flag, physics shapes, or gameplay parent before and after exercising
their setters. It checks child transform inheritance and looks for the
probe names in the native ALife registry. The stalker then plays
`norm_death_0`, and the probe measures a drop of at least 0.4 m at the
head bone over successive actor updates. Finally it removes and reuses
the child and root names and verifies their lookups disappear.

The command needs a complete receipt and a clean game exit to pass. The
report folder is printed at the end and contains `visual-probe.txt`
when the Lua probe completes, plus the normal harness report and game
logs. The harness removes its loose scripts, request files, and temporary
test configuration. Game-created appdata stays in the disposable root.
Use fresh appdata before another run.

The obstacle getter and named ALife census exercise the Lua-facing AI
checks. Raycasts, player movement through the visual, and map travel
still require separate in-engine checks.

```powershell
node --test test/visual-live.test.mjs test/visual-only.test.mjs
```

These tests use a fake game runner and a mocked Lua engine for the live
probe. They do not start Anomaly.

## Native DX11 result

The [experimental client](https://github.com/GawdAwful-bit/ZoneM/actions/runs/52901045895) compiled from pinned Monolith with the opt-in binding. Its first launch exposed a cold-cache failure. The native model-pool existence check with no_prefetch enabled checks loaded resources only. The probe now preloads the locally verified bolt and stock bandit assets. The renderer does the same for the approved root, body and held model when the binding exists.

The live probe measured a 0.411 m head drop during a 1,367 ms death cycle. Root and child remained shell-free after attempts to set collision, camera collision, physics shapes, obstacle flags and parent. The test verified removal, name reuse and a clean exit. The 0.6 public launcher continues to use the unmodified Monolith client.

Two fresh experimental clients then passed all 19 paired checks, including mutual transforms, motion and removal on exit. The launcher and worker now derive a temporary DX11 weapon-dot shader only from the pinned local 1.5.3 archive. The duplicate unused TEXCOORD0 parameter caused X3536 and stalled one client on startup. The original archive stays unchanged, preexisting overrides are preserved, and both loose corrections were removed after the verified pair exited. No stock shader source is distributed with ZoneM.
