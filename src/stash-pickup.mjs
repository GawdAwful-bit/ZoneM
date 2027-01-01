import { isDeliverableStashLot, validStashDeliveryRun } from './persistence.mjs';
import { validPosition } from './world.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const worldKey = /^[a-f0-9]{32}$/;
const levelKey = /^[a-z0-9_]{1,64}$/;
const stem = /^[A-Za-z0-9_-]{1,96}$/;
const inputKeys = ['takeRequest', 'containerId', 'containerRevision'];
const metadata = ['section', 'count', 'ammo', 'condition'];
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const integer = (value, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= 0 && value <= max;
const same = (keys, one, two) => !!one && !!two && keys.every(key => one[key] === two[key]);
const distance = (one,two) => Math.hypot(one.x-two.x,one.y-two.y,one.z-two.z);

function fail(code) { throw Object.assign(Error(code),{code}); }

function request(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== inputKeys.length ||
      !inputKeys.every(key=>Object.hasOwn(input,key)) || !matches(uuid,input.takeRequest) || !matches(uuid,input.containerId) ||
      !integer(input.containerRevision) || input.containerRevision < 1) fail('INVALID_STASH_PICKUP_REQUEST');
  const {takeRequest,containerId,containerRevision} = input;
  return {takeRequest,containerId,containerRevision};
}

function receipt(claim) {
  try { return {command:JSON.parse(claim.command), result:JSON.parse(claim.result)}; }
  catch { fail('STASH_PICKUP_TAKE_UNVERIFIED'); }
}

