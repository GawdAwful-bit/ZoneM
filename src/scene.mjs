import { nearest } from './world.mjs';
import { createShotPolicy } from './shot-policy.mjs';
import { randomUUID } from 'node:crypto';

const finite = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// Native observations belong to one running game. A restarted Anomaly game
// generates its own ALife IDs, so these must never be written as character gear.
export function createScene(cordonGeometry, simulation, saveVitals, ground, treatment,
  { visibilityRadius = 150, maxVisible = 47 } = {}) {
  const peerRadiusSquared = Math.min(100, visibilityRadius) ** 2;
  const drops = new Map((ground?.list()??[]).map(row=>[row.id,{...row,source:'-'}]));
  const sessions = new Map();

  const outfits=new Set(['novice_outfit','novice_outfit_camo','novice_outfit_tourist','stalker_outfit','nbc_outfit',
    'stalker_autumn_outfit','stalker_bear_outfit','stalker_graphite_outfit','stalker_drought_outfit','stalker_predator_outfit',
    'bandit_novice_outfit',
    'bandit_novice_outfit_alt','cs_novice_outfit','dolg_novice_outfit','svoboda_novice_outfit']);
  const aidKits = new Set(['medkit','medkit_army','medkit_scientic']);
  function available(ally,player,now,geometry) {
    const pose=player.pose;
    return !player.down && ally!==player && ally?.down && ally.pose?.level===pose.level &&
      now-ally.at<=3000 && distance(pose,ally.pose)<=2.5 && (!geometry || geometry.allows(pose,ally.pose));
  }
  function heal(ally,hp) {
    saveVitals?.(ally.pose.id,hp,null);
    ally.awaitRevive=true;
    ally.down=false;
    ally.reservation=undefined;
    ally.hp=ally.healed=hp;
    ally.revives=(ally.revives??0)+1;
  }
  function update(pose, m, now, recordLoot, ammunition) {
    const geometry = typeof cordonGeometry==='function'?cordonGeometry(pose.level):pose.level === 'l01_escape' ? cordonGeometry : undefined;
    const { inventory, actions } = m;
    if (!inventory || !validId(inventory.weapon) || !finite(inventory.loaded, 4096) ||
        !finite(inventory.reserve, 100000) || !Number.isFinite(inventory.hp) ||
        inventory.hp < 0 || inventory.hp > 1 || !Array.isArray(actions) || actions.length > 6 ||
        !actions.every((a) => a && finite(a.seq, 10000000) && validId(a.id) &&
          ['drop', 'take', 'shot', 'loot', 'claim', 'down', 'aid', 'treat', 'recover'].includes(a.type) && (a.type!=='claim' || validId(a.token)) && finite(a.count, 4096))) return;
    if (m.rows !== undefined && (!Array.isArray(m.rows) || m.rows.length)) return;
    const id = pose.id;
    const player = sessions.get(id) ?? { ack: 0, spent: 0, shots: 0 };
    if (m.seq !== undefined) {
      if (!Number.isSafeInteger(m.seq) || m.seq < 0 || m.seq <= (player.frame ?? -1)) return;
      player.frame=m.seq;
    }
    const delta=ammunition?.observe(inventory,now);
    if (inventory.reserve < player.reserve) {
      player.spent += ground ? Math.min(player.reserve-inventory.reserve,delta??0) : player.reserve - inventory.reserve;
      player.spentAt = now;
    } else if (inventory.reserve > player.reserve) player.spent = 0;
    if (now - player.spentAt > 5000) player.spent = 0;
    player.reserve = inventory.reserve;
    player.pose = pose;
    player.at = now;
    player.hp = inventory.hp;
    player.outfit=(pose.flags&2) && outfits.has(inventory.outfit)?inventory.outfit:undefined;
    player.reload=inventory.reload===true;
    player.aim=inventory.aim===true && !player.reload;
    player.weapon = /^wpn_[a-z0-9_]{1,59}$/.test(inventory.weapon) ? inventory.weapon : undefined;
    player.addons=player.weapon && finite(inventory.addons,7) ? inventory.addons : 0;
    const grants = [], intents=[];
    if(player.aid?.expires<=now) player.aid=undefined;
    const aidCount=section=>Object.hasOwn(inventory.kits??{},section) && finite(inventory.kits[section],4096)
      ? inventory.kits[section] : undefined;
    if(player.observedWeapon!==inventory.weapon){
      player.observedWeapon=inventory.weapon;
      player.confirm=/^wpn_[a-z0-9_]{1,59}$/.test(inventory.weapon)
        ? createShotPolicy({section:inventory.weapon}):undefined;
    }
    for (const action of actions) {
      if (action.seq <= player.ack) continue;
      player.ack = action.seq;
      const { count } = action;
      if (action.type === 'down') {
        if (!player.down && inventory.hp < 0.1) {
          player.down = true;
          player.recoverAt = now + 20000;
        }
      } else if(action.type==='recover'){
        if(player.down && now>=player.recoverAt && !(player.reservation?.expires>now))heal(player,0.35);
      } else if (player.down) continue;
      else if(action.type==='aid') {
        const ally=sessions.get(action.id);
        if(!available(ally,player,now,geometry) || player.aid || ally.reservation?.expires>now ||
            !aidKits.has(action.section) || count<1 || count!==aidCount(action.section) ||
            (treatment && !treatment.available(id,action.section,count)))continue;
        // Only one rescuer may start a native medkit transfer at a time.
        const offer={target:action.id,seq:action.seq,token:randomUUID(),section:action.section,count,expires:now+5000};
        player.aid=ally.reservation=offer;
      } else if(action.type==='treat'){
        const offer=player.aid;
        const ally=sessions.get(action.id);
        if(!offer || offer.token!==action.token || offer.target!==action.id || ally?.reservation!==offer ||
            !available(ally,player,now,geometry) || aidCount(offer.section)!==offer.count-1)continue;
        if(treatment && !treatment.assist(id,offer.target,offer.section,offer.token))continue;
        player.aid=undefined;
        heal(ally,1);
      }
      else if (action.type === 'shot') {
        if (!action.id.startsWith('wpn_') || inventory.weapon !== action.id) continue;
        intents.push(action);
      } else if (action.type === 'loot' || action.type==='claim') {
        simulation?.loot(pose, action, now, geometry,recordLoot,inventory);
      } else if (action.type === 'drop') {
        if (count < 1 || count > 16 || count > player.spent || drops.size >= 128) continue;
        const pos = action.position;
        if (!pos || ![pos.x, pos.y, pos.z].every(Number.isFinite) || distance(pose, pos) > 3) continue;
        if (Array.from(drops.values()).filter((d) => d.owner === id).length >= 16) continue;
        player.spent -= count;
        const key = randomUUID().replaceAll('-', '');
        const row={id:key,owner:id,level:pose.level,source:action.id,x:pos.x,y:pos.y,z:pos.z,count};
        ground?.place(row);
        drops.set(key,row);
      } else {
        const drop = drops.get(action.id);
        if (!drop || drop.level !== pose.level || distance(pose, drop) > 3 || (geometry && !geometry.allows(pose, drop))) continue;
        if(ground && (!ammunition || !ground.take(drop.id,row=>ammunition.take(row,now)))) continue;
        drops.delete(drop.id);
        grants.push({ id: drop.id, count: drop.count });
      }
    }
    if(player.confirm && ammunition && inventory.weapon==='wpn_pm' && delta===undefined) {
      player.confirm.reset();
    } else if(player.confirm){
      const reserve=inventory.compatible??(inventory.weapon==='wpn_pm'?inventory.reserve:undefined);
      const frame={seq:m.seq,inventory:{...inventory,reserve},actions:intents};
      const capture = simulation?.captureShot && ((p,a)=>simulation.captureShot(p,a,now,geometry));
      for(const shot of player.confirm.update(pose,frame,now,!player.down,capture)){
        player.shots++;
        simulation?.shoot(shot.pose,shot.action,now,geometry,shot.contact);
      }
    }
    if(player.down) saveVitals?.(id,0.05,player.recoverAt);
    else if(!player.awaitRevive || inventory.hp>0.1) {
      player.awaitRevive=false;
      saveVitals?.(id,inventory.hp,null);
    }
    sessions.set(id, player);
    const candidates = [];
    for (const [peer, remote] of sessions) {
      if (peer === id || remote.pose?.level !== pose.level || now - remote.at > 3000) continue;
      const p = remote.pose;
      const d = (pose.x - p.x) ** 2 + (pose.y - p.y) ** 2 + (pose.z - p.z) ** 2;
      if (d <= peerRadiusSquared) candidates.push({ p, d, remote });
    }
    // Late arrivals, including wounded players, compete by the same distance
    // and identity ordering as the movement stream, never by connection order.
    const peers = nearest(candidates, maxVisible).map(({ p, remote }) => ({
      id: p.id, ...(!remote.down && remote.addons && { addons:remote.addons }),
      ...(remote.outfit && { outfit:remote.outfit }), hp: remote.down ? 0 : remote.hp,
      shots: remote.shots, ...(remote.aim && { aim:true }),
      ...(remote.reload && !remote.down && { reload:true }), weapon: remote.down ? undefined : remote.weapon,
    }));
    const nearby = [], own = [];
    for (const drop of drops.values()) {
      if (drop.level !== pose.level || (drop.owner !== id && distance(pose, drop) > 25)) continue;
      const { owner, source, level, ...item } = drop;
      (owner === id ? own : nearby).push({ ...item, source: owner === id ? source : '-' });
    }
    const strikes=simulation?.defend?.(pose,now,player.down,m.strikeAck);
    const body=simulation?.inspectState?.(pose,now,player.down,geometry,inventory);
    return { type: 'scene', ...(body && {body}), ...(strikes?.length && {strikes}), ack: player.ack, rows: simulation?.view(pose, now) ?? [], rewards: simulation?.collect(id, pose.level) ?? [], peers, drops: own.concat(nearby).slice(0, 16), grants,
      ...(player.aid && !player.down && {aid:player.aid}),
      ...(player.healed && {healed:player.healed}),
      down: !!player.down, revives: player.revives ?? 0,
      recover: player.down ? Math.max(0, Math.ceil((player.recoverAt - now) / 1000)) : 0 };
  }
  function leave(id) {
    simulation?.leave(id);
    const aid=sessions.get(id)?.aid;
    if(aid && sessions.get(aid.target)?.reservation===aid)sessions.get(aid.target).reservation=undefined;
    sessions.delete(id);
    for(const [key,drop] of drops)if(drop.owner===id){
      if(!ground)drops.delete(key);
      else drop.source='-';
    }
  }
  function downUntil(id) {
    const player = sessions.get(id);
    return player?.down ? player.recoverAt : undefined;
  }
  function resumeDown(id, recoverAt) {
    sessions.set(id, { ack: 0, spent: 0, shots: 0, down: true, recoverAt });
  }
  return { update, leave, transfer: leave, downUntil, resumeDown, down: (id) => downUntil(id) !== undefined };
}
