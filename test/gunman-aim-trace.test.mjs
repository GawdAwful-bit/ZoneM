import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareGunmanAimTrace, parseWorkerAimTrace, selectGunmanAimTrial } from '../harness/gunman-aim-trace.mjs';
import { aimTraceSources, marker, workerAimTrace } from '../native/worker-aim-trace.mjs';
import { enginePin, workerMode, workerSources } from '../native/worker-mode.mjs';
import { workerPrecache } from '../native/worker-precache.mjs';

const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const git = (root, ...args) => execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', root, ...args],
  { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).toString('latin1');

test('aim trace patch preflights the pinned worker and captures the allocated ID before callbacks', { skip: !existsSync(reference) }, t => {
  const temp = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(temp, 'zonem-worker-aim-trace-test-'));
  t.after(() => {
    const path = realpathSync.native(root);
    assert.match(relative(temp, path), /^zonem-worker-aim-trace-test-[A-Za-z0-9]+$/);
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  });
  git(root, 'init');
  const objects = git(reference, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').trim();
  writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), `${objects}\n`);
  git(root, 'update-ref', '--no-deref', 'HEAD', enginePin);
  const paths = [...new Set([...workerSources, ...aimTraceSources])];
  for (const path of paths) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, git(reference, 'show', `${enginePin}:${path}`).replace(/\r?\n/g, '\r\n'), 'latin1');
  }

  assert.throws(() => workerAimTrace(reference, { apply: true }), /read-only/);
  assert.throws(() => workerAimTrace(root), /experimental worker patch first/);
  workerMode(root, { apply: true });
  workerPrecache(root, { apply: true });
  const read = path => readFileSync(join(root, path), 'latin1');
  const originals = new Map(paths.map(path => [path, read(path)]));
  assert.equal(workerAimTrace(root).applied, false);
  for (const path of paths) assert.equal(read(path), originals.get(path));

  const last = aimTraceSources.at(-1);
  const target = join(root, last), alias = join(root, 'alias');
  linkSync(target, alias);
  assert.throws(() => workerAimTrace(root, { apply: true }), /Unsafe/);
  unlinkSync(alias);
  writeFileSync(target, originals.get(last) + '\r\n// drift', 'latin1');
  assert.throws(() => workerAimTrace(root, { apply: true }), /differs/);
  assert.equal(read(aimTraceSources[0]), originals.get(aimTraceSources[0]));
  writeFileSync(target, originals.get(last), 'latin1');
  assert.equal(workerAimTrace(root, { apply: true }).applied, true);
  for (const path of paths.filter(path => !aimTraceSources.includes(path))) assert.equal(read(path), originals.get(path));
  for (const path of aimTraceSources) assert.doesNotMatch(read(path), /(?<!\r)\n/);
  const [shooting, manager, header] = aimTraceSources.map(path => read(path).replaceAll('\r\n', '\n'));
  assert.ok(/IsZoneMWorkerMode\(\) && GetEnvironmentVariableW\(L"ZONEM_WORKER_AIM_TRACE"/.test(shooting));
  assert.ok(/if \(!enabled \|\| !IsGameTypeSingle\(\) \|\| weapon_id == u16\(-1\)\) return 0;[\s\S]+smart_cast<CAI_Stalker\*>\(Level\(\)\.Objects\.net_Find\(parent_id\)\)/.test(shooting));
  assert.equal(shooting.match(/random_dir\(dir, shot_dir, fire_disp\);/g)?.length, 1);
  assert.ok(/traceAim = shot_dir;[\s\S]+random_dir\(dir, shot_dir, fire_disp\);[\s\S]+traceSequence \? &tracedBulletId : nullptr\);\s+if \(traceSequence\)/.test(shooting));
  assert.ok(/xrCriticalSectionGuard guard\(&m_Lock\);[\s\S]+bullet.Init\([\s\S]+if \(tracedBulletId\) \*tracedBulletId = bullet.bulletId;[\s\S]+functor\("_G.CBulletOnInit"/.test(manager));
  assert.ok(header.includes('u32* tracedBulletId = nullptr'));
});

const origin = [0, 1.5, 0];
const on = [0, 0, 1], off = [0.02, 0, 1];
const line = ({ seq = 1, at = 2000, pid = 20, id = 0, parent = 41, weapon = 42, start = origin, before = on, after = off } = {}) =>
  `log ${marker} ${enginePin} shot ${pid} ${seq} ${at} ${parent} ${weapon} ${id} 2e-2 ${[...start, ...before, ...after].join(' ')}\r\n`;
