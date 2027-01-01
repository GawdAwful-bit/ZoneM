# Working on ZoneM

ZoneM is a Windows launcher and an optional modding framework for stock RayLink on Anomaly. Fit ZoneM to RayLink's supported interfaces. Keep an unmodified stock server usable without ZoneM installed on the host.

* RayLink owns the network protocol, player keys, world, maps, persistence, NPCs, inventory, combat, movement and all other gameplay. Assume those work. Never build a second authority, inject a gameplay bridge, or restore the retired server.
* Start with the stock launcher command, package layout and mod API. Change RayLink only when a demonstrated ZoneM compatibility requirement cannot be met externally. Document the reason and keep it isolated. No speculative engine work.
* Test ZoneM code only. Cover installation, command construction, process handoff, saved endpoints, module selection, installation and rollback. Use a capture executable or local files where possible. A join check ends at the integration boundary. Never run upstream gameplay suites or benchmark RayLink. Do not start a server or open a port without the user's authorization.
* Keep stock mode free of modules. Use opt-in modules for server-specific features. Keep scripts reviewable and separate from upstream files. No invented gameplay or unrequested mechanics.
* Keep personal installs, worlds, logs, keys, IPs and licensed binaries out of Git and packages. Preserve upstream licensing and notices. Never overwrite an existing installation to test a change.
* Update ROADMAP.md with evidence when a ZoneM milestone changes. Record limitations plainly. Apply these rules to any delegated work.
