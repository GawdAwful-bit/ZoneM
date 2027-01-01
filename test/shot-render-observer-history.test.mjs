import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { buildShotRevisionOverlays, createShotRevisionProbe } from '../harness/shot-revision-probe.mjs';
import { observeShotRender } from '../harness/shot-render-observer.mjs';
import { evaluateShotRevisions } from '../harness/shot-revision-evaluation.mjs';
import { sceneDecoder, scenePacket } from '../src/replication.mjs';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const key = 'd'.repeat(32);
const pose = { id: 'alpha', level: 'l01_escape', x: 0, y: 0, z: 0, yaw: 0 };
const row = { id: 'managed-fixture', x: 0, y: 0, z: 8, yaw: 0, hp: 1, kind: 's',
  section: 'sim_default_bandit_1', model: 'actors\\stalker_bandit\\stalker_bandit1a', target: '-' };
const geometry = { clearShot: () => true };
const action = seq => ({ seq, type: 'shot', id: 'wpn_pm', count: 7, ray: [0, 1.3, 0, 0, 0, 1] });
const packet = (native, records) => [key + ' ' + native + ' 1 wpn_pm 7 32', ...records, 'END\n'].join('\n');
const app = (ordinal, scene) => 'zra ' + [ordinal, ...scene.shotReceipt].join(' ');
const history = (native, first, last, shots = '-') => ['zrh', native, first.slice(4).replaceAll(' ', ':'),
  last.slice(4).replaceAll(' ', ':'), shots].join(' ');
const readback = (seq, older, newer) => [
  'zrt ' + [seq, ...older.shotReceipt, ...newer.shotReceipt, 150, 200, 210, 38, 207, 37, 0, 1].join(' '),
  'zrp ' + seq + ' ' + row.id + ' 0 0 8',
];

function withNativeGap({ fault, missedFirstShot = false, nativeHistory = true } = {}) {
  let clock = 0;
  const base = createShotRevisionProbe({ disposable: true, evaluation: true, nativeHistory,
    playerId: 'alpha', clock: () => clock });
  const observer = observeShotRender(base);
  const player = { pose, characterId: 'fixture', controls: true, npcDelta: true };
  const decoder = sceneDecoder(), worker = Symbol('worker');
  const frames = [];
  function issued(at, message) {
    clock = at;
    const frame = { type: 'scene', rows: [row] };
    const scene = decoder(base.server.scene(player, scenePacket(player, frame), frame, message,
      () => ({ worker, identities: new Map([[row.id, ['fixture-story', 7]]]) })));
    const text = observer.client.decorate(key + ' 0 0 0 0\nEND\n', scene, key);
    observer.client.published(scene, key, at, text);
    frames.push(scene);
    return scene;
  }
  function receive(seq, at, records, actions = []) {
    clock = at;
    const message = { seq, actions };
    const stock = actions.map(shot => 'a ' + [shot.seq, shot.type, shot.id, shot.count, ...shot.ray].join(' '));
    const text = packet(seq, [...stock, ...records]);
    observer.client.observe(text, message, key, at - 1);
    frames.push(observer.client.strip(text));
    return message;
  }
  function capture(message, at) {
    for (const shot of message.actions) base.server.capture(pose, shot, at, geometry, { authority: { target: row.id } });
  }

  receive(1, 10, []);
  const s1 = issued(20);
  const a1 = app(1, s1);
  receive(2, 30, [a1]);
  const s2 = issued(40);
  const a2 = app(2, s2);
  const s3 = issued(54);
  const a3 = app(3, s3);
  const missed = history(3, a1, a2, missedFirstShot ? '1' : '-');
  const historyRows = {
    absent: [],
    badToken: [missed.replace(s2.shotReceipt[1], 'f'.repeat(32))],
    broken: ['zrh 3 x - -'],
    duplicate: [missed, missed],
    ordinal: [history(3, a1.replace('zra 1 ', 'zra 4 '), a2.replace('zra 2 ', 'zra 5 '))],
  }[fault] ?? [missed];
  // The bridge missed native export 3, then sees the direct Alpha shot and two applied ordinals in export 4.
  const early = receive(4, 62, [a2, a3, 'zrs 1 2 3', ...readback(1, s2, s3), ...historyRows], [action(1)]);
  capture(early, 67);
  const s4 = issued(70, early);
  const a4 = app(4, s4);
  const late = receive(5, 85, [a3, a4, 'zrs 2 3 4', ...readback(2, s3, s4), ...historyRows], [action(2)]);
  capture(late, 91);
  issued(94, late);
  return { base, observer, latestForward: frames.at(-2) };
}

test('verified native export history repairs continuity but requires two fresh direct applications for a readback', async () => {
  const { base, observer, latestForward } = withNativeGap();
  assert.deepEqual(base.results().map(row => [row.seq, row.accepted, row.reason]), [
    [1, false, 'recovered-native-export-window'], [2, true, undefined],
  ]);
  assert.doesNotMatch(latestForward, /zra|zrs|zrt|zrp|zrh/);
  assert.equal(latestForward, packet(5, ['a 2 shot wpn_pm 7 0 1.3 0 0 0 1']));
  const diag = base.diagnostics()[0];
  assert.equal(diag.recoveredNativeExports, 1);
  assert.equal(diag.lastRecoveredExport, 3);
  assert.equal(diag.firstApplicationFailure, undefined);
  const evidence = base.evaluationEvidence();
  assert.equal(evidence.length, 1);
  const sampled = await evaluateShotRevisions(evidence);
  const { callbacks, results } = observer.compare(sampled);
  assert.deepEqual(callbacks.map(row => row.seq), [1, 2]);
  assert.deepEqual(results.map(row => [row.seq, row.revisions, row.comparison]), [[2, [3, 4], 'agree']]);
});

