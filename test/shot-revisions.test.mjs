import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSceneRevisionLedger, runShotRevisions } from '../harness/shot-revisions.mjs';
import { createShotHistory, selectRevisionContact } from '../harness/shot-rewind.mjs';

function fixture(overrides = {}) {
  const scope = Symbol('client');
  const ledger = createSceneRevisionLedger({ scope, upMin: 0, upMax: 0, downMin: 0, downMax: 0, ...overrides });
  const t1 = ledger.issue({ rev: 1, sentAt: 0, sampleAt: 0, rows: [] });
  const ack = (rev, token, at, connection = scope) => ledger.acknowledge({ connection, rev, token, at });
  function issue2() { return ledger.issue({ rev: 2, sentAt: 160, sampleAt: 150, rows: [] }); }
  const shot = (rev, token, receivedAt, sequence = 1, connection = scope) =>
    ledger.proof({ connection, rev, token, receivedAt, sequence });
  return { ledger, t1, issue2, ack, shot };
}

test('proof is bound to the authenticated connection, token, latest echo and one intent sequence', () => {
  const { ledger, t1, ack, shot, issue2 } = fixture();
  assert.equal(ack(1, t1, 0, Symbol('other client')).reason, 'wrong-session');
  assert.equal(ack(1, 'wrong', 0).reason, 'unknown-revision');
  assert.equal(ack(1, t1, 0).appliedAt, 0);
  const t2 = issue2();
  assert.equal(ack(2, t2, 200).appliedAt, 176);
  assert.equal(ack(1, t1, 200).reason, 'duplicate-or-old-echo');
  assert.equal(shot(2, t2, 219, 1, Symbol('different session')).reason, 'wrong-session');
  assert.equal(shot(1, t1, 220).reason, 'regressed-revision');
  const proof = shot(2, t2, 220, 2);
  assert.deepEqual([proof.supportAt, proof.first, proof.last], [0, 192, 208]);
  assert.equal(shot(2, t2, 220, 2).reason, 'duplicate-shot');
  ledger.issue({ rev: 3, sentAt: 240, sampleAt: 200, rows: [] });
  assert.equal(shot(2, t2, 360, 3).reason, 'unconfirmed-newer-revision');
  assert.equal(shot(2, t2, 359, 4).reason, 'invalid-clock');
});

test('only skip a revision that cannot reach an earlier application slot', () => {
  for (const firstSent of [176,177]) {
    const f = fixture();
    assert.equal(f.ack(1, f.t1, 0).appliedAt, 0);
    const token = f.ledger.issue({ rev: 2, sentAt: firstSent, sampleAt: 150, rows: [] });
    const last = f.ledger.issue({ rev: 3, sentAt: 330, sampleAt: 300, rows: [] });
    const result = f.ack(3, last, 360);
    if (firstSent === 176) {
      assert.equal(result.reason, 'missing-or-coalesced-revision');
      assert.equal(f.shot(3, last, 365).reason, result.reason);
    } else {
      assert.equal(result.appliedAt, 352);
      assert.equal(f.ack(2, token, 362).reason, 'duplicate-or-old-echo');
      assert.deepEqual(f.shot(3, last, 365).observations.map(r => r.rev), [1,3]);
    }
  }
});

test('missing baseline, ambiguous slots, stale echoes and stale references remain ineligible', () => {
  const gap = fixture();
  const t2 = gap.issue2();
  assert.equal(gap.ack(2, t2, 200).reason, 'missing-or-coalesced-revision');
  assert.equal(gap.shot(2, t2, 230).reason, 'missing-or-coalesced-revision');
  const ambiguous = fixture({ upMax: 250 });
  assert.equal(ambiguous.ack(1, ambiguous.t1, 205).reason, 'ambiguous-echo-timing');
  const early = fixture();
  assert.equal(early.ack(1, early.t1, 0).appliedAt, 0);
  const earlyToken = early.issue2();
  assert.equal(early.ack(2, earlyToken, 170).reason, 'implausible-echo-timing');
  assert.equal(early.ack(2, earlyToken, 200).reason, 'implausible-echo-timing');
  const staleEcho = fixture();
  assert.equal(staleEcho.ack(1, staleEcho.t1, 651).reason, 'stale-echo');
  const staleShot = fixture();
  assert.equal(staleShot.ack(1, staleShot.t1, 0).appliedAt, 0);
  const next = staleShot.issue2();
  assert.equal(staleShot.ack(2, next, 200).appliedAt, 176);
  assert.equal(staleShot.shot(2, next, 801).reason, 'stale-revision');
});

test('competing crossings, distinct lifetimes and occlusion veto reconstructed contacts', () => {
  const pose = { id: 'alpha', level: 'l01_escape', x: 0, y: 0, z: 0, yaw: 0 };
  const ray = [0, 1.25, 0, 0, 0, 1];
  const npc = (x, changes) => ({ id: 'stalker', lifetime: 'one', kind: 's', section: 'stalker', hp: 1, x, y: 0, z: 15, ...changes });
  const history = createShotHistory();
  history.push(100, [npc(-0.15)]);
  history.push(200, [npc(0.4)]);
  history.push(350, [npc(0.65)]);
  const geometry = { clearShot: () => true };
  const args = { history, pose, ray, supportAt: 200, receivedAt: 320, dispatchAt: 350, geometry,
    views: [[npc(0)], [npc(0.1)]] };
  assert.equal(selectRevisionContact(args).target, 'stalker');
  const other = npc(0, { id: 'other', lifetime: 'two', z: 8 });
  assert.equal(selectRevisionContact({ ...args, views: [[npc(0)], [npc(0), other]] }).reason, 'ambiguous-render-contact');
  assert.equal(selectRevisionContact({ ...args, geometry: { clearShot: (_, row) => row.x < 0.5 } }).reason, 'obstructed-endpoint');
  const newlyAppeared = createShotHistory();
  newlyAppeared.push(100, []);
  newlyAppeared.push(200, [npc(0)]);
  newlyAppeared.push(350, [npc(0)]);
  assert.equal(selectRevisionContact({ ...args, history: newlyAppeared }).reason, 'lost-or-changed-lifetime');
  history.push(400, [npc(0.5, { lifetime: 'reused-id' })]);
  assert.equal(selectRevisionContact({ ...args, dispatchAt: 400 }).reason, 'lost-or-changed-lifetime');
});

test('all measured timing profiles compare the same rendered rays and retain abstentions', async () => {
  const { profiles } = await runShotRevisions();
  assert.equal(Object.keys(profiles).length, 5);
  assert.equal(profiles.clean.revisionReasons['stale-shot'], 4);
  assert.equal(profiles.gap.revisionReasons['missing-or-coalesced-revision'], 13);
  assert.ok(profiles.relay60.revisionHits > profiles.relay60.productionHitsDispatched);
  assert.ok(profiles.jitter.revisionWrongHits < profiles.jitter.historicalWrongHits);
  assert.ok(profiles.gap.revisionHits < profiles.jitter.revisionHits);
  assert.deepEqual(Object.values(profiles).map(({ revisionHits }) => revisionHits), [19, 21, 21, 21, 7]);
  for (const profile of Object.values(profiles)) {
    assert.equal(profile.revisionWrongHits, 0);
    assert.equal(Object.values(profile.revisionReasons).reduce((a, b) => a + b), profile.aimed);
  }
});
