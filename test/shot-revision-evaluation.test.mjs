import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateShotRevisions } from '../harness/shot-revision-evaluation.mjs';
import { createShotRevisionProbe } from '../harness/shot-revision-probe.mjs';
import { sceneDecoder, scenePacket } from '../src/replication.mjs';
import { trace } from '../src/simulation.mjs';

const key = 'a'.repeat(32);
const pose = Object.freeze({ id: 'alpha', level: 'l01_escape', x: 0, y: 0, z: 0, yaw: 0 });
const shot = Object.freeze({ type: 'shot', id: 'wpn_pm', count: 7, seq: 1, ray: Object.freeze([0, 1.3, 0, 0, 0, 1]) });
const clear = { clearShot: () => true };
const actor = (id, x, z = 8, hp = 1) => ({ id, x, y: 0, z, yaw: 0, hp, kind: 's',
  section: 'sim_default_bandit_1', model: 'actors\\stalker_bandit\\stalker_bandit1a', target: '-' });
const identities = (rows, revision = 1) => new Map(rows.map((row) => [row.id, [`private-story-${row.id}`, revision]]));

function enroll({ older, newer, ingress, geometry = clear, currentIdentities = identities(ingress),
  currentWorker, capture = true, ray = shot.ray, evaluation = true, missInitialPublication = false } = {}) {
  let time = 0;
  const probe = createShotRevisionProbe({ disposable: true, evaluation, playerId: 'alpha', clock: () => time });
  const player = { pose, characterId: 'fixture', controls: true, npcDelta: true };
  const decode = sceneDecoder();
  const worker = Symbol('fixture worker');
  function perScene(rows, now, message, world = { worker, identities: identities(rows) }) {
    time = now;
    const frame = { type: 'scene', rows };
    return decode(probe.server.scene(player, scenePacket(player, frame), frame, message, () => world));
  }
  function publish(scene, now) {
    const text = probe.client.decorate(`${key} 0 0 0 0\nEND\n`, scene, key);
    probe.client.published(scene, key, now, text);
  }
  function native(seq, now, records = [], actions = []) {
    time = now;
    const message = { seq, actions };
    probe.client.observe([`${key} ${seq} 1 wpn_pm 7 32`, ...records, 'END\n'].join('\n'), message, key, now - 1);
    return message;
  }
  const initial = perScene(older, 10, native(1, 9));
  publish(initial, 20);
  const offset = missInitialPublication ? 1 : 0;
  const first = missInitialPublication ? perScene(older, 25, native(2, 24)) : initial;
  if (missInitialPublication) publish(first, 30);
  const app1 = `zra 1 ${first.shotReceipt.join(' ')}`;
  const second = perScene(newer, 80, native(2 + offset, 75, [app1]));
  publish(second, 100);
  const app2 = `zra 2 ${second.shotReceipt.join(' ')}`;
  const message = native(3 + offset, 445, [app1, app2, 'zrs 1 1 2'], [shot]);
  if (capture) {
    const target = trace(pose, ray, ingress, geometry);
    probe.server.capture(pose, { ...shot, ray }, 450, geometry, target ? { authority: { target: target.id } } : null);
  }
  perScene(ingress, 451, message, { worker: currentWorker ?? worker, identities: currentIdentities });
  return probe;
}

test('only genuine paired evidence with the original server capture can be evaluated', async () => {
  const rows = [actor('gunman', 0)];
  const input = { older: rows, newer: rows, ingress: rows };
  for (const [options, captures] of [[{ capture: false }, 0], [{ ray: [1, 1.3, 0, 0, 0, 1] }, 1], [{ evaluation: false }, 0]]) {
    const absent = enroll({ ...input, ...options });
    assert.deepEqual(absent.evaluationEvidence(), []);
    const [diagnostic] = absent.diagnostics();
    assert.equal(diagnostic.acceptedPairs, 1);
    assert.equal(diagnostic.productionCaptures, captures);
    assert.equal(diagnostic.matchedCaptures, 0);
  }
  const probe = enroll(input);
  const [evidence] = probe.evaluationEvidence();
  assert.equal(evidence.originalTarget, 'gunman');
  assert.equal(evidence.serverReceivedAt, 450);
  assert.deepEqual(evidence.ray, shot.ray);
  assert.ok(Object.isFrozen(evidence.frames[0].rows[0]));
  assert.doesNotMatch(JSON.stringify(evidence), /private-story|receipt|token/);
  assert.doesNotMatch(JSON.stringify(probe.results()), /originalTarget|lifetime|ray/);
  assert.equal(probe.diagnostics()[0].comparisons, 1);
  await assert.rejects(evaluateShotRevisions([structuredClone(evidence)]), /in-process evidence/);
  const result = await evaluateShotRevisions([evidence]);
  assert.equal(result.model, 'pair-only-sampled-renderer');
  assert.match(result.rendererSha256, /^[a-f0-9]{64}$/);
  assert.equal(result.results[0].comparison, 'agree');
  assert.deepEqual(result.results[0].revisions, [1, 2]);
});

