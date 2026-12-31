import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { comparePortalCoverage, endpointStatus } from './portal-coverage.mjs';

function mergeRecords(left, right, identify, assess) {
  const other = new Map(right.map((record) => [identify(record), record]));
  if (left.length !== right.length || other.size !== right.length) throw Error('Portal audit inventory differs');
  return left.map(({ geometry, geometryStatus: _status, ...authored }) => {
    const id = identify(authored);
    const match = other.get(id);
    if (!match) throw Error(`Missing portal audit record ${id}`);
    other.delete(id);
    const { geometry: extras, geometryStatus: _previous, ...identity } = match;
    if (!isDeepStrictEqual(authored, identity)) throw Error(`Portal audit record differs for ${id}`);
    for (const [key, point] of Object.entries(extras)) {
      if (Object.hasOwn(geometry, key) && !isDeepStrictEqual(geometry[key], point)) {
        throw Error(`Portal audit endpoint differs for ${id}/${key}`);
      }
    }
    const endpoints = { ...geometry, ...extras };
    return { ...authored, geometry: endpoints, geometryStatus: assess(authored, endpoints) };
  });
}

export function mergePortalAudits(left, right) {
  if (left.version !== 1 || right.version !== 1 || !isDeepStrictEqual(left.levels, right.levels) ||
      !isDeepStrictEqual(left.omittedSections, right.omittedSections)) {
    throw Error('Expected portal audits with the same stock map inventory');
  }
  const geometry = {};
  for (const level of Object.keys(left.levels)) {
    const a = left.geometry[level], b = right.geometry[level];
    if (!a || !b) throw Error(`Missing portal geometry status for ${level}`);
    geometry[level] = a.status === 'failed' ? a : b.status === 'unavailable' ? a : b;
  }
  const scripted = mergeRecords(left.scripted, right.scripted, ({ id }) => id,
    (_, endpoints) => endpointStatus(endpoints, ['trigger', 'handoff', 'nativeTrigger']));
  const native = mergeRecords(left.native, right.native, ({ objectId }) => objectId,
    ({ status }, endpoints) => status === 'cross-map' ? endpointStatus(endpoints, ['source']) : 'ineligible');
  const complete = Object.values(geometry).every(({ status }) => status === 'passed') &&
    scripted.every(({ geometry }) => ['trigger', 'handoff', 'nativeTrigger', 'arrival'].every((key) => geometry[key])) &&
    native.every((record) => record.status !== 'cross-map' || (record.geometry.source && record.geometry.arrival));
  const ok = complete && left.ok && right.ok && scripted.every(({ geometryStatus }) => geometryStatus === 'passed');
  return { version: 1, ok, complete, levels: left.levels, coverage: comparePortalCoverage(scripted, native),
    geometry, scripted, native, omittedSections: left.omittedSections };
}

if (import.meta.main) {
  try {
    const [first, second, output, ...unknown] = process.argv.slice(2);
    if (!first || !second || !output || unknown.length) {
      throw Error('Usage: node harness/portal-batch-audit.mjs FIRST_AUDIT SECOND_AUDIT NEW_REPORT');
    }
    const load = (path) => JSON.parse(readFileSync(path, 'utf8'));
    const report = mergePortalAudits(load(first), load(second));
    writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
