import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { attachSquadPopulation } from '../harness/squad-publication.mjs';
import { openSquadAuthority, squadCheckpointSeal } from '../src/squad-authority.mjs';
import { createSquadPublication } from '../src/squad-publication.mjs';

const cordon = 'l01_escape', garbage = 'l02_garbage', bar = 'l05_bar';
const tag = (value) => value.repeat(32);
const epoch = (value) => String(value).padStart(29, '0');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const intact = { id: tag('1'), commander: tag('2'), members: [tag('2'), tag('3')] };
const casualty = { id: tag('4'), commander: tag('5'), members: [tag('5'), tag('6')] };
const outsider = { id: tag('7'), commander: tag('8'), members: [tag('8'), tag('9')] };

function artifacts(level, label) {
  const native = `${label} ALife fixture`, marshal = `${label} Marshal fixture`;
  return { native, marshal, generation: { stem: `zonem_${level}_${hash(label).slice(0, 32)}`, native: hash(native), marshal: hash(marshal) } };
}

function stage(proof, { native, marshal }) {
  const { root, worker, epoch: boot, generation } = proof;
  const app = join(root, 'appdata'), zonem = join(app, 'zonem'), saves = join(app, 'zonem_saves');
  for (const path of [zonem, saves]) mkdirSync(path, { recursive: true });
  writeFileSync(join(zonem, 'worker-epoch.txt'), `${boot}\n`);
  writeFileSync(join(zonem, 'worker-level.txt'), `${worker.level}\n`);
  writeFileSync(join(saves, `${generation.stem}.scop`), native);
  writeFileSync(join(saves, `${generation.stem}.scoc`), marshal);
  writeFileSync(join(saves, `zonem-${worker.level}.json`), JSON.stringify({ version: 1, level: worker.level, stem: generation.stem,
    size: Buffer.byteLength(native), sha256: generation.native,
    companion: { size: Buffer.byteLength(marshal), sha256: generation.marshal } }));
  writeFileSync(join(root, '.zonem-host.lock'), squadCheckpointSeal(proof), { flag: 'wx' });
}

