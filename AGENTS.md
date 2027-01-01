# ZoneM development workflow

Before every task, including fixes, tests and follow-up steps, inspect the relevant implementations in original PvP, xrRazom and RayLink. Apply this to delegated work and include these instructions in the handoff.

1. Trace the original X-Ray PvP match server and client path. Follow ownership, event handling, replication and cleanup as relevant.
2. Trace xrRazom's Anomaly host and peer path for the same problem. Check the implementation behind its documentation.
3. Inspect the pinned RayLink engine and companion scripts/tests before designing a change. Check xrMPE where it can fill a gap, especially server operations. Prefer running existing implementations and tests directly where compatible. Validate licensing, version and trust boundaries before integrating or distributing code.
4. Compare these with the pinned Monolith engine and the current ZoneM path. Reuse existing engine behavior or an existing solution when compatible. Explain gaps such as a single host actor, one active level, peer trust or nonpersistent match state before adding code. If there is no analogue, record what you checked. Never infer a passing result from reading a reference.
5. Test the decision in the harness. Record files or symbols for the applicable references, the choice, evidence and remaining limits in the roadmap or its linked notes. Recheck the references on every follow-up. Cite an existing note when it still applies.
6. Keep game assets, private checkpoints, credentials and test installations out of git. Preserve applicable upstream notices for any reused source or binary. The comparison itself requires no redistribution.

Reference commits and local read-only commands are in [the reference guide](docs/references.md). Run the targeted regression tests before integration and update ROADMAP.md as milestones change. Do not replace Anomaly gameplay with custom mechanics to make a test pass.
