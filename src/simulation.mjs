import { createCorpseAuthority, parseWorkerResult } from './corpses.mjs';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { types } from 'node:util';
import { createPopulation, populationLevel } from './population.mjs';
import { isReceiptCharacterId, receiptClaimLine } from './receipt-journal.mjs';

const distance = (a, b) => Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z);
const id = /^[a-zA-Z0-9_-]{1,64}$/;
const strikeLifetimeMs = 2000;
const resultTimeoutMs = 5000;
const maxReceiptBacklog = 64;
const receiptRetryMs = [100, 200, 400, 800, 1000];
const blockedMailbox = (error) => ['EBUSY','EPERM','EACCES'].includes(error.code);

function transientReceiptError(error) {
  // Node SQLite exposes the extended result code; the low byte is the primary code.
  return [5, 6].includes(error?.errcode & 255) ||
    ['SQLITE_BUSY', 'SQLITE_LOCKED', 'EBUSY', 'EAGAIN'].includes(error?.code);
}

const depth = ([x,,z,dx,,dz],row) =>
  ((row.x-x)*dx + (row.z-z)*dz) / Math.max(0.001,dx*dx+dz*dz);
const heightAt = ([,y,,,dy],row,t) =>
  Math.max(row.y+0.16,Math.min(row.y+(row.kind==='s'?1.72:0.9),y+t*dy));
function clearContact(geometry,pose,[x,y,z],row,h) {
  return !geometry || (geometry.clearShot ? geometry.clearShot({x,y,z},{...row,y:h}) : geometry.allows(pose,row));
}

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
    const radius = tall ? 0.33 : 0.48;
    const t = depth(ray,row);
    if (t <= 0 || t >= best) continue;
    const h = heightAt(ray,row,t);
    if (distance({x:x+t*dx,y:y+t*dy,z:z+t*dz},{...row,y:h}) > radius) continue;
    if (!clearContact(geometry,pose,ray,row,h)) continue;
    best = t;
    victim = row;
  }
  return victim;
}