test('history cannot admit a shot from a missed export or bridge an absent, malformed, reset or forged receipt', () => {
  const missed = withNativeGap({ missedFirstShot: true }).base;
  assert.equal(missed.results()[0].reason, 'shot-first-export-not-observed');
  assert.equal(missed.results()[1].accepted, true);
  for (const [options, failure] of [
    [{ nativeHistory: false }, 'native-export-sequence-gap'],
    [{ fault: 'absent' }, 'native-export-sequence-gap'],
    [{ fault: 'duplicate' }, 'native-export-sequence-gap'],
    [{ fault: 'badToken' }, 'invalid-application-receipt'],
    [{ fault: 'ordinal' }, 'application-ordinal-gap'],
    [{ fault: 'broken' }, 'native-application-reset'],
  ]) {
    const { base } = withNativeGap(options);
    assert.equal(base.diagnostics()[0].firstApplicationFailure.reason, failure);
    assert.ok(base.results().every(row => !row.accepted));
    assert.deepEqual(base.evaluationEvidence(), []);
  }
});

test('Lua publishes only completed native export history, bounded and reset with the scene', async () => {
  const [, , staged] = buildShotRevisionOverlays({
    lua: read('client/gamedata/scripts/zonem.script'), server: read('src/server.mjs'),
    bridge: read('client/bridge.mjs'), nativeHistory: true,
  });
  const from = staged.indexOf("    local f=io.open(path('native.txt'),'wb')");
  const until = staged.indexOf("    if read_file('test.flag',1024) then", from);
  assert.ok(from >= 0 && until > from);
  const lua = await Lua.create();
  try {
    Object.assign(lua.ctx, { helper: read('harness/shot-revision-probe.script'), writeBlock: staged.slice(from, until), staged });
    await lua.doString(String.raw`
assert(loadstring(staged))
local revision_probe=assert(loadstring(helper.."\nreturn revision_probe"))()
local stash_view={append=function() end}
local function path(name) return name end
local write_ok,close_ok,text=true,true,nil
io.open=function(name,mode)
    assert(name=="native.txt" and mode=="wb")
    return {write=function(_,value) text=value;return write_ok end,close=function() return close_ok end}
end
local publish=assert(loadstring("return function(revision_probe,stash_view,path,scene_seq,scene_actions) local lines={}\n"..writeBlock.."\nend"))()
local function snapshot(seq,actions)
    publish(revision_probe,stash_view,path,seq,actions or {})
    return text
end
local function applied(rev,token)
    revision_probe.apply("\nzr "..rev.." "..string.rep(token,32).."\n")
end
applied(3,"a")
snapshot(1)
applied(4,"b")
write_ok=false
snapshot(2)
write_ok,close_ok=true,false
snapshot(3)
close_ok=true
snapshot(4,{{seq=17,action="shot"}})
before=snapshot(5)
for i=6,14 do snapshot(i) end
bounded=snapshot(15)
revision_probe.reset()
reset=snapshot(1)
`);
    assert.match(lua.ctx.before, /^zrh 1 - 1:3:a{32} -$/m);
    assert.match(lua.ctx.before, /^zrh 4 1:3:a{32} 2:4:b{32} 17$/m);
    assert.doesNotMatch(lua.ctx.before, /^zrh [235] /m);
    assert.deepEqual([...lua.ctx.bounded.matchAll(/^zrh (\d+) /gm)].map(match => +match[1]), [7, 8, 9, 10, 11, 12, 13, 14]);
    assert.doesNotMatch(lua.ctx.reset, /^zrh /m);
  } finally {
    lua.global.close();
  }
});

const trial = new URL('../artifacts/playtest-1798821097576/report.json', import.meta.url);
test('the completed private report records the post-relocation gap ahead of the managed readback', { skip: !existsSync(trial) }, () => {
  const { shotRevisionEvaluation: sample, shotRevisions: revisions } = JSON.parse(readFileSync(trial, 'utf8'));
  const calibration = sample.renderReadback.results.find(row => row.epoch === 1);
  assert.equal(calibration.observedRoots, 10);
  assert.equal(calibration.comparison, 'agree');
  const managed = sample.diagnostics.find(row => row.epoch === 3);
  assert.deepEqual(managed.firstApplicationFailure, { reason: 'native-export-sequence-gap', expected: 3, observed: 4 });
  assert.equal(managed.nativeShots, 1);
  assert.equal(managed.productionCaptures, 1);
  assert.equal(managed.acceptedPairs, 0);
  assert.ok(revisions.some(row => row.epoch === 3 && row.reason === 'incomplete-application-chain'));
  assert.ok(!sample.renderReadback.results.some(row => row.epoch === 3));
});
