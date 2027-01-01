import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { creatureHitFx } from '../native/attachment-hit-fx.mjs';
import { createPopulation } from '../src/population.mjs';

export const creatureHitFxFlag = 'creature-hit-fx';
export const creatureHitFxFile = creatureHitFxFlag + '.txt';
export const creatureHitFxFamilies = Object.freeze(['tushkano', 'snork', 'zombie', 'pseudodog']);

// Native action IDs restart at one on every connection, including relocation.
export function observeCreatureShot(previous, event) {
  if (event.type === 'welcome') return 0;
  if (event.type !== 'native') return previous;
  for (const action of event.actions)
    if (action.type === 'shot' && action.id === 'wpn_pm' && Number.isSafeInteger(action.seq) && action.seq > (previous ?? 0))
      previous = action.seq;
  return previous;
}

export function validateCreatureHitFxOptions(values) {
  const allowed = new Set(['alpha', 'bravo', 'server', 'native', 'background', 'worker',
    'geometry', 'mutant', 'family', creatureHitFxFlag]);
  if (!values.native || !values.background || !values.worker || !creatureHitFxFamilies.includes(values.family) ||
      Object.entries(values).some(([key, value]) => value && !allowed.has(key)))
    throw Error('Use --creature-hit-fx with private --native --background --worker GAME and --family tushkano, snork, zombie or pseudodog, without --reactions');
}

const idToken = /^[A-Za-z0-9_-]{1,64}$/;
const sides = new Set(['front', 'back', 'left', 'right']);
const distance = (a, b) => Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z);
const serial = row => row?.impact ?? 0;

export function supportedCreatureHitFx(model, family) {
  if (typeof model !== 'string') return;
  const path = model.toLowerCase().replaceAll('/', '\\').replace(/\.ogf$/, '');
  if (Object.hasOwn(creatureHitFx, path) && (!family || path.split('\\')[1] === family)) return path;
}

function readMailbox(dir, name, maxBytes) {
  try {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) throw Error('Unexpected probe mailbox ' + name);
    const text = readFileSync(path, 'utf8');
    if (Buffer.byteLength(text) <= maxBytes) return text;
  } catch (error) {
    if (!['ENOENT', 'EBUSY', 'EPERM'].includes(error.code)) throw error;
  }
}

export function parseCreatureHitFxReceipts(text) {
  if (typeof text !== 'string' || !text.endsWith('\nEND\n')) return;
  const lines = text.slice(0, -5);
  const rows = lines ? lines.split('\n') : [];
  if (rows.length > 112) throw Error('Too many native creature FX receipts');
  const receipts = new Map();
  for (const line of rows) {
    const [id, counter, side, clock, model, extra] = line.split(' ');
    if (extra !== undefined || !idToken.test(id) || receipts.has(id) ||
        !/^[1-9]\d{0,9}$/.test(counter) || !sides.has(side) || !/^\d{1,13}$/.test(clock) ||
        !model || supportedCreatureHitFx(model) !== model) throw Error('Invalid native creature FX receipt');
    receipts.set(id, { id, impact: +counter, side, at: +clock, model });
  }
  return receipts;
}

export const readCreatureHitFxReceipts = dir =>
  parseCreatureHitFxReceipts(readMailbox(dir, creatureHitFxFile, 32768));

// The normal playtest worker uses the unextended population-frame header.
export function observeCreatureHitFxWorker(dir, id) {
  const population = createPopulation();
  let last;
  return () => {
    const text = readMailbox(dir, 'population-out.txt', 2 * 1024 * 1024);
    if (!text || text === last) return;
    if (!population.ingest(text, performance.now())) return;
    last = text;
    return { sequence: Number(text.split('\n',1)[0]), row: population.get(id, performance.now()) };
  };
}

export function readCreatureHitFxCommand(dir) {
  const command = /^([1-9]\d*) hit ([A-Za-z0-9_-]{1,64}) wpn_pm [^\r\n]+\n$/.exec(
    readMailbox(dir, 'commands.txt', 4096) ?? '');
  const sequence = Number(command?.[1]);
  if (!Number.isSafeInteger(sequence)) return;
  const result = readMailbox(dir, 'results.txt', 16384);
  const applied = result?.endsWith('\n') === true && result.split('\n').includes(sequence + ' hit');
  return { sequence, target: command[2], applied };
}

export function observeCreatureHitFxMotion(target, startAttack = 0) {
  let first, motion, attack;
  return (worker, replicas) => {
    if (worker?.id !== target || worker.hp <= 0 || replicas.length !== 2 ||
        replicas.some(row => row?.id !== target || row.hp <= 0 || distance(worker,row) > 1.5)) return { motion, attack };
    if (worker.attack > startAttack) attack ??= worker.attack;
    const sample = { worker, replicas };
    first ??= sample;
    if (!motion && Math.min(distance(first.worker,worker),
      ...replicas.map((row,i) => distance(first.replicas[i],row))) > 2) motion = { first, last: sample };
    return { motion, attack };
  };
}

export function createCreatureHitFxProof({ before, model, sessions }) {
  if (!before?.row || !(before.row.hp > 0) || supportedCreatureHitFx(model) !== model ||
      supportedCreatureHitFx(before.row.model) !== model || sessions.length !== 2)
    throw Error('Missing living creature impact baseline');
  const id = before.row.id;
  const startImpact = serial(before.row);
  let hit;
  const matched = [undefined, undefined];
  return (host, clients) => {
    if (clients.length !== 2 || clients.some((c,i) => c.session !== sessions[i]))
      throw Error('Replica session changed during the creature hit proof');
    if (host?.sequence > before.sequence) {
      const { row } = host;
      if (!row || row.id !== id || !(row.hp > 0) || supportedCreatureHitFx(row.model) !== model)
        throw Error('Selected creature died or left its worker lifetime');
      if (hit && serial(row) !== hit.impact) throw Error('Another creature impact interrupted the no-replay check');
      if (serial(row) > startImpact+1) throw Error('Multiple creature impacts arrived for one PM shot');
      if (serial(row) > startImpact) {
        if (!hit && row.hp < before.row.hp && sides.has(row.impactSide)) {
          hit = { id, impact: row.impact, side: row.impactSide, hp: row.hp, sequence: host.sequence, model };
        }
      }
    }
    if (!hit) return;
    let current = 0;
    for (const [i, { scene, receipt, sample, rendered }] of clients.entries()) {
      if (receipt?.id === id && receipt.impact === hit.impact &&
          (receipt.side !== hit.side || receipt.model !== model || (matched[i] && receipt.at !== matched[i].receipt.at)))
        throw Error('Native creature FX receipt disagrees or replayed');
      if (scene?.id !== id || scene.impact !== hit.impact || scene.impactSide !== hit.side || !(scene.hp > 0) ||
          supportedCreatureHitFx(scene.model) !== model || rendered?.id !== id || !(rendered.hp > 0) ||
          receipt?.id !== id || receipt.impact !== hit.impact || !Number.isSafeInteger(sample) || !host) continue;
      current++;
      if (!matched[i]) matched[i] = { receipt, first: sample, last: sample, samples: 1, workerSequence:host.sequence };
      else if (sample > matched[i].last) {
        matched[i].last = sample;
        matched[i].samples++;
      }
    }
    if (current === 2 && matched.every(row => row.samples >= 3 && host.sequence >= row.workerSequence+2))
      return { before: { hp: before.row.hp, impact: startImpact, sequence: before.sequence }, hit, observers: matched };
  };
}
