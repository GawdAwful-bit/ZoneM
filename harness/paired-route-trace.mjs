const roles = ['alpha', 'bravo'];
const stamp = /^[0-9a-f]{32}$/;
const token = /^[a-z0-9_]{1,128}$/;
const playerId = /^[a-zA-Z0-9_-]{1,40}$/;
const coordinate = /^-?\d+(?:\.\d+)?$/;
const limit = 2 * 1024 ** 2;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

function uint(raw, max) {
  if (!/^\d+$/.test(raw ?? '')) return;
  const value = Number(raw);
  if (Number.isSafeInteger(value) && value <= max) return value;
}

function point(values) {
  if (values.length !== 3 || values.some((value) => !coordinate.test(value) || Math.abs(Number(value)) > 100000)) return;
  const [x, y, z] = values.map(Number);
  return { x, y, z };
}

export function parsePairedRouteNative(text, tag, role) {
  if (!stamp.test(tag) || !roles.includes(role) || typeof text !== 'string' || text.length > limit) throw Error('Invalid paired native trace');
  const result = [];
  for (const line of text.trimEnd().split(/\r?\n/)) {
    const [version, actualTag, actualRole, type, rawTime, level, ...fields] = line.split(' ');
    if (version !== 'paired-route-v1' || actualTag !== tag || actualRole !== role || type === 'error') throw Error(`Invalid ${role} native trace header or observer error`);
    const time = uint(rawTime, 4294967295);
    if (time === undefined || !token.test(level)) throw Error(`Invalid ${role} native observation`);
    const [id, a, b, c] = fields;
    if (type === 'actor') {
      const actor = uint(id, 65534), pose = point(fields.slice(1));
      if (actor !== undefined && pose) { result.push({ type, time, level, actor, ...pose }); continue; }
    } else if (type === 'prompt') {
      const pose = point(fields.slice(4));
      if (token.test(id) && ['confirm', 'automatic'].includes(a) && ['0', '1'].includes(b) && token.test(c) && pose) {
        result.push({ type, time, level, id, mode: a, opened: b === '1', faction: c, ...pose });
        continue;
      }
    } else if (type === 'confirm' && fields.length === 1 && token.test(id)) {
      result.push({ type, time, level, id });
      continue;
    } else if (type === 'packet') {
      const gvid = uint(a, 65534), lvid = uint(b, 4294967294);
      const source = point(fields.slice(3, 6)), destination = point(fields.slice(6, 9));
      if (fields.length === 10 && token.test(id) && gvid !== undefined && lvid !== undefined && source && destination &&
          coordinate.test(fields[9]) && Math.abs(Number(fields[9])) <= Math.PI + 0.001) {
        result.push({ type, time, level, id, gvid, lvid, source, destination, yaw: Number(fields[9]) });
        continue;
      }
    }
    throw Error(`Malformed ${role} ${type} observation`);
  }
  return result;
}

export function verifyPairedRouteNative(trace, plan, role) {
  const actor = trace.find(({ type, level }) => type === 'actor' && level !== 'fake_start');
  if (actor?.level !== plan.legs[0].from) throw Error(`${role} has no initial source actor observation`);
  const confirms = trace.filter(({ type }) => type === 'confirm');
  const packets = trace.filter(({ type }) => type === 'packet');
  if (confirms.length !== plan.legs.length || packets.length !== plan.legs.length) throw Error(`${role} has an incomplete stock confirmation and packet chain`);
  let cursor = 0;
  return plan.legs.map((leg, index) => {
    const confirm = confirms[index], packet = packets[index];
    const atConfirm = trace.indexOf(confirm), atPacket = trace.indexOf(packet);
    const before = trace.slice(cursor, atConfirm);
    const prompt = before.findLast((event) => event.type === 'prompt');
    const faction = plan.knownFactions.includes(prompt?.faction) ? prompt.faction : 'general';
    if (atConfirm < cursor || atPacket <= atConfirm || !prompt || prompt.id !== leg.id || prompt.mode !== 'confirm' ||
        prompt.opened || !leg.gate.groups.includes(faction) ||
        (distance(prompt, leg.trigger) > 12 && !(prompt.insideTrigger && distance(prompt.insideTrigger, leg.trigger) <= 0.05)) ||
        [prompt, confirm, packet].some((event) => event.level !== leg.from || event.id !== leg.id) ||
        confirm.time < prompt.time || packet.time < confirm.time || packet.time - confirm.time > 15000) {
      throw Error(`${role} did not use the enabled stock confirmation on ${leg.id}`);
    }
    const approach = before.slice(0, before.indexOf(prompt)).filter((event) => event.type === 'actor' && event.level === leg.from).slice(-6);
    if (approach.length < 2 || approach.at(-1).time > prompt.time || prompt.time - approach.at(-1).time > 1200 ||
        distance(approach.at(-1), prompt) > 2.5 || !approach.slice(1).some((sample, i) => {
          const dt = sample.time - approach[i].time;
          const stride = distance(sample, approach[i]);
          return dt > 0 && dt <= 1200 && stride >= 0.15 && stride <= 2.5;
        })) throw Error(`${role} has no sampled approach to ${leg.id}`);

    const wrapYaw = (delta) => Math.atan2(Math.sin(delta), Math.cos(delta));
    if (packet.gvid !== leg.arrival.gameVertexId || packet.lvid !== leg.arrival.levelVertexId ||
        distance(packet.destination, leg.arrival) > 0.015 || distance(packet.source, leg.handoff) > 3.5 ||
        Math.abs(wrapYaw(packet.yaw - leg.angles.y)) > 0.015) throw Error(`${role} native packet differs from ${leg.id}`);

    const until = confirms[index + 1] ? trace.indexOf(confirms[index + 1]) : trace.length;
    let settled = [];
    for (let i = atPacket + 1; i < until; i++) {
      const sample = trace[i];
      if (sample.type !== 'actor') continue;
      if (sample.level === leg.from && !settled.length) continue;
      if (sample.level !== leg.to || sample.actor !== actor.actor) throw Error(`${role} switched actor or loaded an unexpected map`);
      if (Math.hypot(sample.x - leg.arrival.x, sample.z - leg.arrival.z) > 4 || Math.abs(sample.y - leg.arrival.y) > 2) {
        settled = [];
        continue;
      }
      const previous = settled.at(-1);
      if (previous && (sample.time <= previous.time || distance(sample, previous) > 0.20)) settled = [];
      settled.push(sample);
      if (settled.length === 3) { cursor = i + 1; break; }
    }
    if (settled.length !== 3) throw Error(`${role} did not settle at the stock ${leg.to} arrival`);
    return { route: leg.id, faction, packet, arrival: settled.at(-1) };
  });
}

