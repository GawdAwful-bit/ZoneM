import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { openWorld } from '../src/persistence.mjs';
import { cordonSpawn } from '../src/world.mjs';
import { authorizeConsume, parseConsumeReply, runConsumeLive } from '../harness/consume-live.mjs';

const nonce = '1'.repeat(32);
const stock = {section:'bread',count:1,condition:1,ammo:0};

test('native sample and use evidence are scoped to their command and exact object', () => {
  const frame = (row) => `CONSUME1 ${nonce}\n${row}\nEND\n`;
  assert.deepEqual(parseConsumeReply(frame('SAMPLE 0 1 21 bread0021'),nonce),{
    status:'SAMPLE',actorNativeId:0,count:1,itemNativeId:21,nativeName:'bread0021',
  });
  assert.deepEqual(parseConsumeReply(frame('USED 0 21 bread0021 1 0'),nonce),{
    status:'USED',actorNativeId:0,itemNativeId:21,nativeName:'bread0021',before:1,after:0,
  });
  assert.equal(parseConsumeReply(frame('SAMPLE 0 0 - -'),'2'.repeat(32)),undefined);
  assert.throws(() => parseConsumeReply(frame('SAMPLE 0 1 0 bread0021'),nonce),/identity/);
  assert.throws(() => parseConsumeReply(frame('USED 0 21 bread0021 1 1'),nonce),/Unexpected/);
});

test('control debit requires offline authorization, exact owner, acknowledged delivery and stable retry', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const world = openWorld(db);
    const alpha = world.character('alpha').id, bravo = world.character('bravo').id;
    world.checkpoint([{characterId:alpha,pose:{...cordonSpawn(0),id:'alpha'}},
      {characterId:bravo,pose:{...cordonSpawn(1),id:'bravo'}}]);
    const itemId = randomUUID(), run = randomUUID(), request = randomUUID();
    world.confirmLoot(alpha,{...stock,id:itemId});
    const gear = world.liveInventory(alpha,run);
    assert.equal(gear.next()[0].id,itemId);
    const attempt = {characterId:alpha,itemId,request,run,offline:() => true};
    const authorize = (fields = {}) => authorizeConsume(db,world.inventory,{...attempt,...fields});
    assert.throws(() => authorize({offline:() => false}),/offline/);
    assert.throws(() => authorize(),/exact single/);
    gear.acknowledge([itemId]);
    world.loot.acknowledge(alpha,[itemId]);
    assert.throws(() => authorize({characterId:bravo}),/exact single/);
    assert.throws(() => authorize({run:randomUUID()}),/exact single/);
    assert.equal(authorize().replayed,false);
    assert.equal(authorize().replayed,true);
    assert.throws(() => authorize({request:randomUUID()}),{code:'INSUFFICIENT_UNITS'});
    assert.deepEqual(world.liveInventory(alpha,randomUUID()).next(),[]);
    assert.deepEqual(world.liveInventory(bravo,randomUUID()).next(),[]);
    assert.equal(db.prepare('SELECT count(*) AS n FROM inventory_consumption').get().n,1);
  } finally { db.close(); }
});

test('Lua requires exact offline native use callback and later removal from all owned views', async () => {
  const lua = await Lua.create();
  try {
    await lua.doString(readFileSync(new URL('../harness/consume-live.script',import.meta.url),'utf8'));
    await lua.doString(String.raw`
      local files,hooks={},{}
      local output,command="zonem/consume-live-output.txt","zonem/consume-live-command.txt"
      local flag,link="zonem/test.flag","zonem/link.txt"
      local ct,calls,held=0,0,true
      local function time() return ct end
      time_global=time
      local actor={id=function() return 0 end,alive=function() return true end}
      local bag={id=function() return 21 end,name=function() return "bread0021" end,section=function() return "bread" end,
          parent=function() return actor end,get_remaining_uses=function() return 1 end}
      local entity={parent_id=0,name=bag.name,section_name=bag.section}
      local online=bag
      actor.iterate_inventory=function(_,fn) if held then fn(nil,bag) end end
      actor.eat=function(_,item) assert(item==bag);calls=calls+1;hooks.actor_on_item_use(item) end
      db={actor=actor}
      local sim={object=function(_,id) if id==21 then return entity end end}
      alife=function() return sim end
      level={name=function() return "l01_escape" end,object_by_id=function(id) if id==21 then return online end end}
      RegisterScriptCallback=function(n,fn) hooks[n]=fn end
      getFS=function() return {update_path=function(_,_,name) return name end} end
      io.open=function(path,mode)
          if mode=="rb" and not files[path] then return end
          return {read=function() return files[path] end,close=function() return true end,
              write=function(_,...) files[path]=table.concat({...});return true end}
      end
      printf=function(...) error(string.format(...)) end
      local function send(n,command_line)
          files[command]="CONSUME1 "..string.rep(n,32).." "..command_line.."\nEND\n"
          hooks.actor_on_update()
          return files[output]
      end
      on_game_start()
      assert(send("a","use 21 bread0021")==nil and calls==0)
      files[flag]=""
      files[link]="online"
      assert(send("b","use 21 bread0021"):find("DENIED",1,true) and calls==0)
      assert(send("c","sample - -"):find("SAMPLE 0 1 21 bread0021",1,true))
      files[link]="retry"
      assert(send("d","use 21 stale"):find("DENIED",1,true) and calls==0)
      send("e","use 21 bread0021")
      assert(calls==1)
      ct=100
      held=false
      assert(not send("e","use 21 bread0021"):find("USED",1,true))
      online=nil
      assert(not send("e","use 21 bread0021"):find("USED",1,true))
      entity=nil
      assert(send("e","use 21 bread0021"):find("USED 0 21 bread0021 1 0",1,true))
      held,online,entity=true,bag,{parent_id=0,name=bag.name,section_name=bag.section}
      assert(send("f","use 21 bread0021"):find("DENIED",1,true) and calls==1)
    `);
  } finally { lua.global.close(); }
});

