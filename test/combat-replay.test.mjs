import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runCombatReplay } from '../harness/combat-replay.mjs';

test('concurrent lethal shot intents and contested loot settle to one durable owner', async () => {
  const { 'lethal-and-loot': result } = await runCombatReplay({ scenario: 'lethal-and-loot' });
  assert.deepEqual(result, {
    hitCommands: 2,
    simulatedLethalApplications: 1,
    durableReceipts: 1,
    paidOriginalClaimAfterTravel: true,
    deathFrameFencedSecond: true,
  });
});

test('strike recipients and queued commands stay scoped across player and story transfers', async () => {
  const { 'routing-and-travel': travel } = await runCombatReplay({ scenario: 'routing-and-travel' });
  assert.deepEqual(travel, {
    originRecipients: 2,
    sourceQueueFenced: true,
    oldTargetHandleFenced: true,
    destinationUsesIndependentSequence: true,
  });
  const { 'story-fence': migration } = await runCombatReplay({ scenario: 'story-fence' });
  assert.deepEqual(migration, { staleStoryShotFenced: true, newOwnerDispatches: true });
});

test('dispatch drops off-ray shots and worker-origin timing rejects stale strikes', async () => {
  const { 'shot-lag': shot } = await runCombatReplay({ scenario: 'shot-lag' });
  assert.equal(shot.onRayControlDispatched, true);
  assert.equal(shot.expiredDispatched, false);
  assert.equal(shot.offRayDispatched, false);
  const { 'strike-lag': strike } = await runCombatReplay({ scenario: 'strike-lag' });
  assert.equal(strike.delayMs, 2400);
  assert.equal(strike.importedStrikeExpired, true);
  assert.equal(strike.sameTargetHandle, true);
  assert.equal(strike.receivedAfterDelay, false);
});

test('corrected loot replies and bounded retries recover the original receipt after a temporary SQLite lock', async () => {
  const { 'receipt-recovery': result } = await runCombatReplay({ scenario: 'receipt-recovery' });
  assert.equal(result.clearedSqliteLock.writeWasBlocked, true);
  assert.equal(result.clearedSqliteLock.attempts, 2);
  assert.equal(result.clearedSqliteLock.recovered, true);
  assert.deepEqual(result.correctedReply, { recovered: true, attempts: 1 });
  assert.deepEqual(result.persistentSqliteLock, { recovered: false, attempts: 6, writeWasBlocked: true });
});