const spawnFields = ['level', 'x', 'y', 'z', 'yaw', 'levelVertexId', 'gameVertexId'];

// Install on the existing disposable clients' controller.play onEvent hook.
// This records no passwords, invite tokens, profiles, or scene/inventory data.
export function createPairedRouteBridgeObserver(tag, emit) {
  if (!stamp.test(tag) || typeof emit !== 'function') throw Error('Invalid paired bridge observer');
  const levels = new Map();
  const views = new Map();
  let order = 0;
  const send = (role, type, fields = {}) => emit({ tag, seq: ++order, role, type, ...fields });
  return (role, frame) => {
    if (!roles.includes(role)) throw Error('Invalid paired traveller role');
    const { type } = frame;
    if (type === 'welcome' || type === 'zone') {
      const spawn = Object.fromEntries(spawnFields.map((key) => [key, frame.spawn?.[key]]));
      levels.set(role, spawn.level);
      views.delete(role);
      if (type === 'welcome') send(role, type, { id: frame.id, worldId: frame.worldId, spawn });
      else send(role, type, { accepted: frame.accepted === true, spawn });
    } else if (type === 'state' && levels.has(role)) {
      const players = (frame.players ?? []).map(({ id }) => id).filter((id) => playerId.test(id)).sort();
      const previous = views.get(role), signature = players.join(',');
      if (previous?.signature === signature && frame.tick - previous.tick < 20) return;
      views.set(role, { signature, tick: frame.tick });
      send(role, 'view', { level: levels.get(role), tick: frame.tick, players });
    } else if (type === 'retry' || type === 'outside') send(role, type);
  };
}

export function verifyPairedRouteBridge(text, tag, plan) {
  if (typeof text !== 'string' || text.length > limit || !stamp.test(tag)) throw Error('Invalid paired bridge trace');
  const events = text.trimEnd().split(/\r?\n/).map((line, index) => {
    const event = JSON.parse(line);
    if (event.tag !== tag || event.seq !== index + 1 || !roles.includes(event.role) ||
        !['welcome', 'zone', 'view'].includes(event.type)) throw Error('Unexpected paired bridge event or reconnect');
    if (event.type === 'view' && (!Number.isSafeInteger(event.tick) || !token.test(event.level) ||
        !Array.isArray(event.players) || event.players.some((id) => !playerId.test(id)))) throw Error('Invalid paired peer view');
    return event;
  });
  const welcomes = events.filter(({ type }) => type === 'welcome');
  const [alpha, bravo] = roles.map((role) => welcomes.find((event) => event.role === role));
  const start = plan.legs[0].from;
  if (welcomes.length !== 2 || !alpha?.worldId || alpha.worldId !== bravo?.worldId || alpha.id === bravo.id ||
      welcomes.some(({ spawn, id }) => spawn?.level !== start || !playerId.test(id ?? ''))) throw Error('Expected two uninterrupted disposable logins in the same source world');
  const zones = events.filter(({ type }) => type === 'zone');
  if (zones.length !== plan.order.length) throw Error('Expected four accepted paired route transfers');
  const maps = { alpha: start, bravo: start };
  let after = Math.max(alpha.seq, bravo.seq);
  function views(before) {
    const together = maps.alpha === maps.bravo;
    for (const [viewer, peer] of [[alpha, bravo], [bravo, alpha]]) {
      const match = events.some((event) => event.type === 'view' && event.role === viewer.role && event.seq > after &&
        event.seq < before && event.level === maps[viewer.role] && event.players.includes(peer.id) === together);
      if (!match) throw Error(`Missing ${viewer.role} ${together ? 'reunion' : 'separation'} view`);
    }
  }
  for (const [index, expected] of plan.order.entries()) {
    const event = zones[index];
    const leg = plan.legs.find(({ id }) => id === expected.id);
    if (event.seq <= after || event.role !== expected.role || !event.accepted ||
        !spawnFields.every((field) => event.spawn?.[field] === leg.arrival[field])) throw Error(`Host did not accept the authored landing for ${expected.role} ${leg.id}`);
    views(event.seq);
    after = event.seq;
    maps[event.role] = expected.level;
  }
  views(Infinity);
  return { accepted: zones.length, welcomes: welcomes.length, separatePhases: 2, reunionPhases: 2 };
}
