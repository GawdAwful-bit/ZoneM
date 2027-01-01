import { randomBytes } from 'node:crypto';
import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker, recoverWorkerSave, startWorker } from '../dedicated/worker.mjs';
import { openSquadAuthority } from '../src/squad-authority.mjs';
import { parseSquadFrame, sameSquad } from './squad-world.mjs';

const level = 'l01_escape';
const deadlineMs = 100000;
const stockOut = 'squad-world-out.txt';
const rosterOut = 'squad-roster-live-out.txt';
const rosterControl = 'squad-roster-live-control.txt';
const randomTag = () => randomBytes(16).toString('hex');
const isTag = (value) => typeof value === 'string' && value.length === 32 && !/[^a-f0-9]/.test(value);
const isEpoch = (value) => typeof value === 'string' && value.length === 29 && !/[^0-9]/.test(value);
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });

function requireEvidence(passed, message) {
  if (!passed) throw Error(message);
}

function read(path, limit = 8192) {
  try {
    const info = entry(path);
    if (!info?.isFile() || info.size > limit) return;
    const text = readFileSync(path, 'utf8');
    if (text.length <= limit) return text;
  } catch (error) {
    if (!['ENOENT','EACCES','EPERM','EBUSY'].includes(error.code)) throw error;
  }
}

function number(value, max) {
  if (!/^[1-9][0-9]*$/.test(value ?? '')) return;
  const parsed = Number(value);
  if (Number.isSafeInteger(parsed) && parsed <= max) return parsed;
}

export function parseNativeRoster(text, epoch, group) {
  if (typeof text !== 'string' || text.length > 512 || !text.endsWith('\nEND\n')) return;
  const [header, ...rows] = text.slice(0, -5).split('\n');
  const [version, observedEpoch, tag, sequence, nativeId, leaderId, tail] = header.split(' ');
  const seq = number(sequence, Number.MAX_SAFE_INTEGER), id = number(nativeId, 65534), leader = number(leaderId, 65534);
  if (version !== 'squad-roster-live-v1' || !isEpoch(epoch) || !isTag(group) || observedEpoch !== epoch || tag !== group ||
      !seq || !id || !leader || leader === id || tail !== undefined || rows.length !== 3) return;
  const members = [];
  const unique = new Set([group]);
  let previous = 0;
  for (const row of rows) {
    const [type, memberId, memberTag, extra] = row.split(' ');
    const member = number(memberId, 65534);
    if (type !== 'm' || !member || member <= previous || member === id || !isTag(memberTag) ||
        unique.has(memberTag) || extra !== undefined) return;
    unique.add(memberTag);
    previous = member;
    members.push({ id: member, tag: memberTag });
  }
  const commander = members.find((member) => member.id === leader)?.tag;
  if (commander) return { epoch, sequence: seq, id, group, leader, commander, members };
}

export function verifiedRoster(stock, native) {
  if (!stock || !native || stock.tag !== native.group || stock.id !== native.id || stock.leaderId !== native.leader ||
      stock.actorLevel !== level || stock.level !== level || !stock.online || stock.members?.length !== 3 ||
      !stock.members.every((member, index) => member.online && member.id === native.members[index]?.id)) return;
  return { id: native.group, commander: native.commander, members: native.members.map(({ tag }) => tag).sort() };
}

function sameRoster(expected, actual) {
  return expected.id === actual?.id && expected.commander === actual.commander &&
    expected.members.length === actual.members.length && expected.members.every((tag, index) => tag === actual.members[index]);
}

export function projectNativeRoster(authority, world, roster) {
  if (!roster) return;
  const saved = authority.observeRoster(roster.id, world, []);
  if (saved?.dead.size) return;
  if (!saved || !sameRoster(saved.squad, roster)) return;
  const revision = authority.revision(roster.id, world);
  if (revision !== undefined) return { ...roster, revision };
}

function allocate(source, root) {
  source = realpathSync(source);
  const requested = resolve(root);
  root = join(realpathSync(dirname(requested)), relative(dirname(requested), requested));
  const suffix = relative(source, root);
  requireEvidence(suffix && (isAbsolute(suffix) || suffix === '..' || suffix.startsWith('..' + sep)),
    'Place the new run root outside the source Game.');
  mkdirSync(root);
  return { source, root };
}

