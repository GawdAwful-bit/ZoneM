// Change this identifier whenever the game content or mailbox contract changes.
export const PLAYTEST = 'cordon-153-mt20261226-8';

// Two floor positions checked in the live Rookie Village scenario.
export function cordonSpawn(slot) {
  const right = slot % 2 === 0;
  return {
    level: 'l01_escape',
    x: right ? -220.23256 : -222.43257,
    y: -19.9432,
    z: -168.18204,
    yaw: right ? Math.PI / 2 : -Math.PI / 2,
  };
}

// Rebuild the level/cell index once per tick. Multiple moves can coalesce.

const key = (level, x, z) => level + ':' + x + ':' + z;
const compare = (a, b) => a.d - b.d || (a.p.id < b.p.id ? -1 : a.p.id === b.p.id ? 0 : 1);

// Partition large crowds around the visibility cutoff. Only the near side
// needs ordering. Bound partition work for pathological input orders.
export function nearest(candidates, count) {
  let lo = 0,
    hi = candidates.length - 1;
  for (let pass = 0; pass < 20 && hi - lo > 64; pass++) {
    const pivot = candidates[(lo + hi) >>> 1];
    let i = lo,
      j = hi;
    while (i <= j) {
      while (compare(candidates[i], pivot) < 0) i++;
      while (compare(candidates[j], pivot) > 0) j--;
      if (i <= j) {
        const tmp = candidates[i];
        candidates[i++] = candidates[j];
        candidates[j--] = tmp;
      }
    }
    if (count <= j + 1) hi = j;
    else if (count >= i) lo = i;
    else break;
  }
  candidates.length = hi + 1;
  return candidates.sort(compare).slice(0, count);
}

export function indexWorld(players, radius = 150, maxVisible = 47) {
  const cell = (n) => Math.floor(n / radius);
  const cells = new Map();
  for (const { pose } of players) {
    const k = key(pose.level, cell(pose.x), cell(pose.z));
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(pose);
  }
  return function visible(self) {
    const candidates = [];
    const cx = cell(self.x),
      cz = cell(self.z);
    for (let x = cx - 1; x <= cx + 1; x++) {
      for (let z = cz - 1; z <= cz + 1; z++) {
        const group = cells.get(key(self.level, x, z));
        if (!group) continue;
        for (const p of group) {
          if (p === self) continue;
          const d = (self.x - p.x) ** 2 + (self.y - p.y) ** 2 + (self.z - p.z) ** 2;
          if (d <= radius ** 2) candidates.push({ p, d });
        }
      }
    }
    return [self, ...nearest(candidates, maxVisible).map((c) => c.p)];
  };
}

export function validPosition(m) {
  return [m.x, m.y, m.z].every((v) => Number.isFinite(v) && Math.abs(v) <= 100000);
}

export function validYaw(m) {
  return !Object.hasOwn(m, 'yaw') || (Number.isFinite(m.yaw) && Math.abs(m.yaw) <= Math.PI + 1e-6);
}

export function move(player, m, now, geometry, flying = false) {
  if (!Number.isSafeInteger(m.seq) || m.seq <= player.ack) return 'STALE_SEQUENCE';
  if (!validPosition(m)) return 'INVALID_POSITION';
  if (!validYaw(m)) return 'INVALID_YAW';
  if (m.flags !== undefined && (!Number.isInteger(m.flags) || m.flags < 0 || m.flags > 7))
    return 'INVALID_FLAGS';
  // A bounded distance budget tolerates network jitter without giving a bonus per packet.
  const available = flying ? Math.min(32, player.credit + (now - player.movedAt) * 0.032) :
    Math.min(16, player.credit + (now - player.movedAt) * 0.008);
  const p = player.pose;
  const distance = Math.hypot(p.x - m.x, p.y - m.y, p.z - m.z);
  if (distance > available) return 'TOO_FAST';
  if (distance > 0 && geometry) {
    const clear = geometry.allowsMovement ? geometry.allowsMovement(p, m) : geometry.allows(p, m);
    if (!clear) return 'OBSTRUCTED';
  }
  if (geometry?.allowsPlayerMove) {
    const crouched = (p.flags ?? 0) & 1;
    const nextCrouched = (m.flags ?? p.flags ?? 0) & 1;
    if ((distance > 0 || crouched !== nextCrouched) && !geometry.allowsPlayerMove(p, m, {
      stance: crouched ? 'crouch' : 'standing',
      endStance: nextCrouched ? 'crouch' : 'standing',
      allowStep: true,
    })) return 'OBSTRUCTED';
  }
  player.credit = available - distance;
  player.movedAt = now;
  player.ack = m.seq;
  if (
    distance > 0 ||
    (m.flags !== undefined && m.flags !== p.flags) ||
    (Object.hasOwn(m, 'yaw') && m.yaw !== p.yaw)
  )
    player.pose = {
      ...p,
      x: m.x,
      y: m.y,
      z: m.z,
      ...(m.flags !== undefined ? { flags: m.flags } : {}),
      ...(Object.hasOwn(m, 'yaw') ? { yaw: m.yaw } : {}),
    };
}