function fixture(t) {
  const temp = realpathSync(tmpdir());
  const root = mkdtempSync(join(temp, 'zonem-world-checkpoint-'));
  const path = join(root, 'squads.sqlite');
  const resources = [];
  const connect = () => { const db = openSquadAuthority(path); resources.push(db); return db; };
  const raw = () => { const db = new DatabaseSync(path); resources.push(db); return db; };
  const primary = connect(), rival = connect();
  t.after(() => {
    for (const db of resources.reverse()) db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const provision = (name) => {
    const directory = join(root, name);
    mkdirSync(directory);
    writeFileSync(join(directory, '.zonem-host'), 'ZoneM host worker\n');
    return directory;
  };
  const sourceRoot = provision('cordon');
  const worker = primary.worker(cordon, sourceRoot);
  primary.register(intact, worker);
  primary.register(casualty, worker);
  primary.observeRoster(casualty.id, worker, [casualty.commander]);
  const sealed = artifacts(cordon, 'source');
  const source = { state: 'retired', worker, root: sourceRoot, epoch: epoch(1), generation: sealed.generation, squads: [
    { squad: intact, revision: 1, dead: [], evidence: hash('first stock squad outcome') },
    { squad: casualty, revision: 2, dead: [casualty.commander], evidence: hash('second stock squad outcome') },
  ] };
  stage(source, sealed);
  const reserve = (targetRoot, level = garbage) => primary.reserveCheckpointDestination({ source, level, root: targetRoot });
  const target = (name) => {
    const root = provision(name), worker = reserve(root);
    assert.equal(worker?.level, garbage);
    const boot = epoch(2), staged = artifacts(garbage, name);
    const frame = (sequence) => ({ sequence, epoch: boot, squads: structuredClone(source.squads).map(({ squad, dead, evidence }) => ({ squad, dead, evidence })) });
    const destination = { state: 'verified-cold', worker, root, epoch: boot, generation: staged.generation,
      origin: sealed.generation, first: frame(10), last: frame(11) };
    stage(destination, staged);
    return destination;
  };
  const original = () => {
    assert.equal(rival.revision(intact.id, worker), 1);
    assert.equal(rival.revision(casualty.id, worker), 2);
    assert.deepEqual([...rival.observeRoster(casualty.id, worker, []).dead], [casualty.commander]);
  };
  return { primary, rival, connect, raw, provision, reserve, source, target, original };
}

test('moves the entire sealed world and fences cached publishers on another connection', async (t) => {
  const { primary, rival, connect, raw, source, target } = fixture(t);
  const destination = target('receiver'), competitor = target('contender');
  const gate = createSquadPublication({ authority: rival });
  const old = attachSquadPopulation(gate, { ...source.worker, epoch: source.epoch });
  const cold = attachSquadPopulation(gate, { ...destination.worker, epoch: destination.epoch });
  t.after(old.close);
  t.after(cold.close);
  const population = (seq, boot) => `${seq} squad-v1 ${boot}\n` +
    `n alive 0 0 2 0 1 s stock actors/model - squad=${intact.id}:${intact.commander}:${intact.commander}:${intact.members.join(',')}\n` +
    `n corpse 0 0 2 0 0 s stock actors/model - squad=${casualty.id}:${casualty.commander}:dead\nEND\n`;
  assert.equal(old.ingest(population(1, source.epoch), 1), true);
  assert.ok(old.get('alive', 1));
  assert.ok(old.get('corpse', 1));
  assert.equal(cold.ingest(population(1, destination.epoch), 1), true);
  assert.equal(cold.get('alive', 1), undefined);

  const attempts = await Promise.all([primary.adoptWorldCheckpoint({ source, destination }), rival.adoptWorldCheckpoint({ source, destination })]);
  assert.equal(attempts.filter(Boolean).length, 1);
  assert.equal(old.get('alive', 2), undefined);
  assert.equal(old.get('corpse', 2), undefined);
  assert.equal(cold.get('alive', 2), undefined);
  assert.equal(cold.ingest(population(2, destination.epoch), 2), true);
  assert.ok(cold.get('alive', 2));
  assert.ok(cold.get('corpse', 2));
  assert.equal(old.ingest(population(2, source.epoch), 2), true);
  assert.equal(old.get('corpse', 2), undefined);
  assert.equal(await rival.adoptWorldCheckpoint({ source, destination: competitor }), false);
  assert.equal(await rival.adoptWorldCheckpoint({ source, destination }), false);
  assert.equal(rival.observeRoster(intact.id, source.worker, [intact.commander]), undefined);
  assert.throws(() => rival.register(outsider, source.worker), /reserved or retired/);
  assert.throws(() => rival.register(outsider, competitor.worker), /reserved or retired/);
  assert.equal(rival.begin(intact.id, { source: destination.worker, destination: source.worker, expectedRevision: 2,
    checkpoint: hash('stale return') }), undefined);

  const reopened = connect();
  assert.equal(reopened.revision(intact.id, destination.worker), 2);
  assert.equal(reopened.revision(casualty.id, destination.worker), 3);
  assert.deepEqual([...reopened.observeRoster(intact.id, destination.worker, []).dead], []);
  assert.deepEqual([...reopened.observeRoster(casualty.id, destination.worker, []).dead], [casualty.commander]);
  const disk = raw();
  const { source_native, source_marshal, destination_native, destination_marshal } = disk.prepare('SELECT * FROM squad_world_checkpoint_moves').get();
  assert.deepEqual([source_native, source_marshal, destination_native, destination_marshal],
    [source.generation.native, source.generation.marshal, destination.generation.native, destination.generation.marshal]);
  assert.deepEqual(disk.prepare('SELECT squad_id, revision, dead FROM squad_world_checkpoint_squads ORDER BY squad_id').all()
    .map((row) => [row.squad_id, row.revision, JSON.parse(row.dead)]), [[intact.id, 2, []], [casualty.id, 3, [casualty.commander]]]);
});

test('refuses partial sets, death changes, drift, unsealed workers and divergent generations', async (t) => {
  const { rival, source, target, original } = fixture(t);
  const destination = target('receiver');
  const attempt = async (edit) => {
    const proof = structuredClone({ source, destination });
    edit(proof.source, proof.destination);
    assert.equal(await rival.adoptWorldCheckpoint(proof), false);
    original();
    assert.equal(rival.revision(intact.id, destination.worker), undefined);
  };
  for (const edit of [
    (from) => { from.state = 'running'; },
    (from) => { from.squads.pop(); },
    (from) => { from.squads[1].dead = [casualty.members[1]]; },
    (from) => { from.squads[0].revision++; },
    (from) => { from.epoch = epoch(9); },
    (_, to) => { to.first.squads.pop(); },
    (_, to) => { to.last.squads[0] = to.last.squads[1]; },
    (_, to) => { to.first.squads[0].evidence = hash('old first observation'); },
    (_, to) => { to.last.squads[1].dead = []; },
    (_, to) => { to.last.squads[1].squad.commander = casualty.members[1]; },
    (_, to) => { to.last.sequence = to.first.sequence; },
    (_, to) => { to.last.epoch = epoch(3); },
    (_, to) => { to.origin.marshal = hash('unrelated origin'); },
    (_, to) => { to.generation.marshal = hash('unrelated target'); },
  ]) await attempt(edit);
  const lock = join(source.root, '.zonem-host.lock');
  writeFileSync(lock, '');
  await attempt(() => {});
  writeFileSync(lock, squadCheckpointSeal(source));
  const scriptSave = join(destination.root, 'appdata', 'zonem_saves', destination.generation.stem + '.scoc');
  writeFileSync(scriptSave, 'receiver Marshal fixturE');
  await attempt(() => {});
  writeFileSync(scriptSave, 'receiver Marshal fixture');
  const manifest = join(destination.root, 'appdata', 'zonem_saves', `zonem-${garbage}.json`);
  writeFileSync(manifest, '{}');
  await attempt(() => {});
});

test('a previously used or independently provisioned world cannot be substituted for a reserved receiver', async (t) => {
  const { primary, rival, source, target, provision, reserve, original } = fixture(t);
  const destination = target('receiver');
  const independentRoot = provision('independent');
  mkdirSync(join(independentRoot, 'appdata'));
  assert.equal(reserve(independentRoot), undefined);
  const knownRoot = provision('known');
  const known = rival.worker(garbage, knownRoot);
  assert.equal(reserve(knownRoot), undefined);
  assert.equal(reserve(destination.root), undefined);
  assert.throws(() => rival.register(outsider, destination.worker), /reserved or retired/);
  primary.register(outsider, known);
  assert.equal(rival.begin(outsider.id, { source: known, destination: { ...destination.worker, level: bar },
    expectedRevision: 1, checkpoint: hash('try indirect enrollment') }), undefined);
  assert.equal(await primary.adoptWorldCheckpoint({ source, destination: { ...destination, worker: known, root: knownRoot } }), false);
  assert.equal(await primary.adoptWorldCheckpoint({ source, destination: { ...destination, root: knownRoot } }), false);
  original();
});

test('a competing enrollment or lease invalidates the complete source set', async (t) => {
  const { primary, rival, source, target, provision, original } = fixture(t);
  const destination = target('receiver');
  const extra = rival.worker(bar, provision('external'));
  rival.register(outsider, extra);
  const options = { source: extra, expectedRevision: 1, destination: source.worker, checkpoint: hash('incoming lease') };
  const lease = rival.begin(outsider.id, options);
  assert.ok(lease);
  assert.equal(await primary.adoptWorldCheckpoint({ source, destination }), false);
  original();
  assert.equal(rival.reconcile(outsider.id, lease, {
    source: { worker: extra, state: 'retired', lease, squad: outsider, checkpoint: options.checkpoint },
    destination: { worker: source.worker, state: 'staged', lease, squad: outsider, checkpoint: options.checkpoint },
  }), true);
  assert.equal(await primary.adoptWorldCheckpoint({ source, destination }), false);
  assert.equal(rival.revision(outsider.id, source.worker), 2);
  original();
});

test('a competing casualty revision cannot be overwritten by the verified cold roster', async (t) => {
  const { primary, rival, source, target } = fixture(t);
  const destination = target('receiver');
  const cuttingOver = primary.adoptWorldCheckpoint({ source, destination });
  assert.equal(rival.observeRoster(casualty.id, source.worker, [casualty.members[1]]).revision, 3);
  assert.equal(await cuttingOver, false);
  assert.equal(primary.revision(intact.id, source.worker), 1);
  assert.deepEqual([...primary.observeRoster(casualty.id, source.worker, []).dead], casualty.members);
  assert.equal(primary.revision(casualty.id, destination.worker), undefined);
});

test('an entirely dead tracked squad is still required in both cold observations', async (t) => {
  const { primary, rival, source, target } = fixture(t);
  primary.register(outsider, source.worker);
  primary.observeRoster(outsider.id, source.worker, outsider.members);
  source.squads.push({ squad: outsider, revision: 2, dead: outsider.members, evidence: hash('fully retired stock roster') });
  const destination = target('receiver');
  const partial = structuredClone(destination);
  partial.last.squads.pop();
  assert.equal(await primary.adoptWorldCheckpoint({ source, destination: partial }), false);
  assert.equal(rival.revision(outsider.id, source.worker), 2);
  assert.equal(await primary.adoptWorldCheckpoint({ source, destination }), true);
  assert.deepEqual([...rival.observeRoster(outsider.id, destination.worker, []).dead], outsider.members);
  assert.equal(rival.revision(outsider.id, destination.worker), 3);
});

test('two fresh descendants competing from reopened connections leave one complete winner', async (t) => {
  const { primary, connect, source, target } = fixture(t);
  const candidates = [target('cold-a'), target('cold-b')];
  const connections = [connect(), connect()];
  const results = await Promise.all(candidates.map((destination, index) => connections[index].adoptWorldCheckpoint({ source, destination })));
  assert.equal(results.filter(Boolean).length, 1);
  const [winner] = candidates.filter((_, index) => results[index]);
  const [loser] = candidates.filter((_, index) => !results[index]);
  assert.equal(primary.revision(intact.id, winner.worker), 2);
  assert.equal(primary.revision(casualty.id, winner.worker), 3);
  for (const squad of [intact, casualty]) assert.equal(primary.revision(squad.id, loser.worker), undefined);
  assert.throws(() => primary.register(outsider, loser.worker), /reserved or retired/);
});

test('rolls back the batch and its evidence if the second ownership write fails', async (t) => {
  const { primary, rival, raw, source, target, original } = fixture(t);
  const destination = target('receiver');
  const sql = raw();
  sql.exec(`CREATE TRIGGER inject_checkpoint_failure BEFORE UPDATE OF owner_world ON squad_authority
    WHEN OLD.id = '${casualty.id}' BEGIN SELECT RAISE(ABORT, 'injected second ownership failure'); END;`);
  await assert.rejects(primary.adoptWorldCheckpoint({ source, destination }), /injected second ownership failure/);
  original();
  assert.equal(rival.revision(intact.id, destination.worker), undefined);
  for (const table of ['squad_world_checkpoint_moves', 'squad_world_checkpoint_squads'])
    assert.equal(sql.prepare(`SELECT count(*) AS total FROM ${table}`).get().total, 0);
  sql.exec('DROP TRIGGER inject_checkpoint_failure;');
  assert.equal(await rival.adoptWorldCheckpoint({ source, destination }), true);
  assert.equal(primary.revision(casualty.id, destination.worker), 3);
});
