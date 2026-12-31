import assert from 'node:assert/strict';
import test from 'node:test';
import { createCorpseAuthority, MAX_CORPSE_ROWS, parseCorpseList } from '../src/corpses.mjs';

const level = 'l01_escape';
const token = 'i-10-1';
const secondToken = 'i-11-2';
const item = { section: 'ammo_9x18_fmj', count: 1, condition: 0.75, ammo: 8 };
const encoded = `${token},${item.section},${item.count},${item.condition},${item.ammo}`;
const list = (seq, rows = encoded) => `${seq} list ${rows}\n`;
const claimed = (seq) => `${seq} item ${item.section} ${item.count} ${item.condition} ${item.ammo}\n`;

function fixture(options = {}) {
  const pose = (id) => ({ id, level, x: 0, y: 0, z: 0 });
  const players = new Map([['session-a', { pose: pose('alice') }], ['session-b', { pose: pose('bob') }]]);
  const bodies = new Map([
    ['body-a', { id: 'body-a', hp: 0, x: 3, y: 0, z: 0 }],
    ['body-b', { id: 'body-b', hp: 0, x: 0, y: 2, z: 0 }],
  ]);
  let visible = true;
  const authority = createCorpseAuthority({
    level,
    getSession: (session) => players.get(session),
    getBody: (target) => bodies.get(target),
    geometry: { allows: () => visible },
    ...options,
  });
  const commands = [];
  const dispatch = (ticket, seq, now) => authority.dispatch(ticket, seq, now, (command) => {
    commands.push(command);
    return true;
  });
  const inspect = (session, target, seq, now, text = list(seq)) => {
    const ticket = authority.requestList(session, target, now);
    assert.ok(ticket);
    assert.equal(dispatch(ticket, seq, now + 1), 'sent');
    return authority.complete(ticket, text, now + 2);
  };
  return { authority, players, bodies, commands, dispatch, inspect, setVisible: (open) => { visible = open; } };
}

test('parses the complete inspection response and retains a row per unique token', () => {
  const more = `${secondToken},${item.section},2,1e0,0`;
  assert.deepEqual(parseCorpseList(list(7, `${encoded} ${more}`).replace('\n', '\r\n')), {
    seq: 7, kind: 'list', rows: [
      { token, ...item },
      { token: secondToken, section: item.section, count: 2, condition: 1, ammo: 0 },
    ],
  });
  assert.deepEqual(parseCorpseList('9 none\n'), { seq: 9, kind: 'none', rows: [] });
  const rows = Array.from({ length: MAX_CORPSE_ROWS }, (_, i) => `k-${i},bandage,1,1,0`);
  assert.equal(parseCorpseList(list(1, rows.join(' '))).rows.length, MAX_CORPSE_ROWS);
  assert.equal(parseCorpseList(list(1, [...rows, 'overflow,bandage,1,1,0'].join(' '))), undefined);
});

test('rejects partial, ambiguous, or unsafe worker lists as a whole', () => {
  for (const raw of [
    '1 none', '1 list\n', '1 none junk\n', '1 none\n\n', '1 error\n', '0 none\n',
    '9007199254740992 none\n', '01 none\n', '1  none\n', list(1, `${encoded} ${encoded}`),
    list(1, 'a,../item,1,1,0'), list(1, 'a,bandage,0,1,0'), list(1, 'a,bandage,17,1,0'),
    list(1, 'a,bandage,1,,0'), list(1, 'a,bandage,1,Infinity,0'), list(1, 'a,bandage,1,1.1,0'),
    list(1, 'a,bandage,1,1,101'), list(1, 'a,bandage,1,1,0x1'), list(1, 'a,bandage,1,1,0,junk'),
  ]) {
    assert.equal(parseCorpseList(raw), undefined, JSON.stringify(raw));
  }
});

test('checks range, corpse death, map, geometry and owner before request and dispatch', () => {
  const { authority, players, bodies, dispatch, inspect, setVisible, commands } = fixture();
  const alice = players.get('session-a');
  const body = bodies.get('body-a');
  body.hp = 1;
  assert.equal(authority.requestList('session-a', 'body-a', 0), undefined);
  body.hp = 0;
  body.owner = 'bob';
  assert.equal(authority.requestList('session-a', 'body-a', 1), undefined);
  body.owner = 'alice';
  alice.pose.y = 0.1;
  assert.equal(authority.requestList('session-a', 'body-a', 2), undefined);
  alice.pose.y = 0;
  const waiting = authority.requestList('session-a', 'body-a', 3);
  alice.pose.level = 'l02_garbage';
  assert.equal(dispatch(waiting, 1, 4), 'rejected');
  alice.pose.level = level;
  inspect('session-a', 'body-a', 1, 5);
  assert.equal(authority.requestClaim('session-a', 'body-b', token, 8), undefined);
  assert.equal(authority.requestClaim('session-a', 'body-a', 'other-token', 8), undefined);
  const claim = authority.requestClaim('session-a', 'body-a', token, 9);
  setVisible(false);
  assert.equal(dispatch(claim, 2, 10), 'rejected');
  setVisible(true);
  const next = authority.requestClaim('session-a', 'body-a', token, 11);
  alice.pose.id = 'impostor';
  assert.equal(dispatch(next, 2, 12), 'rejected');
  alice.pose.id = 'alice';
  const afterOwnerCheck = authority.requestClaim('session-a', 'body-a', token, 13);
  body.hp = 0.01;
  assert.equal(dispatch(afterOwnerCheck, 2, 14), 'rejected');
  body.hp = 0;
  alice.down = true;
  assert.equal(authority.requestClaim('session-a', 'body-a', token, 15), undefined);
  assert.deepEqual(commands, [{ seq: 1, verb: 'inspect', target: 'body-a' }]);
});

