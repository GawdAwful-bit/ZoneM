import { surfaceLevels } from './maps.mjs';

const levelsSupported = new Set(surfaceLevels);
const epochPattern = /^\d{29}$/;
const leasePattern = /^[a-f0-9]{32}$/;
const protocol = 'EMISSIONS1';
const uintPattern = /^(?:0|[1-9]\d*)$/;

function uint(value,max = Number.MAX_SAFE_INTEGER) {
  if (uintPattern.test(value) && Number(value) <= max) return Number(value);
}

function date(fields) {
  if (fields.length !== 7) return;
  const components = fields.map((field) => uint(field,65_535));
  const [year,month,day,hour,minute,second,millisecond] = components;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31,leap ? 29 : 28,31,30,31,30,31,31,30,31,30,31][month-1];
  if (components.includes(undefined) || year < 1 || !days || day < 1 || day > days ||
      hour > 23 || minute > 59 || second > 59 || millisecond > 999) return;
  return Object.freeze(components);
}

function hazard(line,label) {
  const fields = line.split(' ');
  if (fields.length !== 17 || fields[0] !== label || !['0','1'].includes(fields[1])) return;
  const active = fields[1] === '1';
  const startFields = fields.slice(2,9);
  const startedAt = active ? date(startFields) : null;
  const delta = uint(fields[9],0xffff_ffff);
  const last = date(fields.slice(10));
  if (startedAt === undefined || (!active && startFields.some((field) => field !== '0')) ||
      delta === undefined || !last) return;
  return Object.freeze({ active,startedAt,schedule: Object.freeze({ last,delta }) });
}

// A mailbox frame is either one complete paired manager sample or an
// explicit unavailable report. Ignore unrelated, partial and malformed rows.
export function decodeEmissionObservation(raw, expected) {
  if (typeof raw !== 'string' || raw.length > 512 || !raw.endsWith('\nEND\n')) return;
  const lines = raw.slice(0,-5).split('\n');
  const [version,epoch,lease,level,sequenceText,status,...extra] = lines[0].split(' ');
  const sequence = uint(sequenceText);
  if (version !== protocol || extra.length || !epochPattern.test(epoch) || !leasePattern.test(lease) ||
      !levelsSupported.has(level) || epoch !== expected?.epoch || lease !== expected.lease ||
      level !== expected.level || !sequence) return;
  if (status === 'unavailable' && lines.length === 1) return Object.freeze({ epoch,lease,level,sequence,status });
  if (status !== 'ready' || lines.length !== 4) return;
  const [clock,...fields] = lines[1].split(' ');
  const gameTime = clock === 'CLOCK' && date(fields);
  const emission = hazard(lines[2],'EMISSION');
  const psiStorm = hazard(lines[3],'PSI');
  if (!gameTime || !emission || !psiStorm) return;
  return Object.freeze({ epoch,lease,level,sequence,status,gameTime,emission,psiStorm });
}

// A single owner selects the one native calendar and schedule. Zone loading,
// worker admission and publication transport belong to the caller.
export function createEmissionCoordinator({
  enabled, sourceLevel, levels, maxAgeMs = 4_000, now = () => performance.now(),
} = {}) {
  if (enabled !== true || !Array.isArray(levels) || !levels.includes(sourceLevel) ||
      levels.some((level) => !levelsSupported.has(level)) || typeof now !== 'function' ||
      !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1 || maxAgeMs > 60_000)
    throw Error('Emission coordination requires explicit enablement and a configured source level');

  const targets = new Set(levels);
  let source, sample, receivedAt, signature, sequence = 0, revision = 0;

  function invalidate() {
    if (sample) revision++;
    sample = signature = undefined;
  }

  function expire(time) {
    if (sample && (time < receivedAt || time-receivedAt >= maxAgeMs)) invalidate();
  }

  function attachSource(observer) {
    if (observer?.level !== sourceLevel || !epochPattern.test(observer.epoch) ||
        !leasePattern.test(observer.lease) || typeof observer.poll !== 'function')
      throw Error('Only the configured worker level can provide emission authority');
    if (source) throw Error('Detach the existing emission authority before replacing it');
    const attached = source = {
      epoch: observer.epoch, lease: observer.lease, poll: observer.poll.bind(observer),
    };
    sequence = 0;
    return () => {
      if (source !== attached) return;
      source = undefined;
      invalidate();
    };
  }

  function poll() {
    const time = now();
    expire(time);
    if (!source) return;
    const next = source.poll();
    if (!next || next.level !== sourceLevel || next.epoch !== source.epoch || next.lease !== source.lease) return;
    if (next.status === 'detached') {
      invalidate();
      return;
    }
    if (!Number.isSafeInteger(next.sequence) || next.sequence <= sequence) return;
    sequence = next.sequence;
    if (next.status === 'unavailable') {
      invalidate();
      return;
    }
    if (next.status !== 'ready') return;
    const state = JSON.stringify([next.emission,next.psiStorm]);
    if (state !== signature) revision++;
    signature = state;
    sample = next;
    receivedAt = time;
  }

  function view(level) {
    if (!targets.has(level)) return;
    expire(now());
    if (!sample) return { status: 'unavailable',revision };
    return {
      status: 'ready',revision,source: { level: sourceLevel,epoch: sample.epoch },
      gameTime: sample.gameTime,emission: sample.emission,psiStorm: sample.psiStorm,
    };
  }

  return { attachSource,poll,view };
}
