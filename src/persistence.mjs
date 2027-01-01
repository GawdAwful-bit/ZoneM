import { singleUseFood } from './food.mjs';
import {openMedical} from './medical.mjs';
import {openLoadouts} from './loadout.mjs';
import {openGround} from './ground.mjs';
import {surfaceLevels} from './maps.mjs';
import { openInventory } from './inventory.mjs';
import { openLoot } from './loot.mjs';
import { randomUUID } from 'node:crypto';
import { validPosition, validYaw } from './world.mjs';

const levels = new Set(surfaceLevels);

export const isDeliverableStashLot = lot => lot?.section==='bandage' && lot.count===1 && lot.ammo===0 && lot.condition===1;
export const validStashDeliveryRun = run => typeof run==='string' && /^[A-Za-z0-9_-]{1,64}$/.test(run);

// The same managed lot can be projected once in each fresh native process.
// Its delivery ID is distinct from its inventory ID and any prior loot credit.
export function openStashClaimDelivery(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS stash_claim_delivery (
      item_id TEXT NOT NULL REFERENCES inventory_items(id),
      revision INTEGER NOT NULL, character_id TEXT NOT NULL REFERENCES characters(character_id),
      PRIMARY KEY(item_id,revision)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS stash_claim_delivery_recipient ON stash_claim_delivery(character_id,item_id);
    CREATE TABLE IF NOT EXISTS stash_claim_delivery_attempt (
      ordinal INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, item_id TEXT NOT NULL,
      revision INTEGER NOT NULL, run TEXT NOT NULL, acknowledged INTEGER NOT NULL DEFAULT 0 CHECK(acknowledged IN (0,1)),
      UNIQUE(item_id,revision,run), FOREIGN KEY(item_id,revision) REFERENCES stash_claim_delivery(item_id,revision)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS stash_claim_delivery_attempt_latest ON stash_claim_delivery_attempt(item_id,revision,ordinal);
  `);
  const current = `FROM stash_claim_delivery d JOIN inventory_items i ON
    i.id=d.item_id AND i.revision=d.revision AND i.owner=d.character_id`;
  const recent = `(SELECT MAX(a.ordinal) FROM stash_claim_delivery_attempt a WHERE a.item_id=d.item_id AND a.revision=d.revision)`;
  const unspent = `NOT EXISTS (SELECT 1 FROM inventory_consumption c WHERE c.item_id=d.item_id)`;
  const create = db.prepare('INSERT INTO stash_claim_delivery VALUES (?,?,?)');
  const managed = db.prepare(`SELECT 1 ${current} WHERE i.id=? AND i.owner=?`);
  const next = db.prepare(`SELECT i.id AS lot, i.revision, i.section, i.count, i.ammo, i.condition, attempt.id ${current}
    LEFT JOIN stash_claim_delivery_attempt attempt ON attempt.item_id=d.item_id AND attempt.revision=d.revision AND attempt.run=?
    WHERE d.character_id=? AND ${unspent} AND (attempt.id IS NULL OR (attempt.acknowledged=0 AND attempt.ordinal=${recent}))
    ORDER BY i.id LIMIT 8`);
  const addAttempt = db.prepare('INSERT INTO stash_claim_delivery_attempt(id,item_id,revision,run) VALUES (?,?,?,?)');
  const unprojected = db.prepare(`SELECT DISTINCT i.section ${current} WHERE d.character_id=? AND ${unspent}
    AND NOT EXISTS (SELECT 1 FROM stash_claim_delivery_attempt done WHERE done.ordinal=${recent} AND done.run=? AND done.acknowledged=1)`);
  const accept = db.prepare(`UPDATE stash_claim_delivery_attempt SET acknowledged=1 WHERE id=? AND run=? AND acknowledged=0
    AND ordinal=(SELECT ${recent} ${current} WHERE d.item_id=stash_claim_delivery_attempt.item_id
      AND d.revision=stash_claim_delivery_attempt.revision AND d.character_id=? AND ${unspent}) RETURNING item_id`);
  const projected = db.prepare(`INSERT OR REPLACE INTO projected_items(item_id,character_id,run) VALUES (?,?,?)`);

  function transaction(action) {
    db.exec('SAVEPOINT stash_claim_gear');
    try {
      const result=action();
      db.exec('RELEASE stash_claim_gear');
      return result;
    } catch (error) {
      db.exec('ROLLBACK TO stash_claim_gear; RELEASE stash_claim_gear');
      throw error;
    }
  }

  return {
    enqueue(characterId,item) {
      if (!db.isTransaction || !isDeliverableStashLot(item) || item.owner!==characterId)
        throw Error('Expected the exact stock stash lot in its ownership transaction');
      create.run(item.id,item.revision,characterId);
    },
    managed: (characterId,id)=>!!managed.get(id,characterId),
    blockedSections: (characterId,run)=>unprojected.all(characterId,validStashDeliveryRun(run) ? run : null).map(row=>row.section),
    next(characterId,run) {
      if (!validStashDeliveryRun(run)) return [];
      if (db.isTransaction) throw Error('Stash gear offer requires its own committed transaction');
      return transaction(()=>next.all(run,characterId).map(({lot,revision,id,...stock})=>{
        if (!isDeliverableStashLot(stock)) throw Error('Managed stash lot no longer matches the stock projector');
        if (!id) {
          id=randomUUID();
          addAttempt.run(id,lot,revision,run);
        }
        return {id,...stock};
      }));
    },
    acknowledge(characterId,run,ids) {
      if (!validStashDeliveryRun(run) || !ids.length) return [];
      return transaction(()=>{
        const acknowledged=[];
        for (const id of ids) {
          const row=accept.get(id,run,characterId);
          if (!row) continue;
          projected.run(row.item_id,characterId,run);
          acknowledged.push(id);
        }
        return acknowledged;
      });
    },
  };
}


// A character belongs to one authenticated principal on one server. Game
// process IDs, session UUIDs and editable display names are never lookup keys.
export function openWorld(db) {
  db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS world_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL);
    INSERT OR IGNORE INTO world_meta VALUES ('world_id',lower(hex(randomblob(16)))), ('schema','1');
    CREATE TABLE IF NOT EXISTS characters (
      player TEXT PRIMARY KEY, character_id TEXT UNIQUE NOT NULL,
      level TEXT NOT NULL,x REAL NOT NULL,y REAL NOT NULL,z REAL NOT NULL,yaw REAL NOT NULL,
      updated INTEGER NOT NULL
    );
    COMMIT;`);
  if (db.prepare("SELECT value FROM world_meta WHERE key='schema'").get().value !== '1')
    throw Error('Unsupported ZoneM world schema');
  const worldId = db.prepare("SELECT value FROM world_meta WHERE key='world_id'").get().value;
  db.prepare("INSERT OR IGNORE INTO world_meta VALUES ('epoch',?)").run(String(Date.now()));
  const epoch = Number(db.prepare("SELECT value FROM world_meta WHERE key='epoch'").get().value);
  if (!Number.isSafeInteger(epoch) || epoch <= 0) throw Error('Invalid world epoch');
  function clock(now = Date.now()) {
    // Match Anomaly's six game seconds per wall second, even with zero players.
    const elapsed = Math.max(0, Math.floor((now - epoch) / 10000));
    const minute = (600 + elapsed) % 1440;
    const weather = ['w_clear1', 'w_partly1', 'w_cloudy1', 'w_clear2'][Math.floor(elapsed / 120) % 4];
    return { type: 'clock', minute, weather };
  }
  const find = db.prepare('SELECT * FROM characters WHERE player=?');
  const record = db.prepare(`INSERT INTO characters VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(player) DO UPDATE SET level=excluded.level,x=excluded.x,y=excluded.y,z=excluded.z,
      yaw=excluded.yaw,updated=excluded.updated WHERE character_id=excluded.character_id`);
  function character(player) {
    const row = find.get(player);
    if (!row) return { id: randomUUID() };
    const { x, y, z, yaw } = row;
    if (!levels.has(row.level) || !validPosition(row) || !validYaw(row))
      throw Error('Invalid saved character position');
    return { id: row.character_id, spawn: { level: row.level, x, y, z, yaw } };
  }
  function checkpoint(sessions) {
    const dirty = [];
    for (const s of sessions) if (s.characterId && s.saved !== s.pose) dirty.push(s);
    if (!dirty.length) return;
    db.exec('BEGIN IMMEDIATE');
    try {
      const now = Date.now();
      for (const { pose: p, characterId } of dirty) {
        if (!record.run(p.id, characterId, p.level, p.x, p.y, p.z, p.yaw ?? 0, now).changes)
          throw Error('Character identity changed');
      }
      db.exec('COMMIT');
      for (const s of dirty) s.saved = s.pose;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS character_vitals(
      character_id TEXT PRIMARY KEY REFERENCES characters(character_id),
      hp REAL NOT NULL CHECK(hp BETWEEN 0 AND 1),
      recover_at INTEGER CHECK(recover_at >= 0)
    ) STRICT;
  `);
  const getVitals=db.prepare('SELECT hp,recover_at FROM character_vitals WHERE character_id=?');
  const putVitals=db.prepare(`INSERT INTO character_vitals VALUES(?,?,?)
    ON CONFLICT(character_id) DO UPDATE SET hp=excluded.hp,recover_at=excluded.recover_at`);
  function vitals(id) {
    const row=getVitals.get(id);
    return row && {hp:row.hp, recoverAt:row.recover_at};
  }
  function saveVitals(id,hp,recoverAt=null) {
    if (!Number.isFinite(hp) || hp<0 || hp>1 ||
        (recoverAt!==null && (!Number.isSafeInteger(recoverAt)||recoverAt<0))) throw Error('Invalid character vitals');
    putVitals.run(id,hp,recoverAt);
  }

  const medical=openMedical(db);
  const kitSections=new Set(['medkit','medkit_army','medkit_scientic']);
  const ground=openGround(db);
  const loadouts=openLoadouts(db);
  const loot=openLoot(db);
  // The trusted host adapter has already matched an actual native item to the
  // authenticated looter. No client inventory observation can credit a lot.
  let confirming;
  const inventory=openInventory(db,{isStockSection:section=>section===confirming});
  // A projection is the native copy materialized in one running game.
  // Its acknowledgement never changes the owner or creates stock.
  db.exec(`CREATE TABLE IF NOT EXISTS projected_items(
    item_id TEXT PRIMARY KEY REFERENCES inventory_items(id),
    character_id TEXT NOT NULL REFERENCES characters(character_id),
    run TEXT NOT NULL
  ) STRICT;`);
  const projected=db.prepare('SELECT 1 FROM projected_items WHERE item_id=? AND character_id=? AND run=?');
  const delivered=db.prepare('INSERT OR REPLACE INTO projected_items SELECT id,owner,? FROM inventory_items WHERE owner=? AND id=?');
  const stashDelivery=openStashClaimDelivery(db);
  const balances=db.prepare(`SELECT i.section,SUM(
      CASE WHEN substr(i.section,1,5)='ammo_' THEN i.count*i.ammo ELSE i.count END - ifnull(c.units,0)
    ) AS available FROM inventory_items i LEFT JOIN inventory_consumption c ON c.item_id=i.id
    WHERE i.owner=? GROUP BY i.section HAVING available>0`);
  const fmj='ammo_9x18_fmj';
  // The receipt is the original grant. Restoration uses the inventory lot
  // instead, so any depletion or completed projection makes the old grant
  // ineligible for delivery through the live receipt queue.
  const liveLoot=db.prepare(`
    SELECT r.id, r.section, r.count, r.condition, r.ammo FROM loot_receipts r
    WHERE r.character_id=? AND r.acknowledged=0 AND r.section IS NOT ?
      AND NOT EXISTS (
        SELECT 1 FROM inventory_items i WHERE i.id=r.id AND (
          i.owner IS NOT r.character_id OR i.revision<>0
          OR EXISTS (SELECT 1 FROM inventory_consumption c WHERE c.item_id=i.id)
          OR EXISTS (SELECT 1 FROM projected_items p WHERE p.item_id=i.id AND p.character_id=r.character_id AND p.run=?)
          OR EXISTS (SELECT 1 FROM stash_claim_delivery d WHERE d.item_id=i.id AND d.revision=i.revision AND d.character_id=i.owner)
        )
      )
    ORDER BY r.ordinal LIMIT 8
  `);
  const legacyAmmo=db.prepare(`SELECT i.id, i.count*i.ammo-ifnull(c.units,0) AS rounds
    FROM inventory_items i LEFT JOIN inventory_consumption c ON c.item_id=i.id
    WHERE i.owner=? AND i.section=? AND NOT EXISTS(SELECT 1 FROM pm_loadout_credits p WHERE p.source='loot' AND p.id=i.id)`);
  const ackRestored=db.prepare('UPDATE loot_receipts SET acknowledged=1 WHERE character_id=? AND section=? AND acknowledged=0');
  function firstAid(characterId) {
    let waiting=medical.get(characterId);
    const initial=waiting;
    return {
      initial,
      observe(counts) {
        if(waiting) {
          if(!counts || [...kitSections].some(k=>counts[k]!==waiting[k]))return;
          for(const section of kitSections)ackRestored.run(characterId,section);
          waiting=undefined;
          return;
        }
        medical.observeDecrease(characterId,counts);
      },
      credited(){waiting=medical.get(characterId)},
      ready(){return !waiting},
      available(section,count){return !waiting && medical.get(characterId)[section]===count},
      assist(patient,section,token){
        if(waiting)return false;
        try { return !medical.aid(characterId,patient,section,token).replayed }
        catch(error){
          if(['DONOR_DOWNED','PATIENT_NOT_DOWNED','NO_MEDICAL_USES','AID_CONFLICT'].includes(error.code))return false;
          throw error;
        }
      },
    };
  }
  function ammunition(characterId){
    for(const {id,rounds} of legacyAmmo.all(characterId,fmj))
      if(rounds>0)loadouts.credit(characterId,id,rounds);
    let last=loadouts.get(characterId),syncing=true,creditedUntil=0;
    return {
      initial:last,
      observe(stock,now) {
        const pm=stock.pm;
        if(pm?.ready!==true || !Number.isInteger(pm.loaded) || !Number.isFinite(pm.condition) ||
            (stock.weapon==='wpn_pm' && stock.loaded!==pm.loaded))return;
        if(syncing && (pm.loaded!==last.loaded || stock.reserve!==last.reserve))return;
        // Do not spend a pickup that the client has not materialized yet.
        if(now<creditedUntil && last.reserve>stock.reserve)return;
        const next=loadouts.observe(characterId,{loaded:pm.loaded,reserve:stock.reserve,condition:pm.condition});
        if(!next)return;
        if(syncing){
          syncing=false;
          ackRestored.run(characterId,fmj);
        }
        if(stock.reserve>=last.reserve)creditedUntil=0;
        const spent=last.loaded+last.reserve-next.loaded-next.reserve;
        last=next;
        return spent;
      },
      ready(){return !syncing},
      take(row,now) {
        last=loadouts.take(characterId,row.id,row.count);
        creditedUntil=now+5000;
      },
      credited(now){
        last=loadouts.get(characterId);
        creditedUntil=now+5000;
      }
    };
  }
  const useReceipt=db.prepare('SELECT payload FROM inventory_requests WHERE actor=? AND request=?');
  function liveInventory(characterId,run,pm,aid,{stashReceipts=false}={}) {
    let cursor='', restoring=true, holdings, offset=0;
    const pending=new Map(), seen=new Map();
    // One-use stock food only. The game keeps its normal eligibility checks
    // and effects. The server chooses both the item type and the debit.
    const offers=new Map(), settling=new Set();
    let lastUse;
    function use(request, stock, active=true) {
      if(!run || !/^[A-Za-z0-9_-]{1,64}$/.test(run))return;
      const ready=active && !restoring && !pending.size;
      for(const section of singleUseFood) {
        const held=holdings?.get(section);
        if(!ready || !held || settling.has(section) || seen.get(section)!==held)
          offers.delete(section);
        else if(request===undefined && !offers.has(section))
          offers.set(section,randomUUID().replaceAll('-',''));
      }
      if(request===undefined) {
        if(offers.size)return {offers:Object.fromEntries(offers)};
        return;
      }
      if(typeof request!=='string'||!/^[0-9a-f]{32}$/.test(request))return;
      const key='use_'+request;
      const reply=approved=>({request,approved});
      if(request===lastUse)return reply(true);
      let section=singleUseFood.find(name=>offers.get(name)===request);
      if(!section) {
        // A dropped response can cross a socket or server restart. Only
        // replay a committed decision for this exact character and game.
        const payload=useReceipt.get(characterId,key)?.payload;
        if(!payload)return reply(false);
        section=singleUseFood.find(name=>payload===JSON.stringify(['consume',name,1,run]));
        if(!section)return reply(false);
      } else {
        offers.delete(section);
        const held=holdings.get(section);
        if(stock?.[section]!==held)return reply(false);
        try {
          inventory.depletion.consume(characterId,section,1,key,run);
        } catch(error) {
          if(error.code==='INSUFFICIENT_UNITS'||error.code==='REQUEST_CONFLICT')return reply(false);
          throw error;
        }
        if(held===1)holdings.delete(section);
        else holdings.set(section,held-1);
      }
      lastUse=request;
      // A later frame may still contain the spent item until the native
      // callback finishes. Ignore only that section's delayed count.
      const remaining=holdings?.get(section)??0;
      if(remaining>0 && stock?.[section]>remaining)settling.add(section);
      seen.set(section,remaining);
      return reply(true);
    }
    function acknowledge(ids) {
      if(stashReceipts===true && stashDelivery.acknowledge(characterId,run,ids).length)seen.delete('bandage');
      for(const id of ids) {
        const entry=pending.get(id);
        pending.delete(id);
        if(!entry)continue;
        const parent=entry.parent;
        if(run && !stashDelivery.managed(characterId,parent) && ![...pending.values()].some(p=>p.parent===parent))
          delivered.run(run,characterId,parent);
      }
      holdings=undefined;
    }
    function next() {
      for(const [id,entry] of pending)if(stashDelivery.managed(characterId,entry.parent))pending.delete(id);
      if(!pending.size && stashReceipts===true) {
        const rows=stashDelivery.next(characterId,run);
        if(rows.length)return rows;
      }
      if(!pending.size && restoring) {
        // Yield after one page even if all eight lots are spent.
        const page=inventory.page(characterId,cursor);
        for(const lot of page) {
          cursor=lot.id;
          if(stashDelivery.managed(characterId,lot.id))continue;
          if((pm && lot.section===fmj) || (aid && kitSections.has(lot.section))) continue;
          if(run && projected.get(lot.id,characterId,run))continue;
          for(const row of inventory.depletion.remaining(lot))pending.set(row.id,{row,parent:lot.id});
        }
        if(page.length<8)restoring=false;
      }
      if(!pending.size && !restoring) {
        const blockedSection=pm && !pm.ready() ? fmj : null;
        for(const item of liveLoot.all(characterId,blockedSection,run || null)) {
          const row={...item};
          pending.set(row.id,{row,parent:row.id});
        }
      }
      return [...pending.values()].slice(0,8).map(entry=>entry.row);
    }
    function observe(samples) {
      if(restoring || pending.size || !samples || Array.isArray(samples) || typeof samples!=='object')return;
      const blocked=stashDelivery.blockedSections(characterId,run);
      for(const section of blocked)seen.delete(section);
      for(const [section,units] of Object.entries(samples)) {
        if(blocked.includes(section))continue;
        const held=holdings?.get(section);
        if(!held || !Number.isSafeInteger(units) || units<0 || units>100000)continue;
        // After a reconnect the native bag can still contain the already
        // debited food. Never establish a depletion baseline above the ledger.
        if(units>held && singleUseFood.includes(section)) {
          offers.delete(section);
          settling.add(section);
          continue;
        }
        if(settling.has(section)) {
          if(units>held)continue;
          settling.delete(section);
        }
        const before=seen.get(section);
        if(units!==before)offers.delete(section);
        if(before!==undefined && units<before){
          const used=Math.min(held,before-units);
          inventory.depletion.consume(characterId,section,used,randomUUID());
          if(used===held)holdings.delete(section);
          else holdings.set(section,held-used);
        }
        // A native object can appear a frame after its creation acknowledgement.
        if(before!==undefined || units>=held)seen.set(section,units);
      }
    }
    function track() {
      if(restoring || pending.size)return [];
      holdings??=new Map(balances.all(characterId).map(row=>[row.section,row.available]));
      if(pm)holdings.delete(fmj);
      if(aid)for(const section of kitSections)holdings.delete(section);
      const blocked=stashDelivery.blockedSections(characterId,run);
      const names=[...holdings.keys()].filter(section=>!blocked.includes(section));
      if(names.length<=8)return names;
      const slice=names.slice(offset,offset+8);
      offset=(offset+8>=names.length?0:offset+8);
      return slice;
    }
    return {next,acknowledge,observe,track,use};
  }
  function confirmLoot(characterId,grant) {
    db.exec('SAVEPOINT native_item');
    try {
      const status=loot.enqueue(characterId,grant);
      confirming=grant.section;
      const {id,...item}=grant;
      inventory.grant(characterId,id,item);
      if(kitSections.has(item.section)){
        if(item.count!==1)throw Error('Expected one host kit per receipt');
        medical.grant(characterId,item.section,item.ammo,id);
      }
      if(item.section===fmj && item.ammo>0)loadouts.credit(characterId,id,item.ammo*item.count);
      db.exec('RELEASE native_item');
      return status;
    } catch(error) {
      db.exec('ROLLBACK TO native_item; RELEASE native_item');
      throw error;
    } finally { confirming=undefined; }
  }
  return { worldId, character, checkpoint, clock, ground, medical, firstAid, ammunition, loadouts, loot, confirmLoot, inventory, liveInventory, vitals, saveVitals };
}
