import { closeSync, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createPopulation } from '../src/population.mjs';
import { stockCatalogue } from '../src/story-catalogue.mjs';

const inputLimit = 4 * 1024 * 1024;
const labelToken = /^[A-Za-z0-9_.:-]{1,96}$/;
const levelToken = /^[a-z0-9_]{1,64}$/;
const nativeKey = /^e(0|[1-9][0-9]{0,4})_[0-9]+$/;
const sampleFields = ['hp', 'model', 'held'];
const poseFields = ['x', 'y', 'z', 'yaw'];
const namespaces = ['label', 'native-story', 'script-story', 'catalogue'];

const nativeAlias = id => `native-story:${id}`;
const scriptAlias = id => `script-story:${id}`;
const labelAlias = id => `label:${id}`;
const entriesByAlias = new Map();
for (const entry of stockCatalogue) {
  const native = entry.nativeStoryId == null ? null : nativeAlias(entry.nativeStoryId);
  const script = entry.scriptStoryId == null ? null : scriptAlias(entry.scriptStoryId);
  const indexed = { ...entry, identity: `catalogue:${native ?? script}` };
  for (const alias of [native, script]) if (alias) entriesByAlias.set(alias, indexed);
}

function requireEvidence(value, message) {
  if (!value) throw Error(message);
}

function validToken(value, pattern) {
  return typeof value === 'string' && value !== '-' && pattern.test(value);
}

export function parseWorldFrame(text, { worker, level } = {}) {
  requireEvidence(typeof text === 'string' && text.length <= inputLimit, 'Population input exceeds the supported size');
  text = text.replace(/^\uFEFF/, '');
  let labels = [];
  if (text.trimStart().startsWith('{')) {
    const envelope = JSON.parse(text);
    requireEvidence(envelope.format === 'zonem-world-population' && envelope.version === 1 &&
      validToken(envelope.worker, labelToken) && validToken(envelope.level, levelToken) &&
      typeof envelope.population === 'string' && Array.isArray(envelope.identities) && envelope.identities.length <= 2048 &&
      Object.keys(envelope).every(key => ['format', 'version', 'worker', 'level', 'population', 'identities'].includes(key)),
    'Invalid labelled population envelope');
    requireEvidence((worker === undefined || worker === envelope.worker) && (level === undefined || level === envelope.level),
      'Input labels disagree with the population envelope');
    ({ population: text, identities: labels, worker, level } = envelope);
  }
  requireEvidence(worker === undefined || validToken(worker, labelToken), 'Invalid worker label');
  requireEvidence(level === undefined || validToken(level, levelToken), 'Invalid level label');

  text = text.replaceAll('\r\n', '\n');
  let rows;
  const population = createPopulation(level, { project: frame => { rows = frame; return frame; } });
  requireEvidence(population.ingest(text, 0), 'Invalid or incomplete worker population frame');
  const ids = new Set(rows.map(row => row.id));
  const labelled = new Map();
  for (const entry of labels) {
    requireEvidence(entry && Object.keys(entry).length === 2 && ids.has(entry.id) &&
      validToken(entry.sharedId, labelToken) && !labelled.has(entry.id), 'Invalid or repeated labelled row identity');
    labelled.set(entry.id, entry.sharedId);
  }
  return { worker: worker ?? null, level: level ?? null, sequence: Number(text.split('\n', 1)[0]),
    rows: rows.map(row => ({ ...row, sharedId: labelled.get(row.id) })) };
}

function identityEvidence(row) {
  const aliases = [];
  if (row.sharedId !== undefined) aliases.push(labelAlias(row.sharedId));
  if (row.nativeStoryId !== undefined) aliases.push(nativeAlias(row.nativeStoryId));
  if (row.scriptStoryId !== undefined) aliases.push(scriptAlias(row.scriptStoryId));
  const catalogue = new Set(aliases.map(alias => entriesByAlias.get(alias)).filter(Boolean));
  const mismatches = [];
  for (const entry of catalogue) {
    aliases.push(entry.identity);
    if (entry.section !== row.section || row.kind !== 's' ||
        (entry.nativeStoryId != null && row.nativeStoryId !== undefined && entry.nativeStoryId !== row.nativeStoryId) ||
        (entry.scriptStoryId != null && row.scriptStoryId !== undefined && entry.scriptStoryId !== row.scriptStoryId))
      mismatches.push(entry.identity);
  }
  return { aliases, mismatches };
}

