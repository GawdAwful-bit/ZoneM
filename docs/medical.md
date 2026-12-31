# Server-owned first-aid doses

`openMedical(db)` stores uses for the stock `medkit`, `medkit_army` and `medkit_scientic` sections. Open it on the world SQLite connection after creating `characters` and `character_vitals`. Existing and new characters start with zero approved uses. All three stock sections specify `max_uses = 2` in `items_medical.ltx`, so a confirmed individual kit can contribute one or two uses.

## Read and grant

- `get(characterId)` returns `{ medkit, medkit_army, medkit_scientic }`. Values count uses across all kits of that section. Looking up a character creates no balance row and does not infer credit from a native backpack.
- `grant(characterId, section, uses, receiptId)` records the host-confirmed remaining uses of one actual kit. The disposable harness can use the same trusted server entry point for an explicit fixture grant. An item with one remaining use credits one. Give each kit its own stable receipt if a host action supplies more than one kit.
- Grant returns the current three balances and `replayed`. Repeating the same receipt, character, section and use count returns `replayed: true` without restoring a consumed dose. Reusing a receipt with another character, section or count raises `GRANT_CONFLICT`. Receipt IDs are globally unique within medical grants.

The caller authenticates host grants or the explicit fixture path. Client inventory samples may confirm native tool use, but they do not issue grants to this ledger. The initial balance stays zero until a trusted grant arrives.

## Apply a confirmed aid offer

Call `aid(donorId, patientId, section, token)` after the server validates the live offer, authenticated donor, target, level, range and native-use confirmation. The token must be the stable server-issued offer token. The method checks the patient's durable `character_vitals.recover_at` marker. A patient who recovered through another offer or through ordinary recovery cannot consume another dose. A donor with a durable downed marker cannot give aid.

The transaction debits exactly one use from the donor's named kit, sets the patient's health to 1, clears `recover_at`, and records the offer token. This is the existing targeted-aid health result. Failure leaves the dose and vitals unchanged. A synchronous caller on the same database connection can enclose the operation in its own transaction. Each offer token can settle successfully once, even after a disconnect, server restart, or later downed episode.

- A first success returns `{ hp: 1, recoverAt: null, replayed: false }`. Apply the live recovery and notify clients from this committed result.
- Repeating the exact offer returns the patient's **current** persisted vitals with `replayed: true`. Use this for acknowledgement only. Do not initiate another live revive from a replay.
- A used token supplied with another donor, patient or section raises `AID_CONFLICT`. Missing doses raise `NO_MEDICAL_USES`. An ineligible patient raises `PATIENT_NOT_DOWNED`. A failed attempt does not reserve its token, so the scene must keep enforcing offer freshness and reservation ownership.

## Observe native self-use

`observeDecrease(characterId, balancesBySection)` takes one complete native snapshot of the three kit counts in **remaining uses**. Supply exactly `{ medkit, medkit_army, medkit_scientic }`, each a nonnegative safe integer. An accepted sample returns the stored three-section balance. A malformed sample, unknown character or increase in any section returns `false` and leaves all balances intact. Repeating an unchanged sample spends no additional doses. This method records consumption only. It does not apply self-healing or alter character vitals.

For a frame containing confirmed treatment, call `aid` first, then pass that frame's native counts to `observeDecrease`. The observation compares absolute totals with the balance **after** the confirmed aid debit. A native drop of one use for treatment therefore causes no further debit. If the native frame also reports self-use, even from the same kit section, only the remaining decrease is persisted.

Send only ordered, current-session samples after the native actor has received its authorized grants and synchronized its restored inventory. The snapshot has no frame or grant ID, so the caller must discard stale pre-delivery samples before admission. Continue to use the live offer and native-use checks from the treatment path.

### Disposable harness example

Run this in a Node 24 harness in the repository root. The in-memory database needs no native game or installation.

```js
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { openMedical } from './src/medical.mjs';
import { openWorld } from './src/persistence.mjs';

const db = new DatabaseSync(':memory:');
try {
  const world = openWorld(db);
  const medical = openMedical(db);
  const donor = world.character('fixture_donor').id;
  const patient = world.character('fixture_patient').id;
  world.checkpoint([
    { characterId: donor, pose: { id: 'fixture_donor', level: 'l01_escape', x: 0, y: 0, z: 0, yaw: 0 } },
    { characterId: patient, pose: { id: 'fixture_patient', level: 'l01_escape', x: 1, y: 0, z: 0, yaw: 0 } },
  ]);
  medical.grant(donor, 'medkit', 2, 'fixture-kit-a');
  medical.grant(donor, 'medkit', 1, 'fixture-kit-b');
  world.saveVitals(patient, 0.05, Date.now() + 20_000);
  medical.aid(donor, patient, 'medkit', 'fixture-offer');

  // The same frame observed one treatment and one self-use, from three uses.
  const native = { medkit: 1, medkit_army: 0, medkit_scientic: 0 };
  assert.deepEqual(medical.observeDecrease(donor, native), native);
  assert.deepEqual(medical.observeDecrease(donor, native), native);
  assert.deepEqual(world.vitals(patient), { hp: 1, recoverAt: null });
} finally {
  db.close();
}
```

The module creates additive medical tables when opened and uses the existing patient-vitals table. Native kit delivery and presentation remain with the caller. If host loot or test setup materializes a kit, use the stable receipt and confirmed remaining use count on the server path that authorizes that delivery.

Run `node --test test/medical.test.mjs test/persistence.test.mjs test/scene.test.mjs` for the focused checks.

## Live first aid

The packaged client receives the restored dose totals on login. A fresh native actor materializes the assigned kits, including any partial one, and waits for exact ownership and use-count readback. A same-process reconnect cannot invoke the creation path again. The ledger records a native host corpse grant once per kit, with one or two uses. Only these three kit sections interpret the private worker quantity field as uses. The loot menu labels them accordingly. Ordinary local inventory observations can spend uses, never increase them.

After the player confirms the named prompt, the server checks distance and reserves the selected patient. The ordinary Anomaly transfer callback spends one use. The matching token and observed decrease commit the donor debit and patient recovery together. This does not yet validate every source of health change. Self-treatment remains based on reported decreases.

The paired Windows harness measured zero starting kits. Only the disposable test actor received a two-use stock medkit after verifying the missing-kit prompt. After giving first aid, restarting the server and relaunching both games, the donor had exactly one use and the other player had none. The live run also verified PM wear and 16 and 47 reserve rounds respectively. The independent stash test passed on a subsequent run.