test('active lists are session-local, scoped to one body, and stale replies cannot restore them', () => {
  const { authority, dispatch, inspect } = fixture();
  inspect('session-a', 'body-a', 1, 0);
  assert.equal(authority.snapshot('session-b', 3), undefined);
  assert.equal(authority.requestClaim('session-b', 'body-a', token, 3), undefined);
  const replacement = authority.requestList('session-a', 'body-b', 5);
  assert.equal(authority.snapshot('session-a', 6), undefined);
  assert.equal(authority.requestList('session-a', 'body-a', 6), undefined);
  assert.equal(dispatch(replacement, 2, 6), 'sent');
  assert.equal(authority.complete(replacement, list(1), 7), undefined);
  assert.equal(authority.complete(replacement, '2 none', 7), undefined);
  assert.deepEqual(authority.complete(replacement, '2 none\n', 8), {
    kind: 'none', target: 'body-b', owner: 'alice', revision: 2, rows: [],
  });
  assert.equal(authority.requestClaim('session-a', 'body-a', token, 9), undefined);
  assert.equal(authority.complete(replacement, list(2), 9), undefined);
});

test('reserves a token across sessions, retries blocked mailbox writes, and settles it once', () => {
  const { authority, dispatch, inspect, commands } = fixture();
  inspect('session-a', 'body-a', 1, 0);
  inspect('session-b', 'body-a', 2, 4);
  const claim = authority.requestClaim('session-a', 'body-a', token, 8);
  assert.equal(authority.requestClaim('session-a', 'body-a', token, 8), undefined);
  assert.equal(authority.requestClaim('session-b', 'body-a', token, 8), undefined);
  assert.equal(authority.dispatch(claim, 3, 9, () => false), 'retry');
  assert.equal(dispatch(claim, 3, 10), 'sent');
  assert.equal(dispatch(claim, 4, 10), 'rejected');
  assert.deepEqual(commands.at(-1), { seq: 3, verb: 'claim', target: 'body-a', token });
  assert.equal(authority.complete(claim, claimed(2), 11), undefined);
  assert.deepEqual(authority.complete(claim, claimed(3), 12), {
    kind: 'item', target: 'body-a', token, owner: 'alice', ...item,
  });
  assert.equal(authority.complete(claim, claimed(3), 13), undefined);
  assert.equal(authority.requestClaim('session-b', 'body-a', token, 14), undefined);
  assert.deepEqual(authority.snapshot('session-a', 14).rows, []);
  assert.deepEqual(authority.snapshot('session-b', 14).rows, []);
});

test('does not grant mismatched items or accept lists captured before token settlement', () => {
  const { authority, dispatch, inspect } = fixture();
  inspect('session-a', 'body-a', 1, 0);
  const listForBob = authority.requestList('session-b', 'body-a', 3);
  const claim = authority.requestClaim('session-a', 'body-a', token, 3);
  assert.equal(dispatch(listForBob, 2, 4), 'sent');
  assert.equal(dispatch(claim, 3, 5), 'sent');
  const changed = claimed(3).replace(' 0.75 ', ' 0.8 ');
  assert.deepEqual(authority.complete(claim, changed, 6), { kind: 'none', target: 'body-a', token, owner: 'alice' });
  assert.equal(authority.complete(listForBob, list(2), 7), undefined);
  assert.equal(authority.snapshot('session-b', 7), undefined);
});

test('leaving cancels queued requests and preserves the authenticated owner of a sent claim', () => {
  const { authority, dispatch, inspect, players } = fixture();
  const queued = authority.requestList('session-a', 'body-a', 0);
  authority.leave('session-a');
  assert.equal(dispatch(queued, 1, 1), 'rejected');
  inspect('session-a', 'body-a', 1, 2);
  const claim = authority.requestClaim('session-a', 'body-a', token, 5);
  assert.equal(dispatch(claim, 2, 6), 'sent');
  authority.leave('session-a');
  players.get('session-a').pose.id = 'charlie';
  inspect('session-a', 'body-b', 3, 7, '3 none\n');
  assert.deepEqual(authority.complete(claim, claimed(2), 10), {
    kind: 'item', target: 'body-a', token, owner: 'alice', ...item,
  });
  assert.equal(authority.snapshot('session-a', 11).owner, 'charlie');
});

test('bounds cache size and expires queued commands, views, and ambiguous claims', () => {
  const { authority, dispatch, inspect } = fixture({ maxSessions: 1, listMs: 30, queueMs: 5, resultMs: 10 });
  const initial = authority.requestList('session-a', 'body-a', 0);
  assert.equal(authority.requestList('session-b', 'body-a', 1), undefined);
  assert.equal(dispatch(initial, 1, 5), 'rejected');
  inspect('session-b', 'body-a', 1, 6);
  assert.equal(authority.snapshot('session-b', 37).rows.length, 1);
  assert.equal(authority.snapshot('session-b', 38), undefined);
  inspect('session-a', 'body-a', 2, 40);
  const stale = authority.requestClaim('session-a', 'body-a', token, 43);
  assert.equal(dispatch(stale, 3, 48), 'rejected');
  const sent = authority.requestClaim('session-a', 'body-a', token, 49);
  assert.equal(dispatch(sent, 3, 50), 'sent');
  authority.expire(60);
  assert.equal(authority.complete(sent, claimed(3), 60), undefined);
  assert.deepEqual(authority.snapshot('session-a', 60).rows, []);
  assert.equal(authority.requestClaim('session-a', 'body-a', token, 60), undefined);
});