function provision(source, directory) {
  provisionWorker(source, directory);
  const scripts = join(directory, 'gamedata', 'scripts');
  mkdirSync(scripts, { recursive: true });
  const stock = readFileSync(new URL('squad-world.script', import.meta.url), 'utf8');
  const candidate = 'if sample and sample.map == level_name';
  requireEvidence(stock.split(candidate).length === 2, 'The stock squad probe selection contract changed.');
  writeFileSync(join(scripts, 'zonem_squad_world_probe.script'),
    stock.replace(candidate, 'if sample and #sample.members == 3 and sample.map == level_name'), { flag: 'wx' });
  copyFileSync(fileURLToPath(new URL('squad-roster-live.script', import.meta.url)),
    join(scripts, 'zonem_squad_roster_live_probe.script'), constants.COPYFILE_EXCL);
}

const running = (host) => host.child.exitCode === null && host.child.signalCode === null;

function frameReader(host, epoch, tag, signal) {
  let stockSequence = 0, rosterSequence = 0;
  return async (mode, withRoster = false) => {
    const deadline = performance.now() + deadlineMs;
    let last = 'no complete frame';
    do {
      signal.throwIfAborted();
      requireEvidence(running(host), 'A disposable squad worker exited.');
      requireEvidence(!entry(join(host.dir, 'worker-error.txt')), 'The native worker reported a boot error.');
      const stock = parseSquadFrame(read(join(host.dir, stockOut)), tag);
      if (stock) last = stock.status;
      if (stock?.status === 'marshal-required') throw Error('The roster probe requires stock Marshal persistence.');
      if (stock?.status === mode && stock.sequence > stockSequence && stock.actorLevel === level && stock.level === level &&
          stock.online && stock.members.length === 3 && stock.members.every(({ online }) => online)) {
        if (!withRoster) {
          stockSequence = stock.sequence;
          return stock;
        }
        const native = parseNativeRoster(read(join(host.dir, rosterOut), 512), epoch, tag);
        const roster = verifiedRoster(stock, native);
        if (roster && native.sequence > rosterSequence) {
          stockSequence = stock.sequence;
          rosterSequence = native.sequence;
          return { stock, native, roster };
        }
      }
      await delay(100, undefined, { signal });
    } while (performance.now() < deadline);
    throw Error(`Timed out awaiting ${withRoster ? 'a verified tagged' : 'a bound three-member'} ${mode} squad (${last}).`);
  };
}

import { attachSquadPopulation } from './squad-publication.mjs';
import { connectSimulation } from '../src/simulation.mjs';
import { createSquadPublication } from '../src/squad-publication.mjs';

// Read the production population view, not a second projection of the roster.
// Require an ordinary native row to survive in both views so an empty clone
// cannot accidentally pass the negative assertion.
async function verifyView(node, scope, roster, owning, gate, signal) {
  const binding=gate.forWorker({...scope,epoch:node.epoch});
  const scene=connectSimulation(node.host.dir,scope.level,{squadBinding:binding});
  try {
    const deadline=performance.now()+15000;
    let detail='';
    while(performance.now()<deadline) {
      await delay(100,undefined,{signal});
      const raw=read(join(node.host.dir,'population-out.txt'),4*1024*1024);
      if(!raw?.endsWith('\nEND\n'))continue;
      const [header,...lines]=raw.trim().split('\n');
      if(!header.endsWith(' squad-v1 '+node.epoch))throw Error('Wrong native squad publication header');
      const members=lines.filter(line=>line.includes(' squad='+roster.id+':'));
      const ordinary=lines.filter(line=>line.endsWith(' squad=-'));
      const visible=line=>{
        const [,id,x,y,z]=line.split(' ');
        return scene.view({level:scope.level,x:+x,y:+y,z:+z},performance.now())
          .some(row=>row.id===id && !Object.hasOwn(row,'storyKey'));
      };
      const shown=members.filter(visible).length;
      detail=JSON.stringify({owning,ready:scene.ready(),tagged:members.length,shown,ordinary:ordinary.length});
      if(!scene.ready()||members.length!==roster.members.length||shown!==(owning?members.length:0)||
          !ordinary.some(visible))continue;
      const proofs=members.map(line=>line.split(' squad=')[1].split(':')[1]).sort();
      requireEvidence(JSON.stringify(proofs)===JSON.stringify([...roster.members].sort()),'Native squad tags changed');
      return {native:members.length,visible:shown,ordinary:true};
    }
    throw Error('Squad view did not converge: '+detail);
  } finally {scene.close();}
}

