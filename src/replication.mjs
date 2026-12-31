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

export function decoder(level) {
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
    return frame;
  };
}
