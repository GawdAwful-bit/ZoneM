const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
const sequence = value => Number.isSafeInteger(value) && value >= 0;
const time = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const hasPosition = row => row && [row.x, row.y, row.z].every(Number.isFinite);

function indexed(rows, limit) {
  if (!Array.isArray(rows) || rows.length > limit) throw Error('Invalid contact observation roster');
  const map = new Map();
  for (const row of rows) {
    if (!validId(row?.id) || map.has(row.id)) throw Error('Invalid contact observation identity');
    map.set(row.id, row);
  }
  return map;
}

function moved(previous, current, cutoff) {
  if (!hasPosition(previous) || !hasPosition(current)) return null;
  return Math.hypot(current.x - previous.x, current.y - previous.y, current.z - previous.z) >= cutoff;
}

// The caller stamps each parsed observation when it was actually received,
// on the same elapsed clock as mixed-soak.ndjson. This helper owns no files.
export function createMixedContactSampler({ observers, bots } = {}) {
  const ids = [...(observers ?? []), ...(bots ?? [])];
  if (!Array.isArray(observers) || observers.length !== 2 || !Array.isArray(bots) ||
      !((bots.length >= 6 && bots.length <= 30) || bots.length === 46) ||
      !ids.every(validId) || new Set(ids).size !== ids.length) throw Error('Invalid mixed contact capture plan');
  const prior = new Map();
  return function capture({ elapsedMs, observer, serverEpoch, welcome, level, network, crowd, render }) {
    const old = prior.get(observer);
    if (!observers.includes(observer) || !time(elapsedMs) || !sequence(serverEpoch) || !sequence(welcome) || !validId(level) ||
        (old && elapsedMs <= old.elapsedMs) || !sequence(network?.tick) || !sequence(crowd?.seq) ||
        (render !== undefined && !sequence(render?.seq)) ||
        [network, crowd, ...(render ? [render] : [])].some(input => !time(input.atMs) || input.atMs > elapsedMs))
      throw Error('Invalid mixed contact observation clock or provenance');
    const scope = old && old.serverEpoch === serverEpoch && old.welcome === welcome && old.level === level;
    const players = indexed(network.players, 48), attached = indexed(crowd.peers, 128);
    const poses = render ? indexed(render.objects, 128) : new Map();
    const compareTarget = scope && network.tick > old.tick && network.atMs > old.networkAt;
    const compareRender = scope && render && render.seq > old.renderSeq && render.atMs > old.renderAt;
    const next = { elapsedMs, serverEpoch, welcome, level, tick: network.tick, renderSeq: render?.seq,
      networkAt: network.atMs, renderAt: render?.atMs, players, poses };
    const peers = ids.filter(id => id !== observer).map(id => {
      const root = attached.get(id);
      return { id, network: players.has(id), expected: root?.expected === true, root: root?.root === true,
        visible: root?.visible === true,
        targetMoved: compareTarget ? moved(old.players.get(id), players.get(id), 0.02) : null,
        renderMoved: compareRender ? moved(old.poses.get(id), poses.get(id), 0.005) : null };
    });
    prior.set(observer, next);
    return { v: 1, type: 'contacts', elapsedMs, observer, serverEpoch, welcome, level,
      snapshotAgeMs: elapsedMs - network.atMs, crowdAgeMs: elapsedMs - crowd.atMs,
      renderAgeMs: render ? elapsedMs - render.atMs : null, peers };
  };
}

// The mixed reporter already observes decoded state and token-scoped crowd
// frames. The controller's render readback is usable only when its sequence
// matches the actual actor callback, as in the paired readback harness.
export function createMixedContactTracker(plan) {
  const capture = createMixedContactSampler(plan);
  const readings = new Map();

  function observe(client, crowd, elapsedMs, serverEpoch) {
    const { id, welcomes: welcome, state, actor, render } = client;
    const level = actor?.level;
    if (!validId(level) || !sequence(welcome)) return;
    const last = readings.get(id);
    if (!last || last.serverEpoch !== serverEpoch || last.welcome !== welcome || last.level !== level) {
      readings.set(id, { serverEpoch, welcome, level, baseline: { state, crowd, render } });
      return;
    }
    if (state !== last.baseline.state && sequence(state?.tick) && state.tick !== last.baseline.state?.tick &&
        state.tick > (last.network?.tick ?? -1) &&
        state.players?.some(row => row.id === id && row.level === level))
      last.network = { tick: state.tick, players: state.players, atMs: elapsedMs };
    if (sequence(crowd?.seq) && crowd.seq > (last.crowd?.seq ?? last.baseline.crowd?.seq ?? -1))
      last.crowd = { seq: crowd.seq, peers: crowd.peers, atMs: elapsedMs };
    if (sequence(render?.seq) && render.seq === actor.seq &&
        render.seq > (last.render?.seq ?? last.baseline.render?.seq ?? -1))
      last.render = { seq: render.seq, objects: render.objects, atMs: elapsedMs };
  }

  function sample(elapsedMs) {
    const rows = [];
    for (const [observer, { network, crowd, render, serverEpoch, welcome, level }] of readings) {
      if (network && crowd) rows.push(capture({ elapsedMs, observer, serverEpoch, welcome, level, network, crowd, render }));
    }
    return rows;
  }
  return { observe, sample };
}
