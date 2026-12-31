import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Lua } from 'wasmoon-lua5.1';
import { startBridge } from '../client/bridge.mjs';
import { createStashBridge, openStashBridgeJournal } from '../client/stash-bridge.mjs';
import { createCertificate } from '../dedicated/certificate.mjs';
import { armStashClientTransport, stashClientTransportOverlay } from '../harness/stash-client.mjs';
import { openStashWorld } from '../harness/stash-world.mjs';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';
import { startServer } from '../src/server.mjs';
import { cordonSpawn, PLAYTEST } from '../src/world.mjs';

const pose = cordonSpawn(0);
const run = '1'.repeat(32);
const request = run + '-1';
const stock = { section: 'itm_backpack', count: 1, ammo: 0, condition: 1 };
const pinnedStock = new URL('../.local/unpacker/scripts/scripts/item_backpack.script', import.meta.url);
const needsStock = { skip: !existsSync(pinnedStock) && 'Pinned extracted Anomaly script is unavailable' };

function rootFor(t) {
  const root = mkdtempSync(join(resolve('.'), '.zonem-stash-transport-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

function read(path) {
  try { return readFileSync(path, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function nativeGame(t, flag) {
  const lua = await Lua.create();
  t.after(() => lua.global.close());
  const overlay = stashClientTransportOverlay();
  const backpack = overlay.get('item_backpack.script').toString('latin1');
  const scene = overlay.get('zonem.script').toString('latin1');
  function slice(start, end) {
    const lo = backpack.indexOf(start), hi = backpack.indexOf(end, lo + start.length);
    assert(lo >= 0 && hi > lo);
    return backpack.slice(lo, hi);
  }
  const append = scene.split(/\r?\n/).find((line) => line.trim() === 'zonem_stash_client.transport_append(lines,data,lvl)');
  assert(append);
  lua.ctx.stock = [
    'UICreateStash = {}',
    'function actor_on_item_take_from_box() end',
    slice('function on_game_start()', 'function actor_on_item_use(obj)'),
    slice('function actor_on_item_use(obj)', 'function actor_on_item_take_from_box'),
    slice('function UICreateStash:InitCallBacks()', 'function UICreateStash:Reset'),
    slice('function UICreateStash:OnAccept()', 'function UICreateStash:OnKeyboard'),
  ].join('\n');
  lua.ctx.helper = overlay.get('zonem_stash_client.script').toString('utf8');
  lua.ctx.adapter = overlay.get('zonem_stash.script').toString('utf8');
  lua.ctx.append = append;
  lua.ctx.flagBytes = flag;
  await lua.doString(String.raw`
    local events, bindings = {}, {}
    native,online,member = true,true,true
    spawned,released,messages,closed = 0,0,0,0
    map = 'l01_escape'
    function getFS() return {update_path=function(_,_,filename) return filename end} end
    io = {open=function(file,mode)
        assert(mode=='rb' and file=='zonem/stash-client-transport.flag')
        if flagBytes then return {read=function(_,limit) return flagBytes:sub(1,limit) end,close=function() end} end
    end}
    function RegisterScriptCallback(key,fn) events[key]=events[key] or {}; events[key][fn]=true end
    function UnregisterScriptCallback(key,fn) events[key][fn]=nil end
    function SendScriptCallback(key,...)
      for fn in pairs(events[key] or {}) do fn(...) end
    end
    function ini_file() return {} end
    utils_data = {collect_section=function() return {} end}
    function alife_create() spawned=spawned+1; return {id=55} end
    function alife_release_id(id) assert(id==21); released=released+1 end
    actor_menu = {set_msg=function(_,label) assert(label=='st_stash_created'); messages=messages+1 end}
    game = {translate_string=function(value) return value end}
    ui_events={BUTTON_CLICKED=1}
    function strformat(text,...) return text:format(...) end
    local storage={}
    alife_storage_manager={get_state=function() return storage end}
    local actor={id=function() return 0 end,alive=function() return true end,position=function() return {} end,
      get_current_holder=function() return nil end,item_in_slot=function() return nil end,
      character_name=function() return 'Stalker' end,level_vertex_id=function() return 7 end,
      game_vertex_id=function() return 12 end}
    local bag={id=function() return 21 end,section=function() return 'itm_backpack' end,
      name=function() return 'itm_backpack_21' end,parent=function() return actor end}
    local entity={parent_id=0,section_name=bag.section,name=bag.name}
    local sim={object=function(_,id) if native and id==21 then return entity end end}
    function alife() return sim end
    actor.iterate_inventory=function(_,fn) if member then fn(nil,bag) end end
    db={actor=actor}
    level={name=function() return map end,map_add_object_spot_ser=function() end,
      object_by_id=function(id) if online and id==21 then return bag end end}
    local function namespace(source)
      local env=setmetatable({},{__index=_G})
      assert(setfenv(assert(loadstring(source)),env))()
      return env
    end
    zonem_stash=namespace(adapter)
    zonem_stash_client=namespace(helper)
    item_backpack=namespace(stock)
    item_backpack.on_game_start()
    local dialog=setmetatable({
      id=21,section='itm_backpack',input={GetText=function() return 'native fixture' end},
      Close=function() closed=closed+1 end,
      AddCallback=function(_,key,event,fn) assert(event==1); bindings[key]=fn end,
    },{__index=item_backpack.UICreateStash})
    dialog:InitCallBacks()
    function click() bindings.btn_ok(dialog) end
    function offline() zonem_stash_client.transport_offline() end
    function quick()
      for fn in pairs(events.actor_on_item_use) do fn({section=function() return 'itm_actor_backpack' end}) end
    end
    native_append=assert(loadstring('return function(lines,data,lvl)\n'..append..'\nend'))()
    function exchange()
      local lines={header}
      if extra then lines[#lines+1]=extra end
      native_append(lines,scene,map)
      output=table.concat(lines,'\n')..'\nEND\n'
    end
  `);
  return {
    lua,
    async exchange(data, header, extra) {
      lua.ctx.scene = data;
      lua.ctx.header = header;
      lua.ctx.extra = extra;
      await lua.doString('exchange()');
      return lua.ctx.output;
    },
  };
}

const generation = () => randomUUID();
const reply = (scope, ...rows) =>
  [scope.generation + ' 0 0 0 0', ['stash-session', scope.generation, scope.world, scope.character, pose.level].join(' '),
    ...rows, 'END', ''].join('\n');
const header = (key, seq = 1) => key + ' ' + seq + ' 1 wpn_pm 8 32';
const stashRow = (data) => data.split('\n').find((row) => row.startsWith('stash-'));

test('transport overlay uses the stock startup and native scene writer only for the explicit flag', needsStock, async (t) => {
  const root = rootFor(t);
  assert.throws(() => armStashClientTransport(root), /disposable/);
  const lease = armStashClientTransport(root, { disposable: true, run });
  const path = join(root, 'stash-client-transport.flag');
  assert.throws(() => armStashClientTransport(root, { disposable: true }), { code: 'EEXIST' });
  const ordinary = await nativeGame(t);
  await ordinary.lua.doString('click(); assert(spawned==1 and released==1 and messages==1)');
  const blocked = await nativeGame(t, 'invalid\n');
  await blocked.lua.doString('click(); quick(); assert(closed==1 and spawned==0 and released==0 and messages==0)');
  const enabled = await nativeGame(t, read(path));
  await enabled.lua.doString('click(); quick(); assert(closed==1 and spawned==0 and released==0 and messages==0)');
  writeFileSync(path, 'replacement flag');
  lease.close();
  assert.equal(read(path), 'replacement flag');
});

test('Lua keeps one exact payload, rejects malformed scopes and replays only the acknowledgement', needsStock, async (t) => {
  const game = await nativeGame(t, 'STASHBRIDGE1 ' + run + '\n');
  const { lua, exchange } = game;
  const scope = { generation: generation(), world: '8'.repeat(32), character: randomUUID() };
  const lot = randomUUID(), box = randomUUID();
  const arm = 'stash-arm ' + request + ' 0 21 itm_backpack_21 ' + lot + ' 9007199254740991';
  const payload = 'stash-payload ' + request + ' ' + lot + ' 9007199254740991';
  const good = 'stash-result ' + request + ' placed ' + scope.world + ' ' + pose.level + ' ' + box + ' 0 -220 -20 -168';
  await lua.doString('assert(not zonem_stash_client.transport_blocked())');
  assert.equal(stashRow(await exchange(reply(scope), header(scope.generation))), undefined);
  await lua.doString('click(); click(); assert(closed==2 and spawned==0 and released==0)');
  const nativeIntent = 'stash-intent ' + request + ' 0 21 itm_backpack_21';
  assert.equal(stashRow(await exchange(reply(scope, arm), header(scope.generation))), nativeIntent);
  await lua.doString('native=false; online=false');
  assert.equal(stashRow(await exchange(reply(scope, arm), header(scope.generation))), nativeIntent);
  await lua.doString('member=false');
  assert.equal(stashRow(await exchange(reply(scope, arm.replace('itm_backpack_21', 'forged')), header(scope.generation))), nativeIntent);
  assert.equal(stashRow(await exchange(reply(scope, arm), header(scope.generation), 'x'.repeat(4096))), undefined);
  assert.equal(stashRow(await exchange(reply(scope, arm), header(scope.generation))), payload);
  assert.equal(stashRow(await exchange(reply(scope, good.replace(box, 'bad-uuid')), header(scope.generation))), payload);
  assert.equal(stashRow(await exchange(reply(scope, good + ' extra'), header(scope.generation))), payload);
  assert.equal(stashRow(await exchange(reply(scope, 'stash-result ' + request + ' unconfirmed STASH_CHECKPOINT_REQUIRED'),
    header(scope.generation))), payload);
  await lua.doString('assert(messages==0); offline()');

  const resumed = { ...scope, generation: generation() };
  const resumeRow = 'stash-resume ' + request + ' ' + lot + ' 9007199254740991';
  assert.equal(stashRow(await exchange(reply(scope, resumeRow), header(scope.generation))), undefined);
  assert.equal(stashRow(await exchange(reply(scope, good), header(resumed.generation))), undefined);
  assert.equal(stashRow(await exchange(reply(resumed, resumeRow), header(resumed.generation))), payload);
  assert.equal(stashRow(await exchange(reply(resumed, good), header(resumed.generation))), 'stash-ack ' + request);
  assert.equal(stashRow(await exchange(reply(resumed, good), header(resumed.generation))), 'stash-ack ' + request);
  await lua.doString('assert(messages==1); offline()');

  const next = { ...scope, generation: generation() };
  assert.equal(stashRow(await exchange(reply(next, resumeRow), header(next.generation))), payload);
  assert.equal(stashRow(await exchange(reply(next, good), header(next.generation))), 'stash-ack ' + request);
  assert.equal(stashRow(await exchange(reply({ ...next, world: '9'.repeat(32) }, resumeRow),
    header(next.generation))), undefined);
  assert.equal(stashRow(await exchange(reply(next, good), header(next.generation))), undefined);
  await lua.doString('assert(messages==1 and spawned==0 and released==0)');
});

test('Lua mailbox and TLS resume a paid placement after transaction rollback and checkpoint failure',
  { ...needsStock, timeout: 18000 }, async (t) => {
    const root = rootFor(t);
    const journalPath = join(root, 'client-stash.sqlite');
    const worldPath = join(root, 'world.sqlite');
    const flagPath = join(root, 'stash-client-transport.flag');
    const flag = armStashClientTransport(root, { disposable: true, run });
    const { lua, exchange } = await nativeGame(t, read(flagPath));
    const lot = randomUUID();
    const db = new DatabaseSync(worldPath);
    let character, worldId;
    try {
      const world = openWorld(db);
      ({ worldId } = world);
      character = world.character('alpha').id;
      world.checkpoint([{ characterId: character, pose: { ...pose, id: 'alpha' } }]);
      openInventory(db, { isStockSection: (section) => section === stock.section }).grant(character, lot, stock);
    } finally { db.close(); }

    const boxes = new Map(), creates = [], outbound = [], errors = [];
    let probes = 0, snapshots = 0;
    const worker = {
      async send(op, ref) {
        if (op === 'probe') {
          probes++;
          return { status: 'anchor', position: { ...ref.position, levelVertex: 10, gameVertex: 20 } };
        }
        if (op === 'create') {
          creates.push(ref.containerId);
          if (!boxes.has(ref.containerId)) boxes.set(ref.containerId, { status: 'ready',
            position: { ...ref.position, levelVertex: 10 }, nativeId: 100, items: [] });
        }
        return boxes.get(ref.containerId);
      },
      async snapshot() {
        snapshots++;
        return { stem: snapshots <= 2 ? 'coalesced' : 'save-' + snapshots };
      },
    };
    const token = 'a'.repeat(64);
    const transport = createCertificate('127.0.0.1');
    let server, bridge, journal;
    let actorSeq = 0, nativeText, bridgeFrame, currentGeneration, evidence;
    const events = [];
    const releaseProof = Promise.withResolvers();
    function start(resolver) {
      journal = openStashBridgeJournal(journalPath);
      const stash = createStashBridge({ journal, resolveCustody: resolver, onError: (error) => errors.push(error) });
      bridge = startBridge(root, {
        host: '127.0.0.1', port: server.port, id: 'alpha', token, build: PLAYTEST, caPem: transport.cert,
      }, {
        stash, onError: (error) => errors.push(error), onEvent(event) {
          if (event.type === 'native' && event.stash) outbound.push(event.stash);
          events.push(event);
        },
      });
    }
    function stopBridge() {
      bridge?.stop();
      bridge = undefined;
      journal?.close();
      journal = undefined;
    }
    async function pulse() {
      const command = read(join(root, 'world.txt'))?.split(' ')[1] ?? 0;
      writeFileSync(join(root, 'actor.txt'), headerActor(++actorSeq, command));
      bridgeFrame = read(join(root, 'scene.txt'));
      if (bridgeFrame && read(join(root, 'link.txt')) === 'online') {
        const key = bridgeFrame.split(' ')[0];
        const restore = bridgeFrame.split('\n').some((row) => row.startsWith('v '));
        nativeText = await exchange(bridgeFrame, header(key, actorSeq), restore ? 'v' : undefined);
        writeFileSync(join(root, 'native.txt'), nativeText);
        if (bridgeFrame.includes('stash-session ' + key)) currentGeneration = key;
      } else {
        await lua.doString('offline()');
        nativeText = undefined;
      }
      await delay(40, undefined, { signal: t.signal });
    }
    function headerActor(seq, command) {
      return ['ZM2', seq, pose.level, pose.x, pose.y, pose.z, command, 0, pose.yaw].join(' ') + '\n';
    }
    async function until(label, condition) {
      const stop = performance.now() + 4500;
      do {
        assert.deepEqual(errors, []);
        if (condition()) return;
        await pulse();
      } while (performance.now() < stop);
      assert.fail('Timed out waiting for ' + label);
    }
    function worldRows() {
      const state = new DatabaseSync(worldPath, { readOnly: true });
      try {
        return {
          stashes: state.prepare('SELECT id, request, checkpoint FROM test_native_stashes').all().map((row) => ({ ...row })),
          used: state.prepare('SELECT units FROM inventory_consumption WHERE item_id = ?').get(lot)?.units ?? 0,
        };
      } finally { state.close(); }
    }
    function editFixture(sql) {
      const db = new DatabaseSync(worldPath);
      try { db.exec(sql); } finally { db.close(); }
    }

    try {
      server = await startServer({
        port: 0, accounts: { alpha: token }, playtest: true, dbPath: worldPath, transport,
        stashPlacement: {
          enabled: true, playerIds: ['alpha'], openAuthority: openStashWorld, placement: (live) => live.pose,
          reachable: () => true, canSpend: (live, candidate) => live.characterId === character && candidate === lot,
          workerFor: () => worker,
        },
      });
      editFixture(`CREATE TRIGGER stash_fixture_rollback BEFORE INSERT ON test_native_stashes
        BEGIN SELECT RAISE(ABORT, 'test stash journal write failure'); END`);
      start((candidate, { signal }) => {
        evidence = candidate;
        return releaseProof.promise.then(() => {
          signal.throwIfAborted();
          return { ...candidate, ...stock, backpackId: lot, revision: 0, exclusive: true };
        });
      });
      await until('authenticated Lua session', () => currentGeneration && events.some((event) => event.type === 'scene'));
      const firstGeneration = currentGeneration;
      await lua.doString('click(); assert(closed==1 and messages==0 and spawned==0 and released==0)');
      await until('exact native evidence', () => evidence);
      assert.deepEqual(evidence, { generation: firstGeneration, worldId, characterId: character, level: pose.level,
        request, actorNativeId: 0, bagNativeId: 21, nativeName: 'itm_backpack_21' });
      assert.deepEqual(outbound, []);
      assert.deepEqual(worldRows(), { stashes: [], used: 0 });
      await lua.doString('native=false; online=false; member=false');
      releaseProof.resolve();
      await until('rolled-back transaction on the Lua mailbox', () =>
        bridgeFrame?.includes('stash-result ' + request + ' unconfirmed STASH_UNAVAILABLE'));
      assert.deepEqual(worldRows(), { stashes: [], used: 0 });
      await lua.doString('assert(messages==0 and spawned==0 and released==0)');
      editFixture('DROP TRIGGER stash_fixture_rollback');

      await until('checkpoint failure after paid operation', () =>
        bridgeFrame?.includes('stash-result ' + request + ' unconfirmed STASH_CHECKPOINT_REQUIRED'));
      const paid = worldRows();
      assert.equal(paid.used, 1);
      assert.equal(paid.stashes.length, 1);
      assert.equal(paid.stashes[0].checkpoint, null);
      assert.equal(paid.stashes[0].request, request);
      await lua.doString('assert(messages==0 and spawned==0 and released==0)');
      stopBridge();
      await until('disconnected scope', () => server.stats().online === 0);
      await lua.doString('offline(); click(); assert(closed==2 and messages==0 and spawned==0 and released==0)');

      start(() => assert.fail('recovered placement asked for a second custody binding'));
      await until('new Lua session and committed placement', () =>
        currentGeneration !== firstGeneration && lua.ctx.messages === 1);
      await until('acknowledged journal row', () => !journal.pending({ worldId, characterId: character }));
      const final = worldRows();
      assert.deepEqual(final, { used: 1, stashes: [{ ...paid.stashes[0], checkpoint: 'save-4' }] });
      assert.deepEqual(creates, [paid.stashes[0].id, paid.stashes[0].id]);
      assert.equal(boxes.size, 1);
      assert.equal(probes, 2);
      assert(outbound.length >= 3);
      assert(outbound.every((payload) => JSON.stringify(payload) === JSON.stringify({ request, backpackId: lot, revision: 0 })));
      assert(events.some((event) => event.type === 'stash-result' && event.ok &&
        event.generation === currentGeneration && event.container.containerId === paid.stashes[0].id));
      await lua.doString('assert(messages==1 and spawned==0 and released==0)');
      assert.deepEqual(errors, []);
    } finally {
      try {
        stopBridge();
      } finally {
        try { await server?.close(); }
        finally { flag.close(); }
      }
    }
  });
