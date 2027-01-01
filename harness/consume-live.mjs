import { backgroundClient } from './background-client.mjs';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { createCertificate } from '../dedicated/certificate.mjs';
import { singleUseFood } from '../src/food.mjs';
import { openWorld } from '../src/persistence.mjs';
import { startServer } from '../src/server.mjs';
import { startNetworkProxy } from './network-proxy.mjs';

const stock = {section:'bread',count:1,ammo:0,condition:1};
const host = '127.0.0.1';
const ids = ['alpha','bravo'];
const usage = 'Usage: node harness/consume-live.mjs --alpha LAUNCHER --bravo LAUNCHER --root NEW_REPORT_DIRECTORY --live [--online [--all-foods]] [--background SERVER_PACKAGE]';
const entry = (path) => lstatSync(path,{throwIfNoEntry:false});
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const name = /^[A-Za-z0-9_.-]{1,96}$/;
const noncePattern = /^[a-f0-9]{32}$/;
const sameScope = (a,b) => !!a && !!b && a.worldId === b.worldId && a.characterId === b.characterId;

function within(path, parent) {
  const rel = relative(parent,path);
  return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
}

function plan({alpha,bravo,root,live} = {}) {
  if (live !== true || ![alpha,bravo,root].every((value) => typeof value === 'string' && value)) throw Error(usage);
  const paths = [realpathSync(alpha),realpathSync(bravo)];
  const output = resolve(root);
  if (within(paths[0],paths[1]) || within(paths[1],paths[0]) || entry(output) ||
      paths.some((launcher) => within(output,launcher) || within(launcher,output)))
    throw Error('Use two separate disposable launchers and a new report directory outside both');
  for (const launcher of paths) {
    if (!entry(join(launcher,'controller.mjs'))?.isFile() ||
        !entry(join(launcher,'Game','gamedata','scripts','zonem.script'))?.isFile() ||
        entry(join(launcher,'Game','appdata','zonem'))) throw Error('Expected fresh disposable launcher: ' + launcher);
  }
  return {paths,output};
}

function readOptional(path) {
  try { return readFileSync(path,'utf8'); }
  catch (error) { if (!['ENOENT','EBUSY','EACCES','EPERM'].includes(error.code)) throw error; }
}

function removeOwned(path, data) {
  if (entry(path)?.isFile() && readFileSync(path).equals(Buffer.from(data))) unlinkSync(path);
}

function number(raw,max) {
  assert.ok(/^(0|[1-9]\d*)$/.test(raw) && Number(raw) <= max,'Invalid native numeric evidence');
  return Number(raw);
}

export function parseFoodOffer(raw, section) {
  if (!singleUseFood.includes(section) || !raw?.endsWith('\nEND\n') || raw.length > 65536) return;
  const [header,...rows] = raw.split('\n');
  const [key,,down] = header.split(' ');
  if (!uuid.test(key) || down !== '0') return;
  const prefix = 'u ' + section + ' ';
  const offers = rows.filter((row) => row.startsWith(prefix));
  const token = offers[0]?.slice(prefix.length);
  if (offers.length === 1 && noncePattern.test(token)) return {key,token};
}

export function parseBreadOffer(raw) {
  return parseFoodOffer(raw, stock.section);
}

