import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createMixedContactSampler, createMixedContactTracker } from '../harness/mixed-crowd-health-capture.mjs';
import { analyzeMixedCrowdHealth, otherObserverVisibility } from '../harness/mixed-crowd-health.mjs';

const observers = ['alpha', 'bravo'];
const bots = Array.from({ length: 46 }, (_, i) => `soak-${String(i + 1).padStart(2, '0')}`);
const level = 'l01_escape';
const start = mixed('start', 0, { totalPlayers: 48, phase: 'baseline' });

function fixture(t) {
  const temp = realpathSync(tmpdir());
  const root = mkdtempSync(join(temp, 'zonem-crowd-health-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(root)), temp);
    rmSync(root, { recursive: true, force: true });
  });
  return (name, rows) => {
    const path = join(root, name);
    writeFileSync(path, Array.isArray(rows) ? rows.map(row => JSON.stringify(row)).join('\n') + '\n' : rows);
    return path;
  };
}

function mixed(type, elapsedMs, fields = {}) {
  return { v: 1, phase: 'steady', type, elapsedMs, ...fields };
}

function sample(at, { human = {}, heldBot, heldMoves = 1, epoch = 0 } = {}) {
  return mixed('sample', at, {
    serverEpoch: epoch,
    humans: observers.map((id, index) => ({
      id, snapshotAgeMs: 10, telemetryAgeMs: 10, networkBots: 46, expectedBots: 46, visibleBots: 46,
      visibleCohortPeers: 47, ...(index === 0 && human),
    })),
    bots: bots.map(id => ({ id, level, welcomes: epoch + 1, moves: id === heldBot ? heldMoves : at,
      scenes: at, maxMoveMs: id === heldBot ? 220 : 30, maxSceneMs: 20 })),
  });
}

test('infer other-observer visibility only when the recorded count bounds prove it', () => {
  const status = (visibleBots, expectedBots, visibleCohortPeers) =>
    otherObserverVisibility({ visibleBots, expectedBots, visibleCohortPeers }, 46);
  assert.equal(status(46, 46, 47), 'present');
  assert.equal(status(46, 46, 46), 'absent');
  assert.equal(status(45, 45, 45), 'ambiguous');
  assert.equal(status(45, 45, 46), 'present');
  assert.equal(status(45, 46, undefined), 'unrecorded');
  assert.equal(status(3, 3, 5), 'inconsistent');
});

test('analyze a 48-player trace without claiming per-contact renderer evidence from totals', async t => {
  const write = fixture(t);
  const trace = write('mixed.ndjson', [start,
    sample(50), mixed('churn-start', 75, { id: bots[0] }),
    sample(100, { human: { visibleBots: 45, expectedBots: 45, visibleCohortPeers: 46, networkBots: 45 } }),
    mixed('churn-end', 110, { id: bots[0] }),
    sample(150, { human: { visibleCohortPeers: 46 }, heldBot: bots[0] }),
    sample(250, { heldBot: bots[0] }), sample(350, { heldBot: bots[0] }),
    mixed('drop-start', 400), sample(900, { human: { telemetryAgeMs: 600 }, heldBot: bots[0] }),
    mixed('drop-end', 1000), sample(1050, { epoch: 1 }),
    mixed('summary', 1100, { phase: 'cleanup', ok: true }),
  ]);
  const native = write('native.ndjson', [0, 3000].map(ms => ({ ms, slots: 2, samples: [0, 1].map(slot => ({
    slot, pid: 10000 + slot, started: '2026-01-01T00:00:00Z', cpuMs: ms / 2,
    privateBytes: 1048576, workingSetBytes: 1048576, handles: 3,
  })) })));
  const compactReport = write('report.json', JSON.stringify({ compact: observers.map(id => ({
    id, full: 2, deltas: 20, refs: 100, poses: 4, bytes: 50, expanded: 100, errors: 0,
  })), unrelated: 'must not appear' }));
  const result = await analyzeMixedCrowdHealth(trace, { native, compactReport, freezeMs: 100, maxGapMs: 300, freshMs: 150 });
  assert.equal(result.outcome, 'complete');
  assert.equal(result.totalPlayers, 48);
  assert.equal(result.contactEvidence.supplied, false);
  assert.deepEqual(result.events, { churn: { started: 1, completed: 1, longestMs: 35 },
    drop: { started: 1, completed: 1, longestMs: 600 } });
  assert.equal(result.findings['other-observer-visibility-loss'].longest[0].context, 'after-churn');
  assert.equal(result.findings['visible-bot-count-drop'].longest[0].context, 'during-churn');
  assert.equal(result.findings['observer-telemetry-age-ms'].longest[0].context, 'during-drop');
  assert.equal(result.findings['move-ack-counter-hold-ms'].longest[0].value, 200);
  assert.equal(result.findings['move-ack-counter-hold-ms'].longest[0].subject, 'bot-1');
  assert.ok(!result.findings['contact-render-disappearance']);
  assert.equal(result.native.frames, 2);
  assert.equal(result.native.timeAligned, false);
  assert.equal(result.compact.observers['observer-1'].deltas, 20);
  assert.ok(!JSON.stringify(result).includes('must not appear'));
  assert.ok(!JSON.stringify(result).includes('10000'));
});

