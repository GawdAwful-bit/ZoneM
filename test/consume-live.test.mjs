import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { singleUseFood } from '../src/food.mjs';
import { openWorld } from '../src/persistence.mjs';
import { cordonSpawn, PLAYTEST } from '../src/world.mjs';
import { startServer } from '../src/server.mjs';
import { authorizeConsume, parseBreadOffer, parseConsumeReply, readOnlineConsumeReceipt, runConsumeLive } from '../harness/consume-live.mjs';

const nonce = '1'.repeat(32);
const stock = {section:'bread',count:1,condition:1,ammo:0};
const sceneKey = '52b41f76-af99-4ebe-96a4-ab0d53052b93';
const breadToken = 'a'.repeat(32);
const offerFrame = `${sceneKey} 0 0 0 0\nu bread ${breadToken}\nEND\n`;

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
  assert.deepEqual(parseConsumeReply(frame('ONLINE 0 21 bread0021 1 0 ' + breadToken + ' 1'),nonce),{
    status:'USED',actorNativeId:0,itemNativeId:21,nativeName:'bread0021',before:1,after:0,
    token:breadToken,callbacks:1,hookBlocked:true,
  });
  assert.throws(() => parseConsumeReply(frame('ONLINE 0 21 bread0021 1 0 ' + breadToken + ' 2'),nonce),/Unexpected/);
});

test('the playtest consumes only a complete, unique, current bread offer and its matching SQLite receipt', () => {
  assert.deepEqual(parseBreadOffer(offerFrame),{key:sceneKey,token:breadToken});
  assert.equal(parseBreadOffer(offerFrame.replace('END\n','')),undefined);
  assert.equal(parseBreadOffer(offerFrame.replace('0 0 0 0','0 1 0 0')),undefined);
  assert.equal(parseBreadOffer(offerFrame.replace('END',`u bread ${'b'.repeat(32)}\nEND`)),undefined);
  assert.equal(parseBreadOffer(offerFrame.replace(breadToken,breadToken.toUpperCase())),undefined);
  const db = new DatabaseSync(':memory:');
  try {
    const world = openWorld(db);
    const alpha = world.character('alpha').id, bravo = world.character('bravo').id;
    world.checkpoint([{characterId:alpha,pose:{...cordonSpawn(0),id:'alpha'}},
      {characterId:bravo,pose:{...cordonSpawn(1),id:'bravo'}}]);
    const itemId = randomUUID();
    world.confirmLoot(alpha,{...stock,id:itemId});
    const run = randomUUID();
    assert.equal(readOnlineConsumeReceipt(db,alpha,itemId,breadToken,run),undefined);
    world.inventory.depletion.consume(alpha,stock.section,1,'use_' + breadToken,run);
    assert.equal(readOnlineConsumeReceipt(db,bravo,itemId,breadToken,run),undefined);
    assert.throws(() => readOnlineConsumeReceipt(db,alpha,randomUUID(),breadToken,run));
    assert.throws(() => readOnlineConsumeReceipt(db,alpha,itemId,breadToken,randomUUID()));
    assert.deepEqual(readOnlineConsumeReceipt(db,alpha,itemId,breadToken,run),{
      request:'use_' + breadToken,section:stock.section,units:1,allocations:[{id:itemId,units:1}],
    });
  } finally { db.close(); }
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

for (const mode of ['offline control','online use','all foods']) test('paired ' + mode + ' retains exact spends through reconnect', async (t) => {
  const onlineMode = mode !== 'offline control', allFoods = mode === 'all foods';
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
  let world, db, audit, tick, reconnect, proxyResume, offered, offeredSection, pid = 100, nativeUses = 0;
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
  const result = await runConsumeLive({alpha,bravo,root,live:true,online:onlineMode,allFoods},{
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
            assert.ok(singleUseFood.includes(row.section));
            native.set(id,{status:'SAMPLE',actorNativeId:0,count:1,itemNativeId:21,nativeName:row.section+'0021',section:row.section});
            c.gear.acknowledge([row.id]);
            world.loot.acknowledge(c.characterId,[row.id]);
            if (onlineMode) {
              c.gear.next();
              c.gear.track();
              offeredSection = row.section;
              c.gear.observe({[offeredSection]:1});
              offered = {token:c.gear.use().offers[offeredSection],key:sceneKey};
              writeFileSync(join(alpha,'Game','appdata','zonem','scene.txt'),offerFrame.replace('u bread ','u ' + offeredSection + ' ').replace(breadToken,offered.token));
            }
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
        if (onlineMode) {
          assert.equal(native.has('alpha'),false);
          setTimeout(() => { joinGame('alpha',reconnect); proxyResume(true); },20);
        }
        return pending.promise;
      },async close() {}};
    },
    async prepare(path,id) {
      return {
        dir:join(path,'Game','appdata','zonem'),mark() {},unmark() {},cleanup() {},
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
          if (!existsSync(this.dir)) mkdirSync(this.dir,{recursive:true});
          options.onStart({dir:this.dir,child:{pid:++pid},bridge:{issue:quit}});
          joinGame(id,state);
          return stopped.promise;
        },
      };
    },
    async command(directory,target,signal,section = stock.section) {
      const client = directory.includes(join('alpha','Game')) ? 'alpha' : 'bravo';
      if (!target) return native.get(client)?.section === section ? native.get(client) : {status:'SAMPLE',actorNativeId:0,count:0};
      assert.equal(client,'alpha');
      if (onlineMode) {
        assert.ok(online.has('alpha') && online.has('bravo'));
        assert.deepEqual(target.offer,offered);
        assert.equal(db.prepare('SELECT count(*) AS n FROM inventory_consumption').get().n,nativeUses);
        assert.deepEqual(online.get('alpha').gear.use(offered.token,{[section]:1}),{request:offered.token,approved:true});
      } else assert.ok(!online.has('alpha') && online.has('bravo'));
      assert.equal(db.prepare('SELECT sum(units) AS units FROM inventory_consumption').get().units,nativeUses+1);
      assert.equal(target.itemNativeId,native.get(client).itemNativeId);
      native.delete(client);
      nativeUses++;
      if (!onlineMode) setTimeout(() => { joinGame('alpha',reconnect); proxyResume(true); },20);
      return {status:'USED',actorNativeId:0,itemNativeId:21,nativeName:section+'0021',before:1,after:0,
        ...(onlineMode && {token:offered.token,callbacks:1,hookBlocked:true})};
    },
  });
  assert.equal(result.ok,true);
  assert.equal(nativeUses,allFoods ? singleUseFood.length : 1);
  if (allFoods) assert.deepEqual(result.foods.map(row => row.section),singleUseFood);
  assert.notEqual(result.pids.alphaBefore,result.pids.alphaAfter);
  assert.equal(result.consumed.length,nativeUses);
  assert.ok(JSON.parse(readFileSync(join(root,'consume-live-report.json'))).ok);
});