export function parseConsumeReply(raw, nonce, section) {
  if (!raw?.endsWith('\nEND\n') || (section !== undefined && !singleUseFood.includes(section))) return;
  const [header, row, ...rest] = raw.slice(0,-5).split('\n');
  const expected = section === undefined ? 'CONSUME1 ' + nonce : 'CONSUME2 ' + nonce + ' ' + section;
  if (header !== expected) return;
  assert.ok(noncePattern.test(nonce) && raw.length <= 512 && row && !rest.length,'Invalid native consume reply');
  if (row === 'DENIED') throw Error('Native ' + (section ?? stock.section) + ' use was denied or could not be verified');
  const parts = row.split(' ');
  const [status, actor] = parts;
  const actorNativeId = number(actor,65_534);
  if (status === 'SAMPLE' && parts.length === 5) {
    const count = number(parts[2],65_534);
    if (count !== 1) {
      assert.deepEqual(parts.slice(3),['-','-']);
      return {status,actorNativeId,count};
    }
    const itemNativeId = number(parts[3],65_534);
    assert.ok(parts[4] && name.test(parts[4]) && itemNativeId !== actorNativeId,'Invalid bread identity');
    return {status,actorNativeId,count,itemNativeId,nativeName:parts[4]};
  }
  const online = status === 'ONLINE';
  assert.ok((online ? parts.length === 8 && noncePattern.test(parts[6]) && parts[7] === '1' :
    section === undefined && status === 'USED' && parts.length === 6) && parts[4] === '1' && parts[5] === '0',
    'Unexpected stock use evidence');
  const itemNativeId = number(parts[2],65_534);
  assert.ok(parts[3] && name.test(parts[3]) && itemNativeId !== actorNativeId,'Invalid used bread identity');
  return {status:'USED',actorNativeId,itemNativeId,nativeName:parts[3],before:1,after:0,
    ...(online && {token:parts[6],callbacks:1,hookBlocked:true})};
}

async function nativeCommand(dir, target, signal, section) {
  const nonce = randomBytes(16).toString('hex');
  const path = join(dir,'consume-live-command.txt');
  const output = join(dir,'consume-live-output.txt');
  const params = target ? target.offer ?
    ['online',target.itemNativeId,target.nativeName,target.offer.token,target.offer.key] :
    ['use',target.itemNativeId,target.nativeName] : ['sample','-','-'];
  const scope = section === undefined ? ['CONSUME1',nonce] : ['CONSUME2',nonce,section];
  const line = [...scope,...params].join(' ') + '\nEND\n';
  assert.ok(entry(join(dir,'test.flag'))?.isFile(),'Expected a disposable native session');
  writeFileSync(path,line,{flag:'wx'});
  try {
    const deadline = performance.now()+(target?.offer ? (section ? 27000 : 16500) : 8500);
    while (performance.now() < deadline) {
      signal?.throwIfAborted();
      const result = parseConsumeReply(readOptional(output),nonce,section);
      if (result) {
        if (target) assert.ok(result.status === 'USED' && result.actorNativeId === target.actorNativeId
          && result.itemNativeId === target.itemNativeId && result.nativeName === target.nativeName
          && result.token === target.offer?.token);
        else assert.equal(result.status,'SAMPLE');
        return result;
      }
      await sleep(70,undefined,{signal});
    }
    throw Error('Timed out waiting for native ' + (section ?? stock.section) + ' ' + params[0]);
  } finally { removeOwned(path,line); }
}

function receipt(db,characterId,itemId,section = stock.section) {
  return db.prepare(`SELECT i.owner,r.acknowledged,p.character_id,p.run FROM inventory_items i
    JOIN loot_receipts r ON r.id=i.id AND r.character_id=i.owner AND r.section=i.section
      AND r.count=i.count AND r.ammo=i.ammo AND r.condition=i.condition
    JOIN projected_items p ON p.item_id=i.id AND p.character_id=i.owner
    WHERE i.id=? AND i.owner=? AND i.section=? AND i.count=1 AND i.ammo=0 AND i.revision=0`)
    .get(itemId,characterId,section);
}

export function readOnlineConsumeReceipt(db, characterId, itemId, token, run, section = stock.section) {
  assert.ok(singleUseFood.includes(section) && uuid.test(characterId) && uuid.test(itemId) && noncePattern.test(token)
    && typeof run === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(run));
  const request = 'use_' + token;
  const row = db.prepare('SELECT payload,result FROM inventory_requests WHERE actor=? AND request=?')
    .get(characterId,request);
  if (!row) return;
  assert.deepEqual(JSON.parse(row.payload),['consume',section,1,run]);
  const result = JSON.parse(row.result);
  assert.deepEqual(result,{section,units:1,allocations:[{id:itemId,units:1}]});
  assert.equal(db.prepare('SELECT units FROM inventory_consumption WHERE item_id=?').get(itemId)?.units,1);
  return {request,...result};
}

