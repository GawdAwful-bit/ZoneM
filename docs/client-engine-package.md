# Optional Windows custom client engine package

The default launcher build keeps its upstream Monolith MT 2026.12.26 client. For a private custom build, provide an already built and independently verified DX11 EXE, its full SHA-256, and its matching license. Retain any additional notices applicable to that binary. The package includes the supplied license and the original notice from pinned Monolith `5bfd2f8`.

```powershell
./launcher/build.ps1 -NodeLicense E:/Build/node/LICENSE `
  -ClientEngine E:/Build/Custom/AnomalyDX11.exe `
  -ClientEngineSha256 $verifiedSha256 `
  -ClientEngineLicense E:/Build/Custom/License.txt
```

This writes `ZoneM-launcher-custom-client-win-x64.zip`. The payload-only equivalent is `node launcher/package.mjs <node-license> <new-output> --client-engine <exe> --client-engine-sha256 <digest> --client-engine-license <license>`. The packager changes the engine pin only in the packaged copy of `content.mjs`. The other content pins, protocol build identifier and dedicated worker stay on their existing paths. See [the experimental client changes](visual-only.md) and [native measurement limits](native-usage.md).

## Installation and first launch

The installer still verifies and extracts the full official Monolith archive for its runtime files. It applies the custom EXE only to its private staging `Game` before publishing the installation. Importing an existing Anomaly source uses independent copied files. The installer leaves that source untouched.

An existing portable ZoneM `Game` can be used with the full custom launcher package. On first join the launcher checks the current executable against the exact upstream pin, validates the other stock content, writes and verifies `Game/bin/AnomalyDX11.zonem-stock.bak`, and atomically replaces `Game/bin/AnomalyDX11.exe` with a verified candidate. It checks the installed and rollback files again before continuing. An already-matching custom executable can also run. Any existing backup must match the upstream pin. Close the game running from that launcher first. Identifiable workers and games in different directories can keep running. A portable folder needs a writable local filesystem and real directories and files. Linked files, unknown executables, and unsafe or busy replacements fail closed.

## Rollback and updates

The stock backup is preserved for manual rollback with the game and launcher closed. Before restoring it, verify its SHA-256 against the upstream pin in `launcher/content.mjs`. Keep a separate verified stock copy if the launcher found a matching custom executable already installed without an original backup. An interrupted operation can leave a lock or an incomplete backup. Confirm that no launcher or game is active and validate the current image and backup before moving an interrupted lock or invalid backup aside.

Keep the private custom ZIP separate from the normal signed updater feed. The updater selects one standard asset name by version and has no engine channel. It does not change `Game/bin/AnomalyDX11.exe`. To move between custom builds or back to upstream, close the game and restore the verified upstream EXE before replacing the launcher package. The launcher only provisions from exact upstream or accepts its own exact custom pin. It will refuse an in-place custom-to-custom conversion and a stock package will refuse a remaining custom EXE.

## Reference and verification decisions

- CoP `Actor_Network.cpp::CActor::net_Import` applies server-originated actor state through the engine replication path. The package keeps ZoneM's existing bridge and protocol unchanged.
- xrRazom `xrr_peer_avatar.cpp::CXrrPeerAvatar::net_Spawn` builds remote actors while clearing the local player spawn flag. ZoneM's custom client uses the pinned Monolith attachment path, including `Level.cpp::CLevel::remove_child`. The package swaps only the EXE. It imports no upstream networking code, content, or full engine overlay.
- The focused fixture tests exercise the build pin and digest, extraction-stage installation, portable adoption, source isolation, rollback bytes, locks, links, running-process rejection, and failed replacement. They use fake executables. On December 31, 18 focused client-engine and installer checks passed. A separate Windows package trial used the [actual pinned visual build](native-usage.md), its engine license and the upstream executable copied into an isolated bin directory. The first pass replaced the managed executable and the second reused it. Both the installed SHA-256 and backup SHA-256 matched the pins. A live check refused the running test client and allowed an independent copy while workers were active. A separate full installation then verified the local copies of the Anomaly 1.5.3 archive and Monolith release, extracted them, staged the optional executable and passed the launcher content and script checks. The newly installed game connected to the private TLS playtest alongside a second game, reconnected after an outage and returned after the server process restarted. This exercised the packaged installer and controller on one PC. It does not cover a second machine or an update between two different custom engines.
