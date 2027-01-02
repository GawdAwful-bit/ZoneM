# ZoneM roadmap

ZoneM runs Freeplay on a narrow [RayLink server fork](server/README.md). RayLink handles gameplay, identity and persistence. The launcher retains an explicit Stock RayLink choice for upstream servers.

## 1. Retire the custom server

- [x] Archive the previous implementation and pending experiments locally on `archive/pre-raylink`. The last published pre-transition commit is `8e45965`.
- [x] Remove the old server, native patches, client bridge, custom accounts, gameplay tests and obsolete release jobs from main.

## 2. Launcher

- [x] v0.15.2 returns players to the launcher on deliberate exit from a ZoneM session. Two [disposable client checks](launcher/checks/Return.Tests.ps1) reached character creation, chose Leave, disconnected and exited with code 0. The [Windows package harness](launcher/checks/Community.Tests.ps1) verified hiding, restoration, selected server, Join and rejoin with a capture client. [Offline menu checks](server/checks/zm_return.mjs) cover pause confirmation, refusal and stock isolation. The in-world pause action has only been exercised offline. Shared menu files remain installed. The local UI requires no server pack change.

- [x] Select an existing stock RayLink client or prepare one from Anomaly 1.5.3 and the official RayLink Engine and Core.
- [x] Save server addresses and a nickname locally, then pass the chosen endpoint directly to the stock client. Leave the player's RayLink key in place.
- [x] [Capture the launcher handoff](launcher/checks/Program.cs) and verify through a private install that the DX11 AVX executable matches b102, without importing keys or saves. No game server was started.
- [x] Deploy a separate [RayLink listing directory](launcher/directory/worker.mjs). [Advertise](launcher/Advertise.ps1) an existing dedicated process by opt-in companion, with no changes to RayLink. Five offline directory tests passed and live GET returned HTTP 200. No public server was registered in testing.
- [x] [Build the portable Windows package](launcher/build.ps1). The WPF Join button started a capture executable in the expected directory with the stock flags. Both the offline ZIP and automatic GitHub download produced a matching b102 client on a local installation. No live server join or in-game test was performed for this change.

## 3. Modding framework

- [x] Define [local sets and packages](modules/README.md) with exact versions and deterministic dependency resolution.
- [x] [Build separate client and server layouts](launcher/ui/Modules.cs) and pass the client layout through RayLink's native filesystem flag. Stock mode skips the module layer. The generated server command leaves world management to the operator.
- [x] Pin the dedicated fork under server/RayLink. Make Freeplay the default. Force story off on creation and reject campaign or unverified resumes without overwriting saves. Verify the native task gate changes with [the policy checks](server/checks/freeplay.mjs). Across 652 Anomaly 1.5.3 sections, 259 non-story job definitions with repeat timers and 10 faction-change tasks passed the new filter. It rejected 245 story definitions. This is a metadata check, not a live NPC interaction.
- [x] Verify the two [launcher edits](server/freeplay.json) reproduce the fork byte for byte. Generate matched client and server content with separate appdata. No port or game was opened.
- [x] Start the modding client with a [local package picker](launcher/ui/ModulePicker.xaml), dependency validation, saved sets and conflict handling.
- [x] Ship a disabled [log-only example](modules/packages/zonem_example/gamedata/scripts/zonem_example.script). The [launcher checks](launcher/checks/Program.cs) cover mismatched dependencies, cycles, conflicts, modified layouts and stock fallback. Built the example layout over the real installed files. Script execution inside RayLink was outside this check.

## 4. Server-selected mods

