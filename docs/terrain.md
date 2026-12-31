# Terrain rendering check

Use the two files in [harness/terrain](../harness/terrain) together next to ZoneM.exe or in a direct subfolder. Run **Check Terrain.cmd** after visiting the affected map. The report stays in the console. It reads the latest engine log, saved graphics settings and local shader cache directory. It sends nothing. Share just the console summary if desired.

The launcher checks the pinned terrain, level, texture and shader archives before joining, reusing file identity checks for large verified databases. It sets up one temporary weapon shader. The server has no visibility into a player's renderer.

CoP PvP, xrRazom and pinned Monolith use the local `Layers/xrRender/Blender_BmmD.cpp` material path and `xrRenderDX10/dx10Texture.cpp` texture loader. In Monolith, `xrRenderPC_R4/r4.cpp` selects static landscape shaders by distance and looks in the local R4 shader cache. A missing texture, a graphics resource load failure and a failed shader compilation have different log signatures. Zero messages cannot rule out a rendering fault.

For a reversible comparison, quit Anomaly, rename **Game/appdata/shaders_cache** to an unused backup name and relaunch. Revisit the same view with unchanged settings. Keep the previous cache until the result is known. This does not require changing server files, drivers or global Windows settings.

The host reported no texture or shader errors on the RX 9060 XT. Black rectangles in Cordon and transparent terrain with visible grass in Garbage on a separate RTX 4070 remain unverified locally. The automated log fixture covers a 4070, resource failure codes, map selection and removal of identifying data.
