# Hidden Monolith simulation worker

ZoneM worker mode keeps the normal DirectX 11 Monolith engine and its
ALife simulation. It suppresses the startup splash, keeps the required
Win32 render window hidden and prevents normal graphics settings from
switching it to fullscreen. Once a level is ready and precache has
finished, the engine skips the regular scene, UI drawing and swap-chain
presentation. A 16 ms minimum frame interval limits idle CPU use once
presentation stops pacing the loop.

## Build and enable

Use a private Monolith checkout at `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12`
with the DX11 source files materialized. Run the first command to validate
the source and the second to apply the same changes.

```powershell
node native/worker-mode.mjs E:\path\to\private-monolith
node native/worker-mode.mjs E:\path\to\private-monolith --apply
```

The tool checks the checkout root and commit, verifies all eight source
files against their pinned Git blobs, and requires each source anchor to
occur exactly once. It rejects linked paths, local source drift and a
partially applied patch before any replacement. Reapplying a complete
patch reports `already-applied`. The local `.local/engine9` reference is
read-only. The transformer makes no Git index or history changes and
does not fetch missing objects.

Build the usual Windows DX11 Monolith executable from the patched
checkout. The ZoneM worker spawner sets `ZONEM_WORKER_MODE=1` only for its own child. The stock executable ignores it. Keep the ordinary ZoneM worker arguments and working directory.
Leave the variable unset for the launcher and player processes. The
binary uses ordinary behavior unless this value is exactly `1`. This
opt-in is separate from Monolith's compile-time dedicated-server mode.
The server ZIP does not include a patched executable. The pinned build workflow retains the test executable and its upstream License.txt for one day for noncommercial validation. Use it only in an isolated worker copy. Leave the player installation untouched.

The [paired build](https://github.com/GawdAwful-bit/ZoneM/actions/runs/52895141426) compiled and inspected both the untouched engine and the worker variant. This establishes build compatibility only.

## Engine behavior and limits

Map loads and reloads can still draw and present to the hidden window.
`CRenderDevice::End()` advances the precache countdown, restores sound,
releases loading resources and lets the game run its load-completion
callbacks. The patch disables the loading-screen key wait for the worker
and preserves that sequence. Ordinary engine event dispatch, level and
ALife updates, the threaded scheduler, physics and save handling stay in
the existing loop. `OnFrameSkipped()` clears skipped font work after the
worker tasks join.

The process still creates a graphics device, swap chain and hidden HWND
and still loads render resources. It requires the normal Windows desktop
and DX11 environment. Startup or driver error dialogs can still appear.
The scene is suppressed during steady-state simulation. GPU-free
execution and service-session startup are outside this patch.

## Verification

`node --test test/worker-mode.test.mjs` checks source preflight, dry-run,
apply and idempotence, and refusal of linked, modified and partially
patched sources. The checkout test runs when `.local/engine9` exists or
when `ZONEM_MONOLITH_TEST_CHECKOUT` points to a pinned local reference.
It materializes the eight files in a disposable test checkout using the
local Git object store. That test does not build or launch Monolith.

For runtime verification on a built worker, check that no splash or game
window appears, then look for `ZoneM worker: steady-state scene drawing
and presentation disabled` in the engine log. Confirm population snapshots
continue advancing with zero players, a dedicated worker save completes,
and a restart resumes it. Repeat with a regular player process to check
that the usual window and rendering still work with the opt-in unset.

## Stock executable fallback

On Windows the server package includes WorkerWindow.exe, built from [WorkerWindow.cs](../dedicated/WorkerWindow.cs) using the .NET Framework C# compiler. It verifies the process path and parent, window title, class and owner before hiding the stock worker. The window may appear briefly. Set ZONEM_SHOW_WORKER=1 for troubleshooting. This fallback still renders and requires a graphical desktop. Running the worker directly from source requires building the helper beside worker.mjs to enable window hiding.

## Native runtime verification

The [Windows validation build](https://github.com/GawdAwful-bit/ZoneM/actions/runs/52896888740) ran on a disposable Cordon installation. The executable SHA-256 was `2e9351692a85886321907980bfe0e001907e0789ce76a71340d00c475b0c1c38`. With no player clients connected, the engine log confirmed the steady-state drawing and presentation cut. The harness acquired a combat target, killed a native stalker, rotated two live saves and interrupted the worker before its final shutdown save. A replacement process loaded the same dead stalker ID without a temporary target in its population, then saved at shutdown. No external window helper was installed for this run.

To repeat, place the worker build and its license in a disposable copy, then run `node harness/native-save.mjs <copy> <new-worker-folder> --live`. Inspect the actual worker log after exit. This run requires a desktop and a working DX11 device for startup and precache.

## Travel on the patched workers

Two disposable Windows clients and the packaged server from 5b7b9e8 ran with separate patched Cordon and Garbage workers. The paired harness used --worker, --garbage, --simultaneous and --duplicate. Both clients entered the cold destination before the first transfer reply and saw each other there. One returned to Cordon while its teammate stayed in Garbage. Both reunited on their original connections. One process ran per map and each logged the drawing and presentation cut. A duplicate login failed without displacing either authenticated client. The engines still need DX11 to load.

## Distant combat experiment

The patched worker can test [native multiplayer object updates](active-objects.md) when both ZONEM_WORKER_MODE and ZONEM_WORKER_ACTIVE_OBJECTS are exactly 1. The normal server only sets the first flag. The experimental path leaves inactive ALife objects offline. Record the engine log marker before attributing results to that option.
