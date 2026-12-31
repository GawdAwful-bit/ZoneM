# Rehearse a Windows launcher update offline

Run from the repository root on Windows x64 with Node.js 24, 7-Zip in `Program Files`, and the Windows Framework64 C# compiler (`v4.0.30319`). The rehearsal builds two disposable launcher packages and exercises the real updater and Windows file replacement on them.

```powershell
node harness/update-rehearsal.mjs
node --test test/update-rehearsal.test.mjs
```

The manual command prints the versions and verification results. Add `--keep` to retain the fixtures in the reported `.local/update-rehearsal-*` directory. With this option, `feed` holds the signed full ZIP and manifest, and `installed-success` and `installed-rollback` each hold their own `ZoneM-update.log` and `Backups/swap-*/manifest.json`. The default run removes its fixture directory. The test reports missing Windows prerequisites as a skip.

The harness generates a fresh Ed25519 signing key in memory and puts the public key into copies of the updater inside the fixtures. It rejects a manifest signed with a different key and a ZIP with one altered byte. It verifies that the production verification key also rejects the rehearsal signature. Both replacement cases use `stageUpdate` with the local feed. The real detached subprocess waits for the headless dummy launcher to close, applies the swap, and cleans up its staging directory.

- The successful case replaces and starts the new dummy `ZoneM.exe`, advances the package version, and updates the three existing ZoneM game scripts. It checks the prior bytes against the backup manifest and verifies that the simulated profile, invite, game save, unrelated script, and local settings survive.
- The rollback case makes the old `ZoneM.exe` read-only. Windows refuses its replacement after the updater has applied earlier files, including the package version and game scripts. The harness checks that rollback restores the original tree, removes the new file and directory, retains the backup, and skips restart.

## Fresh package readiness

The current UI shows **Update** after detecting an installed game. It also needs a valid `payload/version.txt`, the bundled Node runtime and controller, `tools/7z.exe` and `tools/7z.dll`, and the updater and swap modules under `payload/launcher/`. A newer release needs both `ZoneM-launcher-win-x64.zip` and `ZoneM-manifest.json`, a supported release tag, and a signature from the production key. The controller uses the GitHub Releases API and asset URLs without authentication, so the automatic path requires assets it can read anonymously. For a private or inaccessible feed, distribute the complete launcher ZIP for manual extraction.

The rehearsal covers the offline staging entry point and Windows replacement subprocess. WPF clicks, the live GitHub feed, and production signing are outside this exercise. Automatic rollback covers failures during the file swap. A subsequent launch error is logged after the successful swap, with the original files still in the retained backup.
