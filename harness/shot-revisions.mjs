import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { runShotRewind, selectRevisionContact } from './shot-rewind.mjs';

const freshestMs = 650;
const maxFrames = 32;
const rejected = (reason) => ({ target: null, reason });
const ceilTo = (value, period) => period * Math.ceil(value / period);
const floorTo = (value, period) => period * Math.floor(value / period);

// Application slots are a server-side assumption of this replay, never a
// client-supplied clock. A real server would need to establish the schedule.
export function createSceneRevisionLedger({ scope, upMin, upMax, downMin, downMax, sceneMs = 176, frameMs = 16,
  bridgeMs = 40 } = {}) {
  if (typeof scope !== 'symbol' || ![upMin, upMax, downMin, downMax, sceneMs, frameMs, bridgeMs].every(Number.isSafeInteger) ||
      upMin < 0 || downMin < 0 || upMax < upMin || downMax < downMin || sceneMs < 1 || frameMs < 1 || bridgeMs < 1)
    throw new RangeError('Expected authenticated scope and bounded server timing');
  const issued = [];
  const observed = [];
  let lastIntent = 0, broken;
  let lastServerAt = -Infinity;
  function validClock(at) {
    if (!Number.isFinite(at) || at < lastServerAt) return false;
    lastServerAt = at;
    return true;
  }
  function earliest(entry) { return ceilTo(entry.sentAt + downMin, sceneMs); }
  function latest(entry) { return entry.sentAt + downMax + bridgeMs + sceneMs; }
  function issue({ rev, sentAt, sampleAt, rows }) {
    if (!validClock(sentAt) || rev !== issued.length + 1 || !Number.isFinite(sampleAt) || sampleAt > sentAt ||
        sampleAt < (issued.at(-1)?.sampleAt ?? -Infinity) ||
        !Array.isArray(rows) || rows.length > 112 || issued.length === maxFrames) throw Error('Scene revision ledger input is out of bounds');
    const entry = Object.freeze({ rev, sentAt, sampleAt, rows: Object.freeze(rows.map((row) => Object.freeze({ ...row }))),
      token: randomBytes(16).toString('hex') });
    issued.push(entry);
    return entry.token;
  }
  function acknowledge({ connection, rev, token, at }) {
    if (connection !== scope) return rejected('wrong-session');
    if (!validClock(at)) return rejected('invalid-clock');
    if (broken) return rejected(broken);
    const entry = issued[rev - 1];
    if (!entry || entry.rev !== rev || entry.token !== token) return rejected('unknown-revision');
    const lastRev = observed.at(-1)?.rev ?? 0;
    if (rev <= lastRev) return rejected('duplicate-or-old-echo');
    if (at - entry.sentAt > freshestMs) return rejected(broken = 'stale-echo');
    const lo = ceilTo(Math.max(earliest(entry), at - upMax - bridgeMs + 1, (observed.at(-1)?.appliedAt ?? -sceneMs) + sceneMs), sceneMs);
    const hi = floorTo(Math.min(latest(entry), at - upMin), sceneMs);
    if (lo > hi) return rejected(broken = 'implausible-echo-timing');
    if (lo !== hi) return rejected(broken = 'ambiguous-echo-timing');
    // Only the newest decoded scene survives each mailbox poll. A skipped
    // revision cannot have been rendered if even its earliest possible poll
    // is this one. Require a known baseline and an unambiguous application.
    if (rev > lastRev + 1 && (!lastRev || earliest(issued[lastRev]) < lo))
      return rejected(broken = 'missing-or-coalesced-revision');
    observed.push(Object.freeze({ ...entry, appliedAt: lo, echoedAt: at }));
    return { appliedAt: lo };
  }
  function proof({ connection, rev, token, sequence, receivedAt }) {
    if (connection !== scope) return rejected('wrong-session');
    if (!validClock(receivedAt)) return rejected('invalid-clock');
    if (!Number.isSafeInteger(sequence) || sequence <= lastIntent) return rejected('duplicate-shot');
    lastIntent = sequence;
    if (broken) return rejected(broken);
    const entry = observed.at(-1);
    if (!entry || !issued[rev - 1] || issued[rev - 1].token !== token) return rejected('unknown-revision');
    if (rev < entry.rev) return rejected('regressed-revision');
    if (rev !== entry.rev || entry.echoedAt > receivedAt) return rejected('unconfirmed-revision');
    if (receivedAt - entry.sampleAt > freshestMs || receivedAt - entry.appliedAt > freshestMs) return rejected('stale-revision');
    const first = ceilTo(Math.max(entry.appliedAt, receivedAt - upMax - bridgeMs + 1), frameMs);
    const last = floorTo(receivedAt - upMin, frameMs);
    if (first > last || last - first > 128) return rejected('ambiguous-fire-timing');
    if (issued.slice(rev).some((later) => earliest(later) <= last)) return rejected('unconfirmed-newer-revision');
    const prior = observed.findLast((frame) => frame.sampleAt < entry.sampleAt);
    if (!prior) return rejected('missing-motion-anchor');
    return { observations: observed.slice(), supportAt: prior.sampleAt, first, last };
  }
  return { issue, acknowledge, proof };
}

