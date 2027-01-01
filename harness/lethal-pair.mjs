import assert from 'node:assert/strict';
import { copyFileSync, constants, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseWorkerResult } from '../src/corpses.mjs';
import { createPopulation } from '../src/population.mjs';
import { findLethalProxies, monitorLethalMailbox, parseLethalSample, planLethalLanes } from './lethal-live.mjs';

const level = 'l01_escape';
const pm = 'wpn_pm';
const lifeId = /^e(\d{1,5})_\d+$/;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const terminal = (row) => row?.hp === 0;

function read(dir, name, max = 32768) {
  try {
    const file = join(dir, name);
    const info = lstatSync(file);
    if (info.isFile() && info.size <= max) return readFileSync(file, 'utf8');
  } catch (error) {
    if (!['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
  }
}

export function stageLethalPairObserver(game, { disposable } = {}) {
  if (disposable !== true) throw Error('Use a private disposable worker');
  const root = realpathSync(game);
  assert.ok(lstatSync(join(root, '.zonem-host')).isFile(), 'Expected a provisioned worker');
  assert.equal(lstatSync(join(root, '.zonem-host.lock'), { throwIfNoEntry: false }), undefined, 'Stage before starting the worker');
  const scripts = join(root, 'gamedata', 'scripts');
  mkdirSync(scripts, { recursive: true });
  copyFileSync(new URL('./lethal-live.script', import.meta.url), join(scripts, 'zonem_lethal_live.script'), constants.COPYFILE_EXCL);
}

export function observeLethalPairSimulation(simulation) {
  const events = [];
  let serial = 0;
  function remember(type, pose, action, target, at) {
    events.push({ serial: ++serial, type, player: pose.id, seq: action.seq, target, token: action.token, at });
    if (events.length > 64) events.shift();
  }
  return {
    cursor: () => serial,
    after: (mark) => events.filter((event) => event.serial > mark),
    simulation: {
      ...simulation,
      shoot(pose, action, now, geometry, contact) {
        remember('shot', pose, action, contact?.authority?.target ?? null, now);
        return simulation.shoot(pose, action, now, geometry, contact);
      },
      loot(pose, action, now, geometry, recordLoot, inventory) {
        remember(action.type, pose, action, action.id, now);
        return simulation.loot(pose, action, now, geometry, recordLoot, inventory);
      },
    },
  };
}

// Select a lane from accepted worker frames without running a second writer.
// Native IDs only enumerate candidates. All positions and identity evidence
// come from the authoritative population after the normal publication gate.
export function observeManagedLethalPair(binding) {
  let pending, previous = new Map(), done = false;
  const squadBinding = {
    ...binding,
    ingest(population, raw, now) {
      const accepted = binding.ingest(population, raw, now);
      if (accepted && !done) {
        const ids = raw.split('\n').slice(1, -2).map(line => line.split(/[ \t]+/, 2)[1]);
        pending = { ids, population };
      }
      return accepted;
    },
  };
  function discover(geometry, now = performance.now()) {
    if (!pending) return;
    const { population, ids } = pending;
    pending = undefined;
    const rows = ids.map(id => population.get(id, now)).filter(Boolean);
    const eligible = new Map();
    for (const row of rows) {
      const before = previous.get(row.id);
      if (before && /^squad:[a-f0-9]{32}:[a-f0-9]{32}$/.test(row.storyKey) &&
          Number.isSafeInteger(row.migrationRevision) && row.migrationRevision > 0 &&
          row.storyKey === before.storyKey && row.migrationRevision === before.migrationRevision)
        eligible.set(row.id, before);
    }
    // All other visible NPCs must still occlude the two test rays.
    const plan = planLethalLanes(rows, eligible, geometry);
    done = !!plan;
    previous = done ? new Map() : new Map(rows.map(row => [row.id, row]));
    return plan;
  }
  return { squadBinding, discover };
}

export function createLethalPairDiscovery(workerDir, geometry, section) {
  const population = createPopulation();
  let previous = new Map();
  return () => {
    const raw = read(workerDir, 'population-out.txt', 2 * 1024 * 1024);
    const now = performance.now();
    if (!raw || !population.ingest(raw, now)) return;
    const rows = raw.split('\n').slice(1, -2).map((line) => population.get(line.split(' ')[1], now)).filter(Boolean);
    const plan = planLethalLanes(rows, previous, geometry, section);
    previous = new Map(rows.map((row) => [row.id, row]));
    return plan;
  };
}

export function verifyRenderedBurst({ target, players, proxies, admissions, commands, before, after, sendSkewMs }) {
  assert.ok(players.length === 2 && players[0] !== players[1]);
  assert.ok(sendSkewMs <= 10, 'Rendered fire commands were over 10 ms apart');
  assert.equal(admissions.length, 2, 'Expected two ammo-backed scene admissions');
  assert.ok(players.every((id) => admissions.some((event) => event.player === id && event.target === target)),
    'Both rendered shooters must trace to the same target');
  const admissionSkewMs = Math.abs(admissions[0].at - admissions[1].at);
  assert.ok(admissionSkewMs <= 100, 'Rendered scene admissions were over 100 ms apart');
  const authors = players.map((id) => proxies[id]);
  assert.ok(after?.hp <= 0 && !after.alive && after.deathTime > 0 && after.deaths.length === 1 &&
    authors.includes(after.deaths[0]), 'Expected one native death attributed to an enrolled shooter');
  const hits = after.hits.slice(before.hits.length);
  const terminalHits = after.terminalHits.slice(before.terminalHits.length);
  assert.ok(hits.length > 0 && hits.length <= 2 && new Set(hits).size === hits.length &&
    [...hits, ...terminalHits].every((id) => authors.includes(id)), 'Unexpected native hit evidence after the burst');
  assert.ok(commands.length === 2 && players.every((id) => commands.some((op) => op.key === proxies.keys[id])) &&
    commands.every((op) => op.target === target && ['hit', 'none'].includes(op.result)), 'Expected two distinct native hit commands and replies');
  const killer = players[authors.indexOf(after.deaths[0])];
  assert.ok(commands.some((op) => op.result === 'hit' && op.key === proxies.keys[killer]), 'Killer command did not queue a hit');
  return { admissionSkewMs, killer, hits, terminalHits, commands };
}

export async function runLethalPair({ disposable, clients, plan, geometry, stage, replicas, workerDir, dbPath, audit,
  signal, report = {} }) {
  assert.equal(disposable, true, 'Use two disposable rendered clients and a private worker');
  assert.ok(clients.length === 2 && new Set(clients.map((c) => realpathSync(c.dir))).size === 2);
  assert.ok(clients.every((c) => read(c.dir, 'test.flag') !== undefined), 'Both launchers must enable disposable test controls');
  const { target, lanes } = plan;
  const nativeId = lifeId.exec(target.id)?.[1];
  assert.ok(nativeId && target.kind === 's', 'Expected a stock stalker lifetime');
  assert.ok(clients.every((c) => lanes.some((lane) => lane.id === c.id)), 'Firing lanes must match authenticated player IDs');
  signal = AbortSignal.any([AbortSignal.timeout(150000), ...(signal ? [signal] : [])]);
  const mailbox = monitorLethalMailbox(workerDir);
  const holds = [];
  const monitor = setInterval(() => { try { mailbox.poll(); } catch (error) { fault ??= error; } }, 12);
  let fault;
  Object.assign(report, { passed: false, target: target.id, calibration: [] });
  const row = (c) => c.scene?.rows.find(({ id }) => id === target.id);
  const readFile = (client, name) => read(client.dir, name)?.trim();
  function observe() {
    const frame = parseLethalSample(read(workerDir, 'lethal-sample.txt'), target);
    if (frame?.overflow) throw Error('Native observation overflow');
    return frame;
  }
  async function wait(label, predicate, ms = 6500) {
    const deadline = performance.now() + ms;
    while (performance.now() < deadline) {
      signal.throwIfAborted();
      if (fault) throw fault;
      const value = predicate();
      if (value) return value;
      await sleep(20, undefined, { signal });
    }
    throw Error(`Timed out waiting for ${label}`);
  }
  function rendered(c) {
    const frame = replicas(c);
    if (!frame) return;
    assert.ok(frame.local === 0 && frame.creatures === 0 && frame.online === 0, `${c.id} has local AI in replica mode`);
    return frame.rows.find(({ id }) => id === target.id);
  }
  const other = (c) => clients.find((peer) => peer !== c);
  const peerView = (c) => other(c).scene?.peers.find(({ id }) => id === c.id);
  let aimed;
  const targetPose = c => {
    const p = row(c);
    return p?.hp > 0 ? { x:p.x, y:p.y, z:p.z } : null;
  };
  const onTarget = shooters => shooters.every((c,i) => {
    const p = targetPose(c);
    return p && aimed?.[i] && distance(p, aimed[i]) <= 0.10;
  });
  async function aim(shooters) {
    for (const c of shooters) writeFileSync(join(c.dir, 'aim.txt'), target.id);
    // The stock NPC can step away between the aim command and the trigger.
    // Reacquire before firing only. Never retry or discard a fired shot.
    for (let attempt = 0; attempt < 8; attempt++) {
      aimed = shooters.map(targetPose);
      const orders = shooters.map((c) => c.bridge.issue('aimnpc'));
      await wait('requested aim commands to run', () => shooters.every((c, i) => c.actor?.command === orders[i]));
      await sleep(120, undefined, { signal });
      if (onTarget(shooters)) return;
      report.aimResets = (report.aimResets ?? 0) + 1;
    }
    throw Error('The intended NPC moved out of the calibration aim before the trigger');
  }
  async function fire(shooters) {
    const before = shooters.map((c) => {
      assert.ok(row(c)?.hp > 0 && c.native?.inventory.pm?.ready, `${c.id} lacks a live target or native PM observation`);
      const { loaded } = c.native.inventory.pm;
      const accepted = peerView(c)?.shots;
      assert.ok(loaded > 0 && Number.isInteger(accepted));
      rmSync(join(c.dir, 'weapon-test.txt'), { force: true });
      return { loaded, accepted };
    });
    assert.ok(onTarget(shooters), 'NPC moved beyond the checked aim before the trigger');
    const mark = audit.cursor();
    const issued = shooters.map((c) => ({ at: performance.now(), order: c.bridge.issue('testweapon') }));
    const admissions = await wait('each pistol callback, one magazine debit, and accepted peer shot count', () => {
      const callbacks = shooters.map((c) => {
        const callback = readFile(c, 'weapon-test.txt');
        if (callback && !callback.startsWith('real fire confirmed')) throw Error(`${c.id} weapon probe: ${callback}`);
        return callback;
      });
      const actions = audit.after(mark).filter((event) => event.type === 'shot');
      if (actions.length > shooters.length || actions.some(event => event.target !== target.id)) {
        report.unexpectedShot = { aimed, current: shooters.map(targetPose), admissions: actions };
        throw Error('Unexpected server shot target or count');
      }
      if (actions.length !== shooters.length) return;
      return shooters.every((c, i) => callbacks[i] && c.actor?.command === issued[i].order && c.native.inventory.weapon === pm &&
          c.native.inventory.loaded === before[i].loaded - 1 && c.native.inventory.pm.loaded === before[i].loaded - 1 &&
          peerView(c)?.shots === before[i].accepted + 1 && actions.some((event) => event.player === c.id)) && actions;
    });
    return { admissions, issued, magazine: before.map(({ loaded }, i) => ({ player: shooters[i].id, before: loaded, after: loaded - 1 })) };
  }
  try {
    await stage({ phase: 'shoot', target, lanes, signal });
    await wait('both authenticated Cordon renderers and the same living replica', () => clients.every((c) =>
      c.welcome?.characterId && c.actor?.level === level && c.native?.inventory.pm?.ready &&
      row(c)?.hp > 0 && rendered(c)?.hp > 0 && Number.isInteger(peerView(c)?.shots) &&
      c.render?.objects.some((obj) => obj.id === other(c).id)), 18000);
    assert.notEqual(clients[0].welcome.characterId, clients[1].welcome.characterId);
    assert.equal(clients[0].welcome.worldId, clients[1].welcome.worldId);
    const settled = clients.map((c) => c.state?.players.find((peer) => peer.id === c.id) ?? { ...c.actor, id: c.id });
    const proxies = await wait('two distinct ready native shooter proxies', () =>
      findLethalProxies(workerDir, settled) ?? findLethalProxies(workerDir, lanes), 12000);
    assert.ok(clients.every(({ id }) => proxies[id] !== +nativeId) && new Set(clients.map(({ id }) => proxies[id])).size === 2);
    report.proxies = proxies;
    writeFileSync(join(workerDir, 'lethal-watch.txt'), `${nativeId} ${target.section}\n`, { flag: 'wx' });
    let before = await wait('an initially living native observation', observe);
    assert.ok(before.alive && before.hp > 0 && !before.hits.length && !before.deaths.length);
    const measured = new Map();
    const lethal = (frame) => frame?.alive && frame.hp > 0 && clients.every((c) => frame.hp <= measured.get(c.id) + 0.000001);
    for (let turn = 0; turn < 12 && !lethal(before); turn++) {
      const candidate = clients.filter((c) => c.native.inventory.pm.loaded > 1);
      const c = candidate.find(({ id }) => !measured.has(id)) ?? candidate.find((peer) => peer === clients[turn % 2]) ?? candidate[0];
      assert.ok(c, 'Calibration must leave one round per shooter');
      await aim([c]);
      const shot = await fire([c]);
      const after = await wait('isolated native health loss', () => {
        const current = observe();
        if (!current || current.at <= before.at) return;
        assert.ok(current.alive && !current.deaths.length, 'NPC died before the contested burst');
        const hits = current.hits.slice(before.hits.length);
        assert.ok(hits.length <= 1 && hits.every((id) => id === proxies[c.id]), 'Foreign or duplicate calibration hit');
        return hits.length && current.hp < before.hp && current;
      });
      measured.set(c.id, Math.min(measured.get(c.id) ?? Infinity, before.hp - after.hp));
      report.calibration.push({ ...shot, hpBefore: before.hp, hpAfter: after.hp });
      before = after;
    }
    // Each private bridge publishes pending input on its own actor tick.
    // Let the calibration pistol return to idle and wait for both input
    // loops together. Do not change either game's cadence or the server clock.
    await sleep(350, undefined, { signal });
    let armed;
    for (let attempt = 0; attempt < 4; attempt++) {
      await aim(clients);
      armed = observe();
      assert.ok(lethal(armed) && armed.hits.length === before.hits.length, 'NPC left the calibrated lethal window');
      await wait('both renderers to receive calibrated NPC health', () => clients.every((c) =>
        row(c)?.hp > 0 && Math.abs(row(c).hp - armed.hp) <= 0.01 && rendered(c)?.hp > 0));
      if (clients.some(c => c.actorAt !== undefined)) {
        await wait('overlapping player input windows', () => {
          const now=performance.now();
          const ages=clients.map(c=>now-c.actorAt);
          if (!ages.every(age=>age>=0 && age<65)) return false;
          report.actorSampleAgesMs=ages;
          return true;
        });
      }
      armed = await wait('fresh native lethal-window evidence', observe);
      assert.ok(lethal(armed) && armed.hits.length === before.hits.length, 'Native health changed before the contested burst');
      if (onTarget(clients)) break;
      report.aimResets = (report.aimResets ?? 0) + 1;
    }
    mailbox.poll();
    const previous = mailbox.operations().at(-1)?.sequence ?? 0;
    const shot = await fire(clients);
    report.burst = { ...shot, hpBefore: armed.hp, isolatedLosses: Object.fromEntries(measured), sendSkewMs: shot.issued[1].at - shot.issued[0].at };
    await wait('one native death and both rendered corpses', () => {
      const sample = observe();
      return sample?.deaths.length && clients.every((c) => terminal(row(c)) && terminal(rendered(c)));
    });
    await sleep(1600, undefined, { signal });
    mailbox.poll();
    const corpse = await wait('settled native corpse evidence', observe);
    report.death = verifyRenderedBurst({ ...report.burst, target: target.id, players: clients.map(({ id }) => id),
      proxies, commands: mailbox.operations().filter((op) => op.sequence > previous && op.type === 'hit'), before: armed, after: corpse });
    const owners = () => clients.map((c) => [c.welcome.worldId, c.welcome.characterId]);
    const originalOwners = owners();
    const inReach = (c) => terminal(row(c)) && terminal(rendered(c)) && distance(c.actor, row(c)) <= 2.35 && geometry.allows(c.actor, row(c));
    const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 250 });
    try {
      const loaded = db.prepare('SELECT loaded FROM pm_loadouts WHERE character_id = ?');
      for (const [index, c] of clients.entries()) assert.equal(loaded.get(c.welcome.characterId)?.loaded, shot.magazine[index].after);
    } finally { db.close(); }
    if (!clients.every(inReach)) await stage({ phase: 'loot', target: row(clients[0]), lanes, signal });
    await wait('both rendered clients to be in reach of the enrolled corpse', () => clients.every(inReach), 18000);
    assert.deepEqual(owners(), originalOwners);
    report.loot = await contestRenderedLoot({ clients, target, audit, mailbox, observe, inReach, dbPath, wait, readFile, holds });
    report.passed = true;
    return report;
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    clearInterval(monitor);
    report.commands = mailbox.operations();
    for (const file of holds) rmSync(file, { force: true });
  }
}