// Only called for the fresh disposable worker created below. Require both
// surviving members and the tagged corpse in the same accepted native frame.
async function casualtyView(node, owner, baseline, gate, previous, signal) {
  const source = attachSquadPopulation(gate, { ...owner, epoch: node.epoch });
  const { roster, native } = baseline;
  const dir = node.host.dir;
  const results = join(dir, 'results.txt');
  if (native.ids) writeFileSync(join(dir, 'squad-casualty-watch.txt'),
    [roster.id, ...native.ids].join(' ') + '\n');
  const input = join(dir, 'commands.txt');
  const deadline = performance.now() + deadlineMs;
  let marker = previous?.id, seq = 0, detail, lastShot = -Infinity, hitCount = 0;
  try {
    while (performance.now() < deadline) {
      await delay(100, undefined, { signal });
      const raw = read(join(dir, 'population-out.txt'), 4 * 1024 * 1024);
      const now = performance.now();
      if (!raw || !source.ingest(raw, now)) continue;
      const matches = raw.split('\n').filter(line => line.includes(' squad=' + roster.id + ':'));
      const rows = matches.map(line => source.get(line.split(' ')[1], now)).filter(Boolean);
      const target = rows.find(row => row.storyKey === 'squad:' + roster.id + ':' + roster.commander);
      detail = JSON.stringify({ suffixes: matches.map(line => line.split(' squad=')[1].split(':').slice(2)),
        hp: rows.map(row => row.hp), hitCount });
      if (!target || rows.length !== 3) continue;
      requireEvidence(target.id.startsWith('e' + native.leader + '_') && (!marker || marker === target.id),
        'Native commander lifetime changed');
      marker = target.id;
      if (target.hp === 0) {
        requireEvidence(previous || hitCount > 0, 'Commander died before the first fixture hit');
        requireEvidence(rows.filter(row => row.hp > 0).length === 2, 'Expected two surviving members');
        const tags = rows.map(row => row.storyKey.split(':')[2]).sort();
        requireEvidence(JSON.stringify(tags) === JSON.stringify([...roster.members].sort()), 'Roster tags changed');
        return { id: marker, tags, hitCount, survivors: 2, hp: target.hp };
      }
      requireEvidence(!previous, 'The restored native commander is alive');
      if (now - lastShot < 600 || hitCount >= 15) continue;
      if (seq > 0) {
        const reply = read(results) ?? '';
        if (!reply.startsWith(seq + ' ')) continue;
        requireEvidence(reply.trim() === seq + ' hit', 'Native PM shot rejected');
      } else requireEvidence(!read(input) && !read(results), 'Unexpected previous worker command');
      writeFileSync(input, (++seq) + ' hit ' + marker + ' wpn_pm 0 0 1\n');
      lastShot = now;
      hitCount++;
    }
    throw Error('Timed out checking native commander loss ' + detail + ' ' +
      (read(join(dir,'squad-casualty-sample.txt')) ?? ''));
  } finally {
    source.close();
  }
}

