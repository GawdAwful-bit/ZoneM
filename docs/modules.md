# Server modules

## Separate server extensions on main

The extension entry point below is available in source builds after the 0.4.0 playtest. Start with the [visit counter](../examples/visits.mjs). It records validated joins and demonstrates how to add a column to an existing world. Only run trusted, reviewed code. Extensions execute in the server process with the same filesystem and database access as the server.

For a development server, save the following as `local-server.mjs` beside the packaged `server.mjs` and copy `visits.mjs` into the same directory. Run `.\node.exe .\local-server.mjs` instead of the default startup script. Use a disposable server folder first.

```js
import { run } from './server.mjs';
import { visits } from './visits.mjs';

await run(import.meta.dirname, {
  extensions: [visits()],
  moduleSettings: { visits: { version: 1, values: { countJoins: true } } },
});
```

Each supplied extension is enabled explicitly. The built-in selection still comes from `enabledModules` in `server.cfg`. Module names must be unique across both groups. The default startup script loads only built-ins. Keep external code, settings and your entry point with your private backups when upgrading. The wire manifest lists enabled module names and schema versions. Settings remain on the host.

Declare a positive `configVersion` with `validateConfig(values)` to require settings. Supply JSON values in the matching version envelope above. The validator must return `true` before any module migration runs. The factory and event observer receive an immutable copy in `context.config`. Omit both configuration fields for modules without options.

### Lifecycle events, version 1

An optional synchronous `onEvent(context, event)` observes `server.start`, `player.join`, `player.leave` and `server.stop`. Events carry `version`, `type`, and the persistent `worldId` when available. Player events also carry the authenticated `playerId` and optional `characterId`. Status checks, failed joins and credential checks do not count as joins. Reconnects create new join events. Graceful shutdown sends leave events before stop. A crash can skip both.

Observers run in dependency order, each inside a separate SQLite transaction. A thrown error rolls back that observer's database changes, increments `moduleErrors` and leaves the session and other observers running. Opt into operator reports for local diagnostics. Keep callbacks short and synchronous. Lifecycle events are best-effort notifications. Use transactional commands with request IDs for purchases and transfers.

Run `node --test test/module-contracts.test.mjs test/dedicated.test.mjs` to check settings validation, observer failures, admission and the example's upgrade from schema 1 to 2 through real TCP sessions.

## Built-in prototypes

`createModules(db, enabled = [])` in `modules/index.mjs` accepts a Node 24 `DatabaseSync` connection and an array containing any of `housing`, `businesses`, and `missions`. The default empty array disables all module actions and skips module schema initialization. Startup returns `{ execute, isQuery, manifest, notify }`. Calls are synchronous.

The server authenticates the player ID before calling `execute(playerId, action, args = {})`. Use `isQuery(action)` to identify enabled read-only actions. It returns false for commands, unknown actions and actions in disabled modules. Queries can run without a write transaction and do not need idempotency receipts. Commands and their receipts belong in the same caller-owned SQLite transaction. Serialize writes on the connection, commit on success and roll back on any exception. Return expected module errors using their short `error.code` and keep unexpected SQLite errors in server logs.

The first successful command initializes the player's account with 1,000 credits before applying the command. All modules use `balances(player_id, balance)`. A failed transaction rolls back account creation and every associated change. When at least one module is enabled, the `balance` query returns `{ balance }` and reports 1,000 credits for a player without an account. It leaves the database untouched. Balances cannot exceed 1,000,000,000.

Actions use an object for arguments. Identifiers are case-sensitive, 1–40 ASCII letters, digits, underscores, or hyphens. Prices and quantities are integer credits and units.