// Eligibility only. Native retirement must acquire its own durable fence and
// revalidate this evidence before changing the worker or crediting a backpack.
export function openStashPickupValidation(db,{enabled,worldId,liveSession,readApproved,reachable}={}) {
  if (enabled !== true || !matches(worldKey,worldId) || [liveSession,readApproved,reachable].some(fn=>typeof fn !== 'function') ||
      db.prepare("SELECT value FROM world_meta WHERE key='world_id'").get()?.value !== worldId)
    throw Error('Stash pickup validation requires an admitted world, trusted worker reads and explicit enablement');

  const placement = db.prepare(`SELECT s.character_id AS placer,s.backpack,s.backpack_revision,s.level,s.x,s.y,s.z,
      s.checkpoint,c.revision,i.owner,i.section,i.count,i.ammo,i.revision AS lot_revision,debit.units
    FROM test_native_stashes s JOIN inventory_containers c ON c.world_id=? AND c.level=s.level AND c.container_id=s.id
    JOIN inventory_items i ON i.id=s.backpack LEFT JOIN inventory_consumption debit ON debit.item_id=s.backpack
    WHERE s.level=? AND s.id=?`);
  const pending = db.prepare('SELECT 1 FROM stash_claims WHERE container_id=? AND result IS NULL');
  const contents = db.prepare(`SELECT 1 FROM inventory_items WHERE drop_level=? AND
    CASE WHEN json_valid(location) THEN json_extract(location,'$.containerId') END = ? LIMIT 1`);
  const take = db.prepare('SELECT container_id,item_id,checkpoint,result,command FROM stash_claims WHERE character_id=? AND request=?');
  const delivery = db.prepare(`SELECT a.id AS acknowledgement,i.section,i.count,i.ammo,i.condition FROM stash_claim_delivery d
    JOIN inventory_items i ON i.id=d.item_id AND i.owner=d.character_id AND i.revision=d.revision
    JOIN projected_items p ON p.item_id=d.item_id AND p.character_id=d.character_id
    JOIN stash_claim_delivery_attempt a ON a.item_id=d.item_id AND a.revision=d.revision AND a.run=p.run
    WHERE d.item_id=? AND d.revision=? AND d.character_id=? AND a.run=? AND a.acknowledged=1
    AND a.ordinal=(SELECT MAX(latest.ordinal) FROM stash_claim_delivery_attempt latest WHERE latest.item_id=d.item_id AND latest.revision=d.revision)
    AND NOT EXISTS(SELECT 1 FROM inventory_consumption spent WHERE spent.item_id=d.item_id)`);

  function session(handle) {
    const live = liveSession(handle);
    if (live?.active !== true || !matches(uuid,live.characterId) || !matches(levelKey,live.pose?.level) || !validPosition(live.pose) ||
        !validStashDeliveryRun(live.run)) fail('STASH_UNAUTHENTICATED');
    return live;
  }

  function access(live,target) {
    if (distance(live.pose,target)>3 || reachable(live,target,'pickup') !== true) fail('STASH_OUT_OF_REACH');
  }

  function snapshot(scope,input) {
    if (db.isTransaction) fail('STASH_PICKUP_TRANSACTION');
    db.exec('BEGIN');
    try {
      const {level,characterId,run} = scope;
      const placed = placement.get(worldId,level,input.containerId);
      if (!matches(stem,placed?.checkpoint) || !validPosition(placed) || !matches(uuid,placed.placer) || !matches(uuid,placed.backpack) ||
          !integer(placed.backpack_revision) || placed.lot_revision !== placed.backpack_revision || placed.owner !== placed.placer ||
          placed.section !== 'itm_backpack' || placed.count !== 1 || placed.ammo !== 0 || placed.units !== 1)
        fail('STASH_PICKUP_PLACEMENT_UNVERIFIED');
      if (placed.revision !== input.containerRevision) fail('CONTAINER_CHANGED');
      if (pending.get(input.containerId)) fail('STASH_CLAIM_BUSY');
      if (contents.get(level,input.containerId)) fail('STASH_PICKUP_NOT_EMPTY');
      const claim = take.get(characterId,input.takeRequest);
      if (claim?.container_id !== input.containerId || !matches(stem,claim.checkpoint) || !matches(uuid,claim.item_id) || !claim.result)
        fail('STASH_PICKUP_TAKE_UNVERIFIED');
      const {command,result} = receipt(claim);
      const ref = {worldId,level,containerId:input.containerId,revision:input.containerRevision};
      const item = result?.item;
      if (!same(['worldId','level','containerId','revision'],result?.container,ref) || !command || command.request !== input.takeRequest ||
          command.characterId !== characterId || command.worldId !== worldId || command.level !== level ||
          command.containerId !== input.containerId || command.itemId !== claim.item_id || item?.id !== claim.item_id ||
          !integer(command.containerRevision) || command.containerRevision + 1 !== ref.revision ||
          !integer(command.itemRevision) || !integer(item.revision) || command.itemRevision + 1 !== item.revision ||
          !isDeliverableStashLot(item) || !same(metadata,command,item) || !integer(command.boxNativeId,65534) ||
          !integer(command.itemNativeId,65534) || command.itemNativeId === command.boxNativeId || !validPosition(command) ||
          distance(command,placed)>0.5) fail('STASH_PICKUP_TAKE_UNVERIFIED');
      const delivered = delivery.get(item.id,item.revision,characterId,run);
      if (!matches(uuid,delivered?.acknowledgement) || !same(metadata,delivered,item)) fail('STASH_PICKUP_DELIVERY_UNCONFIRMED');
      return {placed,claim,command,item,ref,acknowledgement:delivered.acknowledgement};
    } finally { db.exec('ROLLBACK'); }
  }

  return {
    async verify(handle,input) {
      input = request(input);
      const caller = session(handle);
      const scope = {characterId:caller.characterId,id:caller.id,run:caller.run,level:caller.pose.level};
      const before = snapshot(scope,input);
      const anchor = {level:scope.level,x:before.placed.x,y:before.placed.y,z:before.placed.z};
      access(caller,anchor);
      // Require one verified worker read of both the tagged ALife record and
      // the online stock box. The provider must recheck the worker binding.
      const native = await readApproved(handle,input.containerId);
      const current = session(handle);
      if (!same(['characterId','run','id'],scope,current) || current.pose.level !== scope.level) fail('STASH_UNAUTHENTICATED');
      if (!same(['worldId','level','containerId','revision'],native?.container,before.ref) ||
          native.nativeId !== before.command.boxNativeId || native.checkpoint !== before.placed.checkpoint ||
          native.position?.level !== scope.level || !validPosition(native.position) || distance(native.position,anchor)>0.5 ||
          !Array.isArray(native.items) || native.items.length !== 0 || native.liveBox?.nativeId !== native.nativeId ||
          native.liveBox.section !== 'inv_backpack' || native.liveBox.empty !== true) fail('STASH_PICKUP_NATIVE_UNVERIFIED');
      access(current,native.position);
      const after = snapshot(scope,input);
      if (!same(Object.keys(before.placed),before.placed,after.placed) || !same(Object.keys(before.claim),before.claim,after.claim) ||
          before.acknowledgement !== after.acknowledgement) fail('STASH_PICKUP_CHANGED');

      return Object.freeze({characterId:scope.characterId,run:scope.run,takeRequest:input.takeRequest,
        container:Object.freeze(before.ref),position:Object.freeze({...anchor}),nativeId:native.nativeId,
        placedFrom:Object.freeze({backpackId:before.placed.backpack,revision:before.placed.backpack_revision,section:before.placed.section}),
        placementCheckpoint:before.placed.checkpoint,takeCheckpoint:before.claim.checkpoint,acknowledgement:before.acknowledgement});
    },
  };
}
