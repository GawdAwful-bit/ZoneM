import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants, copyFileSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { openWorld } from '../src/persistence.mjs';
import { cordonSpawn } from '../src/world.mjs';
import { openFoodSplitLedger, parseFoodSplitEvidence } from './food-split-ledger.mjs';
import { verifyPortionFood } from './food-portions-stock.mjs';
import { stockRoots } from './food-sections.mjs';
import { entry, physicalDirectory } from './task-display-source.mjs';

const level = 'l01_escape';
const flagName = 'food-split.flag';
const commandName = 'food-split.in';
const workerHelper = fileURLToPath(new URL('../dedicated/WorkerWindow.exe', import.meta.url));
const stockDispatchPins = {
  'actor_menu_inventory.script': 'f94078b5166d8c657efdb2e37218609973fee93dc0701d928982cef4e0c9b292',
  'axr_main.script': 'c5a71877deba0d793a08690ca8c7af8497b84a3bd859701aa201b4a37c8f5455',
  'bind_item.script': '545de00e626caf4e8bb589a35c59388e62fe48ec9001c8685f8c4d20b5a35c6f',
  'itms_manager.script': '30f51860c33c1a4baf557a8dc3fe9b334b281552d5aba9a3000e853bb7d01cfd',
};

function scriptFingerprint(path) {
  const stat = entry(path);
  assert.ok(stat?.isFile() && stat.size <= 1024 * 1024, 'Expected a bounded stock script ' + basename(path));
  const text = readFileSync(path, 'latin1').replaceAll('\r\n', '\n');
  return createHash('sha256').update(text, 'latin1').digest('hex');
}

export async function verifyFoodSplitStock(source) {
  const item = await verifyPortionFood();
  for (const [file, fingerprint] of Object.entries(stockDispatchPins)) {
    assert.equal(scriptFingerprint(join(stockRoots.scripts, file)), fingerprint, `Unexpected stock ${file}`);
    if (source) {
      const loose = join(source, 'gamedata', 'scripts', file);
      if (entry(loose)) assert.equal(scriptFingerprint(loose), fingerprint, `Unexpected loose override ${file}`);
    }
  }
  return { ...item, dispatch: 'actor_menu_inventory.CUIActorMenu_OnItemDropped', stockDispatchPins };
}

function localPaths({ live, source, root }) {
  assert.ok(live === true && source && root && process.platform === 'win32',
    'Use Windows and --live --source STOPPED_DISPOSABLE_GAME --root NEW_DIRECTORY');
  assert.ok(process.env.ZONEM_SHOW_WORKER !== '1' && entry(workerHelper)?.isFile(), 'Expected the hidden native worker helper');
  source = physicalDirectory(source);
  const requested = resolve(root);
  root = join(physicalDirectory(dirname(requested)), basename(requested));
  const contains = (parent, child) => {
    const rel = relative(parent, child);
    return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
  };
  assert.ok(!contains(source, root) && !contains(root, source) && !entry(root), 'Use a fresh output outside the base Game');
  for (const name of ['.zonem-host', '.zonem-host.lock', 'appdata/zonem', 'gamedata/configs/axr_options.ltx.zonem-backup']) {
    assert.ok(!entry(join(source, name)), 'Use a clean, stopped disposable base Game');
  }
  return { source, root };
}

function readPrivate(path, max) {
  try {
    const stat = entry(path);
    if (!stat) return;
    assert.ok(stat.isFile() && stat.nlink === 1 && stat.size <= max, 'Unexpected private probe file ' + basename(path));
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (!['ENOENT', 'EBUSY', 'EACCES', 'EPERM'].includes(error.code)) throw error;
  }
}

