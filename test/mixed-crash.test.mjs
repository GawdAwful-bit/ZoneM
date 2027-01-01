import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runMixedCrash } from '../harness/mixed-crash.mjs';

test('explicit disposable opt-in prevents starting a trial for unsupported settings',async () => {
  await assert.rejects(runMixedCrash(),/opt-in disposable/);
  await assert.rejects(runMixedCrash({ disposable: true,players: 33 }),/2 to 32 peers/);
  await assert.rejects(runMixedCrash({ disposable: true,transport: 'udp' }),/TCP or TLS/);
});

test('real TLS dedicated child restores committed poses after forced exit and closes on the wrong world',async () => {
  const phases = new Map();
  const result = await runMixedCrash({ disposable: true,transport: 'tls',players: 2,
    onPhase(name,detail) { phases.set(name,detail); },
  });
  assert(result.ok);
  assert.deepEqual([...phases.keys()],['checkpointed','crashed','recovered','wrong-world-refused']);
  assert.equal(result.disconnected,2);
  assert(result.crashed.signal === 'SIGKILL' || (process.platform === 'win32' && result.crashed.code));
  assert.deepEqual(result.rejoined,result.checkpoint);
  assert(result.uncheckpointed.every((position,i) => position.z === result.checkpoint[i].pose.z+0.25));
  assert.equal(result.firstRecoveredSequence,1);
  assert.equal(phases.get('recovered').worldId,result.worldId);
  assert.equal(phases.get('wrong-world-refused').observedWorldId,result.wrongWorldId);
  assert.notEqual(result.wrongWorldId,result.worldId);
});

test('external stop interrupts a held phase and reaps the owned TCP child',async () => {
  const control = new AbortController();
  const canceled = Error('fixture stopped by mixed runner');
  const phases = [];
  await assert.rejects(runMixedCrash({ disposable: true,transport: 'tcp',players: 2,signal: control.signal,
    onPhase(name) {
      phases.push(name);
      if (name === 'checkpointed') {
        queueMicrotask(() => control.abort(canceled));
        return new Promise(() => {});
      }
    },
  }),{ message: canceled.message });
  assert.deepEqual(phases,['checkpointed']);
});
