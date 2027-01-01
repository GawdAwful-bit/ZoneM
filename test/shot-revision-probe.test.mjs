import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { createShotRevisionProbe, stageShotRevisionProbe } from '../harness/shot-revision-probe.mjs';
import { sceneDecoder, scenePacket } from '../src/replication.mjs';

const generation = 'a'.repeat(32);
const replacement = 'b'.repeat(32);
const shot = Object.freeze({ seq: 7, type: 'shot', id: 'wpn_pm', count: 7, ray: Object.freeze([1, 2, 3, 0, 0, 1]) });
const app = (ordinal, scene) => `zra ${ordinal} ${scene.shotReceipt.join(' ')}`;

function fixture(evaluation = false) {
  let now = 0;
  const probe = createShotRevisionProbe({ disposable: true, playerId: 'alpha', evaluation, clock: () => now });
  let player = { pose: { id: 'alpha', level: 'l01_escape' }, characterId: 'test-character', controls: true, npcDelta: true };
  const decode = sceneDecoder();
  function send(time, message = {}, { observer = true } = {}) {
    now = time;
    const frame = { type: 'scene', rows: [{ id: 'stalker-fixture', x: time / 1000, y: 0, z: 3, yaw: 0 }] };
    const packet = scenePacket(player, frame);
    return decode(observer ? probe.server.scene(player, packet, frame, message) : packet);
  }
  function publish(scene, time, key = generation) {
    now = time;
    const text = probe.client.decorate(`${key} 0 0 0 0\nEND\n`, scene, key);
    probe.client.published(scene, key, time, text);
    return text;
  }
  function observe(seq, time, rows = [], actions = [], key = generation) {
    now = time;
    const message = { type: 'scene', seq, actions };
    probe.client.observe([`${key} ${seq} 1 wpn_pm 7 32`, ...rows, 'END\n'].join('\n'), message, key, time - 1);
    return message;
  }
  function reconnect() {
    decode({ type: 'welcome' });
    player = { ...player, sceneBase: undefined };
  }
  return { probe, send, publish, observe, reconnect };
}

test('the compact decoder carries the receipt and the probe correlates the pair with ingress', () => {
  const f = fixture();
  const first = f.send(10, f.observe(1, 9));
  assert.equal(first.npcRev, undefined);
  assert.match(f.publish(first, 20), /\nzr 1 [a-f0-9]{32}\nEND\n$/);
  const second = f.send(171, f.observe(2, 170, [app(1, first)]));
  assert.equal(second.rows[0].x, 0.171);
  f.publish(second, 180);
  const report = f.observe(3, 345, [app(1, first), app(2, second), 'zrs 7 1 2'], [shot]);
  f.send(350, report);
  f.send(355, report);
  assert.deepEqual(f.probe.results(), [{
    epoch: 1, seq: 7, accepted: true, revisions: [1, 2], applications: [[20, 170], [180, 345]],
    fireWindowMs: [180, 345], nativeExportWindowMs: [169, 345], serverReceivedAt: 350,
  }]);
  assert.equal(f.probe.snapshot(2, 1)[0].x, 0.171);
  assert.ok(Object.isFrozen(f.probe.snapshot(2, 1)[0]));
  assert.deepEqual(report, { type: 'scene', seq: 3, actions: [shot] });
});

test('the pair can skip decoded revisions never published, while a missing publication breaks the chain', () => {
  for (const publishedMiddle of [false, true]) {
    const f = fixture();
    const first = f.send(10, f.observe(1, 9));
    f.publish(first, 20);
    const middle = f.send(100, f.observe(2, 95, [app(1, first)]));
    if (publishedMiddle) f.publish(middle, 110);
    const third = f.send(120);
    f.publish(third, 130);
    f.send(280, f.observe(3, 275, [app(1, first), app(2, third), 'zrs 7 1 2'], [shot]));
    const [result] = f.probe.results();
    if (publishedMiddle) {
      assert.deepEqual(result, { epoch: 1, seq: 7, accepted: false, reason: 'incomplete-application-chain' });
      assert.deepEqual(f.probe.diagnostics()[0].firstApplicationFailure,
        { reason: 'published-revision-not-applied', ordinal: 2, revision: 3, expectedPublication: 2 });
    } else assert.deepEqual(result.revisions, [1, 3]);
  }
});