test('aligned frames isolate an attachment hold and return delay for the other observer', async t => {
  const write = fixture(t);
  const capture = createMixedContactSampler({ observers, bots });
  const trace = write('mixed.ndjson', [start, sample(50), sample(150), sample(250),
    mixed('churn-start', 350, { id: bots[0] }), sample(355), sample(450),
    mixed('churn-end', 550, { id: bots[0] }), sample(560), sample(650),
    sample(750), sample(850), mixed('summary', 920, { phase: 'cleanup', ok: true })]);
  function snapshot(elapsedMs, { visible = true, networked = true, stale = 0, welcome = 1 } = {}) {
    const ids = ['bravo', ...bots], seq = elapsedMs / 100;
    return capture({ elapsedMs, observer: 'alpha', serverEpoch: 0, welcome, level,
      network: { atMs: elapsedMs - stale, tick: seq, players: ids.filter(name => networked || name !== 'bravo')
        .map((id, index) => ({ id, x: id === bots[1] ? 155 : 156 + seq, y: 0, z: index })) },
      crowd: { atMs: elapsedMs, seq, peers: ids.map(id => ({ id, expected: networked || id !== 'bravo',
        root: true, visible: visible || id !== 'bravo' })) },
      render: { atMs: elapsedMs, seq, objects: ids.filter(id => visible || id !== 'bravo')
        .map((id, index) => ({ id, x: id === 'bravo' ? 219.825 : seq, y: 0, z: index })) },
    });
  }
  const frames = [snapshot(100), snapshot(200), snapshot(300), snapshot(400, { visible: false }),
    snapshot(500, { visible: false }), snapshot(600), snapshot(700, { networked: false }),
    snapshot(800, { networked: false, stale: 300 }), snapshot(900, { welcome: 2 })];
  assert.ok(!JSON.stringify(frames).includes('219.825'));
  const result = await analyzeMixedCrowdHealth(trace, { contacts: write('contacts.ndjson', frames), freezeMs: 150, freshMs: 150 });
  assert.equal(result.contactEvidence.frames, 9);
  assert.equal(result.contactEvidence.coverage, 'partial');
  assert.equal(result.contactEvidence.unscored, 47);
  const hold = result.findings['render-hold-with-target-motion-ms'];
  assert.equal(hold.count, 1);
  assert.deepEqual(hold.longest[0], { value: 200, fromMs: 100, toMs: 300, context: 'steady',
    observer: 'observer-1', subject: 'observer-2' });
  assert.equal(result.findings['contact-render-disappearance'].longest[0].context, 'during-churn');
  assert.equal(result.findings['network-before-visible-ms'].longest[0].value, 200);
  assert.equal(result.findings['network-before-visible-ms'].longest[0].endedContext, 'after-churn');
  assert.equal(result.findings['contact-orphan-root'].count, 1);
  assert.equal(result.findings['target-hold-with-move-acks-ms'].longest[0].subject, 'bot-2');
});

