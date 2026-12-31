import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { enginePin, transformWorkerSource, workerMode, workerSources } from '../native/worker-mode.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const cli = join(repo, 'native', 'worker-mode.mjs');
const reference = process.env.ZONEM_MONOLITH_TEST_CHECKOUT || join(repo, '.local', 'engine9');

test('source edits require a unique anchor and preserve CRLF and unrelated bytes', () => {
  const path = 'src/xrEngine/device.h';
  const anchor = 'extern ENGINE_API CRenderDevice Device;';
  const source = `// \xD8\r\n${anchor}\r\n`;
  const expected = `// \xD8\r\nENGINE_API bool IsZoneMWorkerMode();\r\n${anchor}\r\n`;
  assert.equal(transformWorkerSource(path, source), expected);
  assert.throws(() => transformWorkerSource(path, '// shifted'), /Expected one/);
  assert.throws(() => transformWorkerSource(path, `${source}${anchor}`), /Expected one/);
  assert.throws(() => transformWorkerSource('src/something.cpp', source), /Unexpected worker source/);
});

test('CLI requires a pinned checkout, with an explicit flag to change files', () => {
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  for (const args of [[], ['--apply'], ['checkout', '--force'], ['checkout', '--apply', 'extra']]) {
    const output = run(...args);
    assert.equal(output.status, 1);
    assert.match(output.stderr, /Usage:/);
  }
  assert.throws(() => workerMode(repo, { apply: true }), /Expected a checkout root at Monolith/);
});

test('pinned Monolith patch preflights and applies in a disposable checkout', {
  skip: !existsSync(reference) && 'set ZONEM_MONOLITH_TEST_CHECKOUT to run against the pinned checkout',
}, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-monolith-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const git = (...args) => execFileSync('git', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', root);
  const objects = git('-C', reference, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').toString().trim();
  writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), `${objects}\n`);
  git('-C', root, 'update-ref', '--no-deref', 'HEAD', enginePin);

  const sources = new Map();
  for (const path of workerSources) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    const data = git('-C', root, 'show', `${enginePin}:${path}`).toString('latin1')
      .replace(/\r?\n/g, '\r\n');
    writeFileSync(file, data, 'latin1');
    sources.set(path, data);
  }
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  const dryRun = run(root);
  assert.equal(dryRun.status, 0, dryRun.stderr);
  assert.match(dryRun.stdout, /patch ready/);
  for (const [path, data] of sources) assert.equal(readFileSync(join(root, path), 'latin1'), data);

  const firstPath = workerSources[0];
  const first = join(root, firstPath);
  const latePath = workerSources.at(-1);
  const late = join(root, latePath);
  writeFileSync(late, `${sources.get(latePath)}\r\n// drift`, 'latin1');
  assert.throws(() => workerMode(root, { apply: true }), /Worker source differs from the pin/);
  assert.equal(readFileSync(first, 'latin1'), sources.get(firstPath));
  writeFileSync(late, sources.get(latePath), 'latin1');

  const realParent = `${dirname(late)}-real`;
  renameSync(dirname(late), realParent);
  symlinkSync(realParent, dirname(late), 'junction');
  assert.throws(() => workerMode(root, { apply: true }), /Unsafe worker source/);
  rmSync(dirname(late));
  renameSync(realParent, dirname(late));

  writeFileSync(first, transformWorkerSource(firstPath, sources.get(firstPath)), 'latin1');
  assert.throws(() => workerMode(root, { apply: true }), /only partially applied/);
  writeFileSync(first, sources.get(firstPath), 'latin1');

  const applied = run(root, '--apply');
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(applied.stdout, /patch applied/);
  for (const [path, data] of sources)
    assert.equal(readFileSync(join(root, path), 'latin1'), transformWorkerSource(path, data));
  assert.equal(workerMode(root, { apply: true }).status, 'already-applied');

  const device = readFileSync(join(root, 'src/xrEngine/device.cpp'), 'latin1');
  assert.match(device, /g_loading_events\.front\(\)\(\)/);
  assert.match(device, /FrameMove\(\);[\s\S]+!dwPrecacheFrame[\s\S]+secondary_tasks\.run\(&XRay::Engine::GameThread\)/);
  assert.match(device, /!skipWorkerRender && b_is_Active && Begin\(\)[\s\S]+seqRender\.Process\(rp_Render\)[\s\S]+End\(\);[\s\S]+secondary_tasks\.wait\(\)/);
  assert.match(device, /load_screen_renderer\.start\(b_wait_user_input && !IsZoneMWorkerMode\(\)\)/);
  assert.match(device, /workerFrameStart \+ std::chrono::milliseconds\(16\)/);
  const level = readFileSync(join(root, 'src/xrGame/Level.cpp'), 'latin1');
  assert.match(level, /if \(!IsZoneMWorkerMode\(\)\)\s+return false;/);
  assert.match(level, /GetEnvironmentVariableW\(L"ZONEM_WORKER_ACTIVE_OBJECTS", value, 2\) == 1/);
  assert.match(level, /GameID\(\) != eGameIDSingle \|\| zoneMUpdateActiveObjects\)\s+psDeviceFlags.set\(rsDisableObjectsAsCrows, true\);/);
  assert.match(level, /ZONEM_WORKER_PEER_SCHEDULE/);
  assert.match(level, /GetTickCount64\(\) - zoneMSchedule.published > 1600/);
  assert.match(level, /slot < 1 \|\| slot > 32/);
  const patched = file => readFileSync(join(root, 'src/xrGame',file),'latin1');
  assert.match(patched('level_script.cpp'), /def\("zonem_schedule_peer", &ZoneMSchedulePeer\)/);
  assert.match(patched('level_script.cpp'), /ZONEM_WORKER_PEER_LIGHT/);
  assert.match(patched('level_script.cpp'), /ZoneMTrackLight\(Level\(\)\.Objects\.net_Find\(id\)\)/);
  const tracker=patched('../Layers/xrRender/LightTrack.cpp');
  assert.match(tracker,/object->getDestroy\(\)[\s\S]+tracker->update\(object\)/);
  assert.match(patched('Weapon.cpp'), /ZoneMPeerDistanceSquared\(H_Parent\(\) \? H_Parent\(\)->Position\(\)/);
  assert.match(patched('CustomMonster.cpp'), /peerScale < stock \? peerScale : stock/);
  assert.match(patched('ai/stalker/ai_stalker.cpp'), /interactive_motion\(\) \|\| inherited::AlwaysTheCrow\(\)/);
  if (!process.env.ZONEM_MONOLITH_TEST_CHECKOUT)
    assert.throws(() => workerMode(reference, { apply: true }), /local reference is read-only/);
});
