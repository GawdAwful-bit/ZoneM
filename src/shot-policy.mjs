// Explicit base weapon sections use the stock Anomaly 1.5.3 magazines.
// Other weapons still require a real observation for every claimed shot.
const capacities = new Map([['wpn_pm',8],['wpn_ak74',30],['wpn_bm16',2]]);
const maxBatch = 6; // Scene action limit.
const maxReserve = 100000;
const actorId = /^[A-Za-z0-9_-]{1,40}$/;

function integer(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function validPose(pose) {
  return pose && typeof pose.id === 'string' && actorId.test(pose.id) &&
    typeof pose.level === 'string' && pose.level.length > 0 && pose.level.length <= 64 &&
    [pose.x, pose.y, pose.z, pose.yaw].every(Number.isFinite);
}

function matches({ count }, { before, after }) {
  return count === before || count === after;
}

// One instance per authenticated scene session. Only observed magazine
// decrements create evidence, and each decrement can confirm one intent.
export function createShotPolicy({ windowMs = 1200, section='wpn_pm' } = {}) {
  if(typeof section!=='string' || !/^wpn_[a-z0-9_]{1,59}$/.test(section)) throw Error('Invalid weapon section');
  const capacity=capacities.get(section)??512;
  if (!integer(windowMs, 1, 5000)) throw new RangeError('Shot policy window must be 1–5000 ms');
  let actor, lastFrame = -1, lastAction = -1, lastAt = -Infinity, previous, reload;
  let evidence = [], pending = [];
  const acceptedCounts = new Set();

  function discardUnmatched() {
    evidence = [];
    pending = [];
  }

  function reset() {
    previous = reload = undefined;
    discardUnmatched();
    acceptedCounts.clear();
  }

  function update(pose, frame, now, canShoot = true, capture) {
    if (!validPose(pose) || (actor !== undefined && pose.id !== actor) || !Number.isFinite(now) || now < lastAt ||
        !frame || !integer(frame.seq, 0, Number.MAX_SAFE_INTEGER) || frame.seq <= lastFrame ||
        !Array.isArray(frame.actions) || frame.actions.length > maxBatch) return [];
    const { inventory } = frame;
    if (!inventory || typeof inventory.weapon !== 'string' || !integer(inventory.reserve, 0, maxReserve) ||
        !integer(inventory.loaded, 0, inventory.weapon === section ? capacity : 4096)) return [];
    const { weapon, loaded, reserve } = inventory;
    actor = pose.id;
    lastFrame = frame.seq;
    lastAt = now;
    const shots = [];
    for (const action of frame.actions) {
      if (!action || action.type !== 'shot' || action.id !== section ||
          !integer(action.seq, 1, Number.MAX_SAFE_INTEGER) || action.seq <= lastAction) continue;
      lastAction = action.seq;
      if (integer(action.count, 0, capacity) && Array.isArray(action.ray) && action.ray.length === 6 &&
          [...action.ray].every(Number.isFinite)) shots.push(action);
    }

    if (canShoot !== true || weapon !== section) {
      reset();
      return [];
    }
    if (previous && previous.level !== pose.level) reset();
    if (reload) {
      const confirmed = loaded === reload.loaded && reserve === reload.reserve && now - reload.at <= windowMs;
      if (!confirmed && loaded > previous.loaded) return [];
      // Resume at a confirmed refill or at the old load count or lower.
      // A fall through unconfirmed rounds is not observed consumption.
      if (confirmed) reset();
      else previous = reload = undefined;
    }
    if (previous && loaded > previous.loaded) {
      const remaining = previous.reserve - (loaded - previous.loaded);
      if (reserve !== remaining) {
        // Quarantine the higher count until the corresponding FMJ reserve
        // decrease arrives. It cannot mint evidence even if it falls again.
        discardUnmatched();
        reload = { loaded, reserve: remaining, at: now };
        return [];
      }
      reset();
    }
    if (!previous || now - previous.at > windowMs) {
      discardUnmatched();
    } else if (loaded < previous.loaded && reserve !== previous.reserve) {
      // A mixed movement of magazine and reserve cannot prove a shot. Do not
      // carry unmatched evidence or intents through an unload/transfer gap.
      discardUnmatched();
    } else {
      evidence = evidence.filter((round) => now - round.at <= windowMs);
      pending = pending.filter((intent) => now - intent.receivedAt <= windowMs);
      for (let before = previous.loaded; before > loaded; before--) {
        evidence.push({ before, after: before - 1, at: now });
      }
    }
    previous = { loaded, reserve, level: pose.level, at: now };

    for (const action of shots) {
      const { count, ray } = action;
      if (acceptedCounts.has(count) ||
          pending.some((intent) => intent.action.count === count) || pending.length >= capacity) continue;
      if (!evidence.some((round) => matches(action, round)) && (loaded === 0 || count > loaded)) continue;
      // Keep the server pose at intent arrival. A later sample can confirm
      // consumption even after the shooter has moved or turned.
      const { id, level, x, y, z, yaw } = pose;
      const intent = { action: { type: 'shot', id: section, seq: action.seq, count, ray: [...ray] },
        pose: { id, level, x, y, z, yaw }, receivedAt: now };
      if (capture) intent.contact = capture(intent.pose, intent.action);
      pending.push(intent);
    }

    const approved = [];
    pending = pending.filter((intent) => {
      const index = evidence.findIndex((round) => matches(intent.action, round));
      if (index === -1) return true;
      evidence.splice(index, 1);
      acceptedCounts.add(intent.action.count);
      approved.push(intent);
      return false;
    });
    return approved;
  }

  return { update, reset };
}
