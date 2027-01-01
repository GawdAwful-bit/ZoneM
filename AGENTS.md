# Working on ZoneM

ZoneM is a Windows launcher and modding client for Anomaly. The ZoneM dedicated server is a narrow fork of RayLink. Preserve direct compatibility with ordinary servers through the separate Stock RayLink choice.

* RayLink owns the network protocol, player keys, world, maps, persistence, NPCs, inventory, combat, movement and all other gameplay. Assume those work. Never build a second authority, inject a gameplay bridge, or restore the retired server.
* The server fork lives in the server/RayLink submodule. Enforce freeplay on dedicated worlds, preserve repeatable Anomaly jobs, native eligibility, cooldowns and faction changes. Refuse campaign saves without rewriting them. Keep the engine stock. For other changes, use the existing package layout and mod API first.
* Commit and push fork changes before updating the parent gitlink. Regenerate server/freeplay.json with node server/delta.mjs --write, then verify it with node server/delta.mjs. Both client and server must reproduce the same checked script hashes. Never publish private installations.
* Test ZoneM code only. Cover installation, command construction, process handoff, saved endpoints, module selection, installation and rollback. Use a capture executable or local files where possible. A join check ends at the integration boundary. Never run upstream gameplay suites or benchmark RayLink. Do not start a server or open a port without the user's authorization.
* Test ZoneM's freeplay policy and package boundaries only. Keep stock mode free of modules. Use opt-in modules for server-specific features. Keep scripts reviewable and separate from upstream files. No invented gameplay or unrequested mechanics.
* Keep personal installs, worlds, logs, keys, IPs and licensed binaries out of Git and packages. Preserve upstream licensing and notices. Never overwrite an existing installation to test a change.
* Update ROADMAP.md with evidence when a ZoneM milestone changes. Record limitations plainly. Apply these rules to any delegated work.
