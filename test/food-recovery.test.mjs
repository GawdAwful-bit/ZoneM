import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openWorld } from '../src/persistence.mjs';

// Keep the gear calls in server scene order, including observe before use.
function gearFrame(gear, { stock, token, active = true } = {}) {
  gear.observe(stock);
  const rewards = gear.next();
  const track = gear.track();
  const use = gear.use(token,stock,active);
  return { rewards,track,use };
}

const stock = count => ({ sausage:count });
const child = [
  "import { writeSync } from 'node:fs';",
  "import { DatabaseSync } from 'node:sqlite';",
  'import { openWorld } from ' + JSON.stringify(new URL('../src/persistence.mjs',import.meta.url).href) + ';',
  'import { cordonSpawn } from ' + JSON.stringify(new URL('../src/world.mjs',import.meta.url).href) + ';',
  gearFrame.toString(),
  String.raw`
const [path, run, id, stage] = process.argv.slice(1);
const db = new DatabaseSync(path);
db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
const world = openWorld(db);
const owner = world.character('owner').id, peer = world.character('peer').id;
world.checkpoint([owner,peer].map((characterId,i) => ({
  characterId,pose:{...cordonSpawn(i),id:i ? 'peer' : 'owner'},
})));
const grant = {id,section:'sausage',count:2,ammo:0,condition:1};
if (world.confirmLoot(owner,grant) !== 'queued') process.exit(1);
const gear = world.liveInventory(owner,run);
if (gearFrame(gear).rewards[0]?.id !== id) process.exit(2);
world.loot.acknowledge(owner,[id]);
gear.acknowledge([id]);
const stock = {sausage:2};
gearFrame(gear,{stock});
const token = gearFrame(gear,{stock}).use?.offers.sausage;
if (!token) process.exit(3);
writeSync(1, JSON.stringify({owner,peer,token})+'\n');

if (stage === 'offer') process.exit(71);
if (stage === 'during') {
  // consume() has updated inventory_consumption by the time it inserts
  // the use receipt. Terminate inside that same SQLite transaction.
  db.function('crash_at_receipt', () => process.exit(72));
  db.exec("CREATE TEMP TRIGGER crash_at_receipt BEFORE INSERT ON inventory_requests " +
    "WHEN NEW.request GLOB 'use_*' AND EXISTS (SELECT 1 FROM inventory_consumption WHERE units=1) " +
    "BEGIN SELECT crash_at_receipt(); END");
}
const approval = gearFrame(gear,{token,stock}).use;
if (stage !== 'after' || approval?.request !== token || approval.approved !== true) process.exit(4);
process.exit(73); // Durable debit, with no approval delivery or SQLite close.
`,
].join('\n');

function reopen(t, stage) {
  const dir = mkdtempSync(join(tmpdir(),'zonem-food-restart-'));
  let db;
  t.after(() => {
    try { db?.close(); }
    finally { rmSync(dir,{recursive:true,force:true,maxRetries:2}); }
  });
  const path = join(dir,'world.sqlite'), run = randomUUID(), lot = randomUUID();
  const result = spawnSync(process.execPath,['--input-type=module','-e',child,path,run,lot,stage],{
    encoding:'utf8', timeout:12000, windowsHide:true,
  });
  if (result.error) throw result.error;
  assert.equal(result.status,{offer:71,during:72,after:73}[stage],result.stderr);
  const {owner,peer,token} = JSON.parse(result.stdout);
  db = new DatabaseSync(path);
  const world = openWorld(db);
  assert.equal(world.character('owner').id,owner);
  assert.equal(world.character('peer').id,peer);
  const gear = world.liveInventory(owner,run);
  const countSpent = () => db.prepare('SELECT units FROM inventory_consumption WHERE item_id=?').get(lot)?.units ?? 0;
  const requests = () => db.prepare('SELECT request, payload, result FROM inventory_requests WHERE actor=? ORDER BY request')
    .all(owner).map(({request,payload,result})=>({request,payload:JSON.parse(payload),result:JSON.parse(result)}));
  return {world,owner,peer,run,lot,token,gear,countSpent,requests};
}

