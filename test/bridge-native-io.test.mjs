import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createNativeMailboxReader, startBridge } from '../client/bridge.mjs';
import { busyNativeReport, replayBridgeNativeIo } from '../harness/bridge-native-io.mjs';
import { buildShotRevisionOverlays } from '../harness/shot-revision-probe.mjs';
import { startServer } from '../src/server.mjs';
import { cordonSpawn, PLAYTEST } from '../src/world.mjs';

const key = '00000000-0000-4000-8000-000000000020';
const other = '00000000-0000-4000-8000-000000000021';
const stamp = new Date('2025-01-01T00:00:00Z');

test('large native duplicates skip payload and new samples ignore file timestamps', t => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-native-mailbox-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'native.txt');
  let now = 0;
  const mailbox = createNativeMailboxReader(() => now);
  const write = text => {
    writeFileSync(file, text);
    utimesSync(file, stamp, stamp);
  };
  const first = busyNativeReport(key, 10);
  write(first);
  assert.equal(mailbox.read(file, 'utf8'), first);
  mailbox.consume(key, 10, first.length);
  assert.equal(mailbox.read(file, 'utf8'), '');
  now = 100;
  assert.equal(mailbox.read(file, 'utf8'), first);
  mailbox.consume(key, 10, first.length);

  const second = busyNativeReport(key, 11);
  assert.equal(second.length, first.length);
  write(second.slice(0, 140));
  assert.equal(mailbox.read(file, 'utf8'), second.slice(0, 140));
  write(second);
  assert.equal(mailbox.read(file, 'utf8'), second);
  mailbox.consume(key, 11, second.length);

  const nextSession = busyNativeReport(other, 11);
  write(nextSession);
  assert.equal(mailbox.read(file, 'utf8'), nextSession);
  write(second);
  mailbox.reset();
  assert.equal(mailbox.read(file, 'utf8'), second);

  mailbox.consume(key, 11, second.length);
  const oversized = key + ' 3 ' + '魚'.repeat(4096) + '\nEND\n';
  write(oversized);
  assert.equal(mailbox.read(file, 'utf8'), oversized);
  const small = key + ' 3 1 wpn_pm 8 24\nEND\n';
  write(small);
  assert.equal(mailbox.read(file, 'utf8'), small);
  mailbox.consume(key, 3, small.length);
  assert.equal(mailbox.read(file, 'utf8'), small);
});

test('the clocked busy mailbox replay keeps all sample times and reads fewer payload bytes', () => {
  const { baseline, optimized } = replayBridgeNativeIo();
  assert.equal(optimized.pollCount, baseline.pollCount);
  assert.deepEqual(optimized.accepted, baseline.accepted);
  assert.ok(optimized.accepted.length > 30);
  assert.ok(optimized.accepted.every(({ atMs, sourceAt }) => atMs - sourceAt < 40));
  assert.ok(optimized.bytes < baseline.bytes * 0.80);
});

test('a rewrite after the prefix read never splices two reports', t => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-native-mailbox-rewrite-'));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  const file = join(root,'native.txt');
  const mailbox = createNativeMailboxReader(() => 0);
  const first = busyNativeReport(key,1), second = busyNativeReport(key,2), third = busyNativeReport(key,3);
  mailbox.consume(key,1,first.length);
  writeFileSync(file,second);
  const original = fs.readSync;
  let calls = 0;
  const mock = t.mock.method(fs,'readSync', (...args) => {
    const bytes = original(...args);
    if (++calls === 1) writeFileSync(file,third);
    return bytes;
  });
  syncBuiltinESMExports();
  try {
    assert.equal(mailbox.read(file,'utf8'),third);
    assert.equal(calls,1);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

async function startObservedBridge() {
  const bridgeUrl = new URL('../client/bridge.mjs', import.meta.url);
  const [, source] = buildShotRevisionOverlays({
    bridge: readFileSync(bridgeUrl,'utf8'),
    server: readFileSync(new URL('../src/server.mjs',import.meta.url),'utf8'),
    lua: readFileSync(new URL('../client/gamedata/scripts/zonem.script',import.meta.url),'utf8'),
  });
  const module = source.replace(/from '(\.\.?\/[^']+)'/g,
    (_, path) => "from '" + new URL(path,bridgeUrl).href + "'");
  return (await import('data:text/javascript;base64,' + Buffer.from(module).toString('base64'))).startBridge;
}

