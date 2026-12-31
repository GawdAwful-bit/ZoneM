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
the patch applies without staging and can be reverse-checked. The engine
was not compiled or launched for this milestone.

On a built engine, test a stock animated body and a child attachment in a
disposable client. Check that movement, rotation, motion and removal work.
Attempt the collision and obstacle setters and verify their getters stay
false. Check the scene and the client's ALife census with a second client.
Run a ray and player movement through the visual and verify no collision.
Then remove the tree or travel and confirm both level and child attachment
lookups are empty before recreating it.
