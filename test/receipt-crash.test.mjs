import assert from 'node:assert/strict';
import { test } from 'node:test';
import { receiptCrashPhases, runReceiptCrash } from '../harness/receipt-crash.mjs';

const expected = {
  reserved:                          ['available', 'available', false, false, 0, true],
  'published-no-attempt':             ['available', 'available', false, false, 0, true],
  'attempt-without-result':           ['available', 'depleted', false, false, 0, true],
  'ambiguous-none':                   ['available', 'depleted', false, false, 0, true],
  'mismatched-rejection':             ['available', 'available', false, false, 0, true],
  'pre-release-rejection':            ['available', 'available', false, null, 0, true],
  'positive-mailbox':                 ['available', 'depleted', false, true, 0, true],
  'confirmed-before-credit':          ['available', 'depleted', true, true, 0, true],
  'world-commit-before-retirement':   ['available', 'depleted', true, true, 1, true],
  'retired-after-credit':             ['available', 'depleted', null, null, 1, true],
  'shutdown-save-unsealed':           ['depleted', 'depleted', false, true, 0, false],
  'shutdown-save-sealed':             ['depleted', 'depleted', false, null, 1, false],
};

assert.deepEqual(receiptCrashPhases, [...Object.keys(expected), 'sealed-unbound-positive']);

for (const [phase, values] of Object.entries(expected)) {
  const [savedState, stateAtCrash, journalAfterCrash, journalAfterRestart, grants, staleLock] = values;
  test(`managed receipt crash at ${phase}`, { timeout: 25000 }, async () => {
    const sealed = phase === 'shutdown-save-sealed';
    assert.deepEqual(await runReceiptCrash(phase), {
      phase, staleLock, restart: sealed ? 'recovered' : 'fenced', spawns: sealed ? 2 : 0,
      journalAfterCrash, journalAfterRestart, grants, extraRounds: grants * 7, savedState, stateAtCrash,
    });
  });
}

test('a bound claim never accepts an unbound positive, even with a valid shutdown seal', { timeout: 25000 }, async () => {
  const report = await runReceiptCrash('sealed-unbound-positive');
  assert.equal(report.savedState, 'available');
  assert.equal(report.stateAtCrash, 'available');
  assert.equal(report.restart, 'fenced');
  assert.equal(report.grants, 0);
  assert.equal(report.spawns, 0);
});