function createRevisionComparator({ settings, frames, replies, uplink, replay }) {
  const scope = Symbol('authenticated simulated client');
  const hold = settings.pause ? settings.pause[1] - settings.pause[0] : 0;
  const ledger = createSceneRevisionLedger({ scope, upMin: Math.min(...settings.up), upMax: Math.max(...settings.up) + hold,
    downMin: Math.min(...settings.down), downMax: Math.max(...settings.down) + hold });
  const tokens = new Map();
  const echo = frames.filter(({ applied }) => applied).map(({ at, applied }) => ({
    at: uplink(at, applied.rev - 1), rev: applied.rev, firedAt: at,
  }));
  // Echoes may share one bridge poll. TCP preserves their application order.
  for (let i = 1; i < echo.length; i++) echo[i].at = Math.max(echo[i].at, echo[i - 1].at);
  const events = [...replies.map((reply) => ({ at: reply.sentAt, reply })), ...echo].sort((a,b) => a.at - b.at || Number(!a.reply) - Number(!b.reply));
  let next = 0, sequence = 0;
  const initial = frames[0].row;
  return async ({ firedAt, receivedAt, dispatchAt, historical }) => {
    while (events[next]?.at <= receivedAt) {
      const { at, reply, rev } = events[next++];
      if (reply) tokens.set(reply.rev, ledger.issue({ rev: reply.rev, sentAt: at, sampleAt: reply.sampleAt, rows: [reply.row] }));
      else ledger.acknowledge({ connection: scope, rev, token: tokens.get(rev), at });
    }
    const rev = echo.findLast((event) => event.firedAt <= firedAt)?.rev;
    const evidence = ledger.proof({ connection: scope, rev, token: tokens.get(rev), sequence: ++sequence, receivedAt });
    if (evidence.reason) return () => evidence;
    const latest = evidence.observations.at(-1).rows[0];
    // The one-actor renderer fixture never reuses its attachment ID. Reject an
    // authority discontinuity before replaying its accumulated renderer state.
    if (!latest || evidence.observations.some(({ rows }) => rows.length !== 1 || rows[0].hp === 0 ||
      ['id', 'lifetime', 'kind', 'section', 'storyKey', 'migrationRevision'].some((field) => rows[0][field] !== latest[field])))
      return () => rejected('discontinuous-scene-identity');
    const updates = new Map(evidence.observations.map(({ appliedAt, rows }) => [appliedAt, rows[0]]));
    const schedule = [];
    // The first baseline has already been rendered at the start of this fixture.
    for (let at = 0; at <= evidence.last; at += 16) schedule.push({ at, row: updates.get(at) ?? (at === 0 ? initial : undefined) });
    const rendering = await replay(schedule);
    const views = rendering.filter(({ at }) => at >= evidence.first).map(({ x, z }) => [{ ...latest, x, z }]);
    return (pose, ray, geometry) => selectRevisionContact({ history: historical, views, pose, ray, supportAt: evidence.supportAt,
      receivedAt, dispatchAt, geometry });
  };
}

export function runShotRevisions(options) {
  return runShotRewind({ ...options, revisionFactory: createRevisionComparator });
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { profile: { type: 'string' }, details: { type: 'boolean' } } });
    console.log(JSON.stringify(await runShotRevisions(values), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
