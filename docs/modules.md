# Optional gameplay modules

`createModules(db, enabled)` in `modules/index.mjs` accepts a Node 24 `DatabaseSync` connection and an array containing any of `housing`, `businesses`, and `missions`. An empty array disables all actions. The function creates its tables and returns `{ execute(playerId, action, args) }`. Calls are synchronous. The server must authenticate the player ID and wrap each call in a SQLite transaction, committing on success and rolling back on **any** exception. Serialize writes on the connection. Expected command errors have a short `error.code`. Unexpected SQLite errors must not be exposed to clients.

Each player receives 1,000 credits when they first successfully use a module action. All modules use `balances(player_id, balance)`. A failed transaction rolls back account creation and every associated change. `balance` returns `{ balance }` whenever at least one module is enabled. Balances cannot exceed 1,000,000,000. Existing balance rows are preserved.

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

Run tests with `node --test test/modules.test.mjs`.

## Adding a trusted module

Create a server-side `.mjs` file exporting `createModule(ctx)`. The factory may create its own SQLite tables and returns a synchronous handler `(playerId, action, args) => result`. Import the factory in `modules/index.mjs` and add its name and factory to `registry`. Add that name to the server configuration to enable it. Only registered enabled factories run, so disabled modules do not create tables. Registration is trusted server code and must never be populated from client input.

The context provides `db`, SQL helpers `run`, `get`, and `all`, validators `identifier` and `integer`, error helper `fail(code)`, and balance helpers `debit(playerId, amount)` and `credit(playerId, amount)`. Each caller account is initialized before its handler runs. Validate all client arguments and ownership, return JSON-safe values, and throw `fail` codes for expected errors. Keep all handler changes in the caller's transaction and avoid starting another transaction.
