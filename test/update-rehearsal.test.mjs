import assert from 'node:assert/strict';
import test from 'node:test';
import { rehearseUpdate, updateRehearsalUnavailable } from '../harness/update-rehearsal.mjs';

test('isolated Windows ZIP update verifies signatures, replaces the launcher, and rolls back a failed swap', {
  skip: updateRehearsalUnavailable() ?? false,
  timeout: 180000,
}, async () => {
  assert.deepEqual(await rehearseUpdate(), {
    from: 'v1.0.0', to: 'v1.1.0',
    wrongKeyRejected: true, tamperedZipRejected: true,
    restarted: true, backupVerified: true, rollbackVerified: true,
  });
});