test('after reconnect Lua ordinal one can anchor past a missed publication and still needs a second application', () => {
  const f = fixture();
  f.send(3, f.observe(7, 2));
  f.reconnect();
  const missed = f.send(10, f.observe(1, 9, [], [], replacement));
  f.publish(missed, 20, replacement);
  const first = f.send(40, f.observe(2, 39, [], [], replacement));
  f.publish(first, 50, replacement);
  const second = f.send(101, f.observe(3, 100, [app(1, first), 'zrs 7 1 2'], [shot], replacement));
  assert.equal(f.probe.results()[0].reason, 'missing-applied-pair');
  f.publish(second, 110, replacement);
  f.send(191, f.observe(4, 190, [app(1, first), app(2, second), 'zrs 8 1 2'], [{ ...shot, seq: 8 }], replacement));
  const [, result] = f.probe.results();
  assert.equal(result.accepted, true);
  assert.equal(result.epoch, 2);
  assert.deepEqual(result.revisions, [2, 3]);
  assert.deepEqual(result.fireWindowMs, [110, 190]);
  const [prior, resumed] = f.probe.diagnostics();
  assert.equal(prior.firstApplicationFailure.reason, 'native-export-sequence-gap');
  assert.deepEqual(resumed.anchor, { revision: 2, publication: 2, skippedPublications: 1 });
});

test('an initial anchor cannot excuse ambiguity before or a publication gap after it', () => {
  for (const [fault, reason] of [
    ['unauthenticated-publication', 'unverified-scene-publication'],
    ['overwritten-native-export', 'native-export-sequence-gap'],
    ['invalid-token', 'invalid-application-receipt'],
    ['missing-first-ordinal', 'application-ordinal-gap'],
    ['after-anchor', 'published-revision-not-applied'],
  ]) {
    const f = fixture();
    const missed = f.send(10, f.observe(1, 9));
    f.publish(fault === 'unauthenticated-publication' ? { ...missed, shotReceipt: undefined } : missed, 20);
    const first = f.send(40, f.observe(2, 39));
    f.publish(first, 50);
    const second = f.send(91);
    let rows = [app(1, first)];
    if (fault === 'invalid-token') rows = ['zra 1 2 ' + 'f'.repeat(32)];
    if (fault === 'missing-first-ordinal') {
      f.publish(second, 92);
      rows = [app(2, first), app(3, second)];
    }
    let native = fault === 'overwritten-native-export' ? 4 : 3;
    f.observe(native++, 100, rows);
    if (fault === 'after-anchor') f.publish(second, 101);
    const third = f.send(111);
    f.publish(third, 120);
    f.send(191, f.observe(native, 190, [app(1, first), app(2, third), 'zrs 7 1 2'], [shot]));
    assert.equal(f.probe.results()[0].reason, 'incomplete-application-chain', fault);
    const [diagnostic] = f.probe.diagnostics();
    assert.equal(diagnostic.firstApplicationFailure.reason, reason, fault);
    assert.equal(diagnostic.anchor?.revision, fault === 'after-anchor' ? 2 : undefined, fault);
    assert.equal(diagnostic.applications, fault === 'after-anchor' ? 1 : 0, fault);
  }
});

