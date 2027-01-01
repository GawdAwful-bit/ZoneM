import { randomBytes } from 'node:crypto';
import { mkdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { provisionWorker } from '../dedicated/worker.mjs';
import { openStoryWorld } from '../src/migration.mjs';
import { openSquadAuthority, squadCheckpointSeal } from '../src/squad-authority.mjs';
import { inspectAdmission } from './squad-seed-admit.mjs';
import { adoptStoppedLineage, buildStoppedLineage } from './squad-lineage.mjs';
import { committedPair, createLineageFork, entry, hash, loadLineageArchive, need, readPair, readStable,
  retainRetirement, stagePair } from './squad-lineage-live-archive.mjs';
import { capturePopulation, collectLineage, darkscape, exportFromBridge, garbage,
  inLineageWorker, installLineageObservers } from './squad-lineage-live-worker.mjs';
import { verifySerializedCorpseAmmo } from './squad-lineage-serialized.mjs';

const local = fileURLToPath(new URL('../.local/', import.meta.url));
const fixture = join(local, 'cohort330');
const same = (left, right) => left?.level === right?.level && left?.world === right?.world;

function inside(root, target) {
  const path = relative(root, target);
  return path !== '' && !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}

function disjoint(paths) {
  return paths.every((path, i) => paths.every((other, j) => i === j || relative(path, other) !== '' && !inside(path, other)));
}

function withAuthority(path, action) {
  const authority = openSquadAuthority(path);
  try { return action(authority); } finally { authority.close(); }
}

function configureSeed(databasePath, seed) {
  openStoryWorld(databasePath, { squadTracking: true, squadSeed: seed }).close();
}

export function prepareLineageFork(archive, work, provision) {
  const dirs = Object.fromEntries(['retired', 'independent', 'owner', 'bridge', 'receiver'].map(role => [role, join(work, role)]));
  [dirs.retired, dirs.independent].forEach(path => mkdirSync(path));
  retainRetirement(archive, dirs.retired);
  provision(dirs.owner);
  provision(dirs.bridge);
  provision(dirs.receiver);
  const databasePath = join(work, 'authority.sqlite');
  createLineageFork(archive, databasePath, dirs);
  configureSeed(databasePath, archive.proof.seed);

  // No receiver save, appdata, script or native boot has been staged here.
  const reserved = withAuthority(databasePath, authority => authority.reserveCheckpointDestination({ source: {
    worker: archive.baseline.adopted, generation: archive.baseline.origin,
  }, level: darkscape, root: dirs.receiver }));
  need(reserved && !entry(join(dirs.receiver, 'appdata')), 'Could not reserve the fresh Darkscape receiver before staging');
  configureSeed(databasePath, { ...archive.proof.seed, branches: [...archive.proof.seed.branches, reserved] });
  return { dirs, databasePath, reserved };
}

function seal(node) {
  committedPair(node.root, node.worker.level, node.generation);
  writeFileSync(join(node.root, '.zonem-host.lock'), squadCheckpointSeal(node), { flag: 'wx', flush: true });
}

function storedSeal(node) {
  return readStable(join(node.root, '.zonem-host.lock'), 512).bytes.toString('utf8') === squadCheckpointSeal(node);
}

function assertEpochsDistinct(epochs) {
  need(epochs.every(value => typeof value === 'string' && /^[0-9]{29}$/.test(value)) && new Set(epochs).size === epochs.length,
    'A private worker reused a previous boot epoch');
}

function verifyAuthorities(databasePath, archive, receiver, adopted) {
  const { baseline, roles } = archive;
  const owner = adopted ? receiver : baseline.adopted;
  return withAuthority(databasePath, authority => baseline.cohorts.map(({ squad, revision, dead }) => {
    const state = authority.observeRoster(squad.id, owner, []);
    const excluded = [roles.retired, roles.independent, adopted ? baseline.adopted : receiver];
    need(same(state?.owner, owner) && state.revision === revision + (adopted ? 1 : 0) && state.transfer === null &&
      isDeepStrictEqual(state.squad, squad) && isDeepStrictEqual([...state.dead].sort(), dead) &&
      excluded.every(worker => authority.revision(squad.id, worker) === undefined), 'Cohort ownership, native casualty, or stale denial differs');
    return { id: squad.id, revision: state.revision, dead: [...state.dead].sort(), earlierWorldsDenied: true };
  }));
}

function checkProjection(databasePath, directory, receiver, epoch, frames, expected) {
  const world = openStoryWorld(databasePath, { squadTracking: true });
  try { return inspectAdmission(world, directory, receiver, epoch, frames, expected); }
  finally { world.close(); }
}

function retainFrames(work, name, frames) {
  return frames.map(({ raw, ...evidence }, i) => {
    const filename = `${name}-population-${i + 1}.txt`;
    writeFileSync(join(work, filename), raw, { flag: 'wx', mode: 0o600 });
    return { ...evidence, filename, sha256: hash(raw) };
  });
}

function paths(source, game, work) {
  const data = realpathSync(local), requested = resolve(work), parent = dirname(requested);
  const output = join(realpathSync(parent), relative(parent, requested));
  const roots = [realpathSync(source), ...(game ? [realpathSync(game)] : []), output];
  need(roots.every(path => inside(data, path)) && disjoint(roots), 'Use separate closed archive, Game and fresh work paths under the workspace .local');
  return { source: roots[0], game: game ? roots[1] : undefined, work: output };
}

export async function runLineageLive({ source, game, work, timeout, signal }) {
  ({ source, game, work } = paths(source, game, work));
  need(process.platform === 'win32', 'The opt-in lineage trial requires Windows and archived DX11 stock');
  const archive = loadLineageArchive(source);
  const { baseline, plan } = archive;
  signal.throwIfAborted();
  mkdirSync(work);
  const run = randomBytes(16).toString('hex');
  const report = { outcome: 'failed', run, committed: false, sourceDatabase: hash(archive.bytes) };
  report.serializedCorpseAmmo = baseline.corpseAmmo;
  let release, phase;
  try {
    phase = 'private-fork-and-reservation';
    const { dirs, databasePath, reserved } = prepareLineageFork(archive, work, directory => provisionWorker(game, directory));
    report.reservation = { worker: reserved, source: baseline.adopted, generation: baseline.origin };
    report.before = verifyAuthorities(databasePath, archive, reserved, false);

    phase = 'garbage-cold-observation';
    stagePair(dirs.owner, garbage, archive.ownerPair);
    installLineageObservers(dirs.owner, garbage, 'owner', run, plan);
    const sourceCold = await inLineageWorker({ root: dirs.owner, level: garbage, role: 'owner', run, generation: baseline.origin, baseline, timeout, signal },
      node => collectLineage(node, baseline));
    const from = { state: 'retired', worker: baseline.adopted, root: dirs.owner, epoch: sourceCold.epoch, generation: baseline.origin,
      observations: sourceCold.result };
    const usedEpochs = [archive.proof.source.epoch, archive.proof.destination.epoch, ...Object.values(archive.proof.boot).filter(value => value !== archive.proof.source.epoch)];
    assertEpochsDistinct([...usedEpochs, from.epoch]);
    seal(from);
    report.source = from;

    phase = 'verified-native-bridge-export';
    stagePair(dirs.bridge, garbage, committedPair(dirs.owner, garbage, baseline.origin));
    installLineageObservers(dirs.bridge, garbage, 'bridge', run, plan);
    const bridge = await inLineageWorker({ root: dirs.bridge, level: garbage, role: 'bridge', run, generation: baseline.origin, baseline, timeout, signal,
      expectedExitLevel: darkscape }, node => exportFromBridge(node, plan));
    assertEpochsDistinct([...usedEpochs, from.epoch, bridge.epoch]);
    need(storedSeal(from) && bridge.result.stem === `zonem_${darkscape}_${run}`, 'Bridge did not export the scoped Darkscape generation');
    const exported = readPair(dirs.bridge, darkscape, bridge.result.stem);
    report.bridge = { ...bridge, generation: exported.generation };
    verifySerializedCorpseAmmo(exported.native, baseline);

    phase = 'reserved-darkscape-cold-observation';
    stagePair(dirs.receiver, darkscape, exported);
    installLineageObservers(dirs.receiver, darkscape, 'receiver', run, plan);
    const args = { root: dirs.receiver, level: darkscape, role: 'receiver', run, generation: exported.generation, baseline, timeout, signal };
    const cold = await inLineageWorker(args, async node => ({ observations: await collectLineage(node, baseline), population: await capturePopulation(node, plan) }));
    assertEpochsDistinct([...usedEpochs, from.epoch, bridge.epoch, cold.epoch]);
    need(cold.result.population.every(frame => frame.actor === bridge.result.exported.actor), 'Cold Darkscape actor differs from the native export');
    const to = { state: 'verified-cold', worker: reserved, root: dirs.receiver, epoch: cold.epoch, generation: exported.generation, origin: baseline.origin,
      observations: cold.result.observations };
    seal(to);
    report.destination = to;
    report.preAdoptionFrames = retainFrames(work, 'before-adoption', cold.result.population);
    report.preAdoption = checkProjection(databasePath, dirs.receiver, reserved, cold.epoch, cold.result.population, 0);

    phase = 'protected-adoption';
    signal.throwIfAborted();
    const proof = buildStoppedLineage({ baseline, source: from, destination: to });
    report.comparedDigests = proof.source.squads.map(({ squad, evidence }) => ({ squad: squad.id, evidence }));
    need(await adoptStoppedLineage({ databasePath, baseline, source: from, destination: to }), 'Protected second adoption refused the stopped cohort');
    report.committed = true;
    report.afterReopen = verifyAuthorities(databasePath, archive, reserved, true);
    need(storedSeal(from) && storedSeal(to) && readStable(join(dirs.retired, '.zonem-host.lock'), 512).bytes.toString() === archive.seal,
      'Adoption changed a protected worker seal');

    phase = 'adopted-darkscape-reopen';
    signal.throwIfAborted();
    // Release only the receiver seal just verified against the committed owner.
    unlinkSync(join(dirs.receiver, '.zonem-host.lock'));
    release = dirs.receiver;
    const restored = await inLineageWorker(args, async node => {
      assertEpochsDistinct([...usedEpochs, from.epoch, bridge.epoch, cold.epoch, node.epoch]);
      const observations = await collectLineage(node, baseline);
      const compared = buildStoppedLineage({ baseline, source: from, destination: { ...to, epoch: node.epoch, observations } });
      need(isDeepStrictEqual(compared.destination.first.squads, proof.destination.first.squads), 'Native Darkscape cohort changed after adoption');
      return capturePopulation(node, plan);
    });
    need(restored.result.every(frame => frame.actor === bridge.result.exported.actor), 'Reopened Darkscape actor differs from the native export');
    report.postAdoptionFrames = retainFrames(work, 'after-adoption', restored.result);
    report.postAdoption = checkProjection(databasePath, dirs.receiver, reserved, restored.epoch, restored.result, 3);
    need(isDeepStrictEqual(report.afterReopen, verifyAuthorities(databasePath, archive, reserved, true)), 'Ownership changed during the final native observation');
    report.outcome = 'adopted-native-second-lineage-and-reopened';
  } catch (error) {
    report.phase = phase;
    report.error = error.message;
    if (release && !entry(join(release, '.zonem-host.lock'))) {
      // Contain a failed post-commit launch without inventing a new native seal.
      try { writeFileSync(join(release, '.zonem-host.lock'), `ZoneM private lineage restart withheld ${run}\n`, { flag: 'wx', flush: true }); }
      catch (cause) { report.fenceError = cause.message; }
    }
  } finally {
    try { archive.guard(); }
    catch (error) {
      report.archiveError = error.message;
      report.error ??= error.message;
      report.outcome = 'failed';
    }
    writeFileSync(join(work, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  }
  return report;
}

if (import.meta.main) {
  const control = new AbortController();
  const cancel = () => control.abort(Error('Private lineage trial interrupted'));
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    const { values } = parseArgs({ options: { live: { type: 'boolean' }, verify: { type: 'boolean' }, source: { type: 'string', default: fixture },
      game: { type: 'string' }, work: { type: 'string' }, 'timeout-ms': { type: 'string', default: '90000' } } });
    need(values.work && Boolean(values.live) !== Boolean(values.verify), 'Choose --verify or --live and a new --work directory');
    if (values.live) {
      const timeout = Number(values['timeout-ms']);
      need(values.game && Number.isInteger(timeout) && timeout >= 10000 && timeout <= 180000, 'Use --game CLOSED_DX11_GAME and a 10000–180000 ms timeout');
      const result = await runLineageLive({ ...values, timeout, signal: control.signal });
      console.log(`${result.outcome}. Report: ${join(resolve(values.work), 'report.json')}`);
      if (result.error) { console.error(result.error); process.exitCode = 1; }
    } else {
      const { source, work } = paths(values.source, undefined, values.work), archive = loadLineageArchive(source);
      mkdirSync(work);
      const report = { outcome: 'second-lineage-archive-verified', authoritySha256: hash(archive.bytes), generation: archive.baseline.origin,
        owner: archive.baseline.adopted, cohorts: archive.baseline.cohorts, serializedCorpseAmmo: archive.baseline.corpseAmmo };
      writeFileSync(join(work, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      console.log(`Archived source verified. Report: ${join(work, 'report.json')}`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}
