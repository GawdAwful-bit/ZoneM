import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { openMigration } from '../src/migration.mjs';
import { openWorld } from '../src/persistence.mjs';
import { createScene } from '../src/scene.mjs';
import { connectSimulation, trace } from '../src/simulation.mjs';
import { createZones } from '../src/zones.mjs';

const cordon = 'l01_escape';
const garbage = 'l02_garbage';
const pose = (id, { level = cordon, x = 0, z = 0 } = {}) => ({ id, level, x, y: 0, z, yaw: 0 });
const shotAt = ({ x, y, z }, seq = 1) => ({ id: 'wpn_pm', type: 'shot', seq, count: 8, ray: [x, y + 1.55, z, 0, 0, 1] });
const inspect = (id, seq = 1) => ({ id, type: 'loot', seq, count: 0 });
const claim = (id, token, seq = 2) => ({ id, type: 'claim', seq, count: 0, token });
const bandage = { section: 'bandage', count: 1, condition: 0.9, ammo: 0 };
const token = 'i-77-1';

function row(id, { x = 0, z = 2, hp = 1, section = 'stalker', story } = {}) {
  return `n ${id} ${x} 0 ${z} 0 ${hp} s ${section} actors/model -${story ? ` story=-:${story}` : ''}`;
}

function strike(seq, key, source, power, type, direction = [1, 0, 0], revision) {
  return [seq, key, source, power, type, ...direction, ...(revision ? [revision] : [])].join(' ');
}

