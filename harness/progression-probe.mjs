import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const filename = 'zonem_progression_probe.script';
const marker = 'ZONEM_PROGRESSION_V1';
const runPattern = /^[a-f0-9]{32}$/;
const logLimit = 32 * 1024 * 1024;
const nativeStates = new Set(['missing', 'in_progress', 'inactive']);
const scriptStatuses = new Set(['-', 'normal', 'selected', 'completed', 'fail']);
const checks = new Set(['accept', 'complete', 'reload']);

export function renderProgressionProbe(run) {
  if (!runPattern.test(run)) throw Error('Expected a 32-digit lowercase hexadecimal run ID');
  const source = readFileSync(new URL('./progression-probe.script', import.meta.url), 'utf8');
  return source.replace('__PROGRESSION_RUN__', run);
}

function stage() {
  const local = fileURLToPath(new URL('../.local/', import.meta.url));
  mkdirSync(local, { recursive: true });
  const directory = mkdtempSync(join(local, 'progression-probe-'));
  const run = randomUUID().replaceAll('-', '');
  const script = join(directory, 'gamedata', 'scripts', filename);
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(script, renderProgressionProbe(run), { flag: 'wx' });
  return { directory, script, run, task: 'task_fanat_training_1' };
}

function integer(value, min, max) {
  const number = Number(value);
  if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(number) || number < min || number > max)
    throw Error('Invalid progression numeric field');
  return number;
}

export function parseProgressionLog(log, run) {
  if (!runPattern.test(run)) throw Error('Invalid progression run ID');
  if (Buffer.byteLength(log) > logLimit) throw Error('Progression log exceeds the size limit');
  const rows = [];
  let generation = 0;
  let sequence = 0;
  let previousEpoch = 0;
  const tag = `${marker} ${run} `;
  for (const line of log.split(/\r?\n/)) {
    const offset = line.indexOf(tag);
    if (offset < 0) continue;
    const payload = line.slice(offset + tag.length).trimEnd();
    if (payload === 'BEGIN') {
      generation++;
      sequence = previousEpoch = 0;
      continue;
    }
    if (payload === 'ERROR') throw Error('Live progression probe could not read a stock task field');
    const fields = payload.split(' ');
    const [epoch, seq, level, native, stage, status, started, artefact, returned, giverDied] = fields;
    if (fields.length !== 10 || !/^[a-z0-9_]{1,64}$/.test(level) || !nativeStates.has(native) ||
        !scriptStatuses.has(status) || ![started, artefact, returned, giverDied].every((bit) => bit === '0' || bit === '1'))
      throw Error('Malformed progression snapshot');
    const row = {
      generation, index: rows.length, epoch: integer(epoch, 1, 1_000_000), seq: integer(seq, 1, 512), level, native,
      stage: stage === '-' ? null : integer(stage, 0, 255), status: status === '-' ? null : status,
      started: started === '1', artefact: artefact === '1', returned: returned === '1', giverDied: giverDied === '1',
    };
    if (!generation || row.seq !== ++sequence || row.epoch < previousEpoch)
      throw Error('Progression sequence is incomplete or out of order');
    previousEpoch = row.epoch;
    rows.push(row);
  }
  if (!rows.length) throw Error('No progression snapshots for this run');
  return rows;
}

function active(row) {
  return row.level === 'l01_escape' && row.native === 'in_progress' && row.stage === 0 &&
    row.status === 'selected' && row.started && !row.returned && !row.giverDied;
}

function sameLifetime(first, second) {
  return first.generation === second.generation && first.epoch === second.epoch;
}

export function verifyProgression(log, run, check = 'accept') {
  if (!checks.has(check)) throw Error('Expected accept, complete, or reload');
  const rows = parseProgressionLog(log, run);
  const initial = rows.find((row) => row.level === 'l01_escape' && row.native === 'missing' &&
    row.stage === null && row.status === null && !row.started && !row.artefact && !row.returned && !row.giverDied);
  const accepted = initial && rows.find((row) => row.index > initial.index && sameLifetime(row, initial) &&
    active(row) && !row.artefact);
  if (!accepted) throw Error('Expected a fresh Cordon snapshot followed by stock Fanatic acceptance in the same actor lifetime');
  let evidence = [initial, accepted];
  if (check === 'complete') {
    const gathered = rows.find((row) => row.index > accepted.index && sameLifetime(row, accepted) &&
      active(row) && row.artefact);
    const finished = gathered && rows.find((row) => row.index > gathered.index && sameLifetime(row, gathered) &&
      row.level === 'l01_escape' && row.native === 'inactive' && row.stage === null && row.status === null &&
      row.started && row.artefact && row.returned && !row.giverDied);
    if (!finished) throw Error('Expected the return dialogue and an inactive native task with the Lua task record removed');
    evidence = [...evidence, gathered, finished];
  } else if (check === 'reload') {
    const restored = rows.find((row) => row.index > accepted.index && !sameLifetime(row, accepted));
    const before = restored && rows[restored.index - 1];
    if (!before || !active(before) || !active(restored) ||
        before.artefact !== restored.artefact)
      throw Error('Expected the same active Cordon task on the first snapshot after a new actor lifetime');
    evidence = [...evidence, ...(before === accepted ? [] : [before]), restored];
  }
  return { run, check, snapshots: rows.length, evidence };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, log, run, check, extra] = process.argv.slice(2);
  let report;
  if (command === 'stage' && !log) report = stage();
  else if (command === 'verify' && log && run && !extra) {
    const stat = lstatSync(log);
    if (!stat.isFile() || stat.size > logLimit) throw Error('Expected a regular engine log of at most 32 MiB');
    report = verifyProgression(readFileSync(log, 'utf8'), run, check);
  } else throw Error('Usage: progression-probe.mjs stage | verify <log> <run> [accept|complete|reload]');
  console.log(JSON.stringify(report, null, 2));
}
