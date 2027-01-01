// Server-only import of one stock tutorial. The ALife worker has one actor.
// Bind that actor to a single character before any native dialogue is invoked.
import { randomUUID } from 'node:crypto';
import { openTrainingBoars } from './training-boars.mjs';

const task='task_fanat_training_1';
const epoch=value=>typeof value==='string'&&/^[0-9]{29}$/.test(value);
function valid(row,mode) {
  const state=row?.task;
  return row?.version===1 && row.mode===mode && row.level==='l01_escape' && epoch(row.bootEpoch) &&
    Number.isSafeInteger(row.sequence) && (mode==='accept' ? row.sequence>1 : row.sequence===1) &&
    state?.id===task && state.active===true && state.present===true && state.luaPresent===true &&
    state.native==='in_progress' && state.stage===0 && state.status==='selected' &&
    state.info?.started===true && state.info.artefact===false && state.info.returned===false &&
    state.info.giverDied===false && ['info','received','companion','task','ammo']
      .every(key=>row.effects?.[key]===(mode==='accept'?1:0));
}

export function openTraining(db) {
  const world=db.prepare("SELECT value FROM world_meta WHERE key='world_id'").get()?.value;
  if(!world)throw Error('Training requires an existing world');
  db.exec(`CREATE TABLE IF NOT EXISTS native_training (
    worker TEXT PRIMARY KEY NOT NULL,
    character TEXT UNIQUE NOT NULL REFERENCES characters(character_id),
    action TEXT UNIQUE NOT NULL,
    source TEXT NOT NULL,
    loaded TEXT,
    checkpoint TEXT UNIQUE,
    CHECK ((loaded IS NULL)=(checkpoint IS NULL))
  ) STRICT`);
  const reserve=db.prepare(`INSERT INTO native_training (worker,character,action,source)
    SELECT ?,character_id,?,? FROM characters WHERE character_id=? AND level='l01_escape'
    ON CONFLICT DO NOTHING`);
  const confirm=db.prepare(`UPDATE native_training SET loaded=?,checkpoint=?
    WHERE action=? AND source=? AND checkpoint IS NULL
    AND NOT EXISTS(SELECT 1 FROM native_training WHERE checkpoint=?)`);
  const find=db.prepare('SELECT * FROM native_training WHERE action=?');
  const view=db.prepare('SELECT 1 FROM native_training WHERE character=? AND checkpoint IS NOT NULL');
  return {
    ...openTrainingBoars(db, world),
    // Only the caller winning this durable reservation can execute the stock
    // phrase. An uncertain attempt remains reserved across process death.
    reserve({worker,characterId,workerEpoch}) {
      if(typeof worker!=='string'||!/^[0-9a-f]{32}$/.test(worker)||!epoch(workerEpoch)||
        typeof characterId!=='string')throw Error('Invalid native training scope');
      const action=randomUUID();
      if(reserve.run(worker,action,workerEpoch,characterId).changes===1)return action;
    },
    confirm(action,{accepted,restored,checkpoint}) {
      if(typeof action!=='string'||!valid(accepted,'accept')||!valid(restored,'restore')||
        !/^[a-f0-9]{32}$/.test(accepted.run)||accepted.run!==restored.run||
        accepted.bootEpoch===restored.bootEpoch || typeof checkpoint!=='string' ||
        !/^zonem_l01_escape_[a-f0-9]{32}$/.test(checkpoint))return false;
      if(confirm.run(restored.bootEpoch,checkpoint,action,accepted.bootEpoch,checkpoint).changes===1)return true;
      const row=find.get(action);
      return row?.source===accepted.bootEpoch && row.loaded===restored.bootEpoch && row.checkpoint===checkpoint;
    },
    snapshot(worldId,characterId) {
      if(worldId===world && typeof characterId==='string' && view.get(characterId))
        return {id:task,stage:0,status:'selected'};
    }
  };
}
