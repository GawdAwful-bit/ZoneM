import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { squadCheckpointSeal } from '../src/squad-authority.mjs';
import { deriveSquadSeedReplay } from './squad-seed-replay.mjs';
import { createPopulation } from '../src/population.mjs';

const local = fileURLToPath(new URL('../.local/', import.meta.url));
const home = 'l02_garbage', target = 'k01_darkscape';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const tag = /^[0-9a-f]{32}$/;
const boot = /^[0-9]{29}$/;
const token = /^[A-Za-z0-9_.-]{1,96}$/;
const integer = /^[0-9]{1,16}$/;
const nativeId = value => Number.isInteger(value) && value > 0 && value < 65535;
const nativeToken = value => typeof value === 'string' && token.test(value);
const mailbox = (dir, item) => join(dir, `squad-seed-native-${item}.txt`);
const requireEvidence = (ok, message) => { if (!ok) throw Error(message); };
const entry = path => lstatSync(path, { throwIfNoEntry: false });

function bounded(path, limit) {
  const stat = entry(path);
  requireEvidence(stat?.isFile() && stat.size > 0 && stat.size <= limit && relative(realpathSync(path), path) === '', 'Invalid native seed artifact');
  const bytes = readFileSync(path);
  requireEvidence(bytes.length === stat.size, 'Native seed artifact changed while reading');
  return bytes;
}

export function planNativeSeed(report) {
  const proof = deriveSquadSeedReplay(report);
  const groups = [report.original, report.cohort.original].map(({ squad, members, tag: group }, index) => ({
    id: squad.id, name: squad.name, section: squad.section, map: squad.map, tag: group,
    commander: index === 0 ? proof.currentCommander : squad.leaderId, living: index === 0 ? 2 : 3,
    members: members.map(({ id, name, section }) => ({ id, name, section,
      tag: proof.cohorts[index].roster.find(row => row.engineId === id).member, alive: id !== proof.deadId })),
  }));
  requireEvidence(groups[0].map === target && groups[1].map !== target && groups.every(group => nativeId(group.id) &&
    [group.name, group.section, group.map].every(nativeToken) && group.members.every(row =>
      nativeId(row.id) && nativeToken(row.name) && nativeToken(row.section))), 'Expected the archived Darkscape primary and disjoint intact cohort');
  return { groups, generation: proof.destination.generation, deadId: proof.deadId };
}

function lua(value) {
  if (Array.isArray(value)) return `{${value.map(lua).join(',')}}`;
  if (typeof value === 'object') return `{${Object.entries(value).map(([name, item]) => `${name}=${lua(item)}`).join(',')}}`;
  requireEvidence(typeof value !== 'string' || token.test(value), 'Invalid Lua literal in private seed specification');
  return JSON.stringify(value);
}

export function renderNativeSeed(plan, { run, mode, restore = false }) {
  requireEvidence(tag.test(run) && ['bridge', 'observe'].includes(mode) && typeof restore === 'boolean' && (!restore || mode === 'observe'),
    'Invalid scoped native seed driver');
  const source = readFileSync(new URL('squad-seed-native.script', import.meta.url), 'utf8');
  return source.replace('__SEED_NATIVE_SPEC__', lua({ run, mode, restore, groups: plan.groups, stem: `zonem_${target}_${run}` }));
}

export function parseNativeSeedReceipt(text, plan, run, epoch) {
  if (typeof text !== 'string' || text.length > 4096 || !text.endsWith('\nEND\n')) return;
  const [header, ...lines] = text.slice(0, -5).split('\n');
  const [id, stamp, sequence, level, actor, missing, exported, extra] = header.split(' ');
  const roster = plan.groups.flatMap(group => group.members);
  if (!tag.test(run) || !boot.test(epoch) || id !== run || stamp !== epoch || !integer.test(sequence) ||
      !Number.isSafeInteger(Number(sequence)) || Number(sequence) < 1 || ![home, target].includes(level) ||
      !integer.test(actor) || Number(actor) > 65534 || roster.some(row => row.id === Number(actor)) ||
      !/^[0-8]$/.test(missing) || !/^[01]$/.test(exported) || extra !== undefined || lines.length !== roster.length) return;
  const members = lines.map((line, i) => {
    const [type, slot, alive, online, bound, lifetime, trailing] = line.split(' ');
    const row = roster[i];
    if (type !== 'm' || slot !== String(row.id) || alive !== (row.alive ? '1' : '0') || !/^[01]$/.test(online) ||
        !/^[01]$/.test(bound) || !(lifetime === '-' || (lifetime?.length <= 64 && new RegExp(`^e${row.id}_[0-9]+$`).test(lifetime))) ||
        trailing !== undefined) return;
    return { id: row.id, alive: row.alive, online: online === '1', bound: bound === '1', lifetime };
  });
  if (!members.every(Boolean) || members.filter(row => !row.bound).length > Number(missing)) return;
  return { sequence: Number(sequence), level, actor: Number(actor), missing: Number(missing), exported: exported === '1', members };
}

