const handlePattern = /^[a-f0-9]{32}$/;
const finiteDecimal = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;
const positionPattern = /^-?\d{1,6}\.\d{4}$/;
export const positionKey = ({ x, y, z }) => [x, y, z].map((n) => Number(n.toFixed(4))).join(' ');

export function parseTargetPublication(raw) {
  if (typeof raw !== 'string' || !raw.endsWith('strike-origin 1\nEND\n')) return;
  const lines = raw.split('\n');
  const sequence = Number(lines[0]);
  if (!/^[1-9]\d*$/.test(lines[0]) || !Number.isSafeInteger(sequence) || lines.length > 36 ||
      lines.at(-3) !== 'strike-origin 1') return;
  const rows = new Map();
  for (const line of lines.slice(1, -3)) {
    const [handle, ...position] = line.split(' ');
    if (!handlePattern.test(handle) || rows.has(handle) || position.length !== 3 ||
        position.some((field) => !positionPattern.test(field) || Math.abs(Number(field)) > 100000)) return;
    const [x, y, z] = position.map(Number);
    rows.set(handle, positionKey({ x, y, z }));
  }
  return { sequence, rows };
}

export function parseTargetStatus(raw) {
  if (typeof raw !== 'string' || (raw !== '' && !raw.endsWith('\n'))) return;
  const lines = raw.split('\n').slice(0, -1);
  const rows = new Map();
  const readyEngines = new Set();
  if (lines.length > 32) return;
  for (const line of lines) {
    const [handle, engineField, ready, distance, error, ...rest] = line.split(' ');
    const light = rest.length === 1 && rest[0] === 'light' && ready === 'true';
    if ((rest.length && !light) || !handlePattern.test(handle) || rows.has(handle) || !['true', 'false', 'nil'].includes(ready) ||
        !/^(?:nil|[a-z_]{1,40})$/.test(error)) return;
    const engine = engineField === 'nil' ? null : Number(engineField);
    const delta = distance === 'nil' ? null : Number(distance);
    if ((engine !== null && (!/^\d{1,5}$/.test(engineField) || engine < 1 || engine >= 65535)) ||
        (delta !== null && (!finiteDecimal.test(distance) || !Number.isFinite(delta) || delta < 0))) return;
    if (ready === 'nil' && (engine !== null || delta !== null || error !== 'nil')) return;
    if (ready === 'true') {
      if (engine === null || error !== 'nil' || readyEngines.has(engine)) return;
      readyEngines.add(engine);
    }
    const state = ready === 'true' && delta !== null && delta <= 0.650001 ? 'ready' :
      ready === 'nil' ? 'unselected' : error !== 'nil' ? 'failed' : 'pending';
    rows.set(handle, { state, engine, delta, ...(light && {light}), error: error === 'nil' ? null : error });
  }
  return rows;
}

export function alignTargetSample(publication, status, plan) {
  const labels = new Map(plan.map((pose) => [positionKey(pose), pose.id]));
  const sent = new Map();
  const seen = new Set();
  for (const [handle, position] of publication.rows) {
    const id = labels.get(position);
    if (!id || seen.has(id)) throw Error('Unexpected or duplicate pose in the private target mailbox');
    sent.set(handle, id);
    seen.add(id);
  }
  const aligned = status && status.size === sent.size && [...status.keys()].every((handle) => sent.has(handle));
  return { sent: [...seen], worker: aligned ? [...status].map(([handle, row]) => ({ id: sent.get(handle), ...row })) : null };
}