function identify(left, right) {
  const nodes = [], indexed = new Map();
  for (const [side, frame] of [['left', left], ['right', right]]) {
    for (const row of frame.rows) {
      const { aliases, mismatches } = identityEvidence(row);
      const node = { side, row, aliases, mismatches };
      nodes.push(node);
      for (const alias of aliases) {
        if (!indexed.has(alias)) indexed.set(alias, []);
        indexed.get(alias).push(node);
      }
    }
  }

  const visited = new Set(), groups = [];
  for (const node of nodes) {
    if (!node.aliases.length || visited.has(node)) continue;
    const queue = [node], aliases = new Set();
    const group = { left: [], right: [], catalogueMismatches: [] };
    visited.add(node);
    for (let i = 0; i < queue.length; i++) {
      const current = queue[i];
      group[current.side].push(current.row);
      for (const identity of current.mismatches)
        group.catalogueMismatches.push({ side: current.side, id: current.row.id, identity });
      for (const alias of current.aliases) {
        if (aliases.has(alias)) continue;
        aliases.add(alias);
        for (const other of indexed.get(alias)) {
          if (visited.has(other)) continue;
          visited.add(other);
          queue.push(other);
        }
      }
    }
    group.aliases = [...aliases].sort();
    group.sharedAliases = group.aliases.filter(alias => {
      const claims = indexed.get(alias);
      return claims.some(claim => claim.side === 'left') && claims.some(claim => claim.side === 'right');
    });
    groups.push(group);
  }
  return groups.sort((a, b) => a.aliases[0] < b.aliases[0] ? -1 : 1);
}

function compareGroup(group, leftLevel, rightLevel) {
  const { aliases, sharedAliases, left, right, catalogueMismatches } = group;
  const ids = { left: left.map(row => row.id).sort(), right: right.map(row => row.id).sort() };
  const reasons = [];
  if (left.length > 1) reasons.push('ambiguous-left-claim');
  if (right.length > 1) reasons.push('ambiguous-right-claim');
  if (catalogueMismatches.length) reasons.push('catalogue-mismatch');
  for (const prefix of namespaces) {
    if (aliases.filter(alias => alias.startsWith(prefix + ':')).length > 1) reasons.push(`conflicting-${prefix}`);
  }
  if (left.length === 1 && right.length === 1) {
    if (left[0].kind !== right[0].kind) reasons.push('kind-mismatch');
    if (left[0].section !== right[0].section) reasons.push('section-mismatch');
  }
  if (reasons.length) return { type: 'collision', aliases, sharedAliases, ids, reasons, catalogueMismatches };
  if (!left.length || !right.length) return { type: 'one-sided', aliases, ids };

  const differences = {};
  const comparablePose = leftLevel !== null && leftLevel === rightLevel;
  if (leftLevel !== null && rightLevel !== null && leftLevel !== rightLevel)
    differences.level = { left: leftLevel, right: rightLevel };
  for (const field of comparablePose ? [...sampleFields, ...poseFields] : sampleFields) {
    const a = left[0][field] ?? null, b = right[0][field] ?? null;
    if (a !== b) differences[field] = { left: a, right: b };
  }
  return { type: 'shared', aliases, sharedAliases, ids, comparablePose, differences };
}

function indexLocal(rows, keyFor) {
  const index = new Map();
  for (const { id } of rows) {
    const value = keyFor(id);
    if (value === undefined) continue;
    if (!index.has(value)) index.set(value, []);
    index.get(value).push(id);
  }
  return index;
}

function localOverlaps(left, right, keyFor) {
  const rightByKey = indexLocal(right, keyFor);
  const overlaps = [];
  for (const [key, ids] of indexLocal(left, keyFor)) {
    const other = rightByKey.get(key);
    if (other) overlaps.push({ key, left: ids.sort(), right: other.sort() });
  }
  return overlaps.sort((a, b) => a.key < b.key ? -1 : 1);
}

