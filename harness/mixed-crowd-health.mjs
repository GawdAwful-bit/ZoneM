import { lstat, readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { readMixedTraceRecords } from './mixed-stalls.mjs';
import { summarizeNativeUsage } from './native-usage.mjs';

const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const integer = value => Number.isSafeInteger(value) && value >= 0;
const round = value => Math.round(value * 1000) / 1000;
const eventType = /^(churn|zone|drop|restart)-(start|end)$/;
const phases = new Set(['baseline', 'ramp', 'steady', 'zones', 'cleanup']);
const localEvent = kind => kind === 'churn' || kind === 'zone';
const botId = index => `soak-${String(index + 1).padStart(2, '0')}`;

function check(condition, message) {
  if (!condition) throw Error(message);
}

// The historical bot visibility count includes visible roots outside the
// expected roster. The cohort count includes only expected and visible rows.
export function otherObserverVisibility(sample, bots) {
  const { visibleBots: visible, expectedBots: expected, visibleCohortPeers: cohort } = sample;
  if (cohort === undefined) return 'unrecorded';
  if (![visible, expected, cohort].every(integer) || visible > bots || expected > bots || cohort > bots + 1)
    return 'inconsistent';
  const min = Math.max(0, visible + expected - bots), max = Math.min(visible, expected);
  const absent = cohort >= min && cohort <= max;
  const present = cohort - 1 >= min && cohort - 1 <= max;
  return present && absent ? 'ambiguous' : present ? 'present' : absent ? 'absent' : 'inconsistent';
}

function findings(limit) {
  const groups = {};
  function add(kind, value, fromMs, toMs, scope, detail = {}) {
    const group = groups[kind] ??= { count: 0, byContext: {}, longest: [] };
    group.count++;
    group.byContext[scope] = (group.byContext[scope] ?? 0) + 1;
    const row = { value: round(value), fromMs, toMs, context: scope, ...detail };
    const top = group.longest;
    if (top.length < limit || row.value > top.at(-1).value) {
      top.push(row);
      top.sort((a, b) => b.value - a.value || a.toMs - b.toMs);
      if (top.length > limit) top.pop();
    }
  }
  return { groups, add };
}

function rowMap(rows, maximum, label) {
  check(Array.isArray(rows) && rows.length <= maximum, `Invalid ${label} roster`);
  const result = new Map();
  for (const row of rows) {
    check(id(row?.id) && !result.has(row.id), `Invalid ${label} identity`);
    result.set(row.id, row);
  }
  return result;
}

function applyEpisode(state, kind, active, from, to, scope, detail, add, threshold = 0) {
  const episode = state.get(kind);
  if (episode && (!active || from !== episode.to || scope !== episode.scope)) {
    if (episode.to - episode.from >= threshold)
      add(kind, episode.to - episode.from, episode.from, episode.to, episode.scope, detail);
    state.delete(kind);
  }
  if (active && !state.has(kind)) state.set(kind, { from, to, scope });
  else if (active) episode.to = to;
}

async function readCompact(path, aliases) {
  const file = await lstat(path);
  check(file.isFile() && file.size <= 8 * 1024 * 1024, 'Invalid compact report file size or type');
  const data = JSON.parse(await readFile(path, 'utf8')).compact;
  if (data === undefined) return { available: false };
  check(Array.isArray(data) && data.length <= 1024, 'Invalid compact session list');
  const fields = ['full', 'deltas', 'refs', 'poses', 'bytes', 'expanded', 'errors'];
  const observers = {};
  for (const row of data) {
    const observer = aliases.get(row?.id);
    check(observer?.startsWith('observer-') && fields.every(key => integer(row[key])), 'Invalid compact session counters');
    const summary = observers[observer] ??= { sessions: 0 };
    summary.sessions++;
    for (const field of fields) summary[field] = (summary[field] ?? 0) + row[field];
  }
  return { available: data.length > 0, timeAligned: false, scope: 'run-wide NPC scene decoding', observers };
}

async function readNative(path, signal) {
  let records = 0, partial = false;
  const generations = new Set();
  async function* lines() {
    for await (const { row, partial: tail } of readMixedTraceRecords(path, signal)) {
      if (tail) { partial = true; continue; }
      check(++records <= 32_000 && integer(row?.slots) && row.slots >= 2 && row.slots <= 4 &&
        Array.isArray(row.samples) && row.samples.length <= row.slots, 'Invalid or oversized mixed native sample stream');
      for (const sample of row.samples) {
        check(integer(sample?.slot) && integer(sample.pid) && typeof sample.started === 'string' && sample.started.length <= 64,
          'Invalid native process identity');
        generations.add(`${sample.slot}:${sample.pid}:${sample.started}`);
      }
      check(generations.size <= 128, 'Too many native process generations');
      yield JSON.stringify(row);
    }
  }
  const summary = await summarizeNativeUsage(lines());
  return { ...summary, timeAligned: false, partial };
}

export async function analyzeMixedCrowdHealth(trace, { contacts, native, compactReport, freezeMs = 2000,
  maxGapMs = 1800, freshMs = 1500, postMs = 5000, limit = 12, signal } = {}) {
  check(typeof trace === 'string' && trace && [freezeMs, maxGapMs, freshMs, postMs].every(n => integer(n) && n > 0 && n <= 60_000)
    && integer(limit) && limit > 0 && limit <= 64, 'Invalid mixed crowd health options');
  const { groups, add } = findings(limit);
  const report = { version: 1, outcome: 'incomplete', samples: 0, partial: false, contactPartial: false,
    options: { freezeMs, maxGapMs, freshMs, postMs, limit }, events: {}, findings: groups,
    observers: {}, botCounters: {}, contactEvidence: { supplied: Boolean(contacts), frames: 0, intervals: 0,
      unscored: 0, observers: {} } };
  const aliases = new Map(), botTracks = new Map(), direct = new Map(), visibleCounts = new Map();
  const active = new Map(), recent = new Map();
  let expected, epoch = 0, at = -1, priorSample, latest, ended = false;

  function context(atMs, target, phase, wholeCohort = false) {
    const exact = active.get(target);
    const all = active.get('*');
    if (all || exact) return `during-${(all ?? exact).kind}`;
    if ((target === undefined || wholeCohort) && active.size) return `during-${active.values().next().value.kind}`;
    if (phase !== 'steady') return phase;
    const past = [recent.get(target), recent.get('*'), wholeCohort && recent.get(undefined)]
      .filter(Boolean).sort((a, b) => b.to - a.to)[0];
    return past && atMs - past.to <= postMs ? `after-${past.kind}` : 'steady';
  }

  function event(row, match) {
    const [, kind, edge] = match;
    const target = localEvent(kind) ? row.id : '*';
    check(target === '*' || botTracks.has(target), 'Event names an unknown bot');
    const counter = report.events[kind] ??= { started: 0, completed: 0, longestMs: null };
    if (edge === 'start') {
      check(!active.has(target), 'Overlapping mixed crowd events');
      active.set(target, { kind, from: row.elapsedMs });
      counter.started++;
      return;
    }
    const begin = active.get(target);
    check(begin?.kind === kind, 'Mixed crowd event ended without a matching start');
    active.delete(target);
    recent.set(target, { kind, to: row.elapsedMs });
    recent.set(undefined, { kind, to: row.elapsedMs });
    counter.completed++;
    const duration = row.elapsedMs - begin.from;
    counter.longestMs = round(Math.max(counter.longestMs ?? 0, duration));
    add('event-window-ms', duration, begin.from, row.elapsedMs, kind,
      { ...(aliases.has(target) && { subject: aliases.get(target) }) });
  }

  function aggregate(row) {
    const { elapsedMs: now, phase } = row;
    const humans = rowMap(row.humans, 2, 'observer');
    const bots = rowMap(row.bots, expected, 'bot');
    check(humans.size === 2 && bots.size === expected && [...bots.keys()].every(key => botTracks.has(key)),
      'Mixed sample cohort changed');
    if (!aliases.size) {
      check([...humans.keys()].every(key => !botTracks.has(key)), 'Observers overlap the bot roster');
      [...humans.keys()].forEach((key, i) => aliases.set(key, `observer-${i + 1}`));
      [...botTracks.keys()].forEach((key, i) => aliases.set(key, `bot-${i + 1}`));
    }
    check([...humans.keys()].every(key => aliases.get(key)?.startsWith('observer-')), 'Mixed observer roster changed');
    const consecutive = priorSample?.epoch === epoch && now - priorSample.at <= maxGapMs;
    if (priorSample && now - priorSample.at > maxGapMs)
      add('missing-sample-ms', now - priorSample.at, priorSample.at, now, context(now, undefined, phase));
    for (const human of humans.values()) {
      check(['networkBots', 'expectedBots', 'visibleBots'].every(key => integer(human[key]) && human[key] <= expected) &&
        number(human.snapshotAgeMs) && number(human.telemetryAgeMs), 'Invalid mixed observer evidence');
      const alias = aliases.get(human.id);
      const stats = report.observers[alias] ??= { otherObserver: {}, freshCrowdSamples: 0, staleCrowdSamples: 0 };
      const scope = context(now, undefined, phase);
      const previous = visibleCounts.get(human.id);
      const networkBots = human.snapshotAgeMs <= freshMs ? human.networkBots : undefined;
      if (networkBots === undefined)
        add('observer-snapshot-age-ms', human.snapshotAgeMs, Math.max(0, now - human.snapshotAgeMs), now, scope, { observer: alias });
      else if (consecutive && previous?.networkBots > networkBots)
        add('network-bot-count-drop', previous.networkBots - networkBots, priorSample.at, now, scope, { observer: alias });
      if (human.telemetryAgeMs > freshMs) {
        stats.staleCrowdSamples++;
        add('observer-telemetry-age-ms', human.telemetryAgeMs, Math.max(0, now - human.telemetryAgeMs), now, scope, { observer: alias });
        visibleCounts.set(human.id, { networkBots });
        continue;
      }
      stats.freshCrowdSamples++;
      const status = otherObserverVisibility(human, expected);
      stats.otherObserver[status] = (stats.otherObserver[status] ?? 0) + 1;
      if (consecutive && previous?.visibleBots > human.visibleBots)
        add('visible-bot-count-drop', previous.visibleBots - human.visibleBots, priorSample.at, now, scope, { observer: alias });
      if (consecutive && previous?.status === 'present' && status === 'absent')
        add('other-observer-visibility-loss', 1, priorSample.at, now, scope, { observer: alias });
      visibleCounts.set(human.id, { networkBots, visibleBots: human.visibleBots, status });
    }
    const advancing = [...bots.values()].some(bot => bot.moves > (botTracks.get(bot.id).last?.moves ?? bot.moves));
    for (const bot of bots.values()) {
      check([bot.welcomes, bot.moves, bot.scenes].every(integer) && [bot.maxMoveMs, bot.maxSceneMs].every(number),
        'Invalid mixed bot counters');
      const track = botTracks.get(bot.id);
      const alias = aliases.get(bot.id), detail = { subject: alias };
      const scope = context(now, bot.id, phase);
      const totals = report.botCounters[alias] ??= { moveAckPeakMs: 0, scenePeakMs: 0 };
      for (const [field, metric, kind] of [['maxMoveMs', 'moveAckPeakMs', 'new-move-ack-peak-ms'],
        ['maxSceneMs', 'scenePeakMs', 'new-scene-peak-ms']]) {
        totals[metric] = Math.max(totals[metric], bot[field]);
        if (track.last && bot[field] > track.last[field] && bot[field] >= freezeMs)
          add(kind, bot[field], priorSample.at, now, scope, detail);
      }
      const sameRun = consecutive && track.last?.welcomes === bot.welcomes && id(bot.level) && track.last.level === bot.level;
      const held = sameRun && advancing && bot.moves === track.last.moves && (scope === 'steady' || scope.startsWith('after-'));
      if (priorSample) applyEpisode(track.episodes, 'move-ack-counter-hold-ms', held, priorSample.at, now, scope, detail, add, freezeMs);
      track.last = bot;
    }
    latest = { humans, bots, phase };
    priorSample = { at: now, epoch };
    report.samples++;
  }

  function flushDirect(key) {
    const old = direct.get(key);
    if (!old) return;
    const detail = { observer: aliases.get(old.observer), subject: aliases.get(old.subject) };
    for (const kind of old.episodes.keys())
      applyEpisode(old.episodes, kind, false, old.at, old.at, old.scope, detail, add, freezeMs);
    direct.delete(key);
  }

  function observeContacts(row) {
    check(row?.v === 1 && row.type === 'contacts' && number(row.elapsedMs) && integer(row.serverEpoch) &&
      integer(row.welcome) && id(row.level) && aliases.get(row.observer)?.startsWith('observer-') &&
      [row.snapshotAgeMs, row.crowdAgeMs].every(number) && (row.renderAgeMs === null || number(row.renderAgeMs)),
      'Invalid mixed contact frame');
    const roster = rowMap(row.peers, expected + 1, 'contact');
    check(roster.size === expected + 1 && [...roster.keys()].every(key => key !== row.observer && aliases.has(key)),
      'Incomplete mixed contact frame');
    report.contactEvidence.frames++;
    const now = row.elapsedMs;
    const observer = aliases.get(row.observer);
    const coverage = report.contactEvidence.observers[observer] ??= { frames: 0, fromMs: now, toMs: now,
      freshFrames: 0, freshTransformFrames: 0 };
    coverage.frames++;
    coverage.toMs = now;
    const fresh = row.serverEpoch === epoch && priorSample && now >= priorSample.at && now - priorSample.at <= maxGapMs &&
      row.snapshotAgeMs <= freshMs && row.crowdAgeMs <= freshMs;
    const transformFresh = fresh && number(row.renderAgeMs) && row.renderAgeMs <= freshMs;
    if (fresh) coverage.freshFrames++;
    if (transformFresh) coverage.freshTransformFrames++;
    for (const peer of roster.values()) {
      check([peer.network, peer.expected, peer.root, peer.visible].every(value => typeof value === 'boolean') &&
        [peer.targetMoved, peer.renderMoved].every(value => value === null || typeof value === 'boolean') &&
        (!peer.visible || peer.root), 'Invalid contact visibility or motion evidence');
      const key = `${row.observer}:${peer.id}`, old = direct.get(key);
      if (!fresh || !latest) {
        flushDirect(key);
        report.contactEvidence.unscored++;
        continue;
      }
      const same = old && old.epoch === row.serverEpoch && old.welcome === row.welcome && old.level === row.level &&
        now > old.at && now - old.at <= maxGapMs;
      if (!same) flushDirect(key);
      const scope = context(now, peer.id, latest.phase, true);
      const detail = { observer, subject: aliases.get(peer.id) };
      const visible = peer.visible;
      const bot = latest.bots.get(peer.id);
      const episodes = same ? old.episodes : new Map();
      let lead = same ? old.lead : undefined;
      if (!peer.network) lead = undefined;
      else if (!visible && !lead) lead = { from: now, scope };
      else if (visible && lead) {
        add('network-before-visible-ms', now - lead.from, lead.from, now, lead.scope, { ...detail, endedContext: scope });
        lead = undefined;
      }
      if (same) {
        report.contactEvidence.intervals++;
        if (old.peer.network && !peer.network) add('contact-network-departure', 1, old.at, now, scope, detail);
        if (old.wasVisible && !visible && peer.network) add('contact-render-disappearance', 1, old.at, now, scope, detail);
        if (old.peer.expected && !peer.expected && visible && peer.network)
          add('contact-render-expectation-loss', 1, old.at, now, scope, detail);
        if (!peer.network && peer.root && (old.peer.network || !old.peer.root))
          add('contact-orphan-root', 1, old.at, now, scope, detail);
        const held = old.transformFresh && transformFresh && old.wasVisible && visible && peer.expected && old.peer.expected &&
          peer.network && old.peer.network &&
          peer.targetMoved === true && peer.renderMoved === false;
        applyEpisode(episodes, 'render-hold-with-target-motion-ms', held, old.at, now, scope, detail, add, freezeMs);
        const targetHeld = bot && old.bot?.welcomes === bot.welcomes && old.bot?.level === row.level &&
          bot.level === row.level && bot.moves > old.bot.moves && old.peer.network && peer.network && peer.targetMoved === false;
        applyEpisode(episodes, 'target-hold-with-move-acks-ms', targetHeld, old.at, now, scope, detail, add, freezeMs);
      }
      direct.set(key, { at: now, epoch: row.serverEpoch, welcome: row.welcome, level: row.level, peer, wasVisible: visible,
        transformFresh, scope, observer: row.observer, subject: peer.id, lead, episodes, bot });
    }
  }

  const sidecar = contacts && readMixedTraceRecords(contacts, signal)[Symbol.asyncIterator]();
  let nextContact, lastContact = -1;
  const lastOnObserver = new Map();
  async function drainContacts(before) {
    while (sidecar) {
      nextContact ??= await sidecar.next();
      if (nextContact.done) return;
      const { row, partial } = nextContact.value;
      if (partial) {
        report.contactPartial = true;
        nextContact = undefined;
        continue;
      }
      check(number(row?.elapsedMs) && row.elapsedMs >= lastContact, 'Out-of-order mixed contact frame');
      if (!latest || row.elapsedMs >= before) return;
      observeContacts(row);
      check(row.elapsedMs > (lastOnObserver.get(row.observer) ?? -1), 'Duplicate mixed contact frame');
      lastOnObserver.set(row.observer, row.elapsedMs);
      lastContact = row.elapsedMs;
      nextContact = undefined;
    }
  }
  try {
    for await (const { row, partial, number: line } of readMixedTraceRecords(trace, signal)) {
      if (partial) { report.partial = true; continue; }
      check((!ended || row?.type === 'cleanup-failure' && report.outcome === 'complete') &&
        row?.v === 1 && id(row.type) && phases.has(row.phase) && number(row.elapsedMs) && row.elapsedMs >= at,
        `Invalid mixed crowd trace line ${line}`);
      await drainContacts(row.elapsedMs);
      if (at < 0) {
        check(row.type === 'start' && integer(row.totalPlayers) &&
          ((row.totalPlayers >= 8 && row.totalPlayers <= 32) || row.totalPlayers === 48), 'Invalid mixed crowd start record');
        report.totalPlayers = row.totalPlayers;
        if (row.captureContacts === true) report.contactEvidence.requested = true;
        expected = row.totalPlayers - 2;
        for (let i = 0; i < expected; i++) botTracks.set(botId(i), { episodes: new Map() });
      }
      at = row.elapsedMs;
      const nextEpoch = row.serverEpoch ?? row.restarts ?? epoch;
      check(integer(nextEpoch) && nextEpoch >= epoch, 'Invalid mixed crowd server epoch');
      epoch = nextEpoch;
      const boundary = eventType.exec(row.type);
      if (boundary) event(row, boundary);
      if (row.humans && row.bots && row.phase !== 'cleanup') aggregate(row);
      if (row.type === 'summary' || row.type === 'failure' || row.type === 'cleanup-failure') {
        if (row.contactSidecar !== undefined) {
          const { rows, bytes, capped } = row.contactSidecar ?? {};
          check(integer(rows) && integer(bytes) && typeof capped === 'boolean', 'Invalid contact producer summary');
          report.contactEvidence.producer = { rows, bytes, capped };
        }
        report.outcome = row.type === 'summary' && row.ok === true ? 'complete' : 'failed';
        ended = row.type !== 'failure';
      }
    }
    await drainContacts(at < 0 ? 0 : at + 0.001);
    check(!nextContact || nextContact.done, 'Contact trace extends beyond the mixed run');
  } finally { await sidecar?.return(); }
  check(at >= 0, 'Empty mixed crowd trace');
  for (const key of direct.keys()) flushDirect(key);
  for (const [key, track] of botTracks) applyEpisode(track.episodes, 'move-ack-counter-hold-ms', false, at, at, '',
    { subject: aliases.get(key) }, add, freezeMs);
  report.elapsedMs = at;
  const both = Object.values(report.contactEvidence.observers).filter(row => row.freshFrames > 1).length === 2;
  const producer = report.contactEvidence.producer;
  const missing = producer && (producer.capped || producer.rows !== report.contactEvidence.frames);
  report.contactEvidence.coverage = 'unavailable';
  if (contacts) report.contactEvidence.coverage = both && !missing && !report.contactPartial ? 'sampled-both-observers' : 'partial';
  report.openEvents = [...active].map(([target, value]) => ({ ...value, subject: aliases.get(target) ?? null }));
  if (report.outcome === 'complete' && (report.partial || active.size > 0)) report.outcome = 'incomplete';
  if (native) report.native = await readNative(native, signal);
  if (compactReport) report.compact = await readCompact(compactReport, aliases);
  return report;
}

if (import.meta.main) {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    contacts: { type: 'string' }, native: { type: 'string' }, 'compact-report': { type: 'string' },
    'freeze-ms': { type: 'string' }, 'max-gap-ms': { type: 'string' }, 'fresh-ms': { type: 'string' },
    'post-ms': { type: 'string' }, limit: { type: 'string' },
  } });
  check(positionals.length === 1, 'Usage: node harness/mixed-crowd-health.mjs MIXED_TRACE [--contacts FILE] [--native FILE] [--compact-report FILE]');
  const opts = { contacts: values.contacts, native: values.native, compactReport: values['compact-report'] };
  for (const [name, key] of [['freeze-ms', 'freezeMs'], ['max-gap-ms', 'maxGapMs'], ['fresh-ms', 'freshMs'],
    ['post-ms', 'postMs'], ['limit', 'limit']]) if (values[name] !== undefined) opts[key] = Number(values[name]);
  console.log(JSON.stringify(await analyzeMixedCrowdHealth(positionals[0], opts), null, 2));
}