| Action | Arguments | Effect |
| --- | --- | --- |
| `housing.list` | `{}` | List up to 500 properties, ordered by ID. |
| `housing.buy` | `{ "propertyId": "cabin-1" }` | Claim an unowned ID for 100 credits. |
| `businesses.list` | `{}` | List up to 500 businesses, ordered by ID. |
| `businesses.goods` | `{}` | List up to 500 purchased goods counts for the calling player, grouped by business ID. |
| `businesses.buy` | `{ "businessId": "shop-1" }` | Claim an unowned ID for 200 credits. Initial price is 10. |
| `businesses.stock` | `{ "businessId": "shop-1", "quantity": 10 }` | Owner adds stock at the server price of 5 credits per unit. Quantity is 1–1,000. Maximum stock is 1,000,000. |
| `businesses.price` | `{ "businessId": "shop-1", "price": 20 }` | Owner sets the unit price, 1–100,000 credits. |
| `businesses.trade` | `{ "businessId": "shop-1", "quantity": 2 }` | Another player buys 1–1,000 units at the current price. Credits transfer to the owner. |
| `missions.list` | `{}` | List the 500 most recent missions. |
| `missions.post` | `{ "description": "Deliver supplies", "reward": 100 }` | Post a mission and hold its reward (1–1,000,000 credits) in escrow. Description is 1–240 characters without control characters. Returns `missionId`. |
| `missions.accept` | `{ "missionId": 1 }` | A player other than the poster accepts an open mission. |
| `missions.cancel` | `{ "missionId": 1 }` | The poster cancels an open mission and receives its held reward back. |
| `missions.confirm` | `{ "missionId": 1 }` | The poster confirms an accepted mission and pays the accepting player once. |

These are persistence primitives for integration with a game world. IDs are arbitrary claims. Trades record a durable count of goods by buyer and business. Mission completion depends on the poster's confirmation. There is no cancellation after acceptance, player moderation, pagination, property transfer, item consumption, or automatic completion verification. A disconnected poster can leave a reward held indefinitely. Clients should render descriptions as untrusted text. The caller must provide stable authenticated player IDs and prevent untrusted users from choosing other players' IDs.

Run the prototype and contract tests with `node --test test/modules.test.mjs test/module-contracts.test.mjs`.

## Registry and manifest

The named `manifest` export and each registry instance's `manifest` describe the full catalog. The manifest is immutable and JSON-safe. It contains `manifestVersion`, the supported `apiVersion`, `coreActions`, and `modules` keyed by module name. Each module entry lists its name, API version, schema version, required module names and fully qualified actions. Action kinds are `query` and `command`. Use the instance's `isQuery(action)` to check the current enabled configuration.

Register trusted server-side definitions in `modules/index.mjs`. Tests can use `createModuleRegistry(definitions)` to create an independent registry with the same interface. A definition has these fields.

| Field | Contract |
| --- | --- |
| `name` | Unique lowercase ASCII module name using letters only. |
| `apiVersion` | Must match `MODULE_API_VERSION`, currently 1. |
| `dependencies` | Array of required registered module names. Operators must enable every dependency explicitly. Cycles fail registry validation. |
| `actions` | Object mapping names such as `example.read` to `query` or `command`. Use lowercase ASCII letters and dot separators, start with the module name, and keep the full name within 48 characters. |
| `schemaVersion` | Nonnegative integer. Use 0 for modules without migrations. |
| `migrations` | Array of `{ version, sql }` records in order from 1 to `schemaVersion`. Each `sql` is a nonempty array of SQL scripts. |
| `create` | Synchronous factory `create(context)` that returns a handler `(playerId, action, args) => result`. |

The handler context provides SQL helpers `run`, `get` and `all`, validators `identifier` and `integer`, `fail(code)`, and balance helpers `debit(playerId, amount)` and `credit(playerId, amount)`. Bind handlers in the factory and put schema changes in migrations. Queries must use read-only SQL and have no side effects. Validate client arguments and ownership inside handlers, bind SQL parameters, and return JSON-safe results. Registration, SQL and factories come from trusted server code.

## Startup migrations

Run startup on a connection outside any existing transaction. The registry validates the enabled selection before touching the module schema, then initializes enabled modules in dependency order. It checks installed versions in `module_schema_versions` before applying any pending migration. A newer installed schema for an enabled module fails startup. Script changes, recorded versions and handler initialization share one startup transaction. A failure rolls back the startup changes so a corrected startup can retry.

Migration SQL supports table and index creation or removal, table alteration and data changes with `INSERT`, `UPDATE` and `DELETE`. Keep statements free of leading comments and transaction control. The runner owns the transaction. Keep published steps stable and append a new step for each schema change. Test upgrades from previous versions with neutral fixtures.

The first versioned startup adopts the original prototype tables through their existing `CREATE TABLE IF NOT EXISTS` declarations. Existing accounts and gameplay rows are preserved. Disabling a module skips its migrations and keeps its data and recorded version for later re-enabling.
