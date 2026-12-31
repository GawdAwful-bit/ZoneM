import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { enginePin, transformWorkerSource, workerMode, workerSources } from '../native/worker-mode.mjs';

const reference = process.env.ZONEM_MONOLITH_TEST_CHECKOUT ||
  fileURLToPath(new URL('../.local/engine9', import.meta.url));
const options = { skip: !existsSync(reference) && 'set ZONEM_MONOLITH_TEST_CHECKOUT for pinned-source verification' };
const paths = {
  params: 'src/xrCore/xrParams.h',
  engine: 'src/xrEngine/EngineThreading.cpp',
  level: 'src/xrGame/Level.cpp',
};

function git(root, ...args) {
  return execFileSync('git', ['--no-replace-objects', '-C', root, ...args], {
    encoding: 'latin1', env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' },
  });
}

function pinned(path) {
  return git(reference, 'show', `${enginePin}:${path}`).replaceAll('\r\n', '\n');
}

test('pinned peer-bone sources preflight without rewriting a private sparse tree', options, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-worker-bones-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  git(root, 'init');
  const objects = git(reference, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').trim();
  writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), objects + '\n');
  git(root, 'update-ref', '--no-deref', 'HEAD', enginePin);

  const originals = new Map();
  for (const path of workerSources) {
    const file = join(root, path);
    const original = pinned(path).replaceAll('\n', '\r\n');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, original, 'latin1');
    originals.set(file, original);
  }
  const result = workerMode(root);
  assert.equal(result.status, 'ready');
  for (const path of Object.values(paths)) assert.ok(result.files.includes(path));
  for (const [file, original] of originals) assert.equal(readFileSync(file, 'latin1'), original);
});

test('peer anchors require both worker gates, the explicit parameter and a fresh current-level batch', options, () => {
  const params = pinned(paths.params);
  assert.equal(transformWorkerSource(paths.params, params),
    params.replace('\tcpu_affinity,\n};', '\tcpu_affinity,\n\tzonem_peer_bones,\n};'));

  const level = transformWorkerSource(paths.level, pinned(paths.level));
  assert.match(level, /ZoneMPeerScheduleEnabled\(\)[\s\S]+!IsZoneMWorkerMode\(\)[\s\S]+ZONEM_WORKER_PEER_SCHEDULE/);
  assert.match(level, /pending\.level = g_pGameLevel;\s*\{\s*std::lock_guard<std::mutex> guard\(zoneMScheduleLock\);\s*zoneMSchedule = pending;/);
  const copy = level.slice(level.indexOf('unsigned ZoneMCopyPeerBoneAnchors'), level.indexOf('void CLevel::OnFrame()'));
  assert.match(copy, /!Core\.ParamsData\.test\(ECoreParams::zonem_peer_bones\) \|\| !ZoneMPeerScheduleEnabled\(\)/);
  assert.match(copy, /!level \|\| zoneMSchedule\.level != level \|\| !zoneMSchedule\.count/);
  assert.match(copy, /GetTickCount64\(\) - zoneMSchedule\.published > 1600/);
  assert.match(copy, /std::lock_guard<std::mutex> guard\(zoneMScheduleLock\);[\s\S]+positions\[i\] = zoneMSchedule\.positions\[i\];/);
  assert.match(copy, /capacity < zoneMSchedule\.count \? capacity : zoneMSchedule\.count/);
  assert.doesNotMatch(copy, /q_sphere|CalculateBones|Msg\(|Log\(/);
});

test('peer pass leaves the pinned camera body intact and adds only deduplicated in-sphere bones', options, () => {
  const original = pinned(paths.engine);
  const edited = transformWorkerSource(paths.engine, original);
  const start = 'void XRay::Engine::CalculateBonesThread()';
  const end = 'extern BOOL psLua_ParallelGC;';
  const appended = '\n\n    Fvector peerAnchors[32];\n' +
    '    const unsigned peerCount = ZoneMCopyPeerBoneAnchors(g_pGameLevel, peerAnchors, 32);\n' +
    '    if (peerCount)\n        ZoneMCalculatePeerBones(spatialsSnapshot, peerAnchors, peerCount);';
  const camera = source => source.slice(source.indexOf(start), source.indexOf(end));
  assert.ok(camera(edited).includes(appended));
  assert.equal(camera(edited).replace(appended, ''), camera(original));

  const extra = edited.slice(edited.indexOf('void ZoneMCalculatePeerBones('), edited.indexOf(start));
  assert.match(extra, /radius = 100\.f/);
  assert.match(extra, /seen\.insert\(snapshot\.pKin\)/);
  assert.match(extra, /xr_vector<ISpatialShared> candidates;/);
  assert.match(extra, /q_sphere\(candidates, ISpatial_DB::O_ORDERED, renderableMask, anchors\[i\], radius\)/);
  assert.match(extra, /distance_to_sqr\(spatial->spatial\.sphere\.P\) <= radius \* radius/);
  assert.match(extra, /if \(!seen\.insert\(bones\)\.second\)[\s\S]+continue;[\s\S]+bones->CalculateBones\(TRUE\);/);
  assert.match(extra, /if \(added && !announced\)[\s\S]+peer bone pass participated/);
  assert.match(extra, /now - lastSample >= 5000[\s\S]+anchors=%u camera=%zu added=%zu duplicates=%zu/);
  assert.doesNotMatch(extra, /lock_guard|ZoneMCopyPeerBoneAnchors|static xr_vector/);
  assert.throws(() => transformWorkerSource(paths.engine, original.replace(start, 'void other()')), /Expected one worker-mode anchor/);
});