export function checkNativeSeedRows(text, plan, receipt, epoch, canonical) {
  if (typeof text !== 'string' || text.length > 2 * 1024 * 1024 || !text.endsWith('\nEND\n') || receipt?.level !== target || !boot.test(epoch)) return;
  const [header, ...rows] = text.slice(0, -5).split('\n');
  const [raw, protocol, stamp, extra] = header.split(' ');
  if (!integer.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < 1 || protocol !== 'squad-v1' || stamp !== epoch || extra !== undefined) return;
  const stripped = [], seen = new Map();
  for (const row of rows) {
    const split = row.lastIndexOf(' squad=');
    if (split < 1) return;
    const line = row.slice(0, split), fields = line.split(/[ \t]+/);
    const native = /^e([0-9]{1,5})_[0-9]+$/.exec(fields[1]);
    if (!native || seen.has(Number(native[1]))) return;
    seen.set(Number(native[1]), { fields, claim: row.slice(split + 7) });
    stripped.push(line);
  }
  if (!createPopulation(target).ingest(`${raw}\n${stripped.join('\n')}\nEND\n`, 1)) return;
  const first = plan.groups[0];
  const commander = first.members.find(row => row.id === first.commander).tag;
  const live = first.members.filter(row => row.alive).map(row => row.tag).sort().join(',');
  const evidence = [];
  for (const row of first.members) {
    const sample = receipt.members.find(member => member.id === row.id), candidate = seen.get(row.id);
    if (!sample?.online || sample.lifetime === '-' || !candidate || candidate.fields[1] !== sample.lifetime ||
        candidate.fields[7] !== 's' || candidate.fields[8] !== row.section || (Number(candidate.fields[6]) > 0) !== row.alive) return;
    const expected = `${first.tag}:${row.tag}:${row.alive ? `${commander}:${live}` : 'dead'}`;
    if (canonical && (candidate.claim !== expected || !sample.bound)) return;
    if (!canonical && !['-', '?', expected].includes(candidate.claim) && !/^\?:(?:-|[0-9a-f]{32}):(?:-|[0-9a-f]{32})$/.test(candidate.claim)) return;
    evidence.push({ engineId: row.id, lifetime: sample.lifetime, alive: row.alive, claim: candidate.claim });
  }
  return { sequence: Number(raw), evidence };
}

function within(root, directory) {
  const path = relative(root, directory);
  return path !== '' && !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}

function workRoot(source, work) {
  const requested = resolve(work), parent = dirname(requested);
  const path = join(realpathSync(parent), relative(parent, requested));
  requireEvidence(within(realpathSync(local), path) && path !== source && !within(source, path) && !within(path, source),
    'Use a fresh work path separate from the archive under .local');
  return path;
}

function stageSave(source, worker, level, stem, expected) {
  const output = join(worker, 'appdata', 'zonem_saves');
  mkdirSync(output, { recursive: true });
  const files = ['.scop', '.scoc'].map((extension, i) => {
    const bytes = bounded(join(source, stem + extension), 16 * 1024 * 1024);
    const sha256 = hash(bytes);
    requireEvidence(!expected || sha256 === expected[i], 'Archived owner generation fingerprint mismatch');
    writeFileSync(join(output, stem + extension), bytes, { flag: 'wx', mode: 0o600 });
    return { size: bytes.length, sha256 };
  });
  writeFileSync(join(output, `zonem-${level}.json`), JSON.stringify({ version: 1, level, stem, ...files[0], companion: files[1] }) + '\n', { flag: 'wx' });
}

function stageWorker(game, path, plan, options) {
  provisionWorker(game, path);
  const scripts = join(path, 'gamedata', 'scripts');
  mkdirSync(scripts, { recursive: true });
  writeFileSync(join(scripts, 'zonem_squad_seed_native.script'), renderNativeSeed(plan, options), { flag: 'wx' });
}

