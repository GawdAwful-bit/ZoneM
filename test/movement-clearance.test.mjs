import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replayStockMovement, replaySyntheticMovement } from '../harness/movement-clearance.mjs';

const { off, audit, enforce } = replaySyntheticMovement();

test('a predicted wall crossing corrects to the last legal position and the actor can retreat through foliage', () => {
  for (const { slopeBushAndTrunk: [approach, hit, recovery, duplicate] } of [off, audit, enforce]) {
    assert.equal(approach.legalBefore.x, -0.05);
    assert.equal(approach.predicted.x, 0.7);
    assert.equal(approach.reported.x, 0.6);
    assert.equal(approach.legal.x, 0.6);
    assert.equal(approach.clientAfter.x, 0.7);
    assert.equal(hit.reported.x, 2);
    assert.equal(hit.decision, 'correction');
    assert.equal(hit.code, 'OBSTRUCTED');
    assert.equal(hit.capsule, null);
    assert.equal(hit.ack, 1);
    assert.deepEqual(hit.legal, approach.legal);
    assert.deepEqual(hit.clientAfter, approach.legal);
    assert.equal(recovery.decision, 'accepted');
    assert.equal(recovery.legal.x, -0.5);
    assert.equal(recovery.ack, 3);
    assert.equal(duplicate.code, 'STALE_SEQUENCE');
    assert.equal(duplicate.ack, 3);
    assert.deepEqual(duplicate.legal, recovery.legal);
  }
  for (const mode of [audit, enforce]) {
    assert.equal(mode.slopeBushAndTrunk[0].capsule.kind, 'direct');
    assert.equal(mode.slopeBushAndTrunk[2].capsule.kind, 'direct');
  }
});

test('audit keeps legacy wall and crouch decisions while enforcement preserves the last accepted pose and ack', () => {
  const observed = audit.wallCorner[0], enforced = enforce.wallCorner[0];
  assert.equal(off.wallCorner[0].capsule, null);
  assert.deepEqual(observed.legal, off.wallCorner[0].legal);
  assert.equal(observed.ack, 1);
  assert.equal(observed.capsule.kind, 'blocked');
  assert.deepEqual(enforced.capsule, observed.capsule);
  assert.equal(enforced.decision, 'correction');
  assert.deepEqual(enforced.legal, enforced.legalBefore);
  assert.deepEqual(enforced.clientAfter, enforced.legalBefore);
  assert.equal(enforced.ack, 0);
  assert.equal(enforce.wallCorner[1].ack, 2);

  const [stand, exit, standOutside] = enforce.standUnderCeiling;
  assert.equal(audit.standUnderCeiling[0].legal.flags, 0);
  assert.equal(audit.standUnderCeiling[0].capsule.kind, 'stance');
  assert.equal(stand.capsule.kind, 'stance');
  assert.equal(stand.legal.flags & 1, 1);
  assert.equal(stand.ack, 0);
  assert.equal(exit.ack, 2);
  assert.equal(exit.legal.flags & 1, 1);
  assert.equal(standOutside.legal.flags & 1, 0);
  assert.equal(standOutside.ack, 3);
});

test('audit observes the thin ray wall-contact limit without changing legacy contact behavior', () => {
  assert.deepEqual(audit.wallContact.map((row) => [row.legal.x, row.ack, row.capsule.kind]),
    [[0, 1, 'blocked'], [0.6, 2, 'blocked']]);
  assert.deepEqual(off.wallContact.map((row) => row.legal.x), [0, 0.6]);
  assert.deepEqual(enforce.wallContact.map((row) => [row.legal.x, row.ack, row.code]),
    [[-0.6, 0, 'OBSTRUCTED'], [-0.6, 0, 'OBSTRUCTED']]);
});

test('only an accepted pose near the source can travel, and the destination uses its own geometry and ack', () => {
  for (const mode of [off, audit, enforce]) {
    const [approach, handoff, travel, arrival, destinationWall] = mode.portal;
    assert.equal(approach.ack, 1);
    assert.equal(handoff.code, 'TOO_FAST');
    assert.equal(handoff.decision, 'handoff');
    assert.equal(handoff.ack, 1);
    assert.deepEqual(handoff.legal, approach.legal);
    assert.equal(travel.decision, 'travel');
    assert.equal(travel.legal.level, 'l02_garbage');
    assert.equal(travel.ack, 0);
    assert.equal(arrival.ack, 1);
    assert.equal(arrival.legal.level, 'l02_garbage');
    assert.equal(destinationWall.decision, 'correction');
    assert.deepEqual(destinationWall.legal, arrival.legal);
    assert.equal(destinationWall.ack, 1);

    const [local, remotePrediction, denied] = mode.remoteTravel;
    assert.equal(remotePrediction.decision, 'correction');
    assert.deepEqual(remotePrediction.predicted, handoff.predicted);
    assert.equal(denied.decision, 'denied');
    assert.deepEqual(denied.legal, local.legal);
    assert.equal(denied.ack, 1);
  }
});

test('stock Rookie Village foliage and the two portal directions replay against local CFORM', {
  skip: !process.env.ZONEM_MOVEMENT_GEOMETRY,
}, () => {
  const { rookieVillage, portal } = replayStockMovement(process.env.ZONEM_MOVEMENT_GEOMETRY);
  assert.deepEqual(rookieVillage, {
    interactionBlocked: 227, solid: 128, foliage: 99, solidCorrections: 256, foliageAccepted: 198,
    foliageWouldReject: 10, foliageEnforcedCorrections: 10, foliageShotsBlocked: 198,
    auditHitsByMaterial: { 7: 2, 13: 8 },
  });
  const keys = Object.keys(portal.audit);
  assert.equal(keys.length, 8);
  for (const key of keys) {
    for (const mode of Object.values(portal)) {
      const [handoff, travel, arrival] = mode[key];
      assert.equal(handoff.decision, 'handoff');
      assert.equal(travel.decision, 'travel');
      assert.equal(arrival.decision, 'accepted');
      assert.equal(arrival.ack, 1);
      assert.equal(arrival.legal.level, key.split(':')[0]);
    }
    assert.equal(portal.audit[key][2].capsule.kind, 'direct');
  }
});