test('incomplete contact cohorts and interrupted trace tails cannot look complete', async t => {
  const write = fixture(t);
  const trace = write('mixed.ndjson', [start, sample(50), mixed('summary', 220, { phase: 'cleanup', ok: true })]);
  const invalid = write('contacts.ndjson', [{ v: 1, type: 'contacts', elapsedMs: 100, observer: 'alpha', serverEpoch: 0,
    welcome: 1, level, snapshotAgeMs: 10, crowdAgeMs: 10, renderAgeMs: 10, peers: [] }]);
  await assert.rejects(analyzeMixedCrowdHealth(trace, { contacts: invalid }), /Incomplete mixed contact frame/);
  const partial = write('partial.ndjson', [start, sample(50), mixed('drop-start', 100)].map(row =>
    JSON.stringify(row) + '\n').join('') + '{"v":1');
  const result = await analyzeMixedCrowdHealth(partial);
  assert.equal(result.outcome, 'incomplete');
  assert.equal(result.partial, true);
  assert.deepEqual(result.openEvents, [{ kind: 'drop', from: 100, subject: null }]);
});

test('both 47-contact views keep attachment holds scoped to the observer that saw them', async t => {
  const write = fixture(t);
  const capture = createMixedContactSampler({ observers, bots });
  const frames = [100, 200, 300].flatMap(elapsedMs => observers.map(observer => {
    const recipients = [...observers, ...bots].filter(id => id !== observer);
    const step = elapsedMs / 100;
    return capture({ elapsedMs, observer, serverEpoch: 0, welcome: 1, level,
      network: { atMs: elapsedMs, tick: step, players: recipients.map(id => ({ id, x: step, y: 0, z: 0 })) },
      crowd: { atMs: elapsedMs, seq: step, peers: recipients.map(id => ({ id, expected: true, root: true, visible: true })) },
      render: { atMs: elapsedMs, seq: step, objects: recipients.map(id => ({
        id, x: observer === 'bravo' && id === bots[45] ? 1 : step, y: 0, z: 0,
      })) },
    });
  }));
  const trace = write('mixed.ndjson', [start, sample(50), sample(150), sample(250),
    mixed('summary', 400, { phase: 'cleanup', ok: true })]);
  const result = await analyzeMixedCrowdHealth(trace, { contacts: write('contacts.ndjson', frames), freezeMs: 150 });
  assert.equal(result.contactEvidence.coverage, 'sampled-both-observers');
  assert.equal(result.contactEvidence.intervals, 47 * 2 * 2);
  assert.deepEqual(result.findings['render-hold-with-target-motion-ms'].longest, [
    { value: 200, fromMs: 100, toMs: 300, context: 'steady', observer: 'observer-2', subject: 'bot-46' },
  ]);
});

test('contact tracker does not refresh repeated, unpaired, or previous-welcome observations', () => {
  const tracker = createMixedContactTracker({ observers, bots: bots.slice(0, 6) });
  const state = tick => ({ tick, players: [{ id: 'alpha', level }, { id: 'bravo', x: tick, y: 0, z: 0 }] });
  const crowd = seq => ({ seq, peers: [{ id: 'bravo', expected: true, root: true, visible: true }] });
  const render = seq => ({ seq, objects: [{ id: 'bravo', x: seq, y: 0, z: 0 }] });
  const client = { id: 'alpha', welcomes: 1, actor: { level, seq: 10 }, state: state(20), render: render(10) };
  tracker.observe(client, crowd(1), 10, 0);
  assert.deepEqual(tracker.sample(11), []);
  client.state = state(21);
  client.render = render(11);
  tracker.observe(client, crowd(2), 20, 0);
  const [withoutRender] = tracker.sample(21);
  assert.equal(withoutRender.renderAgeMs, null);
  assert.equal(withoutRender.peers[0].renderMoved, null);
  client.actor.seq = 11;
  tracker.observe(client, crowd(2), 30, 0);
  client.state = state(21);
  client.render = render(11);
  tracker.observe(client, crowd(2), 35, 0);
  const [repeated] = tracker.sample(40);
  assert.deepEqual([repeated.snapshotAgeMs, repeated.crowdAgeMs, repeated.renderAgeMs], [20, 20, 10]);
  client.welcomes = 2;
  tracker.observe(client, crowd(2), 50, 1);
  assert.deepEqual(tracker.sample(51), []);
  client.state = state(1);
  client.render = render(11);
  tracker.observe(client, crowd(3), 60, 1);
  const [rejoined] = tracker.sample(61);
  assert.equal(rejoined.renderAgeMs, null);
  assert.equal(rejoined.peers[0].targetMoved, null);
  assert.equal(rejoined.serverEpoch, 1);
  assert.equal(rejoined.welcome, 2);
});
