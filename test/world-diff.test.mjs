import assert from 'node:assert/strict';
import { linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareWorldFiles, compareWorldFrames, parseWorldFrame } from '../harness/world-diff.mjs';

const wolf = 'esc_2_12_stalker_wolf';
const fanatic = 'esc_2_12_stalker_fanat';
const ordinary = 'sim_default_stalker_0';
const row = (id, { x = 0, hp = 1, section = ordinary, story, target = '-', held } = {}) =>
  `n ${id} ${x} 0 0 0 ${hp} s ${section} actors/stalker ${target}${held ? ' 0:0:' + held : ''}${story ? ' story=' + story : ''}`;
const frame = (...rows) => [1, ...rows, 'END', ''].join('\n');
const envelope = (population, identities, worker = 'capture', level = 'l01_escape') => JSON.stringify({
  format: 'zonem-world-population', version: 1, worker, level, population, identities,
});

test('uses explicit story claims to compare health, pose and held item across unrelated local IDs', () => {
  const left = parseWorldFrame(frame(row('e13_100', { section: wolf, story: '-:' + wolf, held: 'wpn_pm' }), row('e42_100')), { level: 'l01_escape' });
  const right = parseWorldFrame(frame(row('e80_200', { section: wolf, story: '-:' + wolf, hp: 0.4, x: 6 }), row('e42_200')), { level: 'l01_escape' });
  const result = compareWorldFrames(left, right);
  assert.equal(result.shared.length, 1);
  assert.deepEqual(result.shared[0].ids, { left: ['e13_100'], right: ['e80_200'] });
  assert.deepEqual(result.shared[0].sharedAliases, ['catalogue:script-story:' + wolf, 'script-story:' + wolf]);
  assert.deepEqual(result.shared[0].differences, {
    hp: { left: 1, right: 0.4 }, held: { left: 'wpn_pm', right: null }, x: { left: 0, right: 6 },
  });
  assert.equal(result.left.withoutSharedEvidence, 1);
  assert.deepEqual(result.localOverlaps.engineIds, [{ key: 42, left: ['e42_100'], right: ['e42_200'] }]);
});

test('unlabelled equality remains unresolved and a different verified identity on a reused key is a conflict', () => {
  const left = parseWorldFrame(frame(row('e1_100'), row('e2_100', { section: wolf, story: '-:' + wolf })));
  const right = parseWorldFrame(frame(row('e1_100'), row('e2_100', { section: fanatic, story: '-:' + fanatic })));
  const result = compareWorldFrames(left, right);
  assert.equal(result.shared.length, 0);
  assert.equal(result.oneSided.length, 2);
  assert.deepEqual(result.localOverlaps.mailboxKeys.map(overlap => [overlap.key, overlap.interpretation]), [
    ['e1_100', 'unresolved-overlap'], ['e2_100', 'identity-conflict'],
  ]);
});

test('labels can bind dynamic rows, and disagreement across identity namespaces stays ambiguous', () => {
  const left = parseWorldFrame(envelope(frame(row('e1_100', { story: '123:-' })), [{ id: 'e1_100', sharedId: 'squad-member-1' }]));
  const tagRight = [{ id: 'e2_200', sharedId: 'squad-member-1' }];
  const right = parseWorldFrame(envelope(frame(row('e2_200', { x: 90 })), tagRight, 'other', 'l02_garbage'));
  const result = compareWorldFrames(left, right);
  assert.deepEqual(result.shared[0].sharedAliases, ['label:squad-member-1']);
  assert.equal(result.shared[0].comparablePose, false);
  assert.deepEqual(result.shared[0].differences, { level: { left: 'l01_escape', right: 'l02_garbage' } });
  const conflicting = parseWorldFrame(envelope(frame(row('e2_200', { story: '456:-' })), tagRight));
  const collision = compareWorldFrames(left, conflicting);
  assert.equal(collision.shared.length, 0);
  assert.deepEqual(collision.collisions[0].reasons, ['conflicting-native-story']);
});

test('duplicate claims and catalogued section conflicts are retained without choosing a winner', () => {
  const left = parseWorldFrame(frame(row('a', { section: wolf, story: '-:' + wolf }), row('b', { section: wolf, story: '-:' + wolf })));
  const right = parseWorldFrame(frame(row('c', { section: fanatic, story: '-:' + wolf })));
  const result = compareWorldFrames(left, right);
  assert.equal(result.shared.length, 0);
  assert.deepEqual(result.collisions[0].ids, { left: ['a', 'b'], right: ['c'] });
  assert.deepEqual(result.collisions[0].reasons, ['ambiguous-left-claim', 'catalogue-mismatch']);
  assert.deepEqual(result.collisions[0].catalogueMismatches, [{ side: 'right', id: 'c', identity: 'catalogue:script-story:' + wolf }]);
});

test('input rejects malformed frames, stale row labels, and invalid envelope metadata', () => {
  const good = frame(row('a'));
  assert.equal(parseWorldFrame('\uFEFF' + good.replaceAll('\n', '\r\n')).rows.length, 1);
  for (const invalid of [good.slice(0, -1), frame(row('a'), row('a')), frame(row('a', { target: 'missing' })),
    frame(row('a', { story: '65535:-' })), envelope(good, [{ id: 'other', sharedId: 'x' }]),
    envelope(good, [{ id: 'a', sharedId: 'x' }, { id: 'a', sharedId: 'y' }]), envelope(good, [], 'invalid worker')])
    assert.throws(() => parseWorldFrame(invalid));
  assert.throws(() => parseWorldFrame(envelope(good, []), { level: 'l02_garbage' }), /disagree/);
});

test('comparing saved files leaves both files alone and refuses aliases and oversized inputs', t => {
  const directory = mkdtempSync(join(tmpdir(), 'zonem-world-diff-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const a = join(directory, 'left.txt'), b = join(directory, 'right.txt'), alias = join(directory, 'alias.txt');
  const one = frame(row('e1_10')), two = frame(row('e1_20'));
  writeFileSync(a, one);
  writeFileSync(b, two);
  const diff = compareWorldFiles(a, b, { left: { worker: 'west' }, right: { worker: 'east' } });
  assert.equal(diff.left.worker, 'west');
  assert.equal(diff.right.worker, 'east');
  assert.equal(diff.shared.length, 0);
  assert.equal(readFileSync(a, 'utf8'), one);
  assert.equal(readFileSync(b, 'utf8'), two);
  assert.throws(() => compareWorldFiles(a, a), /distinct population files/);
  linkSync(a, alias);
  assert.throws(() => compareWorldFiles(a, alias), /distinct population files/);
  writeFileSync(b, Buffer.alloc(4 * 1024 * 1024 + 1));
  assert.throws(() => compareWorldFiles(a, b), /bounded population file/);
});