- [x] [Export the server set](launcher/ui/ServerPacks.cs), including resolved dependencies and assets, for static HTTPS hosting. Advertise a manifest with the public listing or save its link with a private address.
- [x] On Join, show the source, size and script count. Verify downloads, reuse unchanged files and build an isolated matching layout before launching. Keep stock mode available for servers without a manifest.
- [x] [Exercise the WPF selection and Join path](launcher/checks/PackChecks.cs) with a capture client, distinct host and player directories and an in-memory HTTP handler. Covered incomplete downloads, unsafe paths, changes between servers, cache repair and rollback. The audio, model, AI and graphics fixtures test file delivery only.
- [x] Deploy the optional manifest field to the directory. Six directory checks and both advertiser checks passed. Download the [example](modules/demo/manifest.json) over HTTPS into a separate b102 client. Both ends produced the same layout fingerprint. A repeat used the cache. An offline update fetched only one changed file. No game server was started.
- [x] Design [housing, global chat in PDA Messages and first-join character creation](modules/DESIGNS.md) using existing Anomaly and RayLink interfaces.

## 5. Optional modules and distribution

- [x] [PDA Messages](modules/packages/zm_pda_chat/README.md) shows Global below the news and opens RayLink's composer. [Lua checks](server/checks/zm_pda_chat.mjs) cover one row per echo, command filtering, reloads and the Messages layout. The shipped DXML parser also patched the stock XML locally.
- [x] [Character creation](modules/packages/zm_character/README.md) 1.1.0 opens with the editable loadout and nine standard faction choices. The [offline harness](server/checks/zm_character.mjs) covers native button callbacks, refunds, refusals, replay, frozen game time and server validation. Two [disposable b102 clients](launcher/checks/Return.Tests.ps1) submitted Freedom and a G36 to isolated copies of the community server. The final submission spent 600 of 1,000 points and received the world. A [server restart check](launcher/checks/zm_saved_check.script) read Freedom and the G36 from the first saved character. Native handlers were invoked programmatically. Physical pointer input and the in-world appearance still need player confirmation.
- [x] [Housing](modules/packages/zm_housing/README.md) uses RayLink's identity, money, world save and map authorities. [Harness](server/checks/zm_housing.mjs) covers competing buyers, interrupted debit callbacks, restart from a snapshot, slot reuse, entry and locker authorization. [Offline Cordon checks](server/checks/housing-ground.mjs) confirmed the door opening and navigation points for the first property.
- [x] [Package checks](launcher/checks/PackChecks.cs) installed the three individual sets and the combined community set with byte comparisons, isolation and no duplicate downloads. The harness separately exercises updates and server switching.
- [x] [Portable ZIP check](launcher/checks/Community.Tests.ps1) selected the published community pack in WPF, installed 11 assets from GitHub over HTTPS, handed Join to the capture client and reproduced the same b102 content on the server side with separate appdata. A second download reused all assets.

  To repeat locally, run `dotnet build launcher/checks -c Release` from the repository root. In PowerShell 7 on Windows, use `./launcher/checks/Community.Tests.ps1 -Game PATH_TO_B102 -Zip PATH_TO_LOCAL_BUILD`. This uses the most recent commit to the community manifest in the checkout. To pin another matching revision, supply its full commit with `-Revision`.

- [ ] In a disposable live world verify the character form and focus, Messages input in 2D and 3D, cross-map chat, purchase and locker use by two identities, and recovery from an actual server restart. These checks need a game session. The automated checks use simulated engine interfaces.
- [ ] Restore launcher updates from compatible ZoneM release packages.
- [ ] Use native administration interfaces where needed. Keep PDA missions separate and opt-in.

## 6. Business ownership and property taxes