export async function runFoodSplitLive(options, parent, notify = console.log) {
  const { source, root } = localPaths(options);
  const stock = await verifyFoodSplitStock(source);
  const signal = AbortSignal.any([AbortSignal.timeout(480000), ...(parent ? [parent] : [])]);
  signal.throwIfAborted();
  mkdirSync(root);
  const report = { passed: false, phase: 'stage', stock, boots: [], actions: [], shutdown: [] };
  const saveName = `zonem-${level}.json`;
  const dbPath = join(root, 'food-split.sqlite');
  let game, session, db, world, ledger, failure;

  function openDatabase() {
    db = new DatabaseSync(dbPath);
    world = openWorld(db);
    ledger = openFoodSplitLedger(db);
    if (report.world) {
      assert.equal(world.worldId, report.world);
      assert.equal(world.character('split-owner').id, report.owner);
      assert.equal(world.character('split-rival').id, report.rival);
    }
  }

  async function boot(mode, expectedStem = null) {
    signal.throwIfAborted();
    const dir = join(game, 'appdata', 'zonem');
    const scope = { lease: randomBytes(16).toString('hex'), serial: 0, mode, dir };
    session = scope;
    scope.worker = await startWorker(game, { level, persist: true,
      recoverReceipts({ checkpoint }) {
        return expectedStem ? checkpoint?.stem === expectedStem && checkpoint.marshaled : !checkpoint;
      },
      authorizeBoot({ level: workerLevel, epoch }) {
        if (workerLevel !== level || !/^\d{29}$/.test(epoch) || report.boots.some(boot => boot.epoch === epoch)) return false;
        scope.epoch = epoch;
        scope.arm = `FOODSPLIT1 ${epoch} ${scope.lease} ${mode}\n`;
        writeFileSync(join(dir, flagName), scope.arm, { flag: 'wx' });
        return true;
      },
    });
    assert.ok(scope.worker.dir === dir && scope.worker.receiptEpoch === scope.epoch, 'Native worker boot mismatch');
    report.boots.push({ mode, epoch: scope.epoch, loaded: expectedStem });
  }

  async function request(op, arg = '-', limit = 25000) {
    const { worker, dir, epoch, lease, mode } = session;
    signal.throwIfAborted();
    const serial = ++session.serial, input = join(dir, commandName);
    const packet = `FOODSPLIT1 ${epoch} ${lease} ${serial} ${op} ${arg}\n`;
    writeFileSync(input + '.tmp', packet, { flag: 'wx' });
    renameSync(input + '.tmp', input);
    const until = performance.now() + limit;
    try {
      do {
        signal.throwIfAborted();
        assert.ok(worker.child.exitCode === null && worker.child.signalCode === null &&
          !readPrivate(join(dir, 'worker-error.txt'), 4096), 'Private native worker exited or reported an error');
        const value = parseFoodSplitEvidence(readPrivate(join(dir, 'food-split.out'), 512), { epoch, lease, serial });
        if (value) return value;
        await delay(65, undefined, { signal });
      } while (performance.now() < until);
      throw Error('Timed out waiting for a settled native inventory');
    } catch (error) {
      report.nativeFailure = { mode, epoch, serial, op, reason: error.message };
      throw error;
    } finally {
      if (readPrivate(input, 160) === packet) unlinkSync(input);
    }
  }

  async function stop() {
    const scope = session;
    if (!scope) return;
    session = undefined;
    const stopped = { mode: scope.mode, epoch: scope.epoch };
    report.shutdown.push(stopped);
    try {
      if (scope.worker) {
        await scope.worker.stop();
        stopped.code = scope.worker.child.exitCode;
        stopped.signal = scope.worker.child.signalCode;
        stopped.lockReleased = !entry(join(game, '.zonem-host.lock'));
        assert.ok(stopped.code === 0 && stopped.signal === null && stopped.lockReleased, 'Worker did not exit cleanly');
      }
    } catch (error) {
      stopped.error = error.message;
      throw error;
    } finally {
      if (scope.arm && !entry(join(game, '.zonem-host.lock')) && readPrivate(join(scope.dir, flagName), 128) === scope.arm) {
        unlinkSync(join(scope.dir, flagName));
      }
    }
  }

  async function coldRestart(mode) {
    await stop();
    const saved = JSON.parse(readPrivate(join(game, 'appdata', 'zonem_saves', saveName), 8192));
    assert.ok(saved.version === 1 && saved.level === level && /^zonem_l01_escape_[a-f0-9]{32}$/.test(saved.stem) &&
      saved.companion?.size > 0 && !report.boots.some(boot => boot.loaded === saved.stem),
    'Expected a new committed native save and Marshal companion');
    report.shutdown.at(-1).saved = saved.stem;
    db.close();
    db = undefined;
    openDatabase();
    await boot(mode, saved.stem);
  }

  async function observeAction(action, op, input) {
    report.phase = action;
    const before = ledger.expect(report.owner, report.lot, action);
    assert.throws(() => ledger.expect(report.rival, report.lot, action), /another character/);
    const evidence = { action, before, rivalDenied: true };
    report.actions.push(evidence);
    evidence.after = await request(op, input ?? before.serial, op === 'sample' ? 90000 : 25000);
    const result = ledger.record(report.owner, report.lot, action, before, evidence.after);
    assert.equal(result.replayed, false);
    assert.equal(ledger.record(report.owner, report.lot, action, before, evidence.after).replayed, true);
    evidence.receipt = result.stage;
  }

  try {
    game = provisionWorker(source, join(root, 'worker'));
    const scripts = join(game, 'gamedata', 'scripts');
    mkdirSync(scripts, { recursive: true });
    copyFileSync(new URL('./food-split-native.script', import.meta.url), join(scripts, 'zonem_food_split_probe.script'), constants.COPYFILE_EXCL);
    openDatabase();
    for (const [slot, player] of ['split-owner', 'split-rival'].entries()) {
      world.checkpoint([{ characterId: world.character(player).id, pose: { id: player, ...cordonSpawn(slot) } }]);
    }
    report.world = world.worldId;
    report.owner = world.character('split-owner').id;
    report.rival = world.character('split-rival').id;
    assert.notEqual(report.owner, report.rival);
    report.lot = randomUUID();
    report.phase = 'baseline';
    await boot('fresh');
    report.baseline = await request('sample', '-', 90000);
    ledger.initialize(report.owner, report.lot, report.baseline);
    notify('Native baseline is empty. Checking stock MRE split.');
    await observeAction('seed', 'seed');
    await observeAction('split', 'split');

    report.phase = 'cold-split';
    await coldRestart('combine');
    await observeAction('restore-split', 'sample', '-');
    notify('Cold split matches SQLite. Checking stock drag-combine.');
    await observeAction('combine', 'combine');

    report.phase = 'cold-combined';
    await coldRestart('read');
    const final = ledger.expect(report.owner, report.lot, 'restore-combined');
    await observeAction('restore-combined', 'sample', final.absent);
    assert.equal(ledger.state(report.owner, report.lot).stage, 5);
    assert.equal(db.prepare('SELECT count(*) AS n FROM food_split_evidence').get().n, 5);
    await stop();
    report.passed = true;
    report.phase = 'complete';
  } catch (error) {
    failure = error;
    report.error = error.message;
  } finally {
    for (const clean of [stop, () => db?.close()]) {
      try { await clean(); }
      catch (error) {
        failure ??= error;
        (report.cleanupErrors ??= []).push(error.message);
        report.passed = false;
      }
    }
    writeFileSync(join(root, 'food-split-report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    notify('Report written to ' + root);
  }
  if (failure) throw failure;
  return report;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { live: { type: 'boolean' }, source: { type: 'string' }, root: { type: 'string' } } });
  const control = new AbortController();
  const interrupt = () => control.abort(Error('MRE trial interrupted'));
  process.on('SIGINT', interrupt);
  try { await runFoodSplitLive(values, control.signal); }
  finally { process.off('SIGINT', interrupt); }
}
