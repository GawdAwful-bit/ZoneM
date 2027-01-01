import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { buildShotRenderOverlay, observeShotRender, parseShotRenderReadback, stageShotRenderObserver } from '../harness/shot-render-observer.mjs';
import { buildShotRevisionOverlays, createShotRevisionProbe } from '../harness/shot-revision-probe.mjs';
import { evaluateShotRevisions } from '../harness/shot-revision-evaluation.mjs';
import { sceneDecoder, scenePacket } from '../src/replication.mjs';
import { trace } from '../src/simulation.mjs';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const key = 'a'.repeat(32);
const olderToken = 'b'.repeat(32), newerToken = 'c'.repeat(32);
const shot = { type: 'shot', id: 'wpn_pm', count: 7, seq: 1, ray: [0, 1.3, 0, 0, 0, 1] };
const pose = { id: 'alpha', level: 'l01_escape', x: 0, y: 0, z: 0, yaw: 0 };
const geometry = { clearShot: () => true };
const actor = (id, x = 0, z = 8) => ({ id, x, y: 0, z, yaw: 0, hp: 1, kind: 's',
  section: 'sim_default_bandit_1', model: 'actors\\stalker_bandit\\stalker_bandit1a', target: '-' });
const native = (seq, records, connection = key) => [connection + ' ' + seq + ' 1 wpn_pm 7 32', ...records, 'END\n'].join('\n');
const root = (id, x, y = 0, z = 8) => 'zrp 1 ' + [id, x, y, z].join(' ');
const timing = (older, newer, count = 1) => 'zrt 1 ' + [...older, ...newer, 150, 200, 210, 38, 207, 37, 0, count].join(' ');

