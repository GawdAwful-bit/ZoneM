import { randomUUID } from 'node:crypto';

const level = 'l01_escape';
const objective = Object.freeze({
  id: 'task_fanat_training_1',
  stage: 0,
  title: 'task_fanat_training_1_4',
  target: 'esc_1_11_kmb_restr',
});

function textMatches(value, pattern) {
  return typeof value === 'string' && pattern.test(value);
}

function matchingObservation(scope, row, phase) {
  return row?.version === 1 && row.run === scope.run && row.bootEpoch === scope.workerEpoch &&
    row.level === level && row.task === objective.id && row.phase === phase &&
    Number.isSafeInteger(row.sequence) && row.sequence > 0 &&
    (phase === 'before'
      ? row.receipts === 0 && row.title === 'task_fanat_training_1_3' && row.target === 'esc_2_12_stalker_fanat'
      : row.receipts === 1 && row.title === objective.title && row.target === objective.target);
}

// The caller supplies session identity and observations from the private worker.
export function openTrainingBoars(db, world) {
  db.exec(`CREATE TABLE IF NOT EXISTS native_training_boars (
    worker TEXT PRIMARY KEY NOT NULL REFERENCES native_training(worker),
    action TEXT UNIQUE NOT NULL,
    epoch TEXT NOT NULL,
    run TEXT NOT NULL,
    baseline INTEGER NOT NULL CHECK (baseline > 0),
    observed INTEGER CHECK (observed > baseline)
  ) STRICT`);
  const reserve = db.prepare(`INSERT INTO native_training_boars (worker,action,epoch,run,baseline)
    SELECT training.worker, ?, ?, ?, ? FROM native_training AS training
    JOIN characters AS owner ON owner.character_id=training.character
    WHERE training.worker=? AND training.character=? AND training.checkpoint=?
      AND training.source<>? AND owner.level='l01_escape'
    ON CONFLICT DO NOTHING`);
  const confirm = db.prepare(`UPDATE native_training_boars SET observed=?
    WHERE worker=? AND action=? AND epoch=? AND run=? AND baseline<? AND observed IS NULL
    AND EXISTS (
      SELECT 1 FROM native_training AS training
      JOIN characters AS owner ON owner.character_id=training.character
      WHERE training.worker=native_training_boars.worker AND training.character=?
        AND training.checkpoint=? AND owner.level='l01_escape'
    )`);
  const view = db.prepare(`SELECT 1 FROM native_training_boars AS step
    JOIN native_training AS training ON training.worker=step.worker
    WHERE training.character=? AND step.observed IS NOT NULL`);

  function validScope(scope) {
    return scope?.worldId === world && typeof scope.characterId === 'string' &&
      textMatches(scope.worker, /^[a-f0-9]{32}$/) &&
      textMatches(scope.checkpoint, /^zonem_l01_escape_[a-f0-9]{32}$/) &&
      textMatches(scope.workerEpoch, /^\d{29}$/) && textMatches(scope.run, /^[a-f0-9]{32}$/);
  }

  return {
    reserveBoars(scope, before) {
      if (!validScope(scope) || !matchingObservation(scope, before, 'before')) return;
      const action = randomUUID();
      if (reserve.run(action, scope.workerEpoch, scope.run, before.sequence,
        scope.worker, scope.characterId, scope.checkpoint, scope.workerEpoch).changes === 1) return action;
    },
    confirmBoars(scope, action, after) {
      if (!validScope(scope) || typeof action !== 'string' || !matchingObservation(scope, after, 'after')) return false;
      return confirm.run(after.sequence, scope.worker, action, scope.workerEpoch, scope.run, after.sequence,
        scope.characterId, scope.checkpoint).changes === 1;
    },
    boars(worldId, characterId) {
      if (worldId === world && typeof characterId === 'string' && view.get(characterId)) return { ...objective };
    },
  };
}
