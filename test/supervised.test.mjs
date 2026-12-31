import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runSupervised } from '../harness/supervised.mjs';

test('supervised dedicated server restores both authenticated clients after a hard exit', { timeout: 30000 }, async (t) => {
  assert.deepEqual(await runSupervised({ signal: t.signal }), {
    ok: true, restarts: 1, clients: ['alpha', 'bravo'], restored: 2, rejectedMoves: 2,
  });
});
