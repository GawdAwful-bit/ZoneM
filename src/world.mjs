// Rebuild the level/cell index once per tick. Multiple moves can coalesce.
const RADIUS = 150;
const cell = (n) => Math.floor(n / RADIUS);
const key = (level, x, z) => level + ':' + x + ':' + z;

export function indexWorld(players) {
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
          if (d <= RADIUS ** 2) candidates.push({ p, d });
        }
      }
    }
    candidates.sort((a, b) => a.d - b.d || (a.p.id < b.p.id ? -1 : 1));
    return [self, ...candidates.slice(0, 47).map((c) => c.p)];
  };
}

export function validPosition(m) {
  return [m.x, m.y, m.z].every((v) => Number.isFinite(v) && Math.abs(v) <= 100000);
}

export function move(player, m, now) {
  if (!Number.isSafeInteger(m.seq) || m.seq <= player.ack) return 'STALE_SEQUENCE';
  if (!validPosition(m)) return 'INVALID_POSITION';
  // A bounded distance budget tolerates network jitter without giving a bonus per packet.
  const available = Math.min(16, player.credit + (now - player.movedAt) * 0.008);
  const p = player.pose;
  const distance = Math.hypot(p.x - m.x, p.y - m.y, p.z - m.z);
  if (distance > available) return 'TOO_FAST';
  player.credit = available - distance;
  player.movedAt = now;
  player.ack = m.seq;
  if (distance > 0) player.pose = { ...p, x: m.x, y: m.y, z: m.z };
}