export function connectSimulation(dir,level = populationLevel,{npcCombat=false,registry,squadBinding,clockEpoch,receiptJournal,workerEpoch,targetLimit=8}={}) {
  if (!Number.isInteger(targetLimit) || targetLimit<1 || targetLimit>32)
    throw new RangeError('Expected a native target limit from 1 to 32');
  if ((receiptJournal === undefined) !== (workerEpoch === undefined))
    throw new TypeError('A native receipt journal requires its worker epoch');
  const receiptWorker = receiptJournal === undefined ? undefined : { level, epoch: workerEpoch };
  if (squadBinding) {
    if (registry || !/^[0-9]{29}$/.test(squadBinding.epoch) || (receiptWorker && workerEpoch!==squadBinding.epoch))
      throw Error('Invalid squad binding or duplicate registry');
    registry=squadBinding.registry;
  }
  if (clockEpoch!==undefined && !/^[0-9]{29}$/.test(clockEpoch))throw Error('Invalid clock worker epoch');
  let clockSequence=0, clockError=false, closed=false;
  if(clockEpoch) {
    try {
      const record=readFileSync(join(dir,'clock-target.txt'),'utf8').match(/^(\d{29}) (\d+) \d+ [a-z0-9_]+\n$/);
      if(record?.[1]===clockEpoch && Number.isSafeInteger(Number(record[2])))clockSequence=Number(record[2]);
    } catch(error) {
      if(error.code!=='ENOENT')throw error;
    }
  }
  const commandFile = join(dir, 'commands.txt');
  function checkReceiptEpoch() {
    if (squadBinding && readFileSync(join(dir, 'worker-epoch.txt'), 'utf8') !== squadBinding.epoch + '\n')
      throw Error('Native squad worker epoch changed');
    if (receiptWorker && readFileSync(join(dir, 'worker-epoch.txt'), 'utf8') !== workerEpoch + '\n')
      throw Error('Native receipt worker epoch changed');
  }
  checkReceiptEpoch();
  let recovered, unpublished, seq = 0;
  if (receiptWorker) {
    const unresolved = receiptJournal.list(receiptWorker).find((entry) => !entry.confirmed);
    if (unresolved) recovered = { seq: unresolved.sequence, receipt: unresolved.grant.id,
      target: unresolved.target, weapon: unresolved.token };
    seq = receiptJournal.lastSequence(receiptWorker);
    // Reattaching to the same worker also fences previously sent non-claim commands.
    try {
      const current = readFileSync(commandFile, 'utf8');
      const currentSequence = Number(/^([1-9]\d*) [^\r\n]+\n$/.exec(current)?.[1]);
      if (!Number.isSafeInteger(currentSequence)) throw Error('Invalid native command sequence');
      seq = Math.max(seq, currentSequence);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const workerHandle = registry?.attach(level);
  const population = createPopulation(level, registry ? {
    project: (rows) => registry.project(workerHandle, rows),
    isCurrent: (row) => registry.isCurrent(workerHandle, row),
  } : undefined);
  const pending = [], receiptWrites = [], rewards = new Map();
  const viewers = new Map();
  const corpses=createCorpseAuthority({
    level, getBody:(id,now)=>population.get(id,now),
    getSession:(session,now)=>now-session.at<=1500 ? session : undefined,
    geometry:{allows:(pose,body)=>{
      const v=viewers.get(pose.id);
      if(!v || v.pose!==pose || (v.geometry && !v.geometry.allows(pose,body))) return false;
      if(body.kind!=='m')return true;
      const tool=v.inventory?.weapon;
      return /^wpn_(?:knife[2-5]?|axe[23]?)$/.test(tool) && v.inventory.condition>=0.15 &&
        v.inventory.condition<=1 && !(/boar|chimera|gigant/.test(body.section) && /^wpn_knife2?$/.test(tool));
    }},
  });
  function observe(pose,now,down,geometry,inventory) {
    const v=viewers.get(pose.id)??{};
    Object.assign(v,{pose,down,geometry,inventory,at:now});
    viewers.set(pose.id,v);
    return v;
  }
  function settle(op,accepted) {
    if (op.verb === 'claim' && (op.viewer.outcome?.seq ?? -1) <= op.action)
      op.viewer.outcome = { seq: op.action, token: op.weapon, accepted };
  }
  function settleWorkerReply(op, reply, now) {
    if (reply?.kind !== 'item') {
      settle(op, false);
      return;
    }
    const { section, count, condition, ammo } = reply;
    const grant = { section, count, condition, ammo };
    if (op.recordLoot) {
      // The native claim has settled. Subsequent attempts only write this same receipt.
      receiptWrites.push({ op, grant: Object.freeze({ id: op.receipt, ...grant }), nextAt: now, attempt: 0 });
      return;
    }
    if (viewers.get(op.player) === op.viewer) {
      const items = rewards.get(op.player) ?? [];
      items.push({ seq: op.seq, ...grant });
      rewards.set(op.player, items);
    }
    settle(op, true);
  }
  function persistReceipt(now) {
    const index = receiptWrites.findIndex(({ nextAt }) => now >= nextAt);
    if (index < 0) return;
    const job = receiptWrites[index];
    try {
      if (job.op.durable) {
        const status = receiptJournal.apply(job.op.receipt, (characterId, grant) => {
          if (characterId !== job.op.characterId) throw Error('Native receipt claimant changed');
          return job.op.recordLoot(grant);
        });
        if (status === undefined) throw Error('Native receipt is unavailable for credit');
      } else {
        job.op.recordLoot(job.grant);
      }
    } catch (error) {
      if (job.op.durable || transientReceiptError(error)) {
        // The worker already consumed the item. Keep the original receipt in
        // the bounded backlog even if its viewer has disconnected.
        if (job.attempt === 0 && !transientReceiptError(error))
          console.error('Anomaly loot receipt credit failed', error?.code ?? error.message);
        job.nextAt = now + receiptRetryMs[job.attempt];
        job.attempt = Math.min(job.attempt + 1, receiptRetryMs.length - 1);
        return;
      }
      receiptWrites.splice(index, 1);
      settle(job.op, false);
      console.error('Anomaly loot receipt could not be persisted', error?.code ?? 'WRITE_FAILED');
      return;
    }
    receiptWrites.splice(index, 1);
    settle(job.op, true);
  }
  function authorityOf(row) {
    return { target: row.id, storyKey: row.storyKey, migrationRevision: row.migrationRevision };
  }
  function matchesAuthority(row, authority) {
    return row && authority && row.id === authority.target && row.storyKey === authority.storyKey &&
      row.migrationRevision === authority.migrationRevision;
  }
  // Bind a contact to one worker and one host trace, never a client victim ID.
  // An explicit null means the ray missed, including during worker startup.
  const source = Symbol('worker');
  function captureShot(pose,action,now,geometry) {
    const target = trace(pose,action.ray,population.view(pose,now),geometry);
    const row = target && population.get(target.id,now);
    if (!row) return null;
    return { source, at:now, authority:authorityOf(row), x:row.x, y:row.y, z:row.z,
      kind:row.kind, section:row.section };
  }
  function validContact(item,row,now) {
    const { contact, pose, ray, geometry } = item;
    if (!matchesAuthority(row,contact.authority) || row.kind!==contact.kind || row.section!==contact.section) return false;
    const rows = population.view(pose,now);
    const current = trace(pose,ray,rows,geometry);
    if (current) return current.id===row.id;
    // At most one 250 ms scene sample and two 50 ms worker polls of slack.
    // Recheck static cover at both endpoints and reject jumps or stale interest.
    if (now-contact.at>350 || distance(row,contact)>1.2 || !rows.some(r=>r.id===row.id)) return false;
    return [contact,row].every(point=> {
      const t = depth(ray,point);
      return t>0 && t<120 && clearContact(geometry,pose,ray,point,heightAt(ray,point,t));
    });
  }
  function forgetList(viewer, authority) {
    if (viewer.bodyAuthority !== authority) return;
    corpses.leave(viewer);
    viewer.bodyAuthority = undefined;
  }
  let active, lastRead = -Infinity;
  function read(name) {
    try { return readFileSync(join(dir, name), 'utf8'); }
    catch (error) {
      if (['ENOENT','EBUSY','EPERM'].includes(error.code)) return '';
      throw error;
    }
  }
  const targets = new Map(), targetOrigins = new Map();
  let revision=0, reservedRevision=0, lastTargets=-Infinity, lastStrike=0, timedStrikes=false;
  function targetRevisionOnDisk(name) {
    try {
      const raw = readFileSync(join(dir, name), 'utf8');
      const legacy = name === 'targets.txt';
      const header = (legacy ? /^(\d+)\n/ : /^(\d+)\n$/).exec(raw)?.[1];
      const saved = Number(header);
      if (Number.isSafeInteger(saved)) return saved;
      if (legacy) return;
      throw Error('Invalid target revision watermark');
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
  }
  function nextTargetRevision() {
    if (revision === reservedRevision) {
      // Reserve a block before publishing any frame so a reopened connector
      // cannot rewind even if the latest target frame is missing or damaged.
      const watermarkRevision = targetRevisionOnDisk('targets-revision.txt');
      const floor = Math.max(revision, watermarkRevision ?? targetRevisionOnDisk('targets.txt') ?? 0);
      if (floor >= Number.MAX_SAFE_INTEGER) throw Error('Target revision space exhausted');
      const upper = Math.min(floor + 256, Number.MAX_SAFE_INTEGER);
      const watermark = join(dir, 'targets-revision.txt');
      writeFileSync(watermark+'.tmp',upper+'\n',{flush:true});
      renameSync(watermark+'.tmp',watermark);
      revision = floor;
      reservedRevision = upper;
    }
    return ++revision;
  }
  function targetTick(now) {
    if (!npcCombat || now-lastTargets<100) return;
    lastTargets=now;
    for (const [prior, origin] of targetOrigins) {
      if (now - origin.at >= strikeLifetimeMs) targetOrigins.delete(prior);
    }
    const lines=[], recipients=new Map();
    for (const [id,entry] of targets) {
      if (now-entry.at>1500) { targets.delete(id); continue; }
      if (recipients.size===targetLimit) continue;
      recipients.set(entry.key,entry);
      const {x,y,z}=entry.pose;
      lines.push([entry.key,...[x,y,z].map(n=>n.toFixed(4))].join(' '));
    }
    const file=join(dir,'targets.txt');
    try {
      const next = nextTargetRevision();
      writeFileSync(file+'.tmp',[next,...lines,'strike-origin 1','END',''].join('\n'));
      renameSync(file+'.tmp',file);
      if (recipients.size) targetOrigins.set(next, { at: now, keys: new Set(recipients.keys()) });
    } catch(error) {
      if(!['EBUSY','EPERM','EACCES'].includes(error.code)) throw error;
    }
    const raw=read('attacks.txt');
    if (!raw.endsWith('\nEND\n') || raw.length>16384) return;
    const rows = raw.trimEnd().split('\n').slice(0, -1).map((line) => line.split(' '));
    if (rows.some((fields) => fields.length === 9 && /^[1-9]\d*$/.test(fields[8]))) timedStrikes = true;
    for (const fields of rows) {
      if (fields.length !== (timedStrikes ? 9 : 8)) continue;
      const [seq,key,source,power,type,x,y,z,originRevision]=fields;
      const entry=recipients.get(key);
      const direction=[x,y,z].map(Number);
      if (!Number.isSafeInteger(+seq) || +seq<=lastStrike || !entry ||
          !Number.isInteger(+source) || +source<0 || +source>=65535 ||
          !(+power>0 && +power<=10) || !Number.isInteger(+type) || +type<1 || +type>3 ||
          !direction.every(Number.isFinite) ||
          Math.abs(Math.hypot(...direction)-1)>0.05) continue;
      // The worker echoes the snapshot active when the native hit occurred.
      // Its server publication time bounds the hit's age without a shared clock.
      const origin = timedStrikes && /^[1-9]\d*$/.test(originRevision) && targetOrigins.get(+originRevision);
      if (timedStrikes && (!origin || !origin.keys.has(key))) continue;
      lastStrike=+seq;
      entry.strikes.push({seq:+seq,source:+source,power:+power,type:+type,direction,at:origin ? origin.at : now});
      if (entry.strikes.length>16) entry.strikes.shift();
    }
  }
  function settleReceiptMailbox(entry, result, now) {
    const parsed = parseWorkerResult('claim', result);
    if (parsed?.seq !== entry.seq || (parsed.kind !== 'item' && parsed.kind !== 'rejected') ||
        now < (entry.retryAt ?? 0)) return;
    if (parsed.epoch && (parsed.epoch !== receiptWorker.epoch || parsed.target !== entry.target || parsed.token !== entry.weapon ||
        read('commands.txt') !== receiptClaimLine(receiptWorker, entry.seq, entry.target, entry.weapon))) return;
    try {
      if (parsed.kind === 'rejected') {
        if (!receiptJournal.recordRejection(receiptWorker, entry.receipt, result))
          throw Error('Could not record the native claim rejection');
      } else {
        const saved = receiptJournal.recordReply(receiptWorker, result);
        if (!saved?.confirmed || saved.grant.id !== entry.receipt)
          throw Error('Could not confirm the reserved native receipt');
      }
      return parsed.kind;
    } catch (error) {
      if (entry.retryAt === undefined)
        console.error('Anomaly loot reply journal write failed', error?.code ?? error.message);
      entry.retryAt = now + receiptRetryMs.at(-1);
    }
  }
  function publishCommand(item, command, expected, next, now) {
    const direction = item.ray?.slice(3).map((value) => value.toFixed(6)) ?? [];
    const line = item.durable ? receiptClaimLine(receiptWorker, next, command.target, command.token)
      : [next,item.verb,item.target,item.weapon,...direction,...(item.key?[item.key]:[])].join(' ')+'\n';
    writeFileSync(commandFile+'.tmp',line);
    if (item.durable) {
      seq = next;
      try {
        receiptJournal.reserve({ worker: receiptWorker, sequence: next, characterId: item.characterId,
          target: command.target, token: command.token, grant: { ...expected, id: item.receipt } });
      } catch (error) {
        // No publish was attempted, even if the journal write outcome is uncertain.
        unpublished = { seq: next, receipt: item.receipt };
        pending.unshift(item);
        throw error;
      }
      active = { ...item, seq: next, sentAt: now };
    }
    try {
      renameSync(commandFile+'.tmp',commandFile);
    } catch (error) {
      if (item.durable) {
        if (!blockedMailbox(error)) {
          // Preserve the claim and invalidate its token as sent if publication is uncertain.
          console.error('Anomaly loot claim publication is uncertain', error?.code ?? error.message);
          return true;
        }
        // A local file-sharing/access rejection leaves the destination intact.
        unpublished = { seq: next, receipt: item.receipt };
        active = undefined;
      }
      throw error;
    }
    return true;
  }
  function tick(now) {
    if (now - lastRead < 50) return;
    lastRead = now;
    checkReceiptEpoch();
    targetTick(now);
    const raw = read('population-out.txt');
    if (raw) {
      if (squadBinding) squadBinding.ingest(population,raw,now);
      else population.ingest(raw,now);
    }
    if (recovered) {
      const result = read('results.txt');
      if (settleReceiptMailbox(recovered, result, now)) recovered = undefined;
    }
    if (active?.durable) {
      const result = read('results.txt');
      const outcome = settleReceiptMailbox(active, result, now);
      if (outcome) {
        corpses.complete(active.ticket, result, now);
        if (outcome === 'item') receiptWrites.push({ op: active, nextAt: now, attempt: 0 });
        else settle(active,false);
        active = undefined;
      } else if (!active.overdue && now - active.sentAt >= resultTimeoutMs) {
        // The worker might still reply. Keep this one-slot mailbox fenced.
        corpses.expire(now);
        active.overdue = true;
        console.error('Anomaly loot claim is awaiting a definitive worker reply');
      }
    } else if (active) {
      const result = read('results.txt');
      const parsed = parseWorkerResult(active.verb, result);
      if (now - active.sentAt >= resultTimeoutMs) {
        corpses.expire(now);
        settle(active,false);
        active = undefined;
      } else if (parsed?.seq === active.seq) {
        if (registry && active.verb === 'inspect' &&
            !matchesAuthority(population.get(active.target,now), active.authority)) {
          forgetList(active.viewer, active.authority);
        } else if(active.ticket) {
          settleWorkerReply(active, corpses.complete(active.ticket,result,now), now);
        }
        active = undefined;
      }
    }
    persistReceipt(now);
    if (unpublished) {
      receiptJournal.discardUnpublished(receiptWorker, unpublished.seq, unpublished.receipt);
      unpublished = undefined;
    }
    while (!active && !recovered && pending.length) {
      const item = pending.shift();
      if (now - item.at > 1500) {settle(item,false); continue;}
      const row = population.get(item.target,now);
      if (registry && !matchesAuthority(row, item.authority)) {
        if (item.ticket) forgetList(item.viewer, item.authority);
        settle(item,false);
        continue;
      }
      if (!row || (row.hp === 0) !== !!item.ticket) {settle(item,false); continue;}
      if (item.verb === 'hit' && !validContact(item,row,now))
        continue;
      if (item.verb === 'claim' && item.recordLoot && receiptWrites.length >= maxReceiptBacklog) {
        pending.unshift(item);
        break;
      }
      const next = seq+1;
      try {
        let fenced = false;
        const send=(command, expected)=>{
          if (registry && !matchesAuthority(population.get(item.target,now), item.authority)) {
            fenced = true;
            return false;
          }
          return publishCommand(item, command, expected, next, now);
        };
        const sent = item.ticket ? corpses.dispatch(item.ticket,next,now,send) === 'sent' : send();
        if (!sent) {
          if (item.ticket && fenced) forgetList(item.viewer, item.authority);
          settle(item,false);
          continue;
        }
      } catch (error) {
        if (!blockedMailbox(error)) throw error;
        // Windows can briefly lock the file while Monolith is reading it.
        if (pending[0] !== item) pending.unshift(item);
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
    ...(registry && { workerHandle }),
    syncClock({minute,weather}) {
      if (closed || !clockEpoch || !Number.isInteger(minute) || minute<0 || minute>=1440 ||
          !['w_clear1','w_clear2','w_partly1','w_cloudy1'].includes(weather)) return;
      const path=join(dir,'clock-target.txt');
      try {
        if(readFileSync(join(dir,'worker-epoch.txt'),'utf8')!==clockEpoch+'\n')return;
        writeFileSync(path+'.tmp',[clockEpoch,++clockSequence,minute,weather].join(' ')+'\n');
        renameSync(path+'.tmp',path);
        clockError=false;
      } catch(error) {
        if(!clockError)console.error('Worker clock target unavailable',error.code);
        clockError=true;
      }
    },
    close() {
      closed=true;
      clearInterval(timer);
      registry?.detach(workerHandle);
    },
    ready: () => population.ready(performance.now()),
    view: (pose,now) => population.view(pose,now),
    defend(pose,now,down,ack) {
      if (!npcCombat || pose.level!==level) return;
      if (down) {targets.delete(pose.id);return;}
      const entry=targets.get(pose.id) ?? {key:randomUUID().replaceAll('-',''),strikes:[]};
      entry.pose=pose;
      entry.at=now;
      entry.strikes=entry.strikes.filter(s=>now-s.at<strikeLifetimeMs && !(Number.isSafeInteger(ack) && s.seq<=ack && ack<=lastStrike));
      targets.set(pose.id,entry);
      return entry.strikes.map(({at,...hit})=>hit);
    },
    captureShot,
    shoot(pose,action,now,geometry,contact=captureShot(pose,action,now,geometry)) {
      if (pending.length >= 64 || !/^wpn_[a-z0-9_]{1,59}$/.test(action.id) ||
          contact?.source !== source || now<contact.at || now-contact.at>1500) return;
      pending.push({verb:'hit',key:targets.get(pose.id)?.key,weapon:action.id,ray:[...action.ray],
        pose:{...pose},geometry,contact,target:contact.authority.target,player:pose.id,at:contact.at,
        authority:contact.authority});
    },
    inspectState(pose,now,down,geometry,inventory) {
      const viewer=observe(pose,now,down,geometry,inventory);
      const authority = viewer.bodyAuthority;
      if (registry && authority && !matchesAuthority(population.get(authority.target,now), authority))
        forgetList(viewer, authority);
      const list=corpses.snapshot(viewer,now);
      if(list || viewer.outcome) return {...(list && {target:list.target,revision:list.revision,request:viewer.request,rows:list.rows}),outcome:viewer.outcome};
    },
    loot(pose,action,now,geometry,recordLoot,inventory) {
      if(pose.level!==level || !id.test(action.id)) return;
      const viewer=observe(pose,now,false,geometry,inventory);
      const claim=action.type==='claim';
      const op={verb:claim?'claim':'inspect',weapon:claim?action.token:'-',action:action.seq,viewer,
        recordLoot,receipt:randomUUID(),target:action.id,player:pose.id,at:now};
      if (claim && receiptWorker) {
        const characterId = recordLoot?.characterId;
        if (typeof recordLoot !== 'function' || !isReceiptCharacterId(characterId) ||
            types.isAsyncFunction(recordLoot) || types.isGeneratorFunction(recordLoot)) {
          settle(op, false);
          return;
        }
        Object.assign(op, { durable: true, characterId });
      }
      if (registry) {
        const row = population.get(action.id,now);
        const authority = viewer.bodyAuthority;
        if (claim && !matchesAuthority(row, authority)) {
          if (authority?.target === action.id) forgetList(viewer, authority);
          settle(op,false);
          return;
        }
        if (!row) return;
        op.authority = claim ? authority : authorityOf(row);
      }
      if(pending.length<64) op.ticket=claim
        ? corpses.requestClaim(viewer,action.id,action.token,now)
        : corpses.requestList(viewer,action.id,now);
      if(op.ticket) {
        if(!claim) {
          viewer.request=action.seq;
          if (registry) viewer.bodyAuthority = op.authority;
        }
        pending.push(op);
      }
      else settle(op,false);
    },
    collect(player) {
      const items = rewards.get(player) ?? [];
      rewards.delete(player);
      return items;
    },
    leave(player) {
      corpses.leave(viewers.get(player));
      viewers.delete(player);
      targets.delete(player);
      rewards.delete(player);
      for (let i=pending.length-1;i>=0;i--) if (pending[i].player===player) pending.splice(i,1);
    },
  };
}