async function contestRenderedLoot({ clients, target, audit, mailbox, observe, inReach, dbPath, wait, readFile, holds }) {
  const mark = audit.cursor();
  const prior = mailbox.operations().at(-1)?.sequence ?? 0;
  for (const c of clients) {
    assert.equal(readFile(c, 'loot-test.txt'), undefined, `${c.id} already has a delivery witness`);
    assert.equal(readFile(c, 'loot-status.txt'), undefined, `${c.id} already has a loot outcome`);
    const hold = join(c.dir, 'loot-wait.txt');
    writeFileSync(hold, 'hold', { flag: 'wx' });
    holds.push(hold);
  }
  await wait('both stock corpse search prompts', () => clients.every((c) => /^Search body \([^)]+\)/i.test(readFile(c, 'aid-hint.txt') ?? '')));
  const selected = [];
  for (const c of clients) {
    assert.ok(inReach(c), `${c.id} lost access to the rendered corpse`);
    const order = c.bridge.issue('lootbody');
    const pick = await wait(`${c.id} stock loot dialog selection from the enrolled corpse`, () => {
      const status = readFile(c, 'loot-status.txt');
      if (!status) return;
      const match = /^selected (i-(\d+)-\d+) ([a-zA-Z0-9_.-]+)$/.exec(status);
      assert.ok(match, `${c.id} stock loot status: ${status}`);
      const list = c.scene?.body;
      if (c.actor.command !== order || list?.target !== target.id) return;
      const item = list.rows.find(({ token }) => token === match[1]);
      if (!item) return;
      return { ...item, engineId: +match[2], revision: list.revision };
    });
    selected.push(pick);
  }
  const [item, second] = selected;
  assert.deepEqual({ ...second, revision: item.revision }, item, 'Both stock dialogs must select the same native token');
  assert.notEqual(second.revision, item.revision, 'Expected separate authorized corpse lists');
  mailbox.poll();
  for (const pick of selected) {
    const inspect = mailbox.operations().find((op) => op.sequence === pick.revision);
    const parsed = parseWorkerResult('inspect', inspect && `${inspect.sequence} ${inspect.result}\n`);
    assert.ok(inspect?.target === target.id && inspect.type === 'inspect' && parsed?.kind === 'list' &&
      parsed.rows.some(({ token, section }) => token === item.token && section === item.section), 'Missing native inspection evidence');
  }
  await wait('the selected native item on the exact corpse', () => observe()?.items.some(({ id, section }) => id === item.engineId && section === item.section));
  assert.ok(clients.every(inReach));
  assert.ok(!audit.after(mark).some((event) => event.type === 'claim'), 'A stock dialog submitted while the hold was active');
  for (const hold of holds) writeFileSync(hold, 'release');
  const winner = await wait('one stock-dialog acceptance and one rejection of the shared token', () => {
    const accepted = clients.filter((c) => readFile(c, 'loot-status.txt') === `accepted ${item.token}`);
    assert.ok(accepted.length < 2, 'Both clients accepted one stock token');
    return accepted.length === 1 && readFile(clients.find((c) => c !== accepted[0]), 'loot-status.txt') === `declined ${item.token}` && accepted[0];
  });
  const intents = audit.after(mark).filter((event) => event.type === 'claim');
  assert.ok(intents.length === 2 && clients.every(({ id }) => intents.some((event) =>
    event.player === id && event.target === target.id && event.token === item.token)), 'Both stock dialogs must submit the enrolled claim');
  const delivery = await wait('one real native client delivery', () => {
    const line = readFile(winner, 'loot-test.txt');
    if (!line) return;
    const [section, ok, before, after] = line.split(' ');
    assert.ok(section === item.section && ok === 'true' && +after - +before === item.count * Math.max(1, item.ammo),
      `Unexpected native stock delivery: ${line}`);
    return { before: +before, after: +after };
  });
  await wait('the exact native item to leave the corpse', () => {
    const sample = observe();
    return sample && !sample.alive && sample.items.every(({ id }) => id !== item.engineId);
  });
  mailbox.poll();
  const claims = mailbox.operations().filter((op) => op.sequence > prior && op.type === 'claim');
  const [claim] = claims;
  const reply = claim?.receiptReply ?? (claim && parseWorkerResult('claim', `${claim.sequence} ${claim.result}\n`));
  const { section, count, condition, ammo } = item;
  assert.ok(claims.length === 1 && claim.target === target.id && claim.item === item.token && reply?.kind === 'item');
  assert.deepEqual(reply.item, { section, count, condition, ammo });
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 250 });
  try {
    const rows = db.prepare(`SELECT r.id, r.character_id, r.section, r.count, r.condition, r.ammo, r.acknowledged, i.owner
      FROM loot_receipts r LEFT JOIN inventory_items i ON r.id = i.id AND r.section = i.section AND r.count = i.count
      AND r.condition = i.condition AND r.ammo = i.ammo`);
    const lots = db.prepare('SELECT count(*) AS total FROM inventory_items');
    const receipt = await wait('one acknowledged SQLite receipt and matching inventory lot', () => {
      const all = rows.all();
      assert.ok(all.length <= 1 && lots.get().total <= 1, 'A second SQLite receipt or stock lot appeared');
      const [r] = all;
      return r?.acknowledged === 1 && r;
    });
    assert.deepEqual({ ...receipt }, { id: receipt.id, character_id: winner.welcome.characterId, owner: winner.welcome.characterId,
      section, count, condition, ammo, acknowledged: 1 });
    assert.ok(clients.every((c) => c === winner || !readFile(c, 'loot-test.txt')), 'Losing client received a stock delivery');
    return { ...item, winner: winner.id, receipt: receipt.id, delivery, claim, intents };
  } finally { db.close(); }
}
