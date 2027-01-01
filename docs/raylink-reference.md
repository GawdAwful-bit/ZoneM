# Direct RayLink checks

ZoneM now exercises the [engine](https://github.com/stormie-labs/RayLink-Engine/tree/6901ffec08e008dfd36745486b08f8adc9dee74f) and [companion scripts and tests](https://github.com/stormie-labs/RayLink-Coop/tree/c9c61d5da95403c2a9bdbfd4dfda8375f65ab20a) at their matching Dev 79 tags. The newer script snapshot 06a71fd expected a journal operation absent from the public Dev 79 engine. Using matched pins let the original tests compile unchanged.

## How to run

After installing the project's development dependencies, use a private directory with the pinned Git objects. The native command needs tar and a C++17 compiler. On Windows the test used LLVM-MinGW with clang++ on PATH. Set CXX to an absolute compiler path if needed. The final report argument is optional and must point to a successful ZoneM native cohort test.

```powershell
git clone --no-checkout --depth=1 --branch dev-79 https://github.com/stormie-labs/RayLink-Engine.git .local/ray417
git clone --no-checkout --depth=1 --branch dev-79 https://github.com/stormie-labs/RayLink-Coop.git .local/raylua417
node harness/raylink-reference.mjs
node harness/raylink-native.mjs .local/ray417 .local/raylua417 .local/cohort330/report.json
```

The harness reads pinned objects. The C++ build stays under a new ignored scratch directory. Nothing from these repositories is packaged in ZoneM. Check [engine terms](https://github.com/stormie-labs/RayLink-Engine/blob/6901ffec08e008dfd36745486b08f8adc9dee74f/License.txt), notices for individual files and any separate script permissions before distribution.

## Evidence

- Lua 5.1 ran the upstream dedicated startup (85), squad decisions and state (49), map labels (17) and distant world interactions (37) suites. All 188 checks passed. Each suite uses the upstream game stubs in a separate VM. The distant-world suite includes its required GAMMA adapters. No external scripts are installed on a player's game.
- The C++ runner compiled eleven upstream test files against the actual engine headers, wire, protocol and content rules. It registers the original tests without the network test main. All 265 cases passed. The randomized transfer test completed 300,000 runs on four threads in 10.454 seconds. This measures simulated transfers on one machine.
- The [ZoneM replay](../harness/raylink-squad.cpp) passed a three-stalker squad from a previous two-worker native run to RayLink's actual Ledger and Holder. One member had died and the inventory evidence changed. The receiving worker got identical post-death bytes following both an ordinary handback and a lost source after its release acknowledgement. A delayed commit after reassignment left the new owner and generation intact. The inputs are serialized ZoneM observations. RayLink treats them as opaque bytes. This proves neither live ALife activation nor a disk recovery of that world.

## What to reuse

Original PvP migrates object ownership within the match. xrRazom registers squad membership and online state around a single host simulation. Pinned Monolith makes local switching decisions. See the [comparison and native experiments](squad-common-root.md). A publication filter alone leaves the hidden copy's simulation alive.

RayLink's [transfer ledger](https://github.com/stormie-labs/RayLink-Engine/blob/6901ffec08e008dfd36745486b08f8adc9dee74f/src/xrCoop/srv/coop_xfer.h) fences writers during transfer. The [world-side bridge](https://github.com/stormie-labs/RayLink-Engine/blob/6901ffec08e008dfd36745486b08f8adc9dee74f/src/xrGame/coop/srv/coop_levels_xfer.cpp#L242) marks the transferred squad and its members online and removes offline scheduling and graph participation through the [ALife hooks](https://github.com/stormie-labs/RayLink-Engine/blob/6901ffec08e008dfd36745486b08f8adc9dee74f/src/xrGame/coop/srv/coop_levels_alife.cpp#L294). On handback, the world applies returned state before offline activity resumes. Keep that boundary when testing native adoption. Never equate a reused 16-bit native ID with a durable ZoneM lifetime across different saves.

The [dedicated role](https://github.com/stormie-labs/RayLink-Engine/blob/6901ffec08e008dfd36745486b08f8adc9dee74f/src/xrEngine/srv/coop_server_process.cpp) still uses a [D3D11 WARP device](https://github.com/stormie-labs/RayLink-Engine/blob/6901ffec08e008dfd36745486b08f8adc9dee74f/src/Layers/xrRenderDX10/dx10HW.cpp#L781). Its [game listener](https://github.com/stormie-labs/RayLink-Engine/blob/6901ffec08e008dfd36745486b08f8adc9dee74f/src/xrCoop/coop_transport.cpp#L208) binds all interfaces. Isolate it before testing a world session. The [xrMPE server manager](https://github.com/Rammaken/xrMPE_DSM/blob/4a22fee30deb79a8bf72775f2e175356d7a5b41b/src/Source/ui_manager.java#L1201) shows executable, map and launch settings. Its scope does not include the engine's squad transfer implementation.

## Hidden startup

The [Dev 79 package](https://github.com/stormie-labs/RayLink-Coop/releases/tag/dev-79) matched its published archive digest. In a fresh private Anomaly 1.5.3 copy, the Engine and Core layers booted the DX11 AVX executable using a separate appdata directory and the upstream hidden dedicated flags. It identified b79 p40, logged a 64 by 64 WARP target without a swap chain and zero players, and waited for a world without a visible window. Closing standard input produced the saving and down phases and exit code zero. This idle check never issued a new-world or load command and cannot establish playable session, save or map worker behavior.
