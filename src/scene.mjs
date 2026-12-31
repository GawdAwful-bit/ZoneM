import { createShotPolicy } from './shot-policy.mjs';
import { randomUUID } from 'node:crypto';

const finite = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// Native observations belong to one running game. A restarted Anomaly game
// generates its own ALife IDs, so these must never be written as character gear.
export function createScene(cordonGeometry, simulation) {
  const drops = new Map();
  const sessions = new Map();

  function update(pose, m, now, recordLoot) {
    const geometry = typeof cordonGeometry==='function'?cordonGeometry(pose.level):pose.level === 'l01_escape' ? cordonGeometry : undefined;
    const { inventory, actions } = m;
    if (!inventory || !validId(inventory.weapon) || !finite(inventory.loaded, 4096) ||
        !finite(inventory.reserve, 100000) || !Number.isFinite(inventory.hp) ||
        inventory.hp < 0 || inventory.hp > 1 || !Array.isArray(actions) || actions.length > 6 ||
        !actions.every((a) => a && finite(a.seq, 10000000) && validId(a.id) &&
          ['drop', 'take', 'shot', 'loot', 'claim', 'down', 'revive'].includes(a.type) && (a.type!=='claim' || validId(a.token)) && finite(a.count, 4096))) return;
    if (m.rows !== undefined && (!Array.isArray(m.rows) || m.rows.length)) return;
    const id = pose.id;
    const player = sessions.get(id) ?? { ack: 0, spent: 0, shots: 0 };
    if (inventory.reserve < player.reserve) {
      player.spent += player.reserve - inventory.reserve;
      player.spentAt = now;
    } else if (inventory.reserve > player.reserve) player.spent = 0;
    if (now - player.spentAt > 5000) player.spent = 0;
    player.reserve = inventory.reserve;
    player.pose = pose;
    player.at = now;
    player.hp = inventory.hp;
    player.aim=inventory.aim===true;
    player.weapon = ['wpn_pm','wpn_ak74','wpn_bm16'].includes(inventory.weapon) ? inventory.weapon : undefined;
    const grants = [], pm=[];
    player.confirm ??= createShotPolicy();
    for (const action of actions) {
      if (action.seq <= player.ack) continue;
      player.ack = action.seq;
      const { count } = action;
      if (action.type === 'down') {
        if (!player.down && inventory.hp < 0.1) {
          player.down = true;
          player.recoverAt = now + 20000;
        }
      } else if (action.type === 'revive') {
        const ally = action.id === 'self' ? player : sessions.get(action.id);
        if (!ally?.down || !ally.pose || ally.pose.level !== pose.level || now - ally.at > 3000) continue;
        if (ally === player ? now < player.recoverAt : player.down || distance(pose, ally.pose) > 2.5 ||
            (geometry && !geometry.allows(pose, ally.pose))) continue;
        ally.down = false;
        ally.revives = (ally.revives ?? 0) + 1;
      } else if (player.down) continue;
      else if (action.type === 'shot') {
        if (!action.id.startsWith('wpn_') || inventory.weapon !== action.id) continue;
        if (action.id === 'wpn_pm') pm.push(action);
        else simulation?.shoot(pose, action, now, geometry);
      } else if (action.type === 'loot' || action.type==='claim') {
        simulation?.loot(pose, action, now, geometry,recordLoot,inventory);
      } else if (action.type === 'drop') {
        if (count < 1 || count > 16 || count > player.spent || drops.size >= 128) continue;
        const pos = action.position;
        if (!pos || ![pos.x, pos.y, pos.z].every(Number.isFinite) || distance(pose, pos) > 3) continue;
        if (Array.from(drops.values()).filter((d) => d.owner === id).length >= 16) continue;
        player.spent -= count;
        const key = randomUUID().replaceAll('-', '');
        drops.set(key, { id: key, owner: id, level: pose.level, source: action.id, x: pos.x, y: pos.y, z: pos.z, count });
      } else {
        const drop = drops.get(action.id);
        if (!drop || drop.level !== pose.level || distance(pose, drop) > 3 || (geometry && !geometry.allows(pose, drop))) continue;
        drops.delete(drop.id);
        grants.push({ id: drop.id, count: drop.count });
      }
    }
    if (player.down) player.confirm.reset();
    else for(const shot of player.confirm.update(pose,{seq:m.seq,inventory,actions:pm},now)){
      player.shots++;
      simulation?.shoot(shot.pose,shot.action,now,geometry);
    }
    sessions.set(id, player);
    const peers = [];
    for (const [peer, remote] of sessions) {
      if (id !== peer && remote.pose?.level === pose.level && now - remote.at <= 3000 && distance(pose, remote.pose) <= 100)
        peers.push({ id: peer, hp: remote.down ? 0 : remote.hp, shots: remote.shots, ...(remote.aim && {aim:true}), weapon: remote.down ? undefined : remote.weapon });
      if (peers.length >= 47) break;
    }
    const nearby = [], own = [];
    for (const drop of drops.values()) {
      if (drop.level !== pose.level || (drop.owner !== id && distance(pose, drop) > 25)) continue;
      const { owner, source, level, ...item } = drop;
      (owner === id ? own : nearby).push({ ...item, source: owner === id ? source : '-' });
    }
    const strikes=simulation?.defend?.(pose,now,player.down,m.strikeAck);
    const body=simulation?.inspectState?.(pose,now,player.down,geometry,inventory);
    return { type: 'scene', ...(body && {body}), ...(strikes?.length && {strikes}), ack: player.ack, rows: simulation?.view(pose, now) ?? [], rewards: simulation?.collect(id, pose.level) ?? [], peers, drops: own.concat(nearby).slice(0, 16), grants,
      down: !!player.down, revives: player.revives ?? 0,
      recover: player.down ? Math.max(0, Math.ceil((player.recoverAt - now) / 1000)) : 0 };
  }
  function leave(id) {
    simulation?.leave(id);
    sessions.delete(id);
    for (const [key, drop] of drops) if (drop.owner === id) drops.delete(key);
  }
  function downUntil(id) {
    const player = sessions.get(id);
    return player?.down ? player.recoverAt : undefined;
  }
  function resumeDown(id, recoverAt) {
    sessions.set(id, { ack: 0, spent: 0, shots: 0, down: true, recoverAt });
  }
  return { update, leave, transfer: (id) => {simulation?.leave?.(id);sessions.delete(id);}, downUntil, resumeDown, down: (id) => downUntil(id) !== undefined };
}
