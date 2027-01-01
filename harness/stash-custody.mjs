import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const token = /^[A-Za-z0-9_-]{1,64}$/;
const name = /^[A-Za-z0-9_.-]{1,96}$/;
const map = /^[a-z0-9_]{1,64}$/;
const worldKey = /^[a-f0-9]{32}$/;
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const integer = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const identity = ['worldId','characterId','level','generation','actorNativeId','bagNativeId','nativeName'];
const projection = [...identity,'run','processEpoch','backpackId','revision'];
const same = (keys, a, b) => !!a && !!b && keys.every((key) => a[key] === b[key]);
const select = (keys, source) => Object.fromEntries(keys.map((key) => [key,source[key]]));

function validIdentity(row) {
  return matches(worldKey,row?.worldId) && matches(uuid,row.characterId) && matches(uuid,row.generation)
    && matches(map,row.level) && integer(row.actorNativeId,65_534) && integer(row.bagNativeId,65_534)
    && row.actorNativeId !== row.bagNativeId && matches(name,row.nativeName);
}

function validProjection(row) {
  return validIdentity(row) && matches(token,row.run) && matches(uuid,row.processEpoch)
    && matches(uuid,row.backpackId) && integer(row.revision,Number.MAX_SAFE_INTEGER);
}

function write(db, action) {
  if (db.isTransaction) throw Error('Custody requires its own committed reservation before native dispatch');
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

// One private coordinator owns projection registration, exclusive custody and
// the trusted game command channel. Peer scene data is never native proof.
export function openStashCustody(db, {
  enabled, worldId, nativeFor, exclusive, timeout = 5000,
} = {}) {
  if (enabled !== true || !matches(worldKey,worldId) || typeof nativeFor !== 'function'
      || typeof exclusive !== 'function' || !integer(timeout,60_000) || timeout < 1)
    throw Error('Stash custody requires explicit enablement and a trusted native runtime');
  if (db.prepare("SELECT value FROM world_meta WHERE key='world_id'").get()?.value !== worldId)
    throw Error('Stash custody must use the authenticated world database');
  db.exec(`
    CREATE TABLE IF NOT EXISTS test_stash_native_custody (
      worldId TEXT NOT NULL, characterId TEXT NOT NULL, level TEXT NOT NULL, generation TEXT NOT NULL,
      actorNativeId INTEGER NOT NULL, bagNativeId INTEGER NOT NULL, nativeName TEXT NOT NULL,
      run TEXT NOT NULL, processEpoch TEXT NOT NULL, backpackId TEXT NOT NULL, revision INTEGER NOT NULL,
      phase TEXT NOT NULL CHECK(phase IN ('bound','dispatching','retired')),
      request TEXT, operationId TEXT, checkpoint TEXT,
      PRIMARY KEY(worldId,backpackId), UNIQUE(worldId,characterId,request),
      UNIQUE(worldId,processEpoch,bagNativeId),
      CHECK((phase='bound' AND request IS NULL AND operationId IS NULL AND checkpoint IS NULL)
        OR (phase='dispatching' AND request IS NOT NULL AND operationId IS NOT NULL AND checkpoint IS NULL)
        OR (phase='retired' AND request IS NOT NULL AND operationId IS NOT NULL AND checkpoint IS NOT NULL))
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS test_stash_custody_one_dispatch
      ON test_stash_native_custody(worldId,characterId) WHERE phase='dispatching';
  `);
  const lot = db.prepare(`SELECT i.owner,i.section,i.count,i.ammo,i.revision,p.run,p.character_id,
      EXISTS(SELECT 1 FROM inventory_consumption c WHERE c.item_id=i.id) AS spent
    FROM inventory_items i LEFT JOIN projected_items p ON p.item_id=i.id WHERE i.id=?`);
  const byLot = db.prepare('SELECT * FROM test_stash_native_custody WHERE worldId=? AND backpackId=?');
  const byIntent = db.prepare(`SELECT * FROM test_stash_native_custody WHERE
    worldId=? AND characterId=? AND level=? AND generation=? AND actorNativeId=? AND bagNativeId=? AND nativeName=?`);
  const unsubmitted = db.prepare(`SELECT c.* FROM test_stash_native_custody c
    WHERE worldId=? AND characterId=? AND level=? AND phase='retired'
    AND NOT EXISTS(SELECT 1 FROM inventory_consumption i WHERE i.item_id=c.backpackId)
    LIMIT 2`);
  const bind = db.prepare(`INSERT INTO test_stash_native_custody
    VALUES (?,?,?,?,?,?,?,?,?,?,?,'bound',NULL,NULL,NULL) ON CONFLICT DO NOTHING`);
  const latch = db.prepare(`UPDATE test_stash_native_custody SET phase='dispatching',request=?,operationId=?
    WHERE worldId=? AND backpackId=? AND phase='bound'
    AND NOT EXISTS(SELECT 1 FROM test_stash_native_custody WHERE worldId=? AND characterId=? AND phase='dispatching')`);
  const confirm = db.prepare(`UPDATE test_stash_native_custody SET phase='retired',checkpoint=?
    WHERE worldId=? AND backpackId=? AND operationId=? AND phase='dispatching'`);
  const running = new Map();

  function tracked(binding, allowSpent = false) {
    const row = lot.get(binding.backpackId);
    return row?.owner === binding.characterId && row.character_id === binding.characterId
      && row.run === binding.run && row.section === 'itm_backpack' && row.count === 1 && row.ammo === 0
      && row.revision === binding.revision && (allowSpent || row.spent === 0);
  }

  function registerProjection(binding) {
    if (!validProjection(binding) || binding.worldId !== worldId) return false;
    return write(db,() => {
      if (!tracked(binding)) return false;
      const current = byLot.get(worldId,binding.backpackId);
      if (current) return current.phase === 'bound' && same(projection,current,binding);
      return bind.run(...projection.map((key) => binding[key])).changes === 1;
    });
  }

  // The ordinary delivery/reconciliation pipeline must consult this before
  // projecting, restoring or moving the selected backpack outside custody.
  function holds(backpackId) {
    const record = matches(uuid,backpackId) && byLot.get(worldId,backpackId);
    return Boolean(record && record.phase !== 'bound');
  }

  function fencesProjection(backpackId) {
    return matches(uuid,backpackId) && !!byLot.get(worldId,backpackId);
  }

  function commandFor(record) {
    return select([...projection,'operationId','request'],record);
  }

  function authorization(command) {
    if (!validProjection(command) || command.worldId !== worldId) return false;
    const row = byLot.get(worldId,command.backpackId);
    return row?.phase === 'dispatching' && same([...projection,'operationId','request'],row,command)
      && tracked(row) && exclusive(command) === true;
  }

  function proof(command, report) {
    return report?.status === 'retired' && same([...projection,'operationId','request'],command,report);
  }

  function approval(evidence, row) {
    return {...select([...identity,'request'],evidence),backpackId:row.backpackId,revision:row.revision,
      section:'itm_backpack',count:1,exclusive:true};
  }

  async function resolveCustody(evidence, { signal } = {}) {
    if (!validIdentity(evidence) || evidence.worldId !== worldId || !matches(token,evidence.request)) return;
    signal?.throwIfAborted();
    evidence = select([...identity,'request'],evidence);
    let record = byIntent.get(...identity.map((key) => evidence[key]));
    if (!record || running.has(record.backpackId) || (record.request !== null && record.request !== evidence.request)
        || !tracked(record) || exclusive(commandFor(record)) !== true) return;
    if (record.phase === 'retired') return approval(evidence,record);
    const runtime = nativeFor(commandFor(record));
    if (!runtime || !['retire','observe','checkpoint'].every((key) => typeof runtime[key] === 'function')) return;

    const key = record.backpackId;
    running.set(key,true);
    try {
      const firstDispatch = record.phase === 'bound';
      if (firstDispatch) {
        const operationId = randomUUID();
        const reserved = write(db,() => {
          if (!tracked(record) || exclusive(commandFor(record)) !== true) return false;
          return latch.run(evidence.request,operationId,worldId,key,worldId,record.characterId).changes === 1;
        });
        if (!reserved) return;
        record = byLot.get(worldId,key);
      }
      const command = commandFor(record);
      function current() {
        signal?.throwIfAborted();
        return nativeFor(command) === runtime && authorization(command);
      }
      if (!current()) return;
      // After the latch, a retry can only observe. A throw can follow native dispatch.
      if (firstDispatch && await runtime.retire(Object.freeze({...command})) !== 'pending') return;

      const deadline = performance.now() + timeout;
      while (current() && performance.now() < deadline) {
        if (!proof(command,await runtime.observe(Object.freeze({...command})))) {
          await sleep(50,undefined,{signal});
          continue;
        }
        if (!current()) return;
        // A live worker snapshot may coalesce with one already in flight.
        const first = await runtime.checkpoint(Object.freeze({...command}));
        if (!matches(token,first?.stem) || !current()) return;
        const saved = await runtime.checkpoint(Object.freeze({...command}));
        if (!matches(token,saved?.stem) || first.stem === saved.stem || !current()
            || !proof(command,await runtime.observe(Object.freeze({...command}))) || !current()) return;
        const verified = write(db,() => confirm.run(saved.stem,worldId,key,command.operationId).changes === 1);
        if (verified) return approval(evidence,record);
        return;
      }
    } finally {
      running.delete(key);
    }
  }

  function available(live, backpackId, allowSpent) {
    if (live?.active !== true || !matches(uuid,live.characterId) || !matches(uuid,backpackId)) return;
    const row = byLot.get(worldId,backpackId);
    if (row?.phase === 'retired' && row.characterId === live.characterId && row.level === live.pose?.level
        && tracked(row,allowSpent) && exclusive(commandFor(row)) === true) return row;
  }

  function permitRequest(live, input) {
    const row = available(live,input?.backpackId,true);
    return !!row && row.request === input.request && row.revision === input.revision;
  }

  // This is one half of the replay check. A matching world placement and its
  // exact atomic spend must also exist before bypassing the live owner check.
  function recordedRetirement(live, input) {
    if (live?.active !== true || !matches(uuid,live.characterId) || !matches(uuid,input?.backpackId)) return false;
    const row = byLot.get(worldId,input.backpackId);
    return row?.phase === 'retired' && row.characterId === live.characterId && row.level === live.pose?.level
      && row.request === input.request && row.revision === input.revision;
  }

  // Called only for an authenticated bridge scope, never a game or peer row.
  // A placement journal and its lot spend commit together, so spent rows
  // already belong to the normal bridge receipt/replay path.
  function unsubmittedPlacement(scope) {
    if (scope?.worldId !== worldId || !matches(uuid,scope.characterId) || !matches(map,scope.level) ||
        !matches(uuid,scope.generation)) return;
    const rows = unsubmitted.all(worldId,scope.characterId,scope.level);
    if (rows.length !== 1) return;
    const [row] = rows;
    if (!tracked(row) || exclusive(commandFor(row)) !== true) return;
    return select(['request','backpackId','revision'],row);
  }

  return { registerProjection, resolveCustody, holds, fencesProjection, authorization, permitRequest, recordedRetirement, unsubmittedPlacement,
    canSpend: (live,backpackId) => Boolean(available(live,backpackId,false)) };
}
