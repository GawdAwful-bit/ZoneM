# Delayed movement rejections

A client can send several predicted positions before the first wall rejection arrives. TCP delivers the replies in order, but the actor can finish applying the first placement before the second reply arrives. The previous bridge issued a second native placement even if the player was already walking away from the wall. The loopback regression reproduced command 3, `place`, where command 2 should have stayed idle.

The server now includes the rejected movement sequence in its correction. The bridge records the last move already transmitted when that placement was requested. For the same level, coordinates and yaw, an additional rejection from that batch needs no additional placement. A changed server position or a rejection of a newer prediction can still correct the player. Zone changes and reconnects clear this history. Older servers without the optional `rejectedSeq` field keep their old behavior. The server still tests every move against the same movement budget and selected collision policy.

The [loopback test](../test/movement-corrections.test.mjs) runs the bridge on its actual actor and world files and delays successive TCP replies across the game acknowledgment. The [dedicated test](../test/playtest.test.mjs) checks the sequence on a real TLS rejection. This isolates a duplicate placement mechanism. There is no recording that attributes the original bush incident to that mechanism.

## Reference comparison

CoP's `CActorMP::net_Import` and `CActor::make_Interpolation` use native actor state for interpolation. xrRazom's `CXrrPeerAvatar::apply_player_state` sets the network interpolation steps for remote avatars. In pinned Monolith the local actor responds to input on the game thread. ZoneM sends explicit placement commands through the Lua mailbox and receives a command acknowledgment independently of the TCP movement stream. Smoothing the other player's model cannot resolve a repeated local placement. The correction is deduplicated at the bridge, keeping the original server decision and native placement path. [Source pins](references.md) · [Stock wall and brush walks](movement-obstructions.md)
