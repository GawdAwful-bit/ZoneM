// Poses are replaced on movement. Identity comparison avoids serializing
// unchanged entities, even across skipped sends on a backpressured socket.
export function snapshot(session, tick, players) {
  const { ack, previous } = session;
  if (!session.delta) return { type: 'state', tick, ack, players };
  const current = new Map(players.map((p) => [p.id, p]));
  session.previous = current;
  if (!previous || tick >= session.nextFull) {
    session.nextFull = tick + 40;
    return { type: 'state', tick, ack, players };
  }
  const changed = [],
    removed = [];
  for (const [id, p] of current) {
    if (previous.get(id) !== p)
      changed.push(
        p.flags !== undefined
          ? [id, p.x, p.y, p.z, p.yaw ?? 0, p.name ?? null, p.flags]
          : p.name
            ? [id, p.x, p.y, p.z, p.yaw ?? 0, p.name]
            : Object.hasOwn(p, 'yaw')
              ? [id, p.x, p.y, p.z, p.yaw]
              : [id, p.x, p.y, p.z],
      );
  }
  for (const id of previous.keys()) if (!current.has(id)) removed.push(id);
  return { type: 'delta', tick, ack, changed, removed };
}

// TCP delivers scene replies in order. Use the exact preceding list, in
// recipient order, as a dictionary so a change in distance only moves an
// index. New entities and any non-pose changes always carry the full row.
const poseFields = new Set(['x','y','z','yaw']);
const sceneLimit = 112;
function encodeNpc(row, previous) {
  const entry = previous.get(row.id);
  if (!entry) return row;
  const { index, value } = entry;
  if (row === value) return index;
  const keys = Object.keys(row);
  if (keys.length !== Object.keys(value).length) return row;
  let changed = false;
  for (const field of keys) {
    if (!Object.hasOwn(value,field)) return row;
    if (value[field] === row[field]) continue;
    if (!poseFields.has(field)) return row;
    changed = true;
  }
  if (!changed) return index;
  return [row.x,row.y,row.z,row.yaw].every(Number.isFinite) ? [index,row.x,row.y,row.z,row.yaw] : row;
}

export function scenePacket(player, frame) {
  if (!player.npcDelta) return frame;
  const rows = frame.rows;
  if (!Array.isArray(rows) || rows.length > sceneLimit) throw Error('Invalid scene interest set');
  const prev = player.sceneBase;
  const rev = (prev?.rev ?? 0) + 1;
  const byId = new Map();
  for (const [index,row] of rows.entries()) {
    if (byId.has(row.id)) throw Error('Duplicate scene identity');
    byId.set(row.id,{index,value:Object.isFrozen(row) ? row : {...row}});
  }
  player.sceneBase = {byId,rev};
  if (!prev || (rev-1)%30 === 0) return {...frame,npcRev:rev};
  const {rows:_, ...rest} = frame;
  return {...rest,npcRev:rev,npcDelta:rows.map(row => encodeNpc(row,prev.byId))};
}

export function sceneDecoder() {
  let prior, previousRev;
  return frame => {
    if (frame.type === 'zone' || frame.type === 'welcome') prior = previousRev = undefined;
    if (frame.type !== 'scene') return frame;
    if (frame.npcRev === undefined && frame.npcDelta === undefined) {
      prior = previousRev = undefined;
      return frame;
    }
    const {npcRev,npcDelta,...out} = frame;
    if (!Number.isSafeInteger(npcRev) || npcRev < 1) throw Error('Invalid NPC revision');
    if (npcDelta !== undefined) {
      if (out.rows !== undefined || !prior || npcRev !== previousRev+1 || !Array.isArray(npcDelta) ||
          npcDelta.length > sceneLimit) throw Error('Invalid NPC baseline');
      out.rows = npcDelta.map(part => {
        const pose = Array.isArray(part);
        if (!pose && part && typeof part === 'object') return part;
        const index = pose ? part[0] : part;
        if (!Number.isInteger(index) || index<0 || index>=prior.length) throw Error('Invalid NPC reference');
        if (!pose) return prior[index];
        if (part.length!==5 || !part.every(Number.isFinite)) throw Error('Invalid NPC pose');
        const [,x,y,z,yaw] = part;
        return {...prior[index],x,y,z,yaw};
      });
    }
    if (!Array.isArray(out.rows) || out.rows.length>sceneLimit) throw Error('Invalid NPC list');
    const ids = new Set();
    for (const row of out.rows) {
      if (!row || typeof row.id !== 'string' || ids.has(row.id)) throw Error('Invalid NPC identity');
      ids.add(row.id);
      Object.freeze(row);
    }
    prior = out.rows.slice();
    previousRev = npcRev;
    return out;
  };
}

export function decoder(level) {
  const decodeScene = sceneDecoder();
  const known = new Map();
  let ready = false;
  return (frame) => {
    if ((frame.type === 'zone' || frame.type === 'welcome') && frame.spawn?.level) {
      level = frame.spawn.level;
      known.clear();
      ready = false;
    }
    if (frame.type === 'state') {
      known.clear();
      for (const p of frame.players) known.set(p.id, p);
      ready = true;
    } else if (frame.type === 'delta') {
      if (!ready) throw Error('Delta before initial state');
      for (const id of frame.removed) known.delete(id);
      for (const [id, x, y, z, yaw, name, flags] of frame.changed)
        known.set(id, {
          id,
          level,
          x,
          y,
          z,
          ...(yaw !== undefined ? { yaw } : {}),
          ...(name ? { name } : {}),
          ...(flags !== undefined ? { flags } : {}),
        });
      return { type: 'state', tick: frame.tick, ack: frame.ack, players: [...known.values()] };
    }
    return decodeScene(frame);
  };
}