for (const observed of [false,true]) test(observed
  ? 'the staged shot overlay still timestamps duplicate native reads'
  : 'the production bridge delivers fresh busy native input and preserves compact NPC output',
{ timeout: 12000 }, async t => {
  const runBridge = observed ? await startObservedBridge() : startBridge;
  const root = mkdtempSync(join(tmpdir(), 'zonem-native-bridge-'));
  const file = name => join(root, name);
  const read = name => {
    try { return readFileSync(file(name), 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
  };
  const id = 'mailbox-test', token = '1'.repeat(64), pose = cordonSpawn(0);
  const npc = { id: 'resident', kind:'m', section:'dog_weak', model:'monsters/dog/dog_brown',
    x: pose.x, y: pose.y, z: pose.z + 2, yaw: 0, hp: 1, target:'-' };
  let bridge, timer, server, error, actor = 0;
  const reports = [], scenes = [], reads = [];
  const probe = observed ? {
    stamp: () => performance.now(),
    decorate: text => text,
    published() {},
    strip: text => text,
    observe(text, message, generation, at) {
      assert.ok(text.startsWith(generation+' ') && at <= performance.now());
      reads.push({ seq:message.seq, at });
    },
  } : undefined;
  t.after(async () => {
    clearInterval(timer);
    try { bridge?.stop(); await server?.close(); }
    finally { rmSync(root, { recursive:true, force:true }); }
  });
  const until = async predicate => {
    const end = performance.now() + 3500;
    do {
      assert.ifError(error);
      if (predicate()) return;
      await wait(20);
    } while (performance.now() < end);
    assert.fail('Expected a new bridge sample');
  };
  const sendActor = () => {
    const command = Number(read('world.txt').split(' ')[1]) || 0;
    writeFileSync(file('actor.txt'), ['ZM2',++actor,pose.level,pose.x,pose.y,pose.z,command,0,pose.yaw].join(' ')+'\n');
  };
  server = await startServer({ host:'127.0.0.1', port:0, accounts:{[id]:token}, playtest:true, persistCharacters:false,
    simulation:{ view:() => [npc], collect:() => [], leave() {} } });
  sendActor();
  timer = setInterval(sendActor,60);
  bridge = runBridge(root, { port:server.port, id, token, build:PLAYTEST, run:'native-io-test' }, {
    shotRevisionProbe:probe,
    onError: failure => { error = failure; },
    onEvent(frame) {
      if (frame.type === 'native') reports.push(frame);
      if (frame.type === 'scene') scenes.push(frame);
    },
  });
  let generation;
  await until(() => (generation = read('scene.txt').split(' ',1)[0]));
  const send = text => { writeFileSync(file('native.txt'),text); utimesSync(file('native.txt'),stamp,stamp); };
  send(busyNativeReport(generation,1));
  await until(() => reports.length === 1 && scenes.length === 1);
  send(busyNativeReport(generation,1));
  if (observed) {
    await until(() => reads.filter(row => row.seq === 1).length >= 2);
    assert.ok(reads[1].at > reads[0].at);
  }
  npc.x += 0.5;
  const second = busyNativeReport(generation,2);
  send(second.slice(0, 140));
  await wait(120);
  assert.deepEqual(reports.map(frame => frame.seq), [1]);
  send(second);
  await until(() => scenes.some(frame => frame.rows[0]?.x === npc.x) && read('scene.txt').includes('resident ' + npc.x + ' '));
  assert.deepEqual(reports.map(frame => frame.seq), [1,2]);
  assert.deepEqual(reports[1].actions.map(action => action.id), Array(4).fill('wpn_pm'));
  assert.equal(reports[1].inventory.stock.bandage,1);
});