test('the Lua probe drives the production bread gate once and requires its deferred receipt and callback', async () => {
  const lua = await Lua.create();
  try {
    const client = readFileSync(new URL('../client/gamedata/scripts/zonem.script',import.meta.url),'utf8');
    const food = client.slice(client.indexOf('local native_food ='),client.indexOf('local scene_interval ='));
    await lua.doString(readFileSync(new URL('../harness/consume-live.script',import.meta.url),'utf8'));
    await lua.doString(String.raw`
      local scene_key,downed = "52b41f76-af99-4ebe-96a4-ab0d53052b93",false
      local token=string.rep("a",32)
      local files,hooks={},{}
      local output,command="zonem/consume-live-output.txt","zonem/consume-live-command.txt"
      local snapshot,native="zonem/scene.txt","zonem/native.txt"
      local clock,calls,checks,held=10,0,0,true
      local actor={id=function() return 0 end,alive=function() return true end}
      local bag={id=function() return 21 end,name=function() return "bread0021" end,section=function() return "bread" end,
          parent=function() return actor end,get_remaining_uses=function() return 1 end}
      local entity={parent_id=0,name=bag.name,section_name=bag.section}
      local online=bag
      actor.iterate_inventory=function(_,fn) if held then fn(nil,bag) end end
      actor.eat=function(_,item) assert(item==bag);calls=calls+1;hooks.actor_on_item_use(item) end
      db={actor=actor}
      alife=function() return {object=function(_,id) if id==21 then return entity end end} end
      level={name=function() return "l01_escape" end,object_by_id=function(id) if id==21 then return online end end}
      time_global=function() return clock end
      RegisterScriptCallback=function(n,fn) hooks[n]=fn end
      getFS=function() return {update_path=function(_,_,name) return name end} end
      io.open=function(path,mode)
          if mode=="rb" and not files[path] then return end
          return {read=function() return files[path] end,close=function() return true end,
              write=function(_,...) files[path]=table.concat({...});return true end}
      end
      printf=function(...) error(string.format(...)) end
      local function read_file(file) return files["zonem/"..file] end
      _G.CInventory__eat=function() checks=checks+1;return true end
      ${food}
      local function scene(row) files[snapshot]=scene_key.." 0 0 0 0\n"..row.."\nEND\n" end
      local function native_frame(seq) files[native]=scene_key.." "..seq.." 1 bread 0 0\nEND\n" end
      on_game_start()
      files["zonem/test.flag"],files["zonem/link.txt"]="","online"
      files[command]="CONSUME1 "..string.rep("1",32).." online 21 bread0021 "..token.." "..scene_key.."\nEND\n"
      scene("u bread "..token)
      native_frame(4)
      hooks.actor_on_update()
      assert(checks==0 and calls==0 and not files[output])
      native_food.step(files[snapshot],clock)
      native_frame(5)
      hooks.actor_on_update()
      assert(checks==1 and calls==0 and not files[output])
      hooks.actor_on_update()
      assert(checks==1 and calls==0)
      local rows={}
      native_food.append(rows,{items={bread=1}})
      assert(rows[1]=="u "..token)
      clock=120
      scene("U "..string.rep("b",32).." 1")
      native_food.step(files[snapshot],clock)
      hooks.actor_on_update()
      assert(calls==0 and not files[output])
      scene("U "..token.." 1")
      native_food.step(files[snapshot],clock)
      hooks.actor_on_update()
      assert(calls==1 and not files[output])
      clock=130
      native_food.step(files[snapshot],clock)
      held,online,entity=false,nil,nil
      hooks.actor_on_update()
      assert(calls==1 and checks==1)
      assert(files[output]:find("ONLINE 0 21 bread0021 1 0 "..token.." 1",1,true))
      hooks.actor_on_item_use(bag)
      files[command]="CONSUME1 "..string.rep("2",32).." sample - -\nEND\n"
      hooks.actor_on_update()
      assert(files[output]:find("DENIED",1,true))
    `);
  } finally { lua.global.close(); }
});