test('a missed initial publication still produces a verified comparison from the exact applied pair', async () => {
  const rows = [actor('relocated-gunman', 0)];
  const probe = enroll({ older: rows, newer: rows, ingress: rows, missInitialPublication: true });
  const { results: [result] } = await evaluateShotRevisions(probe.evaluationEvidence());
  assert.equal(result.originalTarget, 'relocated-gunman');
  assert.deepEqual(result.revisions, [2, 3]);
  assert.equal(result.comparison, 'agree');
  assert.equal(probe.diagnostics()[0].matchedCaptures, 1);
});

test('moving populations expose an ingress disagreement and an ambiguous nearer crossing', async () => {
  const stableDisagreement = enroll({ older: [actor('moving', 0.15)], newer: [actor('moving', 0.31)], ingress: [actor('moving', 0.5)] });
  const far = actor('farther', 0, 13);
  const crossing = enroll({ older: [actor('crossing', 0), far], newer: [actor('crossing', 1), far], ingress: [actor('crossing', 1), far] });
  const { results: [disagree, ambiguous] } = await evaluateShotRevisions([
    ...stableDisagreement.evaluationEvidence(), ...crossing.evaluationEvidence(),
  ]);
  assert.equal(disagree.originalTarget, null);
  assert.equal(disagree.ingressTarget, null);
  assert.equal(disagree.comparison, 'disagree');
  assert.deepEqual(disagree.candidates.map(({ target }) => target), ['moving']);
  assert.ok(ambiguous.withheld.includes('ambiguous-samples'));
  assert.deepEqual(ambiguous.candidates.map(({ target }) => target).sort(), ['crossing', 'farther']);
  assert.equal(ambiguous.candidates.reduce((sum, sample) => sum + sample.samples, 0), ambiguous.samples);
});

test('cover reports a blocked nearer actor and preserves the farther production selection', async () => {
  const rows = [actor('behind-wall', 0), actor('clear', 0, 12)];
  const probe = enroll({ older: rows, newer: rows, ingress: rows, geometry: { clearShot: (_, to) => to.z > 10 } });
  const { results: [result] } = await evaluateShotRevisions(probe.evaluationEvidence());
  assert.equal(result.originalTarget, 'clear');
  assert.deepEqual(result.obstruction, [{ blocked: 'behind-wall', replacement: 'clear', samples: result.samples }]);
  assert.deepEqual(result.withheld, ['static-obstruction']);
});

test('new actors, death, unknown identity and worker or migration changes withhold comparison', async () => {
  const alive = [actor('target', 0)];
  const input = { older: alive, newer: alive, ingress: alive };
  const fixtures = [
    [{ ...input, older: [] }, 'absent'],
    [{ ...input, ingress: [actor('target', 0, 8, 0)] }, 'dead'],
    [{ ...input, currentIdentities: new Map() }, 'unverified-authority'],
    [{ ...input, currentIdentities: identities(alive, 2) }, 'changed-authority'],
    [{ ...input, currentWorker: Symbol('new worker') }, 'changed-authority'],
  ];
  const { results } = await evaluateShotRevisions(fixtures.flatMap(([options]) => enroll(options).evaluationEvidence()));
  assert.equal(results.length, fixtures.length);
  for (const [i, result] of results.entries()) {
    assert.equal(result.comparison, 'withheld');
    assert.deepEqual(result.lifetimes, [{ id: 'target', reason: fixtures[i][1] }]);
  }
});

test('absent stock replica and absent geometry are reported independently', async () => {
  const rows = [{ ...actor('unknown', 0), model: 'actors\\unknown\\unknown' }];
  const probe = enroll({ older: rows, newer: rows, ingress: rows, geometry: null });
  const { results: [result] } = await evaluateShotRevisions(probe.evaluationEvidence());
  assert.deepEqual(result.missingReplicas, ['unknown']);
  assert.deepEqual(result.withheld, ['geometry-unavailable', 'unmodeled-replica']);
});