test('the paired orchestration leaves Bravo online and checks no delivery after Alpha reconnect and cold relaunch', async (t) => {
  const workspace = realpathSync(process.cwd());
  const scratch = mkdtempSync(join(workspace,'.consume-live-test-'));
  assert.equal(dirname(scratch),workspace);
  t.after(() => rmSync(scratch,{recursive:true,force:true}));
  const alpha = join(scratch,'alpha'), bravo = join(scratch,'bravo'), root = join(scratch,'report');
  for (const client of [alpha,bravo]) {
    const scripts = join(client,'Game','gamedata','scripts');
    mkdirSync(scripts,{recursive:true});
    writeFileSync(join(client,'controller.mjs'),'fixture');
    writeFileSync(join(scripts,'zonem.script'),'fixture');
  }
  await assert.rejects(runConsumeLive({alpha,bravo,root}),/Usage/);

  const online = new Map(), native = new Map();
  let world, db, audit, tick, reconnect, proxyResume, pid = 100, nativeUses = 0;
  const count = () => online.size;
  const peers = () => {
    for (const [id,c] of online) c.options.onEvent({type:'actor',peers:count()-1,id});
  };
  function joinGame(id,c) {
    const {id:characterId} = world.character(id);
    if (!c.characterId) world.checkpoint([{characterId,pose:{...cordonSpawn(0),id}}]);
    c.characterId = characterId;
    c.gear = world.liveInventory(characterId,c.run);
    online.set(id,c);
    audit({type:'join',id});
    c.options.onEvent({type:'welcome',worldId:world.worldId,characterId});
    c.options.onEvent({type:'scene'});
    peers();
  }
  const result = await runConsumeLive({alpha,bravo,root,live:true},{
    progress:() => {},
    async serve(options) {
      db = new DatabaseSync(options.dbPath);
      world = openWorld(db);
      audit = options.onAudit;
      tick = setInterval(() => {
        for (const [id,c] of online) {
          const row = c.gear.next()[0];
          if (row) {
            assert.equal(id,'alpha');
            assert.equal(row.section,'bread');
            native.set(id,{status:'SAMPLE',actorNativeId:0,count:1,itemNativeId:21,nativeName:'bread0021'});
            c.gear.acknowledge([row.id]);
            world.loot.acknowledge(c.characterId,[row.id]);
          }
        }
      },10);
      return {port:8790,stats:() => ({online:count()}),async close() { clearInterval(tick); db.close(); }};
    },
    async proxy() {
      return {port:8791,disconnectFor() {
        const pending = Promise.withResolvers();
        proxyResume = pending.resolve;
        reconnect = online.get('alpha');
        online.delete('alpha');
        audit({type:'leave',id:'alpha'});
        reconnect.options.onEvent({type:'retry'});
        peers();
        return pending.promise;
      },async close() {}};
    },
    async prepare(path,id) {
      return {
        dir:id,mark() {},unmark() {},cleanup() {},
        launch(options) {
          const state = {options,run:randomUUID()};
          const stopped = Promise.withResolvers();
          native.delete(id);
          function quit() {
            if (online.delete(id)) audit({type:'leave',id});
            peers();
            stopped.resolve();
          }
          options.signal.addEventListener('abort',quit,{once:true});
          options.onStart({dir:id,child:{pid:++pid},bridge:{issue:quit}});
          joinGame(id,state);
          return stopped.promise;
        },
      };
    },
    async command(client,target) {
      if (!target) return native.get(client) ?? {status:'SAMPLE',actorNativeId:0,count:0};
      assert.equal(client,'alpha');
      assert.ok(!online.has('alpha') && online.has('bravo'));
      assert.equal(db.prepare('SELECT units FROM inventory_consumption').get().units,1);
      assert.equal(target.itemNativeId,native.get(client).itemNativeId);
      native.delete(client);
      nativeUses++;
      setTimeout(() => { joinGame('alpha',reconnect); proxyResume(true); },20);
      return {status:'USED',actorNativeId:0,itemNativeId:21,nativeName:'bread0021',before:1,after:0};
    },
  });
  assert.equal(result.ok,true);
  assert.equal(nativeUses,1);
  assert.notEqual(result.pids.alphaBefore,result.pids.alphaAfter);
  assert.equal(result.consumed.length,1);
  assert.ok(JSON.parse(readFileSync(join(root,'consume-live-report.json'))).ok);
});
