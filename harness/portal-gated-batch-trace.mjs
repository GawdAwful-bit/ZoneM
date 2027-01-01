import { parsePairedRouteNative, verifyPairedRouteNative } from './paired-route-trace.mjs';

const stamp = /^[a-f0-9]{32}$/;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const coordinates = /^-?\d+(?:\.\d+)?$/;

export function trackGatedPortalBatch(plan, tag, purchase) {
  if (!stamp.test(tag) || !plan.legs?.length) throw Error('Expected a tagged native route plan');
  const results = plan.legs.map(({ id, step, from, to, target }) => ({ id, step, from, to, target, status: 'pending' }));
  let index = 0, initialActor, approach = [], sequence = [], settled = [], phase = 'approach';
  let error;

  function add(line) {
    if (error || index === plan.legs.length) return;
    const leg = plan.legs[index], result = results[index];
    const prefix = `portal-gated-v1 ${tag} `;
    if (typeof line !== 'string' || line.length > 512 || !line.startsWith(prefix)) throw Error('Trace does not belong to this batch');
    const body = line.slice(prefix.length);
    const [type, time, level, id, ...fields] = body.split(' ');
    if (type === 'error') throw Error(`Observer stopped at ${leg.id}: ${time ?? 'unknown error'}`);
    if (type === 'prereq' || type === 'gate' || type === 'paid-gate') {
      if (level !== leg.from || id !== leg.id || !/^\d+$/.test(time)) throw Error(`Unexpected gate evidence for ${leg.id}`);
      if (type === 'prereq') {
        const [x, y, z, tx, ty, tz] = fields.map(Number);
        if (phase !== 'prompt' || ![3,6].includes(fields.length) || !fields.every((value) => coordinates.test(value) && Math.abs(Number(value)) <= 100000) ||
            dist({ x, y, z }, leg.handoff) > 0.05) throw Error(`Stock patrol handoff differs for ${leg.id}`);
        // New observers record the exact restrictor only after checking
        // inside() at prompt time. Older traces retain the proximity gate.
        if (fields.length === 6) {
          const trigger = { x:tx, y:ty, z:tz };
          if (Number(time) !== result.prompt.time || dist(trigger,leg.trigger) > 0.05)
            throw Error(`Live trigger differs for ${leg.id}`);
          result.prompt.insideTrigger = trigger;
        }
        result.runtimeHandoff = { x, y, z };
        phase = 'prereq';
      } else {
        if (leg.gate.paid) {
          if (phase !== 'prereq' || type !== 'paid-gate' || fields.length !== 2 || fields[0] !== '0' || fields[1] !== '1' ||
              !purchase?.verifiedFor(leg.id, initialActor, tag)) throw Error(`Stock purchase was not proven for ${leg.id}`);
          result.stockPurchase = true;
        } else {
          if (phase !== 'prereq' || type !== 'gate' || fields.length !== 1 || fields[0] !== '1')
            throw Error(`Stock default discovery did not pass for ${leg.id}`);
          result.stockDiscovery = true;
        }
        phase = 'gate';
      }
      return;
    }
    const [event] = parsePairedRouteNative(`paired-route-v1 ${tag} alpha ${body}`, tag, 'alpha');
    if (type === 'actor' && phase === 'approach') {
      if (!index && initialActor === undefined && event.level === 'fake_start') return;
      initialActor ??= event.actor;
      if (event.level !== leg.from || event.actor !== initialActor) throw Error(`Expected the same living actor in ${leg.from}`);
      approach.push(event);
      if (approach.length > 12) approach.shift();
      return;
    }
    if (type === 'prompt') {
      const faction = plan.knownFactions.includes(event.faction) ? event.faction : 'general';
      const eligible = leg.gate.paid ? event.faction === 'stalker' : leg.gate.groups.includes(faction);
      if (phase !== 'approach' || event.id !== leg.id || event.level !== leg.from || event.mode !== 'confirm' ||
          event.opened || !eligible) throw Error(`Expected the stock ${leg.gate.paid ? 'paid' : 'default-discovered'} prompt ${leg.id}`);
      sequence = [...approach, event];
      result.prompt = event;
      phase = 'prompt';
      return;
    }
    if (type === 'confirm') {
      if (phase !== 'gate' || event.id !== leg.id || event.level !== leg.from) throw Error(`Confirmation before stock prerequisites for ${leg.id}`);
      sequence.push(event);
      phase = 'confirm';
      return;
    }
    if (type === 'packet') {
      if (phase !== 'confirm' || event.id !== leg.id || event.level !== leg.from ||
          event.gvid !== leg.arrival.gameVertexId || event.lvid !== leg.arrival.levelVertexId ||
          dist(event.destination, leg.arrival) > 0.015) throw Error(`Unexpected native packet for ${leg.id}`);
      sequence.push(event);
      result.packet = event;
      phase = 'arrival';
      return;
    }
    if (type !== 'actor') throw Error(`Unexpected trace event for ${leg.id}`);
    if (event.actor !== initialActor || (event.level !== leg.from && (phase !== 'arrival' || event.level !== leg.to))) {
      throw Error(`Unexpected actor or level during ${leg.id}`);
    }
    if (event.level === leg.from) {
      if (phase === 'arrival' && settled.length) throw Error(`Actor returned before settling on ${leg.to}`);
      return;
    }
    const near = Math.hypot(event.x - leg.arrival.x, event.z - leg.arrival.z) <= 4 && Math.abs(event.y - leg.arrival.y) <= 2;
    const last = settled.at(-1);
    if (!near || (last && (event.time <= last.time || dist(event, last) > 0.20))) settled = [];
    if (near) settled.push(event);
    if (settled.length < 3) return;
    const verifiedLeg = leg.gate.paid ? { ...leg, gate: { groups: ['general'] } } : leg;
    const [proof] = verifyPairedRouteNative([...sequence, ...settled], { legs: [verifiedLeg], knownFactions: plan.knownFactions }, 'alpha');
    Object.assign(result, { status: 'passed', arrival: proof.arrival, faction: proof.faction });
    index++;
    // A settled frame on the last destination is also the next source baseline.
    approach = settled;
    sequence = [];
    settled = [];
    phase = 'approach';
  }

  return {
    ingest(line) {
      try { add(line); }
      catch (cause) { this.abort(cause.message); }
    },
    abort(reason) {
      if (error || index === plan.legs.length) return;
      error = reason;
      Object.assign(results[index], { status: 'failed', phase, error });
      for (const result of results.slice(index + 1)) result.status = 'not-run';
    },
    get current() { return !error ? plan.legs[index] : undefined; },
    get phase() { return phase; },
    report() {
      return { version: 1, ok: index === plan.legs.length && !error, completed: index,
        targetsPassed: results.filter(({ status, target }) => status === 'passed' && target).length, results, ...(error && { error }) };
    },
  };
}