export function compareWorldFrames(left, right) {
  const groups = identify(left, right);
  const findings = groups.map(group => compareGroup(group, left.level, right.level));
  const shared = findings.filter(finding => finding.type === 'shared');
  const collisions = findings.filter(finding => finding.type === 'collision');
  const oneSided = findings.filter(finding => finding.type === 'one-sided');
  const groupedBySide = { left: new Map(), right: new Map() };
  for (const finding of findings) {
    for (const side of ['left', 'right']) {
      for (const id of finding.ids[side]) groupedBySide[side].set(id, finding);
    }
  }
  const mailboxKeys = localOverlaps(left.rows, right.rows, id => id).map(overlap => {
    const leftFinding = groupedBySide.left.get(overlap.key), rightFinding = groupedBySide.right.get(overlap.key);
    let interpretation = 'unresolved-overlap';
    if (leftFinding && rightFinding) {
      interpretation = leftFinding === rightFinding && leftFinding.type === 'shared' ? 'shared-claim' : 'identity-conflict';
    }
    return { ...overlap, interpretation };
  });
  const engineIds = localOverlaps(left.rows, right.rows, id => {
    const raw = nativeKey.exec(id)?.[1];
    if (raw !== undefined && Number(raw) < 65535) return Number(raw);
  });
  function summary(frame, side) {
    return { worker: frame.worker, level: frame.level, sequence: frame.sequence, observed: frame.rows.length,
      withoutSharedEvidence: frame.rows.length - groupedBySide[side].size };
  }
  return { left: summary(left, 'left'), right: summary(right, 'right'), shared, collisions, oneSided,
    localOverlaps: { mailboxKeys, engineIds } };
}

function readInput(file) {
  const path = realpathSync(file);
  requireEvidence(statSync(path).isFile(), 'Expected a regular population file: ' + path);
  const fd = openSync(path, 'r');
  try {
    const before = fstatSync(fd, { bigint: true });
    requireEvidence(before.isFile() && before.size <= inputLimit, 'Expected a bounded population file: ' + path);
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let used = 0;
    while (used < bytes.length) {
      const count = readSync(fd, bytes, used, bytes.length - used, null);
      if (count === 0) break;
      used += count;
    }
    const after = fstatSync(fd, { bigint: true });
    requireEvidence(BigInt(used) === before.size && before.size === after.size && before.mtimeNs === after.mtimeNs &&
      before.ctimeNs === after.ctimeNs, 'Population file changed during the read: ' + path);
    return { path, device: before.dev, inode: before.ino, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, used)) };
  } finally {
    closeSync(fd);
  }
}

export function compareWorldFiles(leftFile, rightFile, labels = {}) {
  const a = readInput(leftFile), b = readInput(rightFile);
  requireEvidence(a.path !== b.path && !(a.inode && b.inode && a.device === b.device && a.inode === b.inode),
    'Supply two distinct population files');
  let left, right;
  try { left = parseWorldFrame(a.text, labels.left); }
  catch (error) { throw Error('Left population file: ' + error.message); }
  try { right = parseWorldFrame(b.text, labels.right); }
  catch (error) { throw Error('Right population file: ' + error.message); }
  return compareWorldFrames(left, right);
}

function main() {
  const { values } = parseArgs({ options: {
    left: { type: 'string' }, right: { type: 'string' }, help: { type: 'boolean' },
    'left-worker': { type: 'string' }, 'right-worker': { type: 'string' },
    'left-level': { type: 'string' }, 'right-level': { type: 'string' },
  } });
  if (values.help) {
    console.log('Usage: node harness/world-diff.mjs --left FILE --right FILE [--left-worker NAME] [--right-worker NAME] [--left-level LEVEL] [--right-level LEVEL]');
    return;
  }
  requireEvidence(values.left && values.right, 'Supply --left and --right population files');
  const report = compareWorldFiles(values.left, values.right, {
    left: { worker: values['left-worker'], level: values['left-level'] },
    right: { worker: values['right-worker'], level: values['right-level'] },
  });
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