// No squad selection or tagging scripts run in this mode. Wait for ordinary
// stock members and the production worker/authority to establish the binding.
export function enrolledSquad(raw, population, now, authority, owner, prefix) {
  const candidates = new Map();
  for (const line of raw.split('\n')) {
    if (!line.includes(' squad=' + prefix)) continue;
    const row = population.get(line.split(' ')[1], now);
    if (!row?.storyKey?.startsWith('squad:') || row.hp <= 0 || !row.section.startsWith('sim_default_')) continue;
    const [, group, member] = row.storyKey.split(':');
    if (!candidates.has(group)) candidates.set(group, new Map());
    candidates.get(group).set(member, row.id);
  }
  for (const [id, members] of candidates) {
    if (members.size !== 3) continue;
    const roster = authority.inspect(id)?.squad;
    if (!roster || roster.members.length !== 3 || !roster.members.every(tag => members.has(tag)) ||
        authority.revision(id, owner) !== 1) continue;
    const leader = Number(/^e(\d+)_/.exec(members.get(roster.commander))?.[1]);
    const ids = roster.members.map(tag => Number(/^e(\d+)_/.exec(members.get(tag))?.[1]));
    if (ids.every(id => id > 0 && id < 65535) && new Set(ids).size === 3 && ids.includes(leader))
      return { roster, native: { leader, ids } };
  }
}

