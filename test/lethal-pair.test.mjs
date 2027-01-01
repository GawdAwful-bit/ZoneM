import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createLethalPairDiscovery, observeLethalPairSimulation, runLethalPair,
  stageLethalPairObserver, verifyRenderedBurst } from '../harness/lethal-pair.mjs';
import { openWorld } from '../src/persistence.mjs';

const level = 'l01_escape';
const id = 'e71_101';
const section = 'sim_default_stalker_0';
const geometry = { nearestNode: (p) => p, clearShot: () => true, allows: () => true };
const row = (hp = 1) => ({ id, level, x: 0, y: 0, z: 0, hp, kind: 's', section, target: '-' });

function fixture(t, beforeRemove = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'zm-lethal-pair-'));
  t.after(() => {
    beforeRemove();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return root;
}

test('stages the existing read-only native probe only in a stopped disposable worker', (t) => {
  const root = fixture(t);
  assert.throws(() => stageLethalPairObserver(root), /private disposable/);
  writeFileSync(join(root, '.zonem-host'), 'fixture');
  writeFileSync(join(root, '.zonem-host.lock'), 'fixture');
  assert.throws(() => stageLethalPairObserver(root, { disposable: true }), /before starting/);
  rmSync(join(root, '.zonem-host.lock'));
  stageLethalPairObserver(root, { disposable: true });
  const script = readFileSync(join(root, 'gamedata', 'scripts', 'zonem_lethal_live.script'), 'utf8');
  assert.match(script, /npc_on_death_callback/);
  assert.throws(() => stageLethalPairObserver(root, { disposable: true }), { code: 'EEXIST' });
});

function discover(root) {
  const sample = (seq) => `${seq}\nn ${id} 0 0 0 0 1 s ${section} actors/model -\nEND\n`;
  const plan = createLethalPairDiscovery(root, geometry);
  writeFileSync(join(root, 'population-out.txt'), sample(1));
  assert.equal(plan(), undefined);
  assert.equal(plan(), undefined);
  writeFileSync(join(root, 'population-out.txt'), sample(2));
  return plan();
}

test('native attribution and two-command timing gates reject the wrong target, a fenced command and slow admissions', () => {
  const players = ['alpha', 'bravo'];
  const proxies = { alpha: 91, bravo: 92, keys: { alpha: 'one', bravo: 'two' } };
  const admissions = players.map((player, i) => ({ player, at: 20 + i * 5, target: id }));
  const commands = players.map((player, i) => ({ key: proxies.keys[player], target: id, result: i ? 'none' : 'hit' }));
  const before = { hits: [91, 92], terminalHits: [] };
  const after = { alive: false, hp: 0, deathTime: 100, deaths: [91], hits: [91, 92, 91], terminalHits: [91] };
  const args = { target: id, players, proxies, admissions, commands, before, after, sendSkewMs: 1 };
  assert.equal(verifyRenderedBurst(args).killer, 'alpha');
  assert.throws(() => verifyRenderedBurst({ ...args, commands: commands.slice(0, 1) }), /two distinct native/);
  assert.throws(() => verifyRenderedBurst({ ...args, admissions: [admissions[0], { ...admissions[1], target: 'other' }] }), /same target/);
  assert.throws(() => verifyRenderedBurst({ ...args, admissions: [admissions[0], { ...admissions[1], at: 121 }] }), /over 100 ms/);
  assert.throws(() => verifyRenderedBurst({ ...args, after: { ...after, deaths: [90] } }), /attributed/);
});

test('paired controller flow requires render, stock fire, two native commands and a single acknowledged loot delivery', async (t) => {
  let db;
  const root = fixture(t, () => db?.close());
  const plan = discover(root);
  assert.equal(plan.target.id, id);
  const dbPath = join(root, 'world.sqlite');
  db = new DatabaseSync(dbPath);
  const world = openWorld(db);
  const write = (dir, name, value) => writeFileSync(join(dir, name), value);
  const read = (dir, name) => existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '';
  const keys = ['1'.repeat(32), '2'.repeat(32)];
  const item = { token: 'i-77-1', section: 'bandage', count: 1, condition: 1, ammo: 0 };
  const clients = plan.lanes.map((pose) => {
    const dir = join(root, pose.id);
    mkdirSync(dir);
    write(dir, 'test.flag', '');
    const characterId = world.character(pose.id).id;
    world.checkpoint([{ pose, characterId }]);
    return { id: pose.id, dir, actor: { ...pose, command: 0 }, welcome: { worldId: world.worldId, characterId },
      native: { inventory: { weapon: 'wpn_pm', loaded: 8, pm: { ready: true, loaded: 8 } } }, scene: { rows: [row()] } };
  });
  const pending = [], hits = [], deaths = [];
  let displaced = false;
  let hp = 1, serial = 0, looted = false;
  const audit = observeLethalPairSimulation({
    shoot(pose, action, now, graph, contact) {
      assert.equal(graph, geometry);
      assert.equal(contact.authority.target, id);
      pending.push({ type: 'hit', c: clients.find((c) => c.id === pose.id) });
    },
    loot(pose, action) { assert.equal(action.id, id); },
  });
  for (const [index, c] of clients.entries()) {
    const other = clients[1 - index];
    c.render = { objects: [{ id: other.id }] };
    c.scene.peers = [{ id: other.id, shots: 0 }];
    c.bridge = { issue(action) {
      // This in-process fixture admits a request synchronously. Defer only
      // the fake engine work so unrelated disk flushes cannot skew admission.
      const admittedAt = performance.now();
      const seq = ++c.actor.command;
      if (action === 'testweapon') queueMicrotask(() => {
        const inv = c.native.inventory;
        inv.pm.loaded = --inv.loaded;
        world.loadouts.observe(c.welcome.characterId, { loaded: inv.loaded, reserve: 32, condition: 1 });
        other.scene.peers[0].shots++;
        audit.simulation.shoot(c.actor, { seq }, admittedAt, geometry, { authority: { target: id } });
        write(c.dir, 'weapon-test.txt', 'real fire confirmed by callback and magazine decrease');
      });
      else if (action === 'lootbody') pending.push({ type: 'inspect', c });
      else {
        assert.equal(action, 'aimnpc');
        if (!displaced) {
          displaced = true;
          c.scene.rows[0].x += 0.25;
        }
      }
      return seq;
    } };
    write(c.dir, 'aid-hint.txt', 'Search body (F)');
  }
  write(root, 'targets.txt', ['1', ...clients.map((c, i) => `${keys[i]} ${c.actor.x} ${c.actor.y} ${c.actor.z}`), 'END', ''].join('\n'));
  write(root, 'target-status.txt', keys.map((key, i) => `${key} ${91 + i} true 0 nil\n`).join(''));
  const timer = setInterval(() => {
    const op = pending.shift();
    if (op?.type === 'hit') {
      const author = clients.indexOf(op.c);
      write(root, 'commands.txt', `${++serial} hit ${id} wpn_pm 0 0 1 ${keys[author]}\n`);
      write(root, 'results.txt', `${serial} ${hp ? 'hit' : 'none'}\n`);
      if (hp) {
        hits.push(91 + author);
        hp = Math.max(0, +(hp - 0.36).toFixed(2));
        if (hp === 0) deaths.push(91 + author);
        for (const c of clients) c.scene.rows = [row(hp)];
      }
    } else if (op?.type === 'inspect') {
      const token = `${item.token},bandage,1,1,0`;
      write(root, 'commands.txt', `${++serial} inspect ${id} -\n`);
      write(root, 'results.txt', `${serial} list ${token}\n`);
      op.c.scene.body = { target: id, revision: serial, rows: [item] };
      write(op.c.dir, 'loot-status.txt', `selected ${item.token} bandage`);
    }
    if (!looted && clients.every((c) => read(c.dir, 'loot-wait.txt') === 'release')) {
      for (const c of clients) audit.simulation.loot(c.actor, { id, seq: 1, type: 'claim', token: item.token }, performance.now());
      const [winner, loser] = clients;
      const grant = { id: randomUUID(), section: 'bandage', count: 1, condition: 1, ammo: 0 };
      world.confirmLoot(winner.welcome.characterId, grant);
      world.loot.acknowledge(winner.welcome.characterId, [grant.id]);
      write(root, 'commands.txt', `${++serial} claim ${id} ${item.token}\n`);
      write(root, 'results.txt', `${serial} item bandage 1 1 0\n`);
      write(winner.dir, 'loot-test.txt', 'bandage true 0 1');
      write(winner.dir, 'loot-status.txt', `accepted ${item.token}`);
      write(loser.dir, 'loot-status.txt', `declined ${item.token}`);
      looted = true;
    }
    write(root, 'lethal-sample.txt', [`${Math.floor(performance.now())} 71 ${section} ${hp ? 1 : 0} ${hp.toFixed(6)} ${hp ? 0 : 100} 0`,
      ...hits.map((v) => `h ${v}`), ...deaths.map((v) => `d ${v}`), ...(!hp && !looted ? ['i 77 bandage'] : []), 'END', ''].join('\n'));
  }, 45);
  try {
    const report = await runLethalPair({ disposable: true, clients, plan, geometry, workerDir: root, dbPath, audit,
      stage: ({ phase }) => assert.equal(phase, 'shoot'), replicas: (c) => ({ local: 0, creatures: 0, online: 0, rows: c.scene.rows }),
      signal: AbortSignal.timeout(12000) });
    assert.equal(report.passed, true);
    assert.equal(report.aimResets, 1);
    assert.deepEqual(report.burst.magazine.map(({ before, after }) => [before, after]), [[7, 6], [7, 6]]);
    assert.deepEqual(report.death.commands.map(({ result }) => result), ['hit', 'none']);
    assert.equal(report.loot.engineId, 77);
    assert.equal(report.loot.winner, 'alpha');
    assert.ok(clients.every((c) => !existsSync(join(c.dir, 'loot-wait.txt'))));
  } finally { clearInterval(timer); }
});

test('paired discovery needs repeated accepted positions from a current managed squad lifetime',async t=>{
  const { openStoryWorld }=await import('../src/migration.mjs');
  const { openSquadAuthority }=await import('../src/squad-authority.mjs');
  const { observeManagedLethalPair }=await import('../harness/lethal-pair.mjs');
  const { attachSquadPopulation }=await import('../harness/squad-publication.mjs');
  const root=fixture(t), path=join(root,'world.sqlite'), worker=join(root,'worker');
  mkdirSync(worker);
  writeFileSync(join(worker,'.zonem-host'),'ZoneM host worker\n');
  const epoch='1'.repeat(29), group='a'.repeat(32), leader='b'.repeat(32), mate='c'.repeat(32);
  const authority=openSquadAuthority(path);
  const owner=authority.worker(level,worker);
  authority.register({id:group,commander:leader,members:[leader,mate]},owner);
  authority.close();
  const story=openStoryWorld(path,{squadTracking:true});
  const observed=observeManagedLethalPair(story.forWorker(level,worker,epoch).squadBinding);
  const replica=attachSquadPopulation({forWorker:()=>observed.squadBinding},owner);
  const sample=(seq,tagged=true)=>[
    seq+' squad-v1 '+epoch,
    'n e11_1 33 0 0 0 1 s '+section+' actors/model - squad=-',
    'n '+id+' 0 0 0 0 1 s '+section+' actors/model - squad='+(tagged?[group,leader,leader,leader+','+mate].join(':'):'-'),
    'END',''].join('\n');
  try {
    for (const i of [1,2,3]) {
      assert.ok(replica.ingest(sample(i,i===3),i));
      assert.equal(observed.discover(geometry,i),undefined);
    }
    assert.equal(replica.ingest(sample(3),4),false);
    assert.equal(observed.discover(geometry,4),undefined);
    assert.ok(replica.ingest(sample(4),5));
    const plan=observed.discover(geometry,5);
    assert.equal(plan.target.id,id);
    assert.equal(plan.target.storyKey,'squad:'+group+':'+leader);
    assert.equal(plan.lanes.length,2);
    assert.equal(observed.discover(geometry,6),undefined);
  } finally {replica.close();story.close()}
});