test('a restart without the observer reports stock replies and real shots without verified receipt evidence', () => {
  const f = fixture();
  const first = f.send(10, f.observe(1, 9));
  f.probe.client.received(first, generation);
  f.publish(first, 20);

  f.reconnect();
  const uninstrumented = f.send(31, f.observe(1, 30, [], [], replacement), { observer: false });
  f.probe.client.received(uninstrumented, replacement);
  assert.doesNotMatch(f.publish(uninstrumented, 32, replacement), /\nzr /);
  f.send(81, f.observe(2, 80, [], [shot], replacement), { observer: false });
  assert.deepEqual(f.probe.results(), []);
  assert.deepEqual(f.probe.evaluationEvidence(), []);
  const [, gap] = f.probe.diagnostics();
  assert.equal(gap.epoch, undefined);
  assert.equal(gap.sceneReplies, 1);
  assert.equal(gap.missingReceipts, 1);
  assert.equal(gap.nativeShots, 1);
  assert.equal(gap.lastNativeShotSequence, 7);
  assert.equal(gap.serverAudits, 0);
  assert.equal(gap.productionCaptures, 0);
  assert.equal(gap.firstApplicationFailure, undefined);

  f.reconnect();
  const restored = 'c'.repeat(32);
  const baseline = f.send(111, f.observe(1, 110, [], [], restored));
  f.probe.client.received(baseline, restored);
  f.publish(baseline, 112, restored);
  const second = f.send(151, f.observe(2, 150, [app(1, baseline)], [], restored));
  f.probe.client.received(second, restored);
  f.publish(second, 152, restored);
  f.send(191, f.observe(3, 190, [app(1, baseline), app(2, second), 'zrs 7 1 2'], [shot], restored));
  assert.equal(f.probe.results()[0].accepted, true);
  assert.equal(f.probe.diagnostics()[2].acceptedPairs, 1);
  const diagnostic = JSON.stringify(f.probe.diagnostics());
  for (const privateValue of [generation, replacement, restored, baseline.shotReceipt[1], second.shotReceipt[1]]) {
    assert.ok(!diagnostic.includes(privateValue));
  }
});

test('the controller withholds malformed, overwritten, stale and changed intent evidence', () => {
  const cases = [
    { reason: 'incomplete-application-chain', seq: 4 },
    { reason: 'incomplete-application-chain', token: 'f'.repeat(32) },
    { reason: 'incomplete-application-chain', failMarker: true },
    { reason: 'incomplete-application-chain', duplicate: true },
    { reason: 'missing-applied-pair', omitMarker: true },
    { reason: 'unbounded-fire-window', read: 541, ingress: 550 },
    { reason: 'stale-or-future-evidence', ingress: 661 },
    { reason: 'stale-or-future-evidence', ingress: 339 },
    { reason: 'changed-intent', changeAction: true },
    { reason: 'changed-intent', changeReport: true },
  ];
  for (const scenario of cases) {
    const f = fixture();
    const first = f.send(10, f.observe(1, 9));
    f.publish(first, 20);
    const second = f.send(175, f.observe(2, 170, [app(1, first)]));
    f.publish(second, 190);
    const rows = scenario.failMarker ? ['zrx'] : [app(1, first), app(2, second)];
    if (scenario.token) rows[1] = `zra 2 2 ${scenario.token}`;
    if (scenario.duplicate) rows[0] = rows[1];
    if (!scenario.omitMarker) rows.push('zrs 7 1 2');
    const message = f.observe(scenario.seq ?? 3, scenario.read ?? 340, rows, [shot]);
    if (scenario.changeAction) message.actions = [{ ...shot, count: 6 }];
    if (scenario.changeReport) message.seq++;
    f.send(scenario.ingress ?? 350, message);
    assert.deepEqual(f.probe.results(), [{ epoch: 1, seq: 7, accepted: false, reason: scenario.reason }]);
  }
});

test('a shot keeps its callback pair when the same export confirms a newer scene', () => {
  const f = fixture();
  const first = f.send(10, f.observe(1, 9));
  f.publish(first, 20);
  const second = f.send(90, f.observe(2, 80, [app(1, first)]));
  f.publish(second, 100);
  const third = f.send(175, f.observe(3, 170, [app(1, first), app(2, second)]));
  f.publish(third, 180);
  f.send(280, f.observe(4, 270, [app(2, second), app(3, third), 'zrs 7 1 2'], [shot]));
  assert.deepEqual(f.probe.results()[0].revisions, [1, 2]);
  assert.deepEqual(f.probe.results()[0].fireWindowMs, [100, 270]);
});