async function runEnrollment({source, root, signal, casualty}) {
  const directory = join(root, 'owner');
  const database = join(root, 'squads.sqlite');
  const report = { passed:false, samples:[] };
  let worker, authority, view;
  async function boot() {
    signal.throwIfAborted();
    authority = openSquadAuthority(database);
    const owner = authority.worker(level, directory);
    worker = await startWorker(directory, { level, persist:true, squadTracking:true, squadEnrollment:true });
    requireEvidence(worker.squadEnrollment?.length === 24, 'Worker did not start with an enrollment namespace');
    const gate = createSquadPublication({ authority });
    const node = {host:worker,epoch:worker.squadEpoch};
    const scope = {...owner,epoch:node.epoch,enrollment:worker.squadEnrollment};
    return {node, owner, gate, scope};
  }
  async function close() {
    view?.close();
    view = undefined;
    const active = worker;
    worker = undefined;
    try { await active?.stop(); }
    finally { authority?.close(); authority = undefined; }
  }
  try {
    provisionWorker(source, directory);
    if (casualty) {
      const scripts = join(directory,'gamedata','scripts');
      mkdirSync(scripts,{recursive:true});
      copyFileSync(new URL('./squad-casualty-live.script',import.meta.url),
        join(scripts,'zonem_squad_casualty_live.script'),constants.COPYFILE_EXCL);
    }
    const initial = await boot();
    view = attachSquadPopulation(initial.gate, initial.scope);
    const deadline = performance.now() + deadlineMs;
    let raw;
    while (performance.now() < deadline) {
      await delay(100, undefined, { signal });
      raw = read(join(worker.dir, 'population-out.txt'), 4*1024*1024);
      const now = performance.now();
      if (!raw || !view.ingest(raw, now)) continue;
      report.baseline = enrolledSquad(raw, view, now, authority, initial.owner, initial.scope.enrollment);
      if (report.baseline) break;
    }
    requireEvidence(report.baseline, 'No complete production-enrolled three-member stalker squad');
    report.samples.push('enrolled');
    view.close();
    view = undefined;
    if (casualty) {
      report.casualty = await casualtyView(initial.node, initial.owner, report.baseline, initial.gate, undefined, signal);
      requireEvidence(authority.revision(report.baseline.roster.id, initial.owner) === 2, 'Missing durable casualty');
    }
    await close();
    const cold = await boot();
    requireEvidence(initial.owner.world === cold.owner.world && cold.scope.enrollment !== initial.scope.enrollment &&
      cold.node.epoch !== initial.node.epoch, 'Restored owner identity or boot namespace mismatch');
    const roster = report.baseline.roster;
    if (casualty) {
      report.restoredCasualty = await casualtyView(cold.node, cold.owner, report.baseline, cold.gate, report.casualty, signal);
      requireEvidence(authority.revision(roster.id, cold.owner) === 2, 'Restored casualty revision changed');
    } else {
      report.restored = await verifyView(cold.node, cold.owner, roster, true, cold.gate, signal);
      requireEvidence(authority.revision(roster.id, cold.owner) === 1, 'Restored roster revision changed');
    }
    report.samples.push('restored');
    await close();
    report.passed = true;
    return report;
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    try { await close(); }
    finally { writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n', {flag:'wx'}); }
  }
}

export async function runNativeSquadRoster({ source, root, publication=false, casualty=false, enroll=false, signal = new AbortController().signal }) {
  if (casualty) publication = true;
  signal = AbortSignal.any([signal, AbortSignal.timeout(480000)]);
  signal.throwIfAborted();
  ({ source, root } = allocate(source, root));
  if (enroll) return runEnrollment({source, root, signal, casualty});
  const ownerDir = join(root, 'owner'), cloneDir = join(root, 'clone');
  const journalPath = join(root, 'squad-authority.sqlite');
  const owner = {}, clone = {}, tag = randomTag();
  const report = { passed: false, tag, owner, clone, samples: [] };
  const hosts = new Set();
  let authority;

  async function boot(directory, stockId) {
    signal.throwIfAborted();
    const mail = join(directory, 'appdata', 'zonem');
    mkdirSync(mail, { recursive: true });
    for (const file of [stockOut, rosterOut, rosterControl]) rmSync(join(mail, file), { force: true });
    writeFileSync(join(mail, 'squad-world-control.txt'), stockId ? `restore ${tag} ${stockId}\n` : `select ${tag}\n`);
    const host = await startWorker(directory, { level, persist: true, squadTracking:publication });
    hosts.add(host);
    const epochFile = read(join(host.dir, 'worker-epoch.txt'), 30);
    const epoch = epochFile?.slice(0, -1);
    requireEvidence(isEpoch(epoch) && epochFile === epoch + '\n', 'Missing trusted epoch for a private squad worker.');
    const next = frameReader(host, epoch, tag, signal);
    const control = (text) => writeFileSync(join(host.dir, rosterControl), text + '\n', { flag: 'wx' });
    if (stockId) control(`restore ${epoch} ${tag} ${stockId}`);
    return { host, epoch, next, control };
  }

  let failure;
  try {
    provision(source, ownerDir);
    provision(source, cloneDir);
    authority = openSquadAuthority(journalPath);
    Object.assign(owner,authority.worker(level,ownerDir));
    Object.assign(clone,authority.worker(level,cloneDir));
    requireEvidence(owner.world!==clone.world,'Independent directories must have separate worker identities.');
    const first = await boot(ownerDir);
    const selected = await first.next('selected');
    requireEvidence(sameSquad(selected, await first.next('selected')), 'The selected stock squad changed before tagging.');
    const assigned = selected.members.map(({ id }) => ({ id, tag: randomTag() }));
    first.control(`assign ${first.epoch} ${tag} ${selected.id} ${assigned.map((member) => `${member.id}:${member.tag}`).join(' ')}`);
    const baseline = await first.next('selected', true);
    requireEvidence(sameSquad(selected, baseline.stock) &&
      assigned.every((member, index) => member.tag === baseline.native.members[index].tag), 'Native member tag readback failed.');
    report.baseline = baseline;

    const snapshot = await first.host.snapshot();
    requireEvidence(read(join(first.host.dir, 'worker-snapshot-saved.txt')) === `${snapshot.stem} marshal\n`,
      'The checkpoint did not include the Marshal member tags.');
    const imported = await recoverWorkerSave(ownerDir, cloneDir, { level });
    requireEvidence(imported.stem === snapshot.stem, 'The clone did not receive the exact committed checkpoint.');
    report.checkpoint = imported.stem;
    authority.register(baseline.roster, owner);
    const second = await boot(cloneDir, selected.id);
    requireEvidence(first.epoch !== second.epoch, 'The two private workers must have different epochs.');

    async function sample(phase, ownerWorker, ownerMode) {
      const [owned, mirror] = await Promise.all([ownerWorker?.next(ownerMode, true), second.next('restored', true)]);
      requireEvidence(running(second.host) && (!ownerWorker || running(ownerWorker.host)),
        'A squad worker exited before the concurrent publication sample.');
      const observations = owned ? [[owner, owned], [clone, mirror]] : [[clone, mirror]];
      const published = [];
      for (const [worker, sample] of observations) {
        requireEvidence(sameSquad(baseline.stock, sample.stock) && sameRoster(baseline.roster, sample.roster) &&
          sample.native.members.every((member, index) => member.tag === baseline.native.members[index].tag),
        'A worker changed the native roster, commander or member tag bindings.');
        const projected = projectNativeRoster(authority, worker, sample.roster);
        requireEvidence(Boolean(projected) === (worker === owner), 'The wrong worker could publish the squad roster.');
        if (projected) published.push({ world: worker.world, roster: projected });
      }
      let views;
      if(publication) {
        const gate=createSquadPublication({authority});
        views=await Promise.all(observations.map(([worker])=>verifyView(
          worker===owner?ownerWorker:second,worker,baseline.roster,worker===owner,gate,signal)));
      }
      report.samples.push({ phase, ...(views && {views}), workers: observations.map(([worker, sample]) => ({
        world: worker.world, epoch: sample.native.epoch, sequence: sample.native.sequence,
      })), published });
    }

    await sample('both running', first, 'selected');
    await sample('both advancing', first, 'selected');
    await first.host.stop();
    hosts.delete(first.host);
    const stoppedSave = /^([a-z0-9_]+) marshal\n$/.exec(read(join(first.host.dir, 'worker-saved.txt')) ?? '')?.[1];
    requireEvidence(stoppedSave && stoppedSave !== imported.stem, 'Owner shutdown did not produce a fresh Marshal save.');
    report.ownerShutdown = stoppedSave;
    authority.close();
    authority = undefined;
    authority = openSquadAuthority(journalPath);
    requireEvidence(authority.worker(level,ownerDir).world===owner.world &&
      authority.worker(level,cloneDir).world===clone.world,'Worker world changed across reopen.');
    await sample('owner stopped', undefined);
    const restored = await boot(ownerDir, selected.id);
    requireEvidence(restored.epoch !== first.epoch && restored.epoch !== second.epoch, 'Owner restart did not establish a fresh epoch.');
    await sample('owner restarted', restored, 'restored');
    if (casualty) {
      const gate = createSquadPublication({ authority });
      report.casualty = await casualtyView(restored, owner, baseline, gate, undefined, signal);
      requireEvidence(authority.revision(tag, owner) === 2, 'Expected one committed casualty');
      report.cloneAfterLoss = await verifyView(second, clone, baseline.roster, false, gate, signal);
      await restored.host.stop();
      hosts.delete(restored.host);
      authority.close();
      authority = openSquadAuthority(journalPath);
      const cold = await boot(ownerDir, selected.id);
      requireEvidence(cold.epoch !== restored.epoch, 'Worker epoch did not advance after casualty');
      const reopened = createSquadPublication({ authority });
      report.restoredCasualty = await casualtyView(cold, owner, baseline, reopened, report.casualty, signal);
      requireEvidence(authority.revision(tag, owner) === 2, 'Casualty was applied twice');
      report.cloneAfterRestore = await verifyView(second, clone, baseline.roster, false, reopened, signal);
    }
    await sample('both advancing after recovery', restored, 'restored');
    for (const host of hosts) {
      await host.stop();
      hosts.delete(host);
    }
    report.passed = true;
    return report;
  } catch (error) {
    failure = error;
    report.error = error.message;
    throw error;
  } finally {
    const cleanup = await Promise.allSettled([...hosts].map((host) => host.stop()));
    const errors = cleanup.filter((item) => item.status === 'rejected').map((item) => item.reason.message);
    if (errors.length) report.shutdownErrors = errors;
    authority?.close();
    writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    if (errors.length && !failure) throw Error(errors.join('\n'));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { live: { type: 'boolean' }, publication: {type:'boolean'}, casualty: {type:'boolean'}, enroll: {type:'boolean'}, source: { type: 'string' }, root: { type: 'string' } } });
  if (!values.live || !values.source || !values.root) {
    console.error('Usage: node harness/squad-roster-live.mjs --live [--publication] [--casualty] [--enroll] --source DIR --root NEW_DIR');
    process.exitCode = 1;
  } else {
    const controller = new AbortController();
    process.once('SIGINT', () => controller.abort());
    const report = await runNativeSquadRoster({ ...values, signal: controller.signal });
    console.log(`Verified ${report.samples.length} publication samples. Report: ${join(values.root, 'report.json')}`);
  }
}