// Register the real connector and capture its timer. Each replay drives the
// production callback synchronously with a controlled monotonic time and real files.
function manualWorker(dir, level, options) {
  const original = globalThis.setInterval;
  let poll;
  globalThis.setInterval = (callback, interval) => {
    assert.equal(interval, 50, 'Update the replay stepping if the worker interval changes');
    assert.equal(poll, undefined);
    poll = callback;
    const timer = original(callback, interval);
    clearInterval(timer);
    return timer;
  };
  let simulation;
  try {
    simulation = connectSimulation(dir, level, options);
  } finally {
    globalThis.setInterval = original;
  }
  assert.equal(typeof poll, 'function');

  function tick(now) {
    const ownClock = Object.getOwnPropertyDescriptor(performance, 'now');
    Object.defineProperty(performance, 'now', { configurable: true, value: () => now });
    try {
      poll();
    } finally {
      if (ownClock) Object.defineProperty(performance, 'now', ownClock);
      else delete performance.now;
    }
  }

  function read(name) {
    try {
      return readFileSync(join(dir, name), 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return '';
    }
  }

  function write(name, text) {
    const file = join(dir, name);
    writeFileSync(file + '.replay', text);
    renameSync(file + '.replay', file);
  }

  let frame = 0;
  return {
    simulation, tick,
    population(...rows) { write('population-out.txt', [++frame, ...rows, 'END', ''].join('\n')); },
    command() { return read('commands.txt').trimEnd(); },
    targetRevision() { return Number(read('targets.txt').split('\n', 1)[0]); },
    targets() {
      return read('targets.txt').trim().split('\n').slice(1, -1)
        .map((line) => line.split(' ')[0]).filter((key) => /^[0-9a-f]{32}$/.test(key));
    },
    attacks(...lines) { write('attacks.txt', [...lines, 'END', ''].join('\n')); },
    reply(line) { write('results.txt', line + '\n'); },
  };
}

async function inReplay(run, { story } = {}) {
  const base = realpathSync(tmpdir());
  const root = realpathSync(mkdtempSync(join(base, 'zonem-combat-replay-')));
  assert.equal(dirname(root), base);
  const database = join(root, 'world.sqlite');
  let db, zones;
  const workers = new Map();
  let now = 1000;
  try {
    db = new DatabaseSync(database, { timeout: 0 });
    db.exec('PRAGMA journal_mode = WAL');
    const world = openWorld(db);
    const registry = story && openMigration(db, [story]);
    zones = createZones({ start(level) {
      const directory = join(root, level);
      mkdirSync(directory);
      const worker = manualWorker(directory, level, { npcCombat: true, registry });
      workers.set(level, worker);
      return { simulation: worker.simulation, stop: () => worker.simulation.close() };
    } });
    await Promise.all([zones.ensure(cordon), zones.ensure(garbage)]);
    const scene = createScene(undefined, zones.simulation);
    return await run({
      scene, zones, world, registry, database,
      origin: workers.get(cordon), destination: workers.get(garbage),
      now: () => now,
      step(ms = 50) {
        assert.equal(ms % 50, 0);
        for (let elapsed = 0; elapsed < ms; elapsed += 50) {
          now += 50;
          for (const worker of workers.values()) worker.tick(now);
        }
      },
    });
  } finally {
    try {
      await zones?.stop();
    } finally {
      db?.close();
      // The root was created exclusively as a direct child of the resolved temp folder.
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

function player(replay, initial) {
  let frame = 0;
  let loaded = 8;
  let current = initial;
  return {
    update({ rounds = loaded, actions = [], strikeAck, recordLoot } = {}) {
      loaded = rounds;
      return replay.scene.update(current, { seq: ++frame, actions, strikeAck,
        inventory: { weapon: 'wpn_pm', loaded, reserve: 8, hp: 1 } }, replay.now(), recordLoot);
    },
    move(destination) {
      replay.scene.transfer(current.id);
      current = { ...current, level: destination };
      frame = 0;
    },
  };
}

function listOne(replay, actor, id) {
  const { origin, now, step } = replay;
  origin.simulation.loot(actor, inspect(id), now());
  step();
  const seq = Number(origin.command().split(' ')[0]);
  assert.equal(origin.command(), `${seq} inspect ${id} -`);
  origin.reply(`${seq} list ${token},bandage,1,0.9,0`);
  step();
  const result = origin.simulation.inspectState(actor, now(), false);
  assert.deepEqual(result?.rows, [{ token, ...bandage }]);
}

async function lethalAndLoot() {
  const result = await inReplay(({ origin, world, scene, now, step, destination, database }) => {
    const a = pose('alpha'), b = pose('bravo', { x: 0.12 });
    const replay = { scene, now };
    const alpha = player(replay, a), bravo = player(replay, b);
    const alphaId = world.character(a.id).id, bravoId = world.character(b.id).id;
    world.checkpoint([{ pose: a, characterId: alphaId }, { pose: b, characterId: bravoId }]);
    origin.population(row('stalker', { hp: 0.06 }));
    step();
    alpha.update();
    bravo.update();
    alpha.update({ actions: [shotAt(a)] });
    bravo.update({ actions: [shotAt(b)] });
    step(100);
    assert.equal(origin.command(), '');
    const [alphaKey, bravoKey] = origin.targets();
    assert.ok(alphaKey && bravoKey && alphaKey !== bravoKey);

    alpha.update({ rounds: 7 });
    bravo.update({ rounds: 7 });
    step();
    assert.equal(origin.command(), `1 hit stalker wpn_pm 0.000000 0.000000 1.000000 ${alphaKey}`);
    step();
    assert.match(origin.command(), /^1 hit /);
    let nativeHp = 0.06;
    let applications = 0;
    function applySimulatedHit(seq) {
      if (nativeHp > 0) {
        nativeHp = Math.max(0, nativeHp - 0.1);
        applications++;
        origin.reply(`${seq} hit`);
      } else {
        origin.reply(`${seq} none`);
      }
    }
    applySimulatedHit(1);
    step();
    assert.equal(origin.command(), `2 hit stalker wpn_pm 0.000000 0.000000 1.000000 ${bravoKey}`);

    // The first reply only queued a hit. Model the engine having applied it
    // before servicing the second command, then publish the observed corpse.
    applySimulatedHit(2);
    origin.population(row('stalker', { hp: nativeHp }));
    assert.equal(applications, 1);
    step();
    assert.equal(origin.simulation.view(a, now())[0].hp, 0);
    listOne({ origin, now, step }, a, 'stalker');
    listOne({ origin, now, step }, b, 'stalker');

    const persisted = [];
    origin.simulation.loot(a, claim('stalker', token), now(), undefined, (grant) => {
      persisted.push(grant);
      world.confirmLoot(alphaId, grant);
    });
    origin.simulation.loot(b, claim('stalker', token), now(), undefined, () => assert.fail('Second claimant received loot'));
    step();
    assert.equal(origin.command(), `5 claim stalker ${token}`);
    assert.equal(origin.simulation.inspectState(b, now(), false).outcome.accepted, false);
    alpha.move(garbage);
    alpha.update();
    origin.reply('5 item bandage 1 0.9 0');
    step(150);
    assert.equal(persisted.length, 1);
    assert.deepEqual(world.loot.pending(alphaId), persisted);
    assert.deepEqual(world.loot.pending(bravoId), []);
    assert.deepEqual(origin.simulation.collect(a.id), []);
    assert.deepEqual(destination.simulation.collect(a.id), []);
    origin.simulation.loot(b, claim('stalker', token, 3), now());
    step(150);
    assert.equal(origin.command(), `5 claim stalker ${token}`);
    assert.equal(persisted.length, 1);

    const reopened = new DatabaseSync(database);
    try {
      const recovered = openWorld(reopened);
      assert.deepEqual(recovered.loot.pending(alphaId), persisted);
      assert.equal(recovered.confirmLoot(alphaId, persisted[0]), 'pending');
      assert.deepEqual(recovered.loot.pending(alphaId), persisted);
      assert.equal(reopened.prepare('SELECT count(*) AS count FROM inventory_items').get().count, 1);
    } finally {
      reopened.close();
    }
    return { hitCommands: 2, simulatedLethalApplications: applications, durableReceipts: persisted.length,
      paidOriginalClaimAfterTravel: true };
  });
  const deathFrameFencedSecond = await inReplay(({ origin, now, step }) => {
    const a = pose('alpha'), b = pose('bravo', { x: 0.12 });
    origin.population(row('stalker', { hp: 0.06 }));
    step();
    origin.simulation.shoot(a, shotAt(a), now());
    origin.simulation.shoot(b, shotAt(b), now());
    step();
    assert.match(origin.command(), /^1 hit stalker /);
    origin.population(row('stalker', { hp: 0 }));
    origin.reply('1 hit');
    step(100);
    assert.match(origin.command(), /^1 hit stalker /);
    return true;
  });
  return { ...result, deathFrameFencedSecond };
}

async function routingAndTravel() {
  return inReplay(({ origin, destination, zones, scene, now, step }) => {
    const a = pose('alpha'), b = pose('bravo', { x: 0.12 }), moved = pose('alpha', { level: garbage });
    const alpha = player({ scene, now }, a), bravo = player({ scene, now }, b);
    origin.population(row('stalker'));
    destination.population(row('stalker')); // Deliberate worker-local ID collision.
    alpha.update();
    bravo.update();
    step(100);
    const [aKey, bKey] = origin.targets();
    const initial = origin.targetRevision();
    origin.attacks(strike(1, aKey, 101, 0.22, 1, undefined, initial),
      strike(2, bKey, 202, 0.41, 3, [0, 0, 1], initial));
    step(100);
    assert.deepEqual(alpha.update().strikes, [{ seq: 1, source: 101, power: 0.22, type: 1, direction: [1, 0, 0] }]);
    const bravoHit = { seq: 2, source: 202, power: 0.41, type: 3, direction: [0, 0, 1] };
    assert.deepEqual(bravo.update().strikes, [bravoHit]);
    assert.equal(alpha.update({ strikeAck: 1 }).strikes, undefined);
    step(100);
    assert.deepEqual(bravo.update().strikes, [bravoHit]);
    assert.equal(bravo.update({ strikeAck: 2 }).strikes, undefined);

    zones.simulation.shoot(b, shotAt(b), now());
    step();
    assert.match(origin.command(), /^1 hit stalker /);
    zones.simulation.shoot(a, shotAt(a), now());
    alpha.move(garbage);
    alpha.update();
    origin.simulation.shoot(moved, shotAt(moved), now());
    origin.reply('1 hit');
    step(150);
    assert.match(origin.command(), /^1 hit stalker /);
    assert.equal(destination.command(), '');
    assert.deepEqual(origin.targets(), [bKey]);
    const [newKey] = destination.targets();
    assert.ok(newKey && newKey !== aKey);
    const from = origin.targetRevision(), to = destination.targetRevision();
    origin.attacks(strike(3, aKey, 303, 0.1, 1, undefined, initial), strike(4, bKey, 404, 0.2, 2, undefined, from));
    destination.attacks(strike(1, aKey, 505, 0.6, 1, undefined, to), strike(2, newKey, 606, 0.3, 3, undefined, to));
    step(100);
    assert.deepEqual(alpha.update().strikes.map(({ source }) => source), [606]);
    assert.deepEqual(bravo.update().strikes.map(({ source }) => source), [404]);
    zones.simulation.shoot(moved, shotAt(moved), now());
    step();
    assert.match(destination.command(), /^1 hit stalker /);
    return { originRecipients: 2, sourceQueueFenced: true, oldTargetHandleFenced: true, destinationUsesIndependentSequence: true };
  });
}

async function storyFence() {
  const story = { home: cordon, section: 'replay_story_stalker', scriptStoryId: 'replay_story_stalker' };
  return inReplay(({ origin, destination, zones, registry, now, step }) => {
    const actor = pose('alpha');
    const moved = pose('alpha', { level: garbage });
    const storyRow = row('stalker', { section: story.section, story: story.scriptStoryId });
    origin.population(storyRow, row('blocker', { x: 1.5, hp: 0 }));
    destination.population(storyRow);
    step();
    assert.deepEqual(destination.simulation.view(moved, now()), []);
    origin.simulation.loot(actor, inspect('blocker'), now());
    step();
    assert.equal(origin.command(), '1 inspect blocker -');
    zones.simulation.shoot(actor, shotAt(actor), now());
    const key = registry.keyFor(story);
    const lease = registry.beginTransfer(origin.simulation.workerHandle, key, 1, garbage);
    assert.ok(lease);
    assert.equal(registry.commitTransfer(destination.simulation.workerHandle, lease.id), true);
    origin.reply('1 none');
    destination.population(storyRow);
    step(100);
    assert.equal(origin.command(), '1 inspect blocker -');
    assert.ok(!origin.simulation.view(actor, now()).some(({ id }) => id === 'stalker'));
    assert.deepEqual(destination.simulation.view(moved, now()).map(({ id }) => id), ['stalker']);
    zones.simulation.shoot(moved, shotAt(moved), now());
    step();
    assert.match(destination.command(), /^1 hit stalker /);
    return { staleStoryShotFenced: true, newOwnerDispatches: true };
  }, { story });
}

async function queuedShot({ moved, wait }) {
  return inReplay(({ origin, now, step }) => {
    const actor = pose('alpha');
    const blocker = row('blocker', { x: 1.5, hp: 0 });
    origin.population(row('stalker', { z: 4 }), blocker);
    step();
    origin.simulation.loot(actor, inspect('blocker'), now());
    step();
    assert.equal(origin.command(), '1 inspect blocker -');
    origin.simulation.shoot(actor, shotAt(actor), now());
    if (moved) origin.population(row('stalker', { x: 5, z: 4 }), blocker);
    step(wait);
    const stalker = origin.simulation.view(actor, now()).find(({ id }) => id === 'stalker');
    assert.equal(stalker?.x, moved ? 5 : 0);
    origin.reply('1 none');
    step(100);
    const command = origin.command();
    assert.ok(command === '1 inspect blocker -' || command.startsWith('2 hit stalker '), command);
    return command.startsWith('2 hit ');
  });
}

async function shotLag() {
  const onRayControlDispatched = await queuedShot({ moved: false, wait: 100 });
  const offRayDispatched = await queuedShot({ moved: true, wait: 100 });
  const expiredDispatched = await queuedShot({ moved: false, wait: 1600 });
  assert.equal(onRayControlDispatched, true);
  assert.equal(expiredDispatched, false);
  assert.equal(offRayDispatched, false);
  return { onRayControlDispatched, expiredDispatched, offRayDispatched };
}

async function crossingShot({ confirmationMs, workerReplyMs }) {
  return inReplay((replay) => {
    const { origin, now, step } = replay;
    const actor = pose('alpha');
    const shooter = player(replay, actor);
    const observer = player(replay, pose('bravo', { x: 1 }));
    const shot = shotAt(actor, 2);
    const corpse = row('blocker', { x: 1.5, hp: 0 });
    origin.population(row('stalker', { x: -0.4, z: 4 }), corpse);
    step();
    shooter.update({ actions: [inspect('blocker')] });
    step(150);
    origin.population(row('stalker', { z: 4 }), corpse);
    step();
    const inspectCommand = '1 inspect blocker -';
    assert.equal(origin.command(), inspectCommand);

    const firingAt = now();
    const reportedShots = () => observer.update().peers.find(({ id }) => id === actor.id)?.shots;
    const aimedAt = () => trace(actor, shot.ray, origin.simulation.view(actor, now()))?.id ?? null;
    const atFire = aimedAt();
    assert.equal(atFire, 'stalker');
    shooter.update({ rounds: confirmationMs ? 8 : 7, actions: [shot] });
    assert.equal(reportedShots(), confirmationMs ? 0 : 1);
    const targetSamples = [{ ms: 0, x: 0 }];

    const until = Math.max(confirmationMs, workerReplyMs);
    for (let elapsed = 50; elapsed <= until; elapsed += 50) {
      if (elapsed % 200 === 0) {
        const x = elapsed * 0.002; // 2 m/s across the unchanged +Z ray.
        origin.population(row('stalker', { x, z: 4 }), corpse);
        targetSamples.push({ ms: elapsed, x });
      }
      if (elapsed === workerReplyMs) origin.reply('1 none');
      step();
      if (elapsed === confirmationMs) shooter.update({ rounds: 7 });
    }
    step();
    const confirmedShots = reportedShots();
    assert.equal(confirmedShots, 1, 'Each path must confirm one consumed round');
    const live = origin.simulation.view(actor, now()).find(({ id }) => id === 'stalker');
    assert.equal(live?.x, targetSamples.at(-1).x, 'The latest crossing sample must be visible');
    const command = origin.command();
    const dispatched = command !== inspectCommand;
    if (dispatched) assert.match(command, /^2 hit stalker wpn_pm 0\.000000 0\.000000 1\.000000(?: [a-f0-9]{32})?$/);
    return { confirmationMs, workerReplyMs, observedMs: now() - firingAt, targetSamples, atFire,
      atEnd: aimedAt(), confirmedShots, dispatched };
  });
}

async function movingTarget() {
  const stillOnRay = await crossingShot({ confirmationMs: 0, workerReplyMs: 100 });
  const crossedBeforeConfirmation = await crossingShot({ confirmationMs: 250, workerReplyMs: 100 });
  const crossedWhileQueued = await crossingShot({ confirmationMs: 0, workerReplyMs: 200 });
  assert.equal(stillOnRay.atEnd, 'stalker');
  assert.equal(stillOnRay.dispatched, true);
  for (const result of [crossedBeforeConfirmation, crossedWhileQueued]) {
    assert.equal(result.atEnd, null);
    assert.equal(result.dispatched, true);
  }
  return { stillOnRay, crossedBeforeConfirmation, crossedWhileQueued };
}

async function delayedShotGuards() {
  const results = {};
  for (const mode of ['late','miss','dead','changed','blocked','nearer','vanished','teleport','new-cover']) {
    results[mode] = await inReplay(({ origin, zones, now, step }) => {
      const actor = pose('alpha');
      let covered = mode === 'blocked';
      const geometry = {clearShot:()=>!covered};
      const scene = createScene(geometry, zones.simulation);
      const shooter = player({ scene, now }, actor);
      origin.population(row('stalker',{x:mode==='miss'?1:0, z:4}));
      step();
      shooter.update();
      shooter.update({actions:[shotAt(actor)]});
      if (mode === 'blocked' || mode === 'new-cover') covered = !covered;
      const after = row('stalker',{x:mode==='miss'?0:mode==='teleport'?5:0.4, z:4,
        hp:mode==='dead'?0:1, section:mode==='changed'?'other':'stalker'});
      origin.population(...(mode==='vanished'?[]:[after]), ...(mode==='nearer'?[row('other')]:[]));
      step(mode==='late'?450:200);
      shooter.update({rounds:7});
      step();
      return origin.command();
    });
  }
  return results;
}

async function strikeLag() {
  return inReplay(({ origin, now, step }) => {
    const actor = pose('alpha');
    const poll = () => origin.simulation.defend(actor, now(), false);
    poll();
    step(100);
    const [key] = origin.targets();
    assert.ok(key);
    const delayed = strike(1, key, 111, 0.2, 1, undefined, origin.targetRevision());
    const heldAt = now();
    for (let i = 0; i < 6; i++) {
      step(400);
      assert.deepEqual(poll(), []);
    }
    const delayMs = now() - heldAt;
    const [currentKey] = origin.targets();
    assert.ok(currentKey);
    origin.attacks(delayed);
    step(100);
    assert.deepEqual(poll(), []);
    const younger = origin.targetRevision();
    for (let i = 0; i < 4; i++) {
      step(400);
      poll();
    }
    origin.attacks(strike(2, key, 222, 0.2, 1), // Legacy fallback is disabled for this worker.
      strike(3, key, 333, 0.2, 1, undefined, younger),
      strike(4, key, 444, 0.2, 1, undefined, younger + 1000));
    step(100);
    assert.deepEqual(poll().map(({ source }) => source), [333]);
    // The entry gets only its remaining lifetime, rather than another two seconds.
    step(400);
    assert.deepEqual(poll(), []);
    return { delayMs, sameTargetHandle: currentKey === key, receivedAfterDelay: false, importedStrikeExpired: true };
  });
}

async function recoverReceipt(mode) {
  return inReplay(({ origin, world, now, step, database }) => {
    const actor = pose('alpha');
    const characterId = world.character(actor.id).id;
    world.checkpoint([{ pose: actor, characterId }]);
    origin.population(row('stalker', { hp: 0 }));
    step();
    listOne({ origin, now, step }, actor, 'stalker');
    const attemptedIds = [];
    origin.simulation.loot(actor, claim('stalker', token), now(), undefined, (grant) => {
      attemptedIds.push(grant.id);
      world.confirmLoot(characterId, grant);
    });
    step();
    assert.equal(origin.command(), `2 claim stalker ${token}`);
    const completeReply = '2 item bandage 1 0.9 0';
    let writeWasBlocked;
    if (mode !== 'malformed-line') {
      const lock = new DatabaseSync(database, { timeout: 0 });
      try {
        lock.exec('BEGIN IMMEDIATE');
        origin.reply(completeReply);
        const logError = console.error;
        const diagnostics = [];
        console.error = (...args) => diagnostics.push(args.join(' '));
        try {
          step(mode === 'persistent-lock' ? 3000 : 50);
        } finally {
          console.error = logError;
        }
        writeWasBlocked = attemptedIds.length > 0 && world.loot.pending(characterId).length === 0;
        assert.equal(writeWasBlocked, true);
        assert.deepEqual(diagnostics, []);
      } finally {
        lock.close();
      }
    } else {
      origin.reply('2 item bandage 1');
      step();
      assert.equal(attemptedIds.length, 0);
      origin.reply(completeReply);
    }
    step(mode === 'persistent-lock' ? 1100 : 300);
    const receipts = world.loot.pending(characterId);
    assert.equal(receipts.length, 1);
    assert.equal(origin.command(), `2 claim stalker ${token}`);
    assert.equal(new Set(attemptedIds).size, 1);
    if (receipts.length) {
      const { id, ...item } = receipts[0];
      assert.equal(id, attemptedIds[0]);
      assert.deepEqual(item, bandage);
      assert.equal(origin.simulation.inspectState(actor, now(), false).outcome.accepted, true);
    }
    return { recovered: receipts.length === 1, attempts: attemptedIds.length, ...(writeWasBlocked && { writeWasBlocked }) };
  });
}

async function receiptRecovery() {
  return {
    correctedReply: await recoverReceipt('malformed-line'),
    clearedSqliteLock: await recoverReceipt('sqlite-lock'),
    persistentSqliteLock: await recoverReceipt('persistent-lock'),
  };
}

const cases = new Map([
  ['lethal-and-loot', lethalAndLoot],
  ['routing-and-travel', routingAndTravel],
  ['story-fence', storyFence],
  ['shot-lag', shotLag],
  ['moving-target', movingTarget],
  ['delayed-shot-guards', delayedShotGuards],
  ['strike-lag', strikeLag],
  ['receipt-recovery', receiptRecovery],
]);

export async function runCombatReplay({ scenario } = {}) {
  assert.ok(scenario === undefined || cases.has(scenario), `Unknown scenario ${scenario}`);
  const result = {};
  for (const [name, run] of cases) if (scenario === undefined || scenario === name) result[name] = await run();
  return result;
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { scenario: { type: 'string' } } });
    console.log(JSON.stringify(await runCombatReplay({ scenario: values.scenario }), null, 2));
  } catch (error) {
    console.error(error.stack ?? error);
    process.exitCode = 1;
  }
}
