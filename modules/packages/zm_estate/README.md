# Dedicated server property settings

Housing and businesses share this dependency. Copy **server/zonem_properties.cfg** from the Windows ZIP into the dedicated server's appdata directory, normally **Game/appdata_zonem_server/**. A custom layout uses its own `$app_data_root$`. Edit that copy and restart the dedicated server. Clients receive the current terms when they use a property. No pack rebuild is needed.

| Setting | Default | Meaning |
| --- | ---: | --- |
| `npc_commission_percent` | 0 | Whole percent from 0 to 100 kept on each sale by a hired or resident clerk at a player-owned business |
| `home_tax` | 0 | RU per house per period |
| `business_tax` | 0 | RU per business per period |
| `period_days` | 7 | Real days between payments, 1–3650 |
| `grace_days` | 14 | Real days allowed after the due date, 0–3650 |

With `npc_commission_percent = 17`, a 1,001 RU clerk sale pays 170 RU in commission and credits 831 RU to the owner's till. The owner earns all 1,001 RU when serving in person. Changing the percentage affects future sales only.

Each zero tax disables both billing and repossession for that property type. For a positive tax (up to 100,000,000 RU), the first payment falls due one period after purchase, migration or a change to that tax schedule. The server collects from an online owner's wallet when due or during grace, then starts a fresh period. It never bills an offline wallet or charges missed periods in a lump sum. Real time includes server downtime. Once grace expires, an unpaid deed becomes available. With zero grace, an online owner has one payment attempt at the deadline. Read the housing and business guides for the handling of possessions.

Use one whole number per setting. A missing file uses the defaults. Invalid, duplicate or unknown settings disable charges and repossession for that run. Keep this file on the host outside the downloadable mod set.