test('a later native report cannot first show a new bullet with a superseded applied pair', () => {
  const f = fixture();
  const first = f.send(10, f.observe(1, 9));
  f.publish(first, 20);
  const second = f.send(105, f.observe(2, 100, [app(1, first)]));
  f.publish(second, 110);
  const third = f.send(205, f.observe(3, 200, [app(1, first), app(2, second)]));
  f.publish(third, 210);
  const latest = [app(2, second), app(3, third)];
  f.observe(4, 295, latest);
  f.send(380, f.observe(5, 375, [...latest, 'zrs 7 1 2'], [shot]));
  assert.equal(f.probe.results()[0].reason, 'missing-applied-pair');
});

test('scope resets reject old tokens and retain only a bounded set of issued poses', () => {
  const f = fixture();
  const old = f.send(10, f.observe(1, 9));
  f.publish(old, 20);
  f.reconnect();
  const first = f.send(30, f.observe(1, 29, [], [], replacement));
  assert.notEqual(old.shotReceipt[1], first.shotReceipt[1]);
  assert.doesNotMatch(f.probe.client.decorate(`${replacement} 0 0 0 0\nEND\n`, old, replacement), /\nzr /);
  assert.match(f.publish(first, 33, replacement), /\nzr 1 /);
  const second = f.send(41, f.observe(2, 40, [app(1, first)], [], replacement));
  f.publish(second, 44, replacement);
  f.send(52, f.observe(3, 50, [app(1, first), app(2, second), 'zrs 7 1 2'], [shot], replacement));
  assert.equal(f.probe.results()[0].epoch, 2);
  assert.equal(f.probe.results()[0].accepted, true);
  for (let i = 0; i < 32; i++) f.send(60 + i);
  assert.equal(f.probe.snapshot(1, 1), undefined);
  assert.equal(f.probe.snapshot(3, 2), undefined);
  assert.ok(f.probe.snapshot(4, 2));
});

test('only an explicit disposable authenticated control session receives metadata', () => {
  assert.throws(() => createShotRevisionProbe({ playerId: 'alpha' }), /disposable/);
  const f = fixture();
  const frame = { npcRev: 1, rows: [] };
  const alpha = { pose: { id: 'alpha', level: 'l01_escape' }, characterId: 'test', controls: true };
  for (const player of [{ ...alpha, pose: { id: 'other' } }, { ...alpha, controls: false }, { ...alpha, characterId: undefined }]) {
    assert.equal(f.probe.server.scene(player, frame, frame), frame);
  }
  assert.equal(f.probe.server.scene(alpha, { rows: [] }, frame).shotReceipt, undefined);
  const ordinary = 'header\na 7 shot wpn_pm 7 1 2 3 0 0 1\nEND\n';
  assert.equal(f.probe.client.strip(ordinary.replace('\na ', '\nzrx\nzra 1 1 junk\nzrs 7 1 2\na ')), ordinary);
});