for (const stage of ['offer','during']) {
  test('a process exit ' + (stage === 'offer' ? 'with only an offer' : 'inside the debit transaction') +
    ' preserves the full lot across SQLite reopen', t => {
    const {world,owner,lot,token,gear,countSpent,requests} = reopen(t,stage);
    assert.equal(countSpent(),0);
    assert.deepEqual(requests(),[]);
    assert.deepEqual(gearFrame(gear,{stock:stock(2),token}),{
      rewards:[],track:['sausage'],use:{request:token,approved:false},
    });
    const replacement = gearFrame(gear,{stock:stock(2)}).use.offers.sausage;
    assert.notEqual(replacement,token);
    assert.deepEqual(world.liveInventory(owner,randomUUID()).next(),[
      {id:lot,section:'sausage',count:2,ammo:0,condition:1},
    ]);
    assert.deepEqual(gearFrame(gear,{stock:stock(2),token:replacement}).use,{request:replacement,approved:true});
    assert.equal(countSpent(),1);
    assert.equal(requests().length,1);
  });
}

test('a committed approval replays after process exit while an in-flight native callback leaves the old count', t => {
  const {world,owner,peer,run,lot,token,gear,countSpent,requests} = reopen(t,'after');
  assert.equal(countSpent(),1);
  assert.deepEqual(requests(),[{
    request:'use_'+token,payload:['consume','sausage',1,run],
    result:{section:'sausage',units:1,allocations:[{id:lot,units:1}]},
  }]);
  assert.deepEqual(gearFrame(gear,{stock:stock(2),token}),{
    rewards:[],track:['sausage'],use:{request:token,approved:true},
  });
  assert.equal(gearFrame(gear,{stock:stock(2),token}).use.approved,true);
  assert.equal(gearFrame(gear,{stock:stock(2)}).use,undefined);
  const following = gearFrame(gear,{stock:stock(1)}).use.offers.sausage;
  assert.notEqual(following,token);
  assert.equal(countSpent(),1);
  assert.equal(requests().length,1);

  const other = world.liveInventory(peer,run);
  assert.deepEqual(gearFrame(other,{stock:stock(2),token}).use,{request:token,approved:false});
  const cold = world.liveInventory(owner,randomUUID());
  const coldFrame = gearFrame(cold,{stock:stock(0),token});
  assert.deepEqual(coldFrame.use,{request:token,approved:false});
  assert.equal(coldFrame.rewards.length,1);
  assert.notEqual(coldFrame.rewards[0].id,lot);
  assert.deepEqual({...coldFrame.rewards[0],id:lot},{id:lot,section:'sausage',count:1,ammo:0,condition:1});
});

test('a committed approval whose native callback has already settled remains one spend after reconnect', t => {
  const {gear,countSpent,requests} = reopen(t,'after');
  assert.deepEqual(gearFrame(gear),{rewards:[],track:['sausage'],use:undefined});
  assert.match(gearFrame(gear,{stock:stock(1)}).use.offers.sausage,/^[a-f0-9]{32}$/);
  assert.equal(countSpent(),1);
  assert.equal(requests().length,1);
});

test('a callback completed without a replay must not let delayed native removal debit the next item', t => {
  const {gear,countSpent,requests} = reopen(t,'after');
  // The surviving Lua VM cleared its token as it dispatched Eat. Stock
  // still counts the exhausted item until its native drop/removal runs.
  assert.deepEqual(gearFrame(gear),{rewards:[],track:['sausage'],use:undefined});
  assert.equal(gearFrame(gear,{stock:stock(2)}).use,undefined);
  assert.equal(countSpent(),1);
  gearFrame(gear,{stock:stock(1)});
  assert.deepEqual({ spent:countSpent(),requests:requests().length },{ spent:1,requests:1 },
    'Native settlement of the approved token must not spend the next sausage');
  const offer=gearFrame(gear,{stock:stock(1)}).use.offers.sausage;
  assert.ok(offer);
  assert.equal(gearFrame(gear,{stock:stock(2)}).use,undefined);
  assert.equal(gearFrame(gear,{stock:stock(1),token:offer}).use.approved,false);
  const fresh=gearFrame(gear,{stock:stock(1)}).use.offers.sausage;
  assert.notEqual(fresh,offer);
  assert.equal(gearFrame(gear,{stock:stock(1),token:fresh}).use.approved,true);
  assert.equal(countSpent(),2);
  assert.equal(requests().length,2);
});