// Trusted control only. Neither native callback nor client inventory data can
// enter this transaction. The fixture preauthorizes one spend while offline.
export function authorizeConsume(db, inventory, {characterId,itemId,request,run,offline} = {}) {
  if (!uuid.test(characterId) || !uuid.test(itemId) || !uuid.test(request) ||
      typeof run !== 'string' || !run || typeof offline !== 'function' || offline() !== true)
    throw Error('An offline authenticated control and projected lot are required');
  db.exec('BEGIN IMMEDIATE');
  try {
    const projection = receipt(db,characterId,itemId);
    const available = inventory.owned(characterId).filter((item) => item.section === stock.section);
    assert.ok(offline() === true && projection?.acknowledged === 1 && projection.run === run &&
      available.length === 1 && available[0].id === itemId,'Expected the exact single projected loaf for this control');
    const result = inventory.depletion.consume(characterId,stock.section,1,request);
    assert.deepEqual(result.allocations,[{id:itemId,units:1}]);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function renderConsumeProbe() {
  const probe = readFileSync(new URL('./consume-live.script',import.meta.url),'utf8');
  const eligible = singleUseFood.map(section => section + '=true').join(',');
  return probe.replace('{bread=true} -- STOCK_FOOD_TEST_SECTIONS','{' + eligible + '}');
}

async function prepareClient(path, id, config, output, allFoods) {
  if (allFoods) {
    const script = readFileSync(new URL('../client/gamedata/scripts/zonem.script',import.meta.url),'utf8').replaceAll('\r\n','\n');
    const mounted = readFileSync(join(path,'Game','gamedata','scripts','zonem.script'),'utf8').replaceAll('\r\n','\n');
    const payload = readFileSync(join(path,'payload','client','gamedata','scripts','zonem.script'),'utf8').replaceAll('\r\n','\n');
    assert.ok(mounted === script && payload === script,'Stage the current ZoneM script in Game and the launcher payload');
  }
  const controller = await import(pathToFileURL(join(path,'controller.mjs')).href);
  const dir = join(path,'Game','appdata','zonem');
  const servers = join(path,'Servers');
  if (!entry(servers)) mkdirSync(servers);
  if (!entry(servers)?.isDirectory()) throw Error('Unexpected invite directory');
  const file = randomBytes(12).toString('hex') + '.json';
  const invite = join(servers,file);
  const bytes = JSON.stringify(controller.profile(JSON.stringify(config)));
  const script = join(path,'Game','gamedata','scripts','zonem_consume_live.script');
  const source = renderConsumeProbe();
  writeFileSync(script,source,{flag:'wx'});
  try { writeFileSync(invite,bytes,{flag:'wx',mode:0o600}); }
  catch (error) { removeOwned(script,source); throw error; }
  const catalogRoot = join(output,'launcher-' + id);
  const flag = join(dir,'test.flag');
  return {
    dir,
    launch: (options) => controller.play(file,{...options,catalogRoot,profileDir:join(catalogRoot,'Profile')}),
    mark: () => writeFileSync(flag,'',{flag:'wx'}),
    unmark: () => removeOwned(flag,''),
    cleanup(exited) {
      removeOwned(invite,bytes);
      if (exited) {
        removeOwned(flag,'');
        removeOwned(script,source);
      }
    },
  };
}

export async function runConsumeLive(options, {
  signal:parent, progress = console.log, serve = startServer, proxy = startNetworkProxy,
  prepare = prepareClient, command = nativeCommand,
} = {}) {
  const allFoods = options.allFoods === true;
  if (allFoods && options.online !== true) throw Error('--all-foods requires --online');
  const sections = allFoods ? singleUseFood : [stock.section];
  const {paths,output} = plan(options);
  const helper=options.background && resolve(options.background,'WorkerWindow.exe');
  if(helper && (process.platform!=='win32'||!entry(helper)?.isFile()))
    throw Error('Use --background with a Windows server package containing WorkerWindow.exe');
  const control = new AbortController();
  const signal = parent ? AbortSignal.any([parent,control.signal]) : control.signal;
  signal.throwIfAborted();
  mkdirSync(output);
  const online = options.online === true;
  const result = {ok:false,mode:online ? 'online' : 'offline',checks:[]};
  let server, relay, db, outage, failure;
  const clients = ids.map((id) => ({id,welcomes:0,retries:0}));
  const [alpha,bravo] = clients;
  const admitted = new Set();
  const accounts = Object.fromEntries(ids.map((id) => [id,randomBytes(32).toString('hex')]));
  function mark(label) { result.checks.push(label); progress('PASS ' + label); }
  async function waitFor(predicate,label,ms=20_000) {
    const deadline = performance.now()+ms;
    while (performance.now() < deadline) {
      signal.throwIfAborted();
      const value = predicate();
      if (value) return value;
      await sleep(60,undefined,{signal});
    }
    throw Error('Timed out waiting for ' + label);
  }
  function launch(client) {
    client.welcome = client.actor = client.scene = undefined;
    client.quitting = client.exited = false;
    client.task = client.runtime.launch({
      signal,
      onStart({bridge,child,dir}) {
        assert.equal(resolve(dir),resolve(client.runtime.dir));
        client.pid = child.pid;
        if(helper) backgroundClient(helper,paths[clients.indexOf(client)],child,control);
        client.bridge = bridge;
        client.runtime.mark();
      },
      onEvent(frame) {
        if (frame.type === 'welcome') { client.welcomes++; client.welcome = frame; }
        if (frame.type === 'retry') client.retries++;
        if (frame.type === 'actor') client.actor = frame;
        if (frame.type === 'scene') client.scene = frame;
      },
    }).then(() => {
      client.exited = true;
      if (!client.quitting && !signal.aborted) control.abort(Error(client.id + ' game exited early'));
    },(error) => {
      client.exited = true;
      if (!signal.aborted) control.abort(error);
      throw error;
    });
    client.task.catch(() => {});
  }
  async function paired() {
    await waitFor(() => clients.every((client) => client.welcome && client.scene && client.actor?.peers === 1),
      'two authenticated native players',150_000);
  }
  async function sample(client, section) {
    return command(client.runtime.dir,undefined,signal,allFoods ? section : undefined);
  }
  async function assertEmpty() {
    for (const section of sections) {
      const samples = await Promise.all(clients.map(client => sample(client,section)));
      assert.deepEqual(samples.map(item => item.count),[0,0],section);
    }
  }
  async function quit(client) {
    client.quitting = true;
    client.bridge.issue('quit');
    await waitFor(() => client.exited,client.id + ' clean exit');
    await client.task;
    client.runtime.unmark();
  }
  function bravoSurvived(welcome,pid) {
    assert.equal(bravo.welcomes,welcome);
    assert.equal(bravo.pid,pid);
    assert.ok(admitted.has(bravo.id));
  }
  async function cleanup(fn) {
    try { await fn(); }
    catch (error) {
      failure = failure ? new AggregateError([failure,error],failure.message + '; ' + error.message) : error;
    }
  }

  try {
    const transport = createCertificate(host);
    const dbPath = join(output,'consume-world.sqlite');
    db = new DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
    const world = openWorld(db);
    server = await serve({host,port:0,accounts,transport,dbPath,playtest:true,onAudit({type,id}) {
      if (type === 'join') admitted.add(id);
      if (type === 'leave') admitted.delete(id);
    }});
    relay = await proxy({targetPort:server.port});
    for (const [index,client] of clients.entries()) {
      client.runtime = await prepare(paths[index],client.id,{host,port:index === 0 ? relay.port : server.port,
        id:client.id,token:accounts[client.id],secure:true,caPem:transport.cert},output,allFoods);
      launch(client);
    }
    await paired();
    const left = alpha.welcome, right = bravo.welcome;
    const alphaPid = alpha.pid, bravoPid = bravo.pid;
    const bravoWelcome = bravo.welcomes, alphaWelcome = alpha.welcomes;
    assert.equal(left.worldId,world.worldId);
    assert.equal(right.worldId,left.worldId);
    assert.notEqual(left.characterId,right.characterId);
    await assertEmpty();
    mark(allFoods ? 'both native inventories start without any of the approved foods' :
      'two native Cordon accounts have no bread before the trusted fixture grant');

    const phases = [];
    if (allFoods) result.foods = phases;
    for (const section of sections) {
      const itemId = randomUUID();
      const phase = {section,itemId};
      phases.push(phase);
      assert.equal(world.confirmLoot(left.characterId,{...stock,section,id:itemId}),'queued');
      const projection = await waitFor(() => {
        const row = receipt(db,left.characterId,itemId,section);
        return row?.acknowledged === 1 && row.run && row;
      },'acknowledged ' + section + ' projection');
      const object = await sample(alpha,section);
      assert.equal(object.count,1,section);
      assert.equal((await sample(bravo,section)).count,0,section);
      phase.projection = {...object,run:projection.run};
      if (!allFoods) result.projection = {itemId,...object};

      if (online) {
        const offer = await waitFor(() => parseFoodOffer(readOptional(join(alpha.runtime.dir,'scene.txt')),section),
          'server ' + section + ' use offer after Alpha acknowledges the projection');
        phase.offer = offer;
        assert.equal(db.prepare('SELECT units FROM inventory_consumption WHERE item_id=?').get(itemId),undefined);
        phase.use = await command(alpha.runtime.dir,{...object,offer},signal,allFoods ? section : undefined);
        assert.equal(phase.use.token,offer.token,section);
        assert.equal(phase.use.hookBlocked,true,section);
        assert.equal(phase.use.callbacks,1,section);
        assert.equal(phase.use.after,0,section);
        phase.spend = await waitFor(() => readOnlineConsumeReceipt(db,left.characterId,itemId,offer.token,projection.run,section),
          'matching durable ' + section + ' use receipt');
        assert.equal(alpha.welcomes,alphaWelcome);
        assert.equal(alpha.pid,alphaPid);
        assert.ok(admitted.has(alpha.id));
        bravoSurvived(bravoWelcome,bravoPid);
        if (allFoods) progress('PASS ' + section + ' authorization, native use and durable debit');
        else {
          result.offer = phase.offer;
          result.use = phase.use;
          result.spend = phase.spend;
        }
      }
    }
    mark(allFoods ? 'one existing ledger lot per section was acknowledged and appeared on Alpha alone' :
      'one existing ledger lot is acknowledged and appears on Alpha alone');
    if (online) mark('stock pre-use was blocked until the server receipt and one deferred native use');
    const [{itemId,projection}] = phases;

    outage = relay.disconnectFor(26_000);
    outage.catch((error) => control.abort(error));
    await waitFor(() => !admitted.has(alpha.id) && bravo.actor?.peers === 0 && alpha.retries > 0,'Alpha-only outage');
    bravoSurvived(bravoWelcome,bravoPid);
    if (!online) {
      const spend = {
        characterId:left.characterId,itemId,request:randomUUID(),run:projection.run,
        offline:() => !admitted.has(alpha.id) && admitted.has(bravo.id) && server.stats().online === 1,
      };
      result.spend = authorizeConsume(db,world.inventory,spend);
      assert.equal(result.spend.replayed,false);
      result.replay = authorizeConsume(db,world.inventory,spend);
      assert.equal(result.replay.replayed,true);
      result.use = await command(alpha.runtime.dir,result.projection,signal);
      assert.equal(result.use.after,0);
      assert.equal(admitted.has(alpha.id),false,'Alpha reconnected before native use settled');
      mark('trusted SQLite debit precedes one actual stock use during the outage');
    }

    await outage;
    await waitFor(() => alpha.welcomes > alphaWelcome && admitted.has(alpha.id) && bravo.actor?.peers === 1,
      'Alpha native process reconnect');
    await paired();
    assert.ok(sameScope(alpha.welcome,left));
    assert.equal(alpha.pid,alphaPid);
    bravoSurvived(bravoWelcome,bravoPid);
    await assertEmpty();
    mark('same Alpha process reconnects without redelivery while Bravo stays online');

    const beforeQuit = alpha.welcomes;
    await quit(alpha);
    await waitFor(() => !admitted.has(alpha.id) && bravo.actor?.peers === 0,'Alpha process departure');
    launch(alpha);
    await waitFor(() => alpha.welcomes > beforeQuit && alpha.scene && alpha.actor?.peers === 1,
      'fresh Alpha native actor',150_000);
    await paired();
    assert.ok(sameScope(alpha.welcome,left));
    bravoSurvived(bravoWelcome,bravoPid);
    await assertEmpty();
    const consumed = db.prepare('SELECT item_id,units FROM inventory_consumption').all().map(row => ({...row}));
    assert.deepEqual(new Map(consumed.map(row => [row.item_id,row.units])),new Map(phases.map(row => [row.itemId,1])));
    if (online) {
      for (const phase of phases) {
        assert.deepEqual(readOnlineConsumeReceipt(db,left.characterId,phase.itemId,phase.use.token,phase.projection.run,phase.section),
          phase.spend);
      }
      const requests = db.prepare("SELECT actor,request FROM inventory_requests WHERE request GLOB 'use_*'").all();
      assert.ok(requests.every(row => row.actor === left.characterId));
      assert.deepEqual(new Set(requests.map(row => row.request)), new Set(phases.map(row => row.spend.request)));
    }
    assert.equal(db.prepare('SELECT count(*) AS n FROM inventory_items').get().n,sections.length);
    assert.equal(db.prepare('SELECT count(*) AS n FROM loot_receipts').get().n,sections.length);
    assert.equal(db.prepare('SELECT count(*) AS n FROM projected_items').get().n,sections.length);
    for (const lot of world.inventory.owned(left.characterId)) assert.deepEqual(world.inventory.depletion.remaining(lot),[]);
    assert.deepEqual(world.inventory.owned(right.characterId),[]);
    result.scope = {worldId:left.worldId,alpha:left.characterId,bravo:right.characterId};
    result.pids = {alphaBefore:alphaPid,alphaAfter:alpha.pid,bravo:bravoPid};
    result.consumed = consumed;
    mark(allFoods ? 'fresh Alpha restores no spent food and SQLite retains one exact spend per section' :
      'fresh native Alpha restores no bread and SQLite retains one exact spend');
    await Promise.all(clients.map(quit));
  } catch (error) { failure = error; }
  finally {
    control.abort();
    for (const client of clients) {
      if (client.task) await cleanup(() => client.task);
      if (client.runtime) await cleanup(() => client.runtime.cleanup(!client.task || client.exited));
    }
    if (relay) await cleanup(() => relay.close());
    if (server) await cleanup(() => server.close());
    if (db) await cleanup(() => db.close());
    result.ok = !failure;
    if (failure) result.error = failure.message;
    await cleanup(() => writeFileSync(join(output,'consume-live-report.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'}));
  }
  if (failure) throw failure;
  return result;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    alpha:{type:'string'},bravo:{type:'string'},root:{type:'string'},live:{type:'boolean'},
    online:{type:'boolean'},'all-foods':{type:'boolean'},background:{type:'string'},
  } });
  const control = new AbortController();
  const abort = () => control.abort(Error('Consumable playtest interrupted'));
  process.on('SIGINT',abort);
  process.on('SIGTERM',abort);
  try { console.log(JSON.stringify(await runConsumeLive({...values, allFoods:values['all-foods']},{signal:control.signal}),null,2)); }
  finally {
    process.off('SIGINT',abort);
    process.off('SIGTERM',abort);
  }
}