test('staging matches production hook anchors and Lua freezes the pair at the shot callback', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'zonem-revision-probe-'));
  const overlay = join(directory, 'overlay');
  const lua = await Lua.create();
  try {
    const [server, bridge, script] = stageShotRevisionProbe(overlay);
    assert.throws(() => stageShotRevisionProbe(overlay), { code: 'EEXIST' });
    assert.match(readFileSync(join(overlay, server), 'utf8'), /shotRevisionProbe\?\.scene\(player, packet, frame, m\)/);
    assert.match(readFileSync(join(overlay, bridge), 'utf8'), /shotRevisionProbe\?\.observe\(input, message, connection, readStartedAt\)/);
    lua.ctx.overlay = readFileSync(join(overlay, script), 'utf8');
    lua.ctx.helper = readFileSync(new URL('../harness/shot-revision-probe.script', import.meta.url), 'utf8');
    await lua.doString(String.raw`
      assert(loadstring(overlay))
      local probe = assert(loadstring(helper .. '\nreturn revision_probe'))()
      local function scene(rev)
        return '\nzr '..rev..' '..string.rep('a',32)..'\nEND\n'
      end
      probe.apply(scene(1))
      probe.apply(scene(1))
      assert(not probe.shot(6))
      probe.apply(scene(3))
      local shot = probe.shot(7)
      probe.apply(scene(4))
      local lines = {}
      probe.append(lines,{{revision_probe=shot}})
      assert(lines[1]:match('^zra 2 3 ') and lines[2]:match('^zra 3 4 '))
      assert(lines[3] == 'zrs 7 1 2')
      probe.apply('\nEND\n')
      assert(not probe.shot(8))
      lines={}
      probe.append(lines,{})
      assert(lines[1] == 'zrx')
      probe.reset()
      probe.apply(scene(1))
      assert(not probe.shot(9))
    `);
  } finally {
    lua.global.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('evaluation overlays observe the actual scene contact without replacing it', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'zonem-revision-eval-'));
  const overlay = join(directory, 'overlay');
  try {
    const [server, , , scene, simulation, zones] = stageShotRevisionProbe(overlay, { evaluation: true });
    assert.match(readFileSync(join(overlay, server), 'utf8'), /observeShot: shotRevisionProbe\?\.capture/);
    assert.match(readFileSync(join(overlay, simulation), 'utf8'), /shotRevisionAuthority\(pose,now,rows\)/);
    assert.match(readFileSync(join(overlay, zones), 'utf8'), /at\(pose\?\.level\)\?\.shotRevisionAuthority/);
    const source = readFileSync(join(overlay, scene), 'utf8').replace(/'\.\/([^']+)'/g,
      (_, path) => JSON.stringify(new URL(`../src/${path}`, import.meta.url).href));
    const { createScene } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
    const observations = [], dispatched = [];
    const contact = { authority: { target: 'stock-42' } };
    const pose = { id: 'alpha', level: 'l01_escape', x: 1, y: 0, z: 3, yaw: 0 };
    const geometry = { clearShot: () => true };
    const runtime = createScene(geometry, { captureShot: () => contact, shoot: (...args) => dispatched.push(args),
      view: () => [], collect: () => [] }, undefined, undefined, undefined, { observeShot: (...args) => observations.push(args) });
    const inventory = { weapon: 'wpn_pm', hp: 1, loaded: 8, reserve: 16 };
    runtime.update(pose, { inventory, actions: [], seq: 1 }, 10);
    runtime.update(pose, { inventory: { ...inventory, loaded: 7 }, actions: [shot], seq: 2 }, 25);
    assert.equal(observations.length, 1);
    assert.equal(dispatched.length, 1);
    assert.deepEqual(observations[0], [pose, shot, 25, geometry, contact]);
    assert.strictEqual(observations[0][4], dispatched[0][4]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('evaluation can compare two fresh publications after a proved supersession, never across a gap',()=>{
  for(const fault of ['none','export','token','ordinal','unverified']){
    const f=fixture(true);
    const first=f.send(10,f.observe(1,9));
    f.publish(first,20);
    const skipped=f.send(30,f.observe(2,29,[app(1,first)]));
    f.publish(fault==='unverified'?{...skipped,shotReceipt:undefined}:skipped,40);
    const third=f.send(50);
    f.publish(third,60);
    let id=7;
    function fire(seq,time,a,b,n){
      const next={...shot,seq:id++};
      const report=f.observe(seq,time,[app(n-1,a),app(n,b),'zrs '+next.seq+' '+(n-1)+' '+n],[next]);
      return f.send(time+1,report);
    }
    const fourth=fire(fault==='export'?4:3,80,first,fault==='token'?{shotReceipt:[3,skipped.shotReceipt[1]]}:third,fault==='ordinal'?3:2);
    f.publish(fourth,90);
    const fifth=fire(fault==='export'?5:4,110,third,fourth,3);
    f.publish(fifth,120);
    fire(fault==='export'?6:5,140,fourth,fifth,4);
    const results=f.probe.results();
    assert.deepEqual(results.map(row=>row.accepted),[false,false,fault==='none'],fault);
    if(fault==='none'){
      assert.equal(f.probe.diagnostics()[0].supersededPublications,1);
      assert.deepEqual(results.at(-1).revisions,[4,5]);
      assert.equal(results[0].reason,'superseded-publication-window');
    }
  }
});
