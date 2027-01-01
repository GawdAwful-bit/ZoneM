import { readFileSync } from 'node:fs';

const task = 'task_fanat_training_1';
const level = 'l01_escape';
const source = new URL('./training-boars.script', import.meta.url);
const pattern = /^ZM_TRAINING_BOARS_1 ([a-f0-9]{32}) (\d{29}) ([1-9]\d{0,15}) l01_escape task_fanat_training_1 (before|after) (\w+) (\w+) ([01])\nEND\n$/;

export function renderTrainingBoarsProbe(run) {
  if (typeof run !== 'string' || !/^[a-f0-9]{32}$/.test(run)) throw Error('Invalid training probe run');
  return readFileSync(source, 'utf8').replace('__TRAINING_BOARS_RUN__', run);
}

export function parseTrainingBoarsObservation(text, scope) {
  if (typeof text !== 'string' || text.length > 256) return;
  const match = pattern.exec(text);
  if (!match || match[0] !== text) return;
  const [, run, bootEpoch, seq, phase, title, target, uses] = match;
  const sequence = Number(seq), receipts = Number(uses);
  if (run !== scope?.run || bootEpoch !== scope?.workerEpoch || !Number.isSafeInteger(sequence)) return;
  if (phase === 'before' ? title !== 'task_fanat_training_1_3' || target !== 'esc_2_12_stalker_fanat' || receipts !== 0
    : title !== 'task_fanat_training_1_4' || target !== 'esc_1_11_kmb_restr' || receipts !== 1) return;
  return { version: 1, run, bootEpoch, sequence, level, task, phase, title, target, receipts };
}

// readObservation reads a bounded private mailbox. The caller owns the
// disposable worker and feeds it the owner's stock dialogue input only on grant.
export async function runTrainingBoars({ disposable, training, scope, readObservation, playStockDialogue }) {
  if (disposable !== true) throw Error('Use a private disposable training worker');
  const before = parseTrainingBoarsObservation(await readObservation('before'), scope);
  const action = training.reserveBoars(scope, before);
  if (!action) return false;
  await playStockDialogue();
  const after = parseTrainingBoarsObservation(await readObservation('after'), scope);
  return training.confirmBoars(scope, action, after);
}