test('authenticated TCP scene returns the ordinary use receipt only after the durable bread spend', {timeout:7000}, async (t) => {
  const workspace = realpathSync(process.cwd());
  const root = mkdtempSync(join(workspace,'.consume-live-tcp-'));
  assert.equal(dirname(root),workspace);
  const dbPath = join(root,'world.sqlite');
  const db = new DatabaseSync(dbPath);
  let server, socket;
  t.after(async () => {
    socket?.destroy();
    try { await server?.close(); }
    finally { db.close(); rmSync(root,{recursive:true,force:true}); }
  });
  const world = openWorld(db);
  const character = world.character('alpha').id;
  const pose = {...cordonSpawn(0),id:'alpha'};
  world.checkpoint([{characterId:character,pose}]);
  const itemId = randomUUID();
  world.confirmLoot(character,{...stock,id:itemId});
  const token = '1'.repeat(64);
  const run = randomUUID();
  server = await startServer({port:0,dbPath,playtest:true,accounts:{alpha:token}});
  socket = net.connect({host:'127.0.0.1',port:server.port});
  const lines = createInterface({input:socket,crlfDelay:Infinity})[Symbol.asyncIterator]();
  await once(socket,'connect');
  let sequence=0;
  function send(frame) { socket.write(JSON.stringify(frame)+'\n'); }
  async function next(type) {
    for (;;) {
      const line = await lines.next();
      assert.equal(line.done,false);
      const frame = JSON.parse(line.value);
      if (frame.type === type) return frame;
      if (frame.type === 'error') throw Error(frame.code);
    }
  }
  function scene(stock,fields,inventory) {
    send({type:'scene',seq:sequence++,inventory:{weapon:'wpn_pm',hp:1,loaded:8,reserve:0,stock,...inventory},
      actions:[],...fields});
  }
  send({...pose,type:'join',v:1,token,build:PLAYTEST,run,liveWorld:true,npcDelta:1});
  assert.equal((await next('welcome')).characterId,character);
  scene({bread:0});
  assert.equal((await next('scene')).rewards[0].id,itemId);
  scene({bread:1},{received:[itemId]});
  await next('scene');
  scene({bread:1});
  const offer = (await next('scene')).use.offers.bread;
  assert.match(offer,/^[0-9a-f]{32}$/);
  assert.equal(readOnlineConsumeReceipt(db,character,itemId,offer,run),undefined);
  scene({bread:1},{},{use:offer});
  const approval = await next('scene');
  assert.deepEqual(approval.npcDelta,[]);
  assert.deepEqual(approval.use,{request:offer,approved:true});
  const paid = readOnlineConsumeReceipt(db,character,itemId,offer,run);
  assert.equal(paid.request,'use_'+offer);
  scene({bread:0},{},{use:offer});
  assert.deepEqual((await next('scene')).use,{request:offer,approved:true});
  assert.deepEqual(readOnlineConsumeReceipt(db,character,itemId,offer,run),paid);
  assert.equal(db.prepare('SELECT count(*) AS n FROM inventory_consumption').get().n,1);
});
