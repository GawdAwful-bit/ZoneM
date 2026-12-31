import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { createPopulation, populationLevel } from './population.mjs';

const distance = (a, b) => Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z);
const id = /^[a-zA-Z0-9_-]{1,64}$/;
const section = /^[a-zA-Z0-9_.-]{1,96}$/;

// Use a capsule around the current host pose. Clients report their muzzle ray,
// never a victim, damage value, NPC pose, loot section or quantity.
export function trace(pose, ray, rows, geometry) {
  if (!Array.isArray(ray) || ray.length !== 6 || !ray.every(Number.isFinite)) return;
  const [x,y,z,dx,dy,dz] = ray;
  if (Math.abs(Math.hypot(dx,dy,dz)-1) > 0.01 || distance(pose,{x,y,z}) > 2.6 ||
      Math.hypot(x-pose.x,z-pose.z)>1.3) return;
  const facing = -Math.sin(pose.yaw)*dx + Math.cos(pose.yaw)*dz;
  if (!Number.isFinite(facing) || facing < 0.72 * Math.hypot(dx,dz)) return;
  let best = 120, victim;
  for (const row of rows) {
    if (row.hp <= 0) continue;
    const tall = row.kind === 's';
    const height = tall ? 1.72 : 0.9;
    const radius = tall ? 0.33 : 0.48;
    const t = ((row.x-x)*dx + (row.z-z)*dz) / Math.max(0.001,dx*dx+dz*dz);
    if (t <= 0 || t >= best) continue;
    const h = Math.max(row.y+0.16, Math.min(row.y+height, y+t*dy));
    if (distance({x:x+t*dx,y:y+t*dy,z:z+t*dz},{...row,y:h}) > radius) continue;
    if (geometry && !(geometry.clearShot ? geometry.clearShot({x,y,z},{...row,y:h}) : geometry.allows(pose,row))) continue;
    best = t;
    victim = row;
  }
  return victim;
}

export function connectSimulation(dir,level = populationLevel) {
  const population = createPopulation(level);
  const pending = [], rewards = new Map();
  let seq = 0, active, lastRead = -Infinity;
  function read(name) {
    try { return readFileSync(join(dir, name), 'utf8'); }
    catch (error) {
      if (['ENOENT','EBUSY','EPERM'].includes(error.code)) return '';
      throw error;
    }
  }
  function tick(now) {
    if (now - lastRead < 50) return;
    lastRead = now;
    const raw = read('population-out.txt');
    if (raw) population.ingest(raw,now);
    if (active) {
      const result = read('results.txt');
      const fields = result.trim().split(' ');
      if (result.endsWith('\n') && +fields[0] === active.seq) {
        const [,kind,sku,count,condition,ammo] = fields;
        if (active.verb === 'loot' && kind === 'item' && fields.length === 6 && section.test(sku) &&
            Number.isInteger(+count) && +count>0 && +count<=16 && +condition>=0 && +condition<=1 &&
            Number.isInteger(+ammo) && +ammo>=0 && +ammo<=100) {
          const grant={section:sku,count:+count,condition:+condition,ammo:+ammo};
          if (active.recordLoot) active.recordLoot({id:active.receipt,...grant});
          else {
            const items = rewards.get(active.player) ?? [];
            items.push({seq:active.seq,...grant});
            rewards.set(active.player,items);
          }
        }
        active = undefined;
      } else if (now - active.sentAt > 5000) {
        active = undefined;
      }
    }
    while (!active && pending.length) {
      const item = pending.shift();
      if (now - item.at > 1500) continue;
      const row = population.get(item.target,now);
      if (!row || (row.hp === 0) !== (item.verb === 'loot')) continue;
      const file = join(dir,'commands.txt');
      const next = seq+1;
      try {
        writeFileSync(file+'.tmp',[next,item.verb,item.target,item.weapon,...(item.ray ?? [])].join(' ')+'\n');
        renameSync(file+'.tmp',file);
      } catch (error) {
        if (!['EBUSY','EPERM','EACCES'].includes(error.code)) throw error;
        // Windows can briefly lock the file while Monolith is reading it.
        pending.unshift(item);
        break;
      }
      seq = next;
      active = {...item,seq:next,sentAt:now};
    }
  }
  let failed = false;
  const timer = setInterval(()=>{
    try {
      tick(performance.now());
      failed = false;
    } catch (error) {
      if (!failed) console.error('Anomaly simulation I/O failed', error.code ?? error.message);
      failed = true;
    }
  },50);
  timer.unref();
  return {
    close: () => clearInterval(timer),
    ready: () => population.ready(performance.now()),
    view: (pose,now) => population.view(pose,now),
    shoot(pose,action,now,geometry) {
      if (pending.length >= 64 || !/^wpn_[a-z0-9_]{1,59}$/.test(action.id)) return;
      const target = trace(pose,action.ray,population.view(pose,now),geometry);
      if (target) pending.push({verb:'hit',weapon:action.id,ray:action.ray.slice(3).map(v=>v.toFixed(6)),target:target.id,player:pose.id,at:now});
    },
    loot(pose,action,now,geometry,recordLoot) {
      if (pose.level !== level || !id.test(action.id) || pending.length >= 64 || pending.some((p)=>p.target===action.id) ||
          active?.target===action.id) return;
      const corpse = population.get(action.id,now);
      if (!corpse || corpse.hp !== 0 || distance(corpse,pose)>3 || (geometry && !geometry.allows(pose,corpse))) return;
      pending.push({verb:'loot',weapon:'-',recordLoot,receipt:randomUUID(),target:corpse.id,player:pose.id,at:now});
    },
    collect(player) {
      const items = rewards.get(player) ?? [];
      rewards.delete(player);
      return items;
    },
    leave(player) {
      rewards.delete(player);
      for (let i=pending.length-1;i>=0;i--) if (pending[i].player===player) pending.splice(i,1);
    },
  };
}
