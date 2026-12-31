# Shared native containers

`openContainers(db, { authorize })` is an opt-in server ledger for shared native stashes and inventory boxes. Call it after `openWorld(db)` on the same connection. The module stores whole lots that already exist in the world inventory. It preserves each lot's ID, native section, count, ammunition, condition and original grant provenance.

The durable identity is `{ worldId, level, containerId }`. Use the world ID from `openWorld`, a server-recognized level and a stable native container identity confirmed by a trusted content catalog or host. Anomaly's stock treasure manager resolves named stashes together with their level and replaces the generic level prefix for display. Treat engine object IDs as live handles that the host resolves to the stable identity. Resolve dynamically placed containers through a durable host registration before using this API. The ledger does not discover, create or fill native containers.

## Register and inspect

- `register(ref)` is a trusted server startup or discovery call. It returns `{ worldId, level, containerId, revision }` and is idempotent. Registration is scoped to the world database. Client messages must not register containers.
- `list(actor, ref, context)` returns `{ container, items }` from one SQLite read snapshot after validating the actor and policy. Items use the inventory ledger's normal item shape. The container revision is current for that snapshot.
- The synchronous `authorize({ actor, endpoint, action, context, itemId })` policy must return literal `true`. The default denies access. Actions are `list`, `remove` and `add`. The endpoint is either the container identity or `{ characterId }`. The policy receives `itemId` on transfer checks. For integration, derive the actor from the authenticated session and resolve current level, range, native reachability, container access and character consent from trusted state. Use `itemId` to check any pending native delivery before moving ownership. Keep the policy read-only because all checks occur inside the transaction.

## Transfer batches

Call `transfer(actor, requestId, moves, context)`. Use a stable request ID for the authenticated character. A batch has 1–64 distinct lot IDs. Each move carries the observed item revision and both endpoints.

```js
const snapshot = containers.list(actor, crate, trustedContext);
const result = containers.transfer(actor, requestId, [{
  itemId,
  revision: itemRevision,
  from: { characterId: actor },
  to: snapshot.container,
}], trustedContext);
```

The container endpoint includes its expected revision from `list` or the last committed result. All references to a container in one batch must carry the same starting revision. The returned `{ items, containers, replayed }` contains committed item states and the versions of the touched containers. A deposit, withdrawal or character-to-character transfer changes the whole lot. Every endpoint must pass authorization, including a second character's source or destination. Move items between separate containers through explicit character custody.

Writes use `BEGIN IMMEDIATE` or a savepoint when called in an existing transaction. The module validates starting versions and current ownership, then uses the existing inventory operations. The batch receipt, all item changes and container revision updates commit together. The caller may commit a native delivery or reconciliation outbox in the same SQLite transaction. A race with an outdated container or item revision fails with `CONTAINER_CHANGED` or `ITEM_CHANGED`.

Retry a successful request with the original actor, request ID and payload to obtain its historical receipt, even after reconnecting or reopening the database. Duplicate receipt lookup occurs before current access and version checks because it only returns the old result. The operation shares the actor's existing inventory request keyspace. Reusing that key with different inputs raises `REQUEST_CONFLICT`. An uncommitted or rejected request leaves ownership unchanged and may be retried. A successful receipt is historical, so use `list` for current contents.

## Schema and native integration

Container schema 1 adds a world-bound registry, a JSON location index and inventory triggers in one startup transaction. The world and inventory schemas keep their existing versions. Existing inventory stash rows are exposed when their exact level and container ID are registered. They retain their original item revisions and are present at container revision zero if they predate registration. Ground drops and malformed location records are excluded. Each inventory row change touching a registered container advances its revision, including trusted legacy stash writes. A batch can advance the revision by more than one. Unknown container schema versions and a registry belonging to another world fail startup.

Only expose the container facade to session-driven stash operations. The legacy inventory API retains compatibility for trusted server callers with an explicit stash policy. The SQLite ledger and receipt do not move an item inside Anomaly, reconcile the actor's existing backpack, seed stock loot or modify a save. Use a confirmed and idempotent native reconciliation path before exposing this module to players, including pending corpse grant deliveries and notifications after a reconnect. Native observations alone never create a managed inventory lot.

Run `node --test test/containers.test.mjs test/inventory.test.mjs` for the migration, transaction and contention checks.