function verifyArchiveAuthority(source, root, plan) {
  const archive = JSON.parse(bounded(join(source, 'report.json'), 1024 * 1024));
  const proof = deriveSquadSeedReplay(archive), owner = proof.destination.worker;
  const prior = proof.source, adopted = proof.destination;
  const retiredRoot = join(source, 'cordon-worker'), ownerRoot = join(source, 'owner-descendant', 'garbage-worker');
  requireEvidence(isDeepStrictEqual(planNativeSeed(archive), plan) && relative(prior.root, retiredRoot) === '' &&
    relative(adopted.root, ownerRoot) === '' && !entry(join(ownerRoot, '.zonem-host.lock')) &&
    bounded(join(retiredRoot, '.zonem-host.lock'), 512).toString() === squadCheckpointSeal(prior), 'Archived owner proof or worker seal differs');
  const path = join(source, 'casualty-authority.sqlite');
  const closed = () => requireEvidence(entry(path)?.nlink === 1 && !['-shm', '-wal', '-journal'].some(ext => entry(path + ext)),
    'Use a private closed archive database');
  closed();
  const bytes = bounded(path, 4 * 1024 * 1024), copied = join(root, 'archive-authority.sqlite');
  writeFileSync(copied, bytes, { flag: 'wx', mode: 0o600 });
  const db = new DatabaseSync(copied, { readOnly: true });
  try {
    const worker = lstatSync(ownerRoot, { bigint: true });
    const directory = [worker.dev, worker.ino, worker.birthtimeNs].join(':');
    const known = db.prepare('SELECT level, directory FROM squad_workers WHERE world = ?').get(owner.world);
    const move = db.prepare('SELECT * FROM squad_world_checkpoint_moves WHERE destination_world = ?').get(owner.world);
    requireEvidence(worker.isDirectory() && known?.level === home && known.directory === directory && move?.source_world === prior.worker.world &&
      move.source_stem === prior.generation.stem && move.source_native === prior.generation.native && move.source_marshal === prior.generation.marshal &&
      move.destination_stem === plan.generation.stem && move.destination_native === plan.generation.native && move.destination_marshal === plan.generation.marshal &&
      move.source_epoch === prior.epoch && move.destination_epoch === adopted.epoch && move.first_seq === adopted.first.sequence &&
      move.last_seq === adopted.last.sequence, 'Copied SQLite did not certify this archived native owner');
    const squads = db.prepare('SELECT * FROM squad_authority').all();
    const moved = db.prepare('SELECT * FROM squad_world_checkpoint_squads WHERE source_world = ? AND squad_id = ?');
    const deaths = db.prepare('SELECT member_id FROM squad_deaths WHERE squad_id = ? ORDER BY member_id');
    requireEvidence(squads.length === 2 && prior.squads.every(sourceSquad => {
      const { squad, revision, dead, evidence } = sourceSquad;
      const saved = squads.find(row => row.id === squad.id), record = moved.get(prior.worker.world, squad.id);
      const roster = saved && JSON.parse(saved.roster);
      return saved?.owner_world === owner.world && saved.owner_level === home && saved.revision === revision + 1 && saved.lease === null &&
        roster?.id === squad.id && roster.commander === squad.commander && isDeepStrictEqual([...roster.members].sort(), [...squad.members].sort()) &&
        record?.revision === saved.revision && record.evidence === evidence && isDeepStrictEqual(JSON.parse(record.dead), [...dead].sort()) &&
        isDeepStrictEqual(deaths.all(squad.id).map(row => row.member_id), [...dead].sort());
    }), 'Copied SQLite owner, roster or casualty does not match the archive evidence');
  } finally { db.close(); }
  closed();
  requireEvidence(hash(bounded(path, 4 * 1024 * 1024)) === hash(bytes), 'Archived authority database changed during verification');
  for (const [extension, sha256] of [['.scop', plan.generation.native], ['.scoc', plan.generation.marshal]]) {
    const saved = join(ownerRoot, 'appdata', 'zonem_saves', plan.generation.stem + extension);
    requireEvidence(hash(bounded(saved, 16 * 1024 * 1024)) === sha256, 'Archived owner generation fingerprint mismatch');
  }
  return hash(bytes);
}