test('passive Lua capture reads the callback-time root and frame without touching staged shot input or refreshing transforms', async () => {
  const source = read('client/gamedata/scripts/zonem.script');
  const [, , base] = buildShotRevisionOverlays({
    lua: source, server: read('src/server.mjs'), bridge: read('client/bridge.mjs'),
  });
  const overlay = buildShotRenderOverlay(base);
  assert.throws(() => buildShotRenderOverlay(source), /anchor changed/);
  assert.throws(() => buildShotRenderOverlay(overlay), /anchor changed/);
  assert.match(overlay, /scene_actions\.new_shot=true\s+local action=scene_actions\[#scene_actions\]/);
  const lua = await Lua.create();
  try {
    lua.ctx.overlay = overlay;
    lua.ctx.helper = read('harness/shot-render-observer.script');
    await lua.doString(String.raw`
assert(loadstring(overlay))
local probe=assert(loadstring(helper.."\nreturn render_shot_probe"))()
local frame,now,root_x=36,200,0.785
device=function() return {frame=frame} end
time_global=function() return now end
local body={get_visible=function() return true end,
    get_transform=function() error("unexpected body transform") end}
local object={get_visible=function() return true end, get_attachment=function(_,name) assert(name=="body"); return body end,
    get_transform=function() return {c={x=root_x,y=0,z=8}} end,
    force_update_xform=function() error("unexpected refresh") end}
level={get_attachment=function(name) if name=="zonem_population_target" then return object end end}
local rows={{id="target",hp=1},{id="corpse",hp=0},{id="missing",hp=1}}
probe.applied("\nzr 1 "..string.rep("b",32).."\n",rows,150)
probe.applied("\nzr 2 "..string.rep("c",32).."\n",rows,199)
probe.frame(207)
probe.applied("\nzr 2 "..string.rep("c",32).."\n",rows,200)
frame,now=38,210
assert(not probe.capture(1,nil))
local capture=probe.capture(1,"zrs 1 1 2")
root_x=2.25
local records={}
probe.append(records,{{render_shot=capture}})
proof=table.concat(records,"\n")
probe.reset()
assert(not probe.capture(1,"zrs 1 1 2"))
`);
    const row = parseShotRenderReadback(native(3, [lua.ctx.proof]), { seq: 3, actions: [shot] }, key).get(1);
    assert.deepEqual([...row.roots], [['target', { x: 0.785, y: 0, z: 8 }]]);
    assert.deepEqual(row.publicTiming, {
      revisionsAppliedApartMs: 50, latestApplyToCallbackMs: 10, rendererUpdateToCallbackMs: 3,
      framesSinceRendererUpdate: 2, callbackFrame: 38, callbackGameTimeMs: 210, repeatedLatestApplications: 1,
    });
  } finally {
    lua.global.close();
  }
});

test('readback parsing rejects wrong generations, excess or duplicate data, and invalid callback chronology', () => {
  const head = timing([1, olderToken], [2, newerToken]);
  const message = { seq: 3, actions: [shot] };
  const parse = lines => parseShotRenderReadback(native(3, lines), message, key);
  assert.equal(parse([head, root('target', 1e-7)]).get(1).roots.size, 1);
  assert.equal(parseShotRenderReadback(native(3, [head, root('target', 0)], newerToken), message, key), undefined);
  assert.equal(parse([head]), undefined);
  assert.equal(parse([head, root('target', 0), root('target', 0)]), undefined);
  assert.equal(parse([head, root('target', 0), head, root('target', 0)]), undefined);
  assert.equal(parse([head.replace('200 210', '200 190'), root('target', 0)]), undefined);
  assert.equal(parse([head.replace('207 37', '207 39'), root('target', 0)]), undefined);
  assert.equal(parse([head, root('target', '9e999')]), undefined);
  assert.equal(parse([head, root('target', 0), 'x'.repeat(67000)]), undefined);
});

function enroll({ x = 0, omit = false, wrongToken = false, replay = false, migrated = false,
  rows = [actor('managed-pseudonym')], cover = geometry } = {}) {
  let time;
  const base = createShotRevisionProbe({ disposable: true, evaluation: true, playerId: 'alpha', clock: () => time });
  const observer = observeShotRender(base);
  const player = { pose, characterId: 'private-character-id', controls: true, npcDelta: true };
  const decode = sceneDecoder();
  const worker = Symbol('private-worker');
  const identities = revision => new Map(rows.map(row => [row.id, ['secret-story-key', revision]]));
  function perScene(now, message, revision = 1) {
    time = now;
    const frame = { type: 'scene', rows };
    return decode(base.server.scene(player, scenePacket(player, frame), frame, message,
      () => ({ worker, identities: identities(revision) })));
  }
  function publish(scene, now) {
    const text = observer.client.decorate(key + ' 0 0 0 0\nEND\n', scene, key);
    observer.client.published(scene, key, now, text);
  }
  function exportNative(seq, now, records = [], actions = []) {
    time = now;
    const message = { seq, actions };
    observer.client.observe(native(seq, records), message, key, now - 1);
    return message;
  }
  const first = perScene(10, exportNative(1, 9));
  publish(first, 20);
  const app1 = 'zra 1 ' + first.shotReceipt.join(' ');
  const second = perScene(80, exportNative(2, 75, [app1]));
  publish(second, 100);
  const app2 = 'zra 2 ' + second.shotReceipt.join(' ');
  const secondReadback = wrongToken ? [second.shotReceipt[0], newerToken] : second.shotReceipt;
  const roots = omit ? [] : rows.map((row, index) => root(row.id, index === 0 ? x : row.x, row.y, row.z));
  const records = [app1, app2, 'zrs 1 1 2', timing(first.shotReceipt, secondReadback, roots.length), ...roots];
  const message = exportNative(3, 130, records, [shot]);
  const target = trace(pose, shot.ray, rows, cover);
  base.server.capture(pose, shot, 135, cover, target ? { authority: { target: target.id } } : null);
  perScene(140, message, migrated ? 2 : 1);
  if (replay) exportNative(4, 150, records.map(line => line.startsWith('zrp ') ? root(rows[0].id, 1) : line), [shot]);
  return { base, observer, records };
}

test('only same-shot, verified receipt evidence compares the native root trace with production and sampled replay', async () => {
  const aligned = enroll();
  const moving = enroll({ x: 0.8 });
  for (const [input, expected] of [[aligned, 'agree'], [moving, 'disagree']]) {
    const evidence = input.base.evaluationEvidence();
    assert.equal(evidence.length, 1);
    assert.equal(input.base.results()[0].accepted, true);
    const sampled = await evaluateShotRevisions(evidence);
    assert.equal(sampled.results[0].comparison, 'agree');
    const comparison = input.observer.compare(sampled);
    const [result] = comparison.results;
    assert.equal(result.comparison, expected);
    assert.equal(result.matchedSampledCandidate, expected === 'agree');
    assert.equal(result.originalTargetOffsetFromLatestMeters, expected === 'agree' ? 0 : 0.8);
    assert.doesNotMatch(JSON.stringify(comparison), /managed-pseudonym|secret-story-key|private-character-id|wpn_pm|[a-f0-9]{32}/);
    const stripped = input.observer.client.strip(native(3, input.records));
    assert.equal(stripped, native(3, []));
  }
  const covered = enroll({ rows: [actor('nearer'), actor('farther', 0, 12)], cover: { clearShot: (_, to) => to.z > 10 } });
  const sampled = await evaluateShotRevisions(covered.base.evaluationEvidence());
  const [result] = covered.observer.compare(sampled).results;
  assert.equal(result.comparison, 'agree');
  assert.equal(result.staticObstructionChangedSelection, true);
  assert.equal(result.matchedSampledCandidate, true);
});

test('incomplete roots, an unbound receipt, altered exports, and changed authority withhold the comparison', () => {
  for (const [options, reason] of [
    [{ omit: true }, 'incomplete-live-roots'],
    [{ wrongToken: true }, 'readback-receipt-unbound'],
    [{ replay: true }, 'readback-changed-after-first-export'],
    [{ migrated: true }, 'unverified-target-lifetime'],
  ]) {
    const { observer, base } = enroll(options);
    const [result] = observer.compare({ results: [] }).results;
    assert.equal(base.results()[0].accepted, true);
    assert.equal(result?.comparison, 'withheld');
    assert.equal(result?.reason, reason);
  }
});

test('staging extends only the existing fresh disposable shooter copy', async t => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-shot-render-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'alpha'), server = join(root, 'server'), report = join(root, 'report');
  const script = 'gamedata/scripts/zonem.script';
  function put(path, original) {
    mkdirSync(dirname(path), { recursive: true });
    if (original) copyFileSync(new URL('../' + original, import.meta.url), path);
    else writeFileSync(path, 'fixture');
  }
  for (const [path, original] of [
    ['controller.mjs','launcher/controller.mjs'], ['payload/client/bridge.mjs','client/bridge.mjs'],
    ['payload/client/' + script,'client/' + script], ['Game/' + script,'client/' + script],
    ['Game/bin/AnomalyDX11.exe'], ['Game/fsgame.ltx'], ['Game/db/fixture.db'], ['Profile/fixture'], ['node.exe'],
  ]) put(join(source, path), original);
  put(join(server,'server.mjs'), 'dedicated/server.mjs');
  for (const name of ['server','scene','simulation','zones']) put(join(server,'src',name + '.mjs'), 'src/' + name + '.mjs');
  mkdirSync(report);
  const options = { source, server, report, evaluation: true, disposable: true };
  assert.throws(() => stageShotRenderObserver({ ...options, evaluation: false }), /disposable shot evaluation/);
  const staged = stageShotRenderObserver(options);
  const text = path => readFileSync(path, 'utf8');
  assert.match(text(join(staged.out, 'Game', script)), /render_shot_probe.capture/);
  assert.match(text(join(staged.out, 'Game', script)), /if written and closed then revision_probe.committed/);
  assert.equal(text(join(staged.out, 'Game', script)), text(join(staged.out, 'payload/client', script)));
  assert.equal(text(join(source, 'Game', script)), read('client/' + script));
  assert.equal(text(join(server, 'src/server.mjs')), read('src/server.mjs'));
  assert.equal(existsSync(join(staged.out, 'Profile')), false);
  assert.deepEqual((await staged.evaluate()).renderReadback.results, []);
});