const bullet = ({ serial = 1, id = 0, at = 2000, selected = true, range = 30, cameraDistance = 200, direction = off, body = [0, 1.5, 30] } = {}) =>
  ({ serial, at, range, selected, cameraDistance, launch: { bulletId: id, weaponId: 42, start: origin, direction, targetRoot: [0, 0, 30], targetBody: body } });
const impact = ({ at = 2050, target = 43, serial = 7 } = {}) => ({ serial, at, source: 41, target, bulletId: 0, weaponId: 42 });
const trial = (bullets = [bullet()], impacts = []) => ({ range: 30, repeat: 1, engineId: 41, proxy: { id: 43 }, bullets, impacts });
const compare = (log, value = trial()) => compareGunmanAimTrace(log, { trial: value, cameraMin: 100 });

test('compares pre- and post-dispersion against the same spine while preserving exact proxy impact evidence', () => {
  const result = compare(line(), trial([bullet()], [impact(), impact({ at: 1999, serial: 8 }), impact({ target: 99, serial: 9 })]));
  assert.equal(result.shots[0].pattern, 'dispersion-moves-away');
  assert.deepEqual(result.shots[0].proxyImpactSerials, [7]);
  assert.equal(result.shots[0].beforeMeters, 0);
  assert.ok(Math.abs(result.shots[0].afterMeters - 0.6) < 1e-7);
  assert.ok(Math.abs(result.shots[0].deflectionRadians - Math.atan(0.02)) < 1e-8);
  assert.equal(compare(line({ before: off }), trial()).shots[0].pattern, 'offset-before-and-after');
  assert.equal(compare(line({ before: off, after: on }), trial([bullet({ direction: on })])).shots[0].pattern, 'dispersion-moves-near');
  assert.equal(compare(line(), trial([bullet({ body: null })])).shots[0].pattern, 'spine-unavailable');
  assert.equal(compare(line({ before: [0, 0, -1] })).shots[0].pattern, 'unprojectable');
  assert.equal(compare(line(), trial([bullet({ selected: false }), bullet({ range: 25 }), bullet({ cameraDistance: 80 })])).shots.length, 0);
});

test('requires unique projectile identity and independent clock, start and launch agreement', () => {
  assert.equal(compare(line({ at: 2001 })).unresolved[0].reason, 'trace-launch-mismatch');
  assert.equal(compare(line({ start: [0.001, 1.5, 0] })).unresolved[0].reason, 'trace-launch-mismatch');
  assert.equal(compare(line({ after: on })).unresolved[0].reason, 'trace-launch-mismatch');
  assert.equal(compare(line({ parent: 45 })).unresolved[0].reason, 'no-trace');
  assert.equal(compare(line({ weapon: 45 })).unresolved[0].reason, 'no-trace');
  assert.equal(compare(line({ id: 2 })).unresolved[0].reason, 'no-trace');
  assert.equal(compare(line(), trial([bullet({ id: null })])).unresolved[0].reason, 'missing-native-launch');
  assert.equal(compare(line() + line({ seq: 2 })).unresolved[0].reason, 'ambiguous-projectile-id');
  assert.equal(compare(line(), trial([bullet(), bullet({ serial: 2, selected: false })])).unresolved[0].reason, 'ambiguous-projectile-id');
});

test('closed logs reject mixed processes and flag gaps and cap; reports require a single explicit trial', () => {
  assert.throws(() => parseWorkerAimTrace(line() + line({ seq: 2, pid: 30 })), /Mixed process/);
  assert.throws(() => parseWorkerAimTrace(line() + line()), /Invalid aim-trace shot/);
  assert.throws(() => parseWorkerAimTrace(line().replace('2e-2', 'NaN')), /Invalid aim-trace shot/);
  assert.equal(parseWorkerAimTrace(line({ seq: 2 })).incomplete, true);
  assert.equal(parseWorkerAimTrace(line({ seq: 2 }) + line()).incomplete, false);
  const capped = parseWorkerAimTrace(line() + `${marker} ${enginePin} limit 20\n`);
  assert.equal(capped.truncated, true);
  assert.equal(capped.incomplete, true);
  const report = { version: 1, cameraMin: 100, trials: [trial(), { ...trial(), repeat: 2 }] };
  assert.throws(() => selectGunmanAimTrial(report, { range: 30 }), /exactly one/);
  assert.equal(selectGunmanAimTrial(report, { range: 30, repeat: 2 }).trial.repeat, 2);
});