function readLive(path, limit) {
  try {
    const stat = entry(path);
    if (!stat || !stat.size) return;
    requireEvidence(stat.isFile() && stat.size <= limit && relative(realpathSync(path), path) === '', 'Invalid live native seed receipt');
    const text = readFileSync(path, 'ascii');
    if (text.length === stat.size && text.endsWith('\n')) return text;
  }
  catch (error) { if (!['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error; }
}

function observer(host, plan, run, timeout, signal) {
  const epoch = host.squadEpoch, scope = `${run} ${epoch}`;
  requireEvidence(boot.test(epoch), 'Worker did not enable managed squad publication');
  writeFileSync(mailbox(host.dir, 'arm'), scope + '\n', { flag: 'wx' });
  return {
    epoch, scope,
    command(value) { writeFileSync(mailbox(host.dir, 'command'), `${scope} ${value}\n`); },
    async wait(label, predicate) {
      const until = performance.now() + timeout;
      while (performance.now() < until) {
        signal.throwIfAborted();
        const failure = readLive(mailbox(host.dir, 'error'), 256);
        if (failure?.startsWith(run + ' ') || entry(join(host.dir, 'worker-error.txt')))
          throw Error(`Native sidecar or worker failed during ${label}`);
        if (host.child.exitCode !== null || host.child.signalCode !== null) throw Error(`Worker exited before ${label}`);
        const receipt = parseNativeSeedReceipt(readLive(mailbox(host.dir, 'out'), 4096), plan, run, epoch);
        const result = receipt && predicate(receipt);
        if (result) return result;
        await delay(125, undefined, { signal });
      }
      throw Error(`Timed out awaiting ${label}`);
    },
  };
}

async function managed(host, callback, abort = undefined) {
  let failure, result;
  try { result = await callback(); }
  catch (error) {
    failure = error;
    if (abort) {
      try { abort(); } catch (cause) { failure = new AggregateError([error, cause], error.message); }
    }
  }
  try {
    await host.stop();
    requireEvidence(host.child.exitCode === 0 && host.child.signalCode === null, 'Native worker shutdown was unclean');
  } catch (error) {
    if (!failure) throw error;
    throw new AggregateError([failure, error], `${failure.message}. Cleanup: ${error.message}`);
  }
  if (failure) throw failure;
  return result;
}

async function runNative({ source, game, work, timeout, restore, signal, plan }) {
  const root = workRoot(source, work);
  requireEvidence(process.platform === 'win32' && within(realpathSync(local), game) && game !== root && !within(game, root) && !within(root, game) &&
    source !== game && !within(source, game) && !within(game, source), 'Use separate closed archive, Game and fresh work paths within .local on Windows');
  mkdirSync(root);
  const report = { outcome: 'failed', restoreBindings: restore, scope: 'private-native-worker-rows', authorityAdmission: 'not-attempted' };
  const run = randomBytes(16).toString('hex');
  const bridge = join(root, 'bridge'), receiver = join(root, 'darkscape');
  try {
    report.archiveDatabase = verifyArchiveAuthority(source, root, plan);
    stageWorker(game, bridge, plan, { run, mode: 'bridge' });
    const manifest = plan.generation;
    stageSave(join(source, 'owner-descendant', 'garbage-worker', 'appdata', 'zonem_saves'), bridge, home, manifest.stem, [manifest.native, manifest.marshal]);
    signal.throwIfAborted();
    const from = await startWorker(bridge, { level: home, persist: true, squadTracking: true });
    report.bridge = await managed(from, async () => {
      const bridgeProbe = observer(from, plan, run, timeout, signal);
      const original = await bridgeProbe.wait('verified Garbage cohort', row => row.level === home && row);
      const next = await bridgeProbe.wait('advancing Garbage cohort', row => row.level === home && row.actor === original.actor && row.sequence > original.sequence && row);
      bridgeProbe.command('hop');
      await bridgeProbe.wait('native Darkscape arrival', row => row.level === target && row.actor === original.actor);
      bridgeProbe.command('export');
      const exported = await bridgeProbe.wait('native Darkscape checkpoint', row => row.level === target && row.actor === original.actor && row.exported && row);
      bridgeProbe.command('return');
      const returned = await bridgeProbe.wait('Garbage return', row => row.level === home && row.actor === original.actor && row);
      return { epoch: bridgeProbe.epoch, actor: original.actor, original: next, exported, returned };
    }, () => writeFileSync(mailbox(from.dir, 'quit'), `${run} ${from.squadEpoch}\n`, { flag: 'wx' }));

    stageWorker(game, receiver, plan, { run, mode: 'observe', restore });
    stageSave(join(bridge, 'appdata', 'zonem_saves'), receiver, target, `zonem_${target}_${run}`);
    signal.throwIfAborted();
    const host = await startWorker(receiver, { level: target, persist: true, squadTracking: true });
    report.native = await managed(host, async () => {
      const probe = observer(host, plan, run, timeout, signal);
      const ready = row => row.level === target && row.actor === report.bridge.actor && plan.groups[0].members.every(member =>
        row.members.some(sample => sample.id === member.id && sample.online && sample.lifetime !== '-'));
      const first = await probe.wait('online native survivors and detached corpse', row => ready(row) && row);
      const second = await probe.wait('advancing native bindings', row => ready(row) && row.sequence > first.sequence && row);
      report.initialNative = { epoch: probe.epoch, receipt: second };
      const restoring = restore && second.missing > 0;
      if (restoring) probe.command('restore');
      const canonical = restore || plan.groups[0].members.every(member => second.members.some(row => row.id === member.id && row.bound));
      const populationPath = join(host.dir, 'population-out.txt');
      let seen = 0;
      const snapshots = [];
      for (let count = 0; count < 2; count++) {
        const result = await probe.wait('matching managed squad-v1 population', row => {
          if (!ready(row) || (restoring && (row.missing !== 0 || readLive(mailbox(host.dir, 'restore'), 128) !== probe.scope + '\n'))) return;
          const text = readLive(populationPath, 2 * 1024 * 1024);
          const population = checkNativeSeedRows(text, plan, row, probe.epoch, canonical);
          if (population && population.sequence > seen && row.sequence > (snapshots.at(-1)?.observerSequence ?? 0))
            return { text, ...population, observerSequence: row.sequence, members: row.members };
        });
        seen = result.sequence;
        writeFileSync(join(root, `population-native-${count + 1}.txt`), result.text, { flag: 'wx' });
        const { text, ...evidence } = result;
        snapshots.push(evidence);
      }
      return { epoch: probe.epoch, canonical, initiallyMissing: second.missing, snapshots };
    });
    report.outcome = report.native.canonical ? 'canonical-native-rows-observed' : 'native-rows-observed-without-canonical-bindings';
  } catch (error) {
    report.error = error.message;
  } finally { writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' }); }
  return report;
}

if (import.meta.main) {
  const control = new AbortController();
  const cancel = () => control.abort(Error('Native squad seed trial interrupted'));
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    const { values } = parseArgs({ options: { live: { type: 'boolean' }, verify: { type: 'boolean' }, source: { type: 'string' }, game: { type: 'string' }, work: { type: 'string' },
      'restore-bindings': { type: 'boolean' }, 'timeout-ms': { type: 'string', default: '90000' } } });
    const source = realpathSync(values.source ?? join(local, 'cohort330'));
    requireEvidence(within(realpathSync(local), source), 'Use the closed cohort archive under .local');
    requireEvidence(!(values.live && values.verify) && (values.live || !values['restore-bindings']), 'Choose offline verification or a live trial');
    const plan = planNativeSeed(JSON.parse(bounded(join(source, 'report.json'), 1024 * 1024)));
    if (values.live) {
      const timeout = Number(values['timeout-ms']);
      requireEvidence(values.game && values.work && Number.isInteger(timeout) && timeout >= 10000 && timeout <= 180000,
        'Live trial requires --game CLOSED_GAME --work NEW_DIR and a 10000–180000 ms phase timeout');
      const report = await runNative({ source, game: realpathSync(values.game), work: values.work, timeout, restore: Boolean(values['restore-bindings']),
        signal: control.signal, plan });
      console.log(`${report.outcome}. Report: ${join(resolve(values.work), 'report.json')}`);
      if (report.error) console.error(report.error);
      process.exitCode = report.outcome === 'canonical-native-rows-observed' ? 0 : report.error ? 1 : 2;
    } else if (values.verify) {
      requireEvidence(values.work, 'Archive verification requires --work NEW_LOCAL_DIRECTORY');
      const root = workRoot(source, values.work);
      mkdirSync(root);
      const archiveDatabase = verifyArchiveAuthority(source, root, plan);
      writeFileSync(join(root, 'report.json'), JSON.stringify({ outcome: 'owner-archive-verified', archiveDatabase, ...plan }, null, 2) + '\n',
        { flag: 'wx', mode: 0o600 });
      console.log(`Archived owner verified. Report: ${join(root, 'report.json')}`);
    } else console.log(JSON.stringify(plan, null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
  finally { process.off('SIGINT', cancel); process.off('SIGTERM', cancel); }
}