export function summarizeCoverage(plan, samples) {
  const minSamples = 3;
  const minSpanMs = 1000;
  const targets = new Map(plan.map(({ id }) => [id, {
    id, publishedSamples: 0, statusSamples: 0, readySamples: 0, firstReadyMs: null, lastReadyMs: null,
    maxGapBetweenReadyMs: 0, engineIds: [], states: {}, errors: {},
  }]));
  let maxPublished = 0, maxReady = 0, fullReadySamples = 0, firstFullMs = null, lastFullMs = null;
  const revisions = new Set();
  for (const { at, revision, sent, worker } of samples) {
    maxPublished = Math.max(maxPublished, sent.length);
    if (!revisions.has(revision)) {
      revisions.add(revision);
      for (const id of sent) targets.get(id).publishedSamples++;
    }
    if (!worker) continue;
    let ready = 0;
    for (const row of worker) {
      const target = targets.get(row.id);
      target.statusSamples++;
      target.states[row.state] = (target.states[row.state] ?? 0) + 1;
      if (row.error) target.errors[row.error] = (target.errors[row.error] ?? 0) + 1;
      if (row.engine !== null && !target.engineIds.includes(row.engine)) target.engineIds.push(row.engine);
      if (row.state !== 'ready') continue;
      ready++;
      target.readySamples++;
      target.firstReadyMs ??= at;
      if (target.lastReadyMs !== null)
        target.maxGapBetweenReadyMs = Math.max(target.maxGapBetweenReadyMs, at - target.lastReadyMs);
      target.lastReadyMs = at;
    }
    maxReady = Math.max(maxReady, ready);
    if (ready === plan.length) {
      fullReadySamples++;
      firstFullMs ??= at;
      lastFullMs = at;
    }
  }
  const peers = [...targets.values()];
  const fullReadySpanMs = firstFullMs === null ? 0 : lastFullMs - firstFullMs;
  return { requested: plan.length, maxPublished, maxReady, fullReadySamples, firstFullMs, lastFullMs, fullReadySpanMs,
    minSamples, minSpanMs,
    neverPublished: peers.filter((peer) => !peer.publishedSamples).map((peer) => peer.id),
    insufficientReadiness: peers.filter((peer) => peer.readySamples < minSamples).map((peer) => peer.id),
    fullCoverage: fullReadySamples >= minSamples && fullReadySpanMs >= minSpanMs, peers };
}

export function checkRemoval(samples, id, referenceMs, kind, wasReady) {
  const firstUnsent = samples.findIndex((sample) => !sample.sent.includes(id));
  const wireMs = firstUnsent < 0 ? null : samples[firstUnsent].at - referenceMs;
  const cleared = firstUnsent < 0 ? [] : samples.slice(firstUnsent);
  const workerAck = cleared.find((sample) => sample.worker);
  const workerMs = workerAck ? workerAck.at - referenceMs : null;
  const min = kind === 'stale' ? 1200 : 0;
  const max = kind === 'stale' ? 3600 : 1500;
  const passed = wasReady && wireMs !== null && wireMs >= min && wireMs <= max &&
    workerMs !== null && workerMs >= wireMs && workerMs <= max + 1000 &&
    cleared.every((sample) => !sample.sent.includes(id) && !sample.worker?.some((row) => row.id === id));
  return { id, kind, wasReady, wireMs, workerMs, passed };
}

export function checkHostExpiry(samples, sequence, startedAt) {
  const firstEmpty = samples.findIndex(({ worker }) => worker?.length === 0);
  const before = firstEmpty < 0 ? [] : samples.slice(0, firstEmpty);
  const after = firstEmpty < 0 ? [] : samples.slice(firstEmpty).filter(({ worker }) => worker);
  const firstEmptyMs = firstEmpty < 0 ? null : samples[firstEmpty].at - startedAt;
  const publicationFrozen = samples.length > 0 && samples.every((sample) => sample.revision === sequence && sample.sent.length);
  const emptySamples = after.filter(({ worker }) => worker.length === 0).length;
  const passed = publicationFrozen && before.some(({ worker }) => worker?.length > 0) && emptySamples >= 3 &&
    emptySamples === after.length && firstEmptyMs >= 1100 && firstEmptyMs <= 3800;
  return { sequence, publicationFrozen, firstEmptyMs, emptySamples, passed };
}