- [x] [Businesses](modules/packages/zm_business/README.md) support acquiring 100 Rads and founding a named owner-operated East Yard stall. [Map checks](server/checks/business-ground.mjs) verified both sites against local Rostok geometry and spawn data. [Clerk checks](server/checks/zm_clerk.mjs) cover reversible squad recall and release.
- [x] [Transaction tests](server/checks/zm_business.mjs) cover real-item intake rules, sale races, refunds, simulated restart and single withdrawal. The [counter](server/checks/zm_counter.mjs) shows the NPC commission before acquisition and the owner's balance and fees. The server applies whole percentages from 0 through 100 only on clerk sales.
- [x] [Property settings](server/zonem_properties.cfg) default to no charges. Housing and business checks cover online billing, offline expiry, former owners' assets and zero-rate retention.
- [x] Launcher checks install standalone and combined modules, resolve the shared dependency and compare all 23 community assets with the export.
- [x] The v0.11.0 ZIP installed the [published set](https://raw.githubusercontent.com/GawdAwful-bit/ZoneM/fe25a65f14c2628088c08c07906d521bf251da4e/modules/hosted/community/manifest.json) over HTTPS. WPF Join handed off to the capture client, the separate b102 server layout matched and a second install reused all 23 files.
- [x] [Hired clerks](modules/packages/zm_business/gamedata/scripts/zm_workers.script) can cover a player-founded business under the resident clerk commission rules. The [harness](server/checks/zm_business.mjs) checks hire and dismissal permissions, confirmed shifts, owner handoff, stale reports, simulated restart, offline sales and clearance on resale. The Rostok check validates the worker's post and facing. Launcher checks compare all 26 assets in the expanded set.
- [ ] Verify dialogue, resident and hired clerk disappearance and return, direct and offline sales, tax expiry and physical stock and locker transfers on a disposable dedicated server with real clients. Automated checks use simulated game interfaces.

## 7. Site survey and home repairs

- [x] [Offline survey](tools/survey/README.md) indexed 34 maps, 18,652 objects, 15,833 named paths and 1,797 NPC profiles. The searchable viewer links NPCs to configured dialogue, jobs, services and tasks. Local navigation and collision covered 24 maps. Generated data stays local.
- [x] Screen for residential use separately from commerce. Of 315 roofed spaces, 217 raised overlap alerts. Keep five additional Rookie Village houses public because of nearby NPC and shelter use. Eight named trader locations are flagged for review or protection. No automatic listings.
- [x] [Housing repairs](modules/packages/zm_housing/README.md) add a fixed door and fitted panels. The [wall check](tools/survey/repairs.mjs) found no uncovered sample after projecting those shapes at 2.5 cm intervals on the four reviewed walls. The housing harness covers two-way owner access, obstructed placement, ID reuse, map reload and removal on expiry.
- [x] Record a [manual decision](tools/survey/review) for all 315 spaces. The [location guide](modules/SITES.md) now covers 15 homes and 12 businesses on 14 maps. The ten additional stalls use dedicated hireable clerks and leave existing trade jobs in place.
- [x] Fit 146 repair pieces to 14 additional homes, including rotated rooms and shared buildings. The [offline check](tools/survey/verify-sites.mjs) verified approaches, headroom, floor contact and stock waypoint clearance for the 24 additions. On the new homes the widest remaining horizontal gap measured 10 cm on a 5 cm grid.
- [x] Simulate owner access, outsider rejection, locker access, panel reload and removal at every home. Simulate staffing, stocking, offline sales and collection at the new counters. The first property export contained 37 files.
- [x] [Live harness](tools/property-live/README.md) ran two b102 clients against an unlisted disposable dedicated world. All 15 deeds passed purchase, owner entry and exit, denial to the other client and forced-placement ejection. The Zaton cabin retained its locker and panels after restart. Reviewed screenshots from all sites and added 22 ceiling and trim pieces across the Swamp, Meadow and Zaton. Captured those three repairs again.
- [x] Observed all 11 hired workers and the resident Barkeep give way to the owner and return. The map now checks clearance before admitting the owner. Stock accepts RayLink's wider IDs and records deferred removal. At Truck Cemetery the customer received bread while the owner was disconnected. For a 600 RU sale the clerk retained 102 RU at 17% and the returning owner collected 498 RU once.
- [x] [Security scan](tools/survey/security.mjs) checks all 15 homes against stock map geometry and physical repair shapes. Added ten boards over the Rookie Village roof gaps and one Swamp corner shutter. The same player drop that previously reached the floor now lands on cladding. The two regression shots hit the new panels. All 15 homes passed 720 sampled directions and heights each after retesting. All 45 low-power FMJ test shots hit a door. Wood can still allow penetration.
- [x] Two clients tested 30 elevated placements. The server ejected visitors in 26 cases and the remaining four landed above the room. Checked three approaches at each of five nearby ladder locations. No visitor retained access or removed an item. The probe places actors directly at ladder and landing points.
- [x] [Locker verification](tools/property-live/verify.mjs) tracked 15 distinct items and boxes across a clean dedicated restart. Both owners recovered their own items with matching IDs, one bag increment and one locker decrement per transfer. A visitor also failed to withdraw from a distance of 0.78 m. No crash recovery claim.
- [x] Tested coverage at 12 shops, including the Barkeep returning after recall, and disconnect and reconnect while staffing Truck Cemetery. Require physical presence before resident sales. Wait for clearance before placing a worker, recover displaced workers, and recheck late arrivals after dismissal.
- [x] [Paired schedule run](tools/property-live/shifts.mjs) verified 36 of 36 checks. Two clients visited all 12 shops at 06:05, 13:05 and 23:05 over six accelerated cycles. Each check required two consecutive readings with one visible clerk and the shop open. An emission downed both shoppers in the first attempt. The repeat disabled emissions and psi storms only in the disposable world. Housing 1.3.2 and business 1.2.2 ship in the 38-file community pack.
- [ ] Human follow-up covers walking and climbing without debug placement, perceived interaction timing and remote-network play.

## 8. Direct server join

- [x] New ZoneM layouts and exports show connection progress in place of the title menu. Preserve the native character offer, refusal dialogs and standard menus outside startup. Stock RayLink and previously exported manifests retain their original content.
- [x] Verified returning profiles reached the world without automatic character selection and a new identity opened the native choice window. Captured the ZoneM connection screen on an unanswered join and exercised its cancellation handler. The community pack contains 38 files.

## 9. Launcher 0.15

- [x] **0.15.1** Fix rejoining after the first session. Anomaly writes `configs/axr_options.ltx` inside the mounted game files. Keep that exact file local, reject packs that supply it, and continue checking other files. The [packaged harness](launcher/checks/Community.Tests.ps1) reproduced the failure on 0.15.0 using a copy of the settings generated at the character chooser. With 0.15.1 a second WPF launch reached the capture client with the same arguments, approval and unchanged settings. [Pack checks](launcher/checks/PackChecks.cs) also reject an unexpected neighboring file.

- [x] Separate setup, browsing and host tools. Saved entries and public listings carry their requirements. A single private invite carries an endpoint and a manifest. Direct addresses without that information use Freeplay, with Stock RayLink available for ordinary servers.
- [x] [Check ZIP imports](launcher/checks/ArchiveChecks.cs) for wrapped directories, duplicates, ambiguous roots, unsafe entries, length and hash failures. Stream only the 76 stock files. A 7z archive needs extraction before the player drops the folder.
- [x] [Keep the native game paths](launcher/ui/GameMount.cs) in isolated working directories. Changing the name of gamedata broke packed resources even when every downloaded file verified. The [packaged check](launcher/checks/Community.Tests.ps1) now inspects the executable handoff, packed DB path and all 38 mounted files. It compares the prepared host layout and separate appdata.
- [x] [Exercise the WPF drop through Join](launcher/checks/ZipJoin.Tests.ps1) with a private 17.2 GB nested ZIP64 fixture. The launcher downloaded and checked b102, fetched the pinned community pack over HTTPS and joined the running local server. The harness approved only the pinned manifest. A background run stalled before the character offer. After enabling background processing for new profiles, both a windowed run and a fresh default borderless run reached the ZoneM connection screen and the first character chooser. Existing preferences are preserved. The harness closed its client at that point.
