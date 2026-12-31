const cordon = 'l01_escape';
const rangeSquared = 120 ** 2;
const authorityTimeout = 5000;
const maxRows = 12;
const maxDormant = 4096;

const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);
const validPoint = (point) => point && [point.x, point.y, point.z].every(Number.isFinite);
const validPose = (pose) => validPoint(pose) && validId(pose.id) && pose.level === cordon;
const validHp = (hp) => Number.isFinite(hp) && hp >= 0 && hp <= 1;
const inRange = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2 <= rangeSquared;

export function createNative() {
  const players = new Map();
  const tracks = new Map();
  const dormant = new Set();

  function dropObserver(id, npcId) {
    const track = tracks.get(npcId);
    track.observers.delete(id);
    if (track.authority === id) track.authority = null;
    if (track.observers.size) return;
    dormant.add(npcId);
    if (dormant.size > maxDormant) {
      const oldest = dormant.values().next().value;
      dormant.delete(oldest);
      tracks.delete(oldest);
    }
  }

  function selectAuthority(track, now) {
    const current = track.observers.get(track.authority);
    if (current !== undefined && now - current <= authorityTimeout) return track.authority;

    let authority = null;
    let latest = -Infinity;
    for (const [id, at] of track.observers) {
      if (now - at > authorityTimeout || !inRange(players.get(id).pose, track.latest)) continue;
      if (at > latest || (at === latest && id < authority)) {
        authority = id;
        latest = at;
      }
    }
    track.authority = authority;
    return authority;
  }

  function observe(pose, rows, now) {
    if (!validPose(pose) || !Number.isFinite(now) || !Array.isArray(rows) || rows.length > maxRows) return false;
    const previous = players.get(pose.id);
    if (previous && now < previous.at) return false;

    const ids = new Set();
    for (const row of rows) {
      if (!validPoint(row) || !validId(row.id) || ids.has(row.id) || !inRange(pose, row) ||
          !Number.isFinite(row.yaw) || Math.abs(row.yaw) > Math.PI || !validHp(row.hp)) return false;
      ids.add(row.id);
    }

    players.set(pose.id, { at: now, pose: { ...pose }, ids });
    for (const { id, x, y, z, yaw, hp } of rows) {
      const next = { id, x, y, z, yaw, hp };
      let track = tracks.get(id);
      if (!track) {
        track = { latest: next, authority: pose.id, observers: new Map([[pose.id, now]]) };
        tracks.set(id, track);
        continue;
      }

      dormant.delete(id);
      const wasAuthority = track.authority === pose.id;
      const authority = selectAuthority(track, now);
      track.observers.set(pose.id, now);
      if (wasAuthority && authority === pose.id) {
        // Keep normal ALife regeneration once the movement owner has seen
        // the wound. Do not undo a hit with a stale pre-damage sample.
        if (hp <= track.latest.hp + 0.01) track.wounded = false;
        if (hp < track.latest.hp) track.wounded = true;
        track.latest = { ...next, hp: track.wounded || track.latest.hp === 0 ? Math.min(hp, track.latest.hp) : hp };
      } else if (authority === null) {
        // Tell the new owner the retained pose before accepting its updates.
        selectAuthority(track, now);
      }
    }
    for (const id of previous?.ids ?? []) {
      if (!ids.has(id)) dropObserver(pose.id, id);
    }
    return true;
  }

  function view(pose, now) {
    if (!validPose(pose) || !Number.isFinite(now)) return [];
    const previous = players.get(pose.id);
    if (!previous) return [];
    previous.pose = { ...pose };
    const result = [];
    for (const id of previous.ids) {
      const track = tracks.get(id);
      const authority = selectAuthority(track, now);
      if (inRange(pose, track.latest)) result.push({ ...track.latest, authority: authority === pose.id });
    }
    return result;
  }

  function hit(pose, id, hp, now) {
    if (!validPose(pose) || !validId(id) || !validHp(hp) || !Number.isFinite(now)) return false;
    const track = tracks.get(id);
    if (!track || !inRange(pose, track.latest) || hp >= track.latest.hp) return false;
    track.wounded = true;
    track.latest = { ...track.latest, hp };
    return true;
  }

  function leave(id) {
    const player = players.get(id);
    if (!player) return;
    for (const npcId of player.ids) dropObserver(id, npcId);
    players.delete(id);
  }

  return { observe, view, leave, hit };
}
