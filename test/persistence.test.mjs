import {createScene} from '../src/scene.mjs';
import {randomUUID} from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openWorld } from '../src/persistence.mjs';
import { cordonSpawn, indexWorld, move } from '../src/world.mjs';
import { openStore } from '../src/store.mjs';

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-world4-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, 'world.sqlite');
}
const session = (id, slot = 0) => ({ pose: { ...cordonSpawn(slot), id }, ack: 0, credit: 2, movedAt: 0 });

test('upgrades the legacy world and saves only server-accepted positions under stable identities', (t) => {
  const path = temp(t);
  const legacy = openStore(path, []);
  legacy.close();
  const first = openStore(path, [], true);
  const world = first.world;
  const ids = ['a', 'b'];
  const people = ids.map((id, i) => ({ ...session(id, i), characterId: world.character(id).id }));
  assert.notEqual(people[0].characterId, people[1].characterId);
  world.checkpoint(people);
  const actor = people[0];
  const target = { ...actor.pose, x: actor.pose.x + 0.55 };
  assert.equal(move(actor, { ...target, seq: 1 }, 100), undefined);
  assert.equal(move(actor, { ...target, seq: 2, x: 10000 }, 200), 'TOO_FAST');
  world.checkpoint(people);
  first.close();
  const second = openStore(path, [], true);
  try {
    assert.equal(second.world.worldId, world.worldId);
    for (const p of people) {
      const { id, ...pose } = p.pose;
      assert.deepEqual(second.world.character(id), { id: p.characterId, spawn: pose });
    }
  } finally {
    second.close();
  }
});

test('new worlds omit the retired table and character checkpoints preserve legacy data', (t) => {
  const db = new DatabaseSync(temp(t));
  try {
    const schema = db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='world_items'");
    openWorld(db);
    assert.equal(schema.get(), undefined);
    db.exec(`
      CREATE TABLE world_items (
        id TEXT PRIMARY KEY, revision INTEGER NOT NULL, owner TEXT,
        x REAL NOT NULL, y REAL NOT NULL, z REAL NOT NULL, return_at INTEGER
      );
      INSERT INTO world_items VALUES ('case', 7, 'one', 1, 2, 3, 100);
    `);
    const originalSchema = schema.get();
    const originalRows = db.prepare('SELECT * FROM world_items').all();
    const world = openWorld(db);
    const person = session('one');
    person.characterId = world.character('one').id;
    world.checkpoint([person]);
    assert.equal(world.character('one').id, person.characterId);
    assert.deepEqual(schema.get(), originalSchema);
    assert.deepEqual(db.prepare('SELECT * FROM world_items').all(), originalRows);
  } finally {
    db.close();
  }
});

test('clock advances through empty periods and restarts, geometry and flags guard movement', (t) => {
  const path = temp(t);
  const first = openStore(path, [], true);
  const future = Date.now() + 86400000;
  const clock = first.world.clock(future);
  assert.notEqual(clock.minute, first.world.clock(future + 10000).minute);
  first.close();
  const second = openStore(path, [], true);
  assert.deepEqual(second.world.clock(future), clock);
  const a = session('a');
  const update = { ...a.pose, seq: 1, x: a.pose.x + 0.1, flags: 7 };
  const blocked = { allows: () => false };
  assert.equal(move(a, update, 100, blocked), 'OBSTRUCTED');
  assert.equal(a.ack, 0);
  assert.equal(move(a, { ...update, flags: 8 }, 100), 'INVALID_FLAGS');
  assert.equal(move(a, update, 100), undefined);
  assert.equal(a.pose.flags, 7);
  second.close();
});

test('visibility settings honor near, far, cross-cell and nearest limits', () => {
  const a = session('a'),
    b = session('b'),
    c = session('c');
  b.pose = { ...b.pose, x: a.pose.x + 21 };
  c.pose = { ...c.pose, x: a.pose.x - 2 };
  const visible = (radius, count) => indexWorld([a, b, c], radius, count)(a.pose).map((p) => p.id);
  assert.deepEqual(visible(20, 3), ['a', 'c']);
  assert.deepEqual(visible(25, 1), ['a', 'c']);
  assert.deepEqual(visible(25, 2), ['a', 'c', 'b']);
});

test('durable health and recovery survive a fresh world connection',t=>{
  const file=temp(t);
  let db=new DatabaseSync(file);
  let world=openWorld(db);
  const p={...session('alpha'),characterId:world.character('alpha').id};
  world.checkpoint([p]);
  const deadline=Date.now()+20000;
  world.saveVitals(p.characterId,0.05,deadline);
  assert.throws(()=>world.saveVitals(p.characterId,NaN),/Invalid/);
  db.close();
  db=new DatabaseSync(file);
  try{
    world=openWorld(db);
    assert.deepEqual(world.vitals(world.character('alpha').id),{hp:0.05,recoverAt:deadline});
    assert.equal(world.vitals(world.character('bravo').id),undefined);
    world.saveVitals(p.characterId,0.35);
    assert.deepEqual(world.vitals(p.characterId),{hp:0.35,recoverAt:null});
  }finally{db.close()}
});

test('consumed loot cannot be restored in full, transferred or recreated by native inventory samples',t=>{
  const path=temp(t);
  const db=new DatabaseSync(path);
  try {
    const w=openWorld(db),p={...session('alpha'),characterId:w.character('alpha').id};
    w.checkpoint([p]);
    const id=p.characterId;
    const item={id:randomUUID(),section:'ammo_12x70_buck',count:2,ammo:8,condition:1};
    w.confirmLoot(id,item);
    const run=randomUUID(),mirror=w.liveInventory(id,run);
    assert.deepEqual(mirror.next(),[item]);
    w.loot.acknowledge(id,[item.id]);
    mirror.acknowledge([item.id]);
    assert.deepEqual(mirror.track(),[item.section]);
    const sample=n=>mirror.observe({[item.section]:n});
    sample(0); // Engine ownership has yet to appear.
    sample(16);
    sample(14);
    sample(14);
    sample(999);
    assert.throws(()=>w.inventory.drop(id,'drop',item.id,0,{level:'l01_escape',x:0,y:0,z:0}),/ITEM_CHANGED/);
    assert.deepEqual(w.liveInventory(id,run).next(),[]);
    assert.equal(w.confirmLoot(id,item),'acknowledged');
    const next=w.liveInventory(id,randomUUID());
    const parts=next.next();
    assert.deepEqual(parts.map(p=>p.ammo),[8,6]);
    next.acknowledge(parts.map(p=>p.id));
    assert.deepEqual(next.track(),[item.section]);
    next.observe({[item.section]:14});
    next.observe({[item.section]:0});
    assert.deepEqual(w.liveInventory(id,randomUUID()).next(),[]);
    assert.deepEqual(w.loot.pending(id),[]);
  } finally {db.close()}
});

test('ground FMJ survives owner disconnect and restart, then transfers once with the PM reserve',t=>{
  const path=temp(t);
  let db=new DatabaseSync(path),world=openWorld(db);
  const who=['alice','bob'].map((name,i)=>({...session(name,i),characterId:world.character(name).id}));
  world.checkpoint(who);
  const [a,b]=who;
  let scene=createScene(null,null,null,world.ground);
  let ammo=world.ammunition(a.characterId);
  const sync=(p,reserve,actions=[],loaded=8,now=100)=>scene.update(p.pose,{
    inventory:{weapon:'-',loaded:0,hp:1,reserve,pm:{ready:true,loaded,condition:0.83}},actions,
  },now,null,ammo);
  sync(a,32);
  sync(a,32,[],7,200);
  const item=seq=>({seq,id:'native',count:1,type:'drop',position:a.pose});
  assert.deepEqual(sync(a,31,[item(1)],8,300).drops,[],'reload must not finance a drop');
  const drop=sync(a,15,[{...item(2),count:16}],8,400).drops[0];
  assert.equal(drop.count,16);
  scene.leave(a.pose.id);
  db.close();
  db=new DatabaseSync(path);
  try {
    world=openWorld(db);
    scene=createScene(null,null,null,world.ground);
    assert.deepEqual(world.loadouts.get(a.characterId),{loaded:8,reserve:15,condition:0.83});
    ammo=world.ammunition(b.characterId);
    assert.equal(sync(b,32).drops[0].source,'-');
    const claim=seq=>({seq,id:drop.id,count:0,type:'take'});
    assert.deepEqual(sync(b,32,[claim(1)]).grants,[{id:drop.id,count:16}]);
    assert.deepEqual(sync(b,32,[claim(2)]).grants,[]);
    assert.deepEqual(world.ground.list(),[]);
    assert.equal(world.loadouts.get(b.characterId).reserve,48);
    sync(b,48);
    assert.equal(world.ammunition(b.characterId).initial.reserve,48);
  }finally{db.close()}
});

test('approved FMJ loot restores once via the PM reserve even if its delivery was interrupted',t=>{
  const path=temp(t);
  const db=new DatabaseSync(path);
  try{
    const w=openWorld(db),p={...session('alice'),characterId:w.character('alice').id};
    w.checkpoint([p]);
    const item={id:randomUUID(),section:'ammo_9x18_fmj',count:1,ammo:4,condition:1};
    w.confirmLoot(p.characterId,item);
    w.confirmLoot(p.characterId,item);
    const a=w.ammunition(p.characterId);
    assert.equal(a.initial.reserve,36);
    const gear=w.liveInventory(p.characterId,randomUUID(),a);
    assert.deepEqual(gear.next(),[]);
    assert.equal(w.loot.pending(p.characterId).length,1);
    a.observe({pm:{loaded:8,condition:0.8,ready:true},reserve:36},100);
    assert.deepEqual(w.loot.pending(p.characterId),[]);
    assert.deepEqual(gear.next(),[]);
    assert.deepEqual(gear.track(),[]);
    a.observe({pm:{loaded:0,condition:0.75,ready:true},reserve:0},200);
    assert.equal(w.ammunition(p.characterId).initial.reserve,0);
    a.observe({pm:{loaded:8,condition:1,ready:true},reserve:32},300);
    assert.equal(w.ammunition(p.characterId).initial.reserve,0);
  }finally{db.close()}
});

test('only the approved active magazine and a fresh frame can drive PM damage',t=>{
  const db=new DatabaseSync(temp(t));
  try{
    const w=openWorld(db),p={...session('alice'),characterId:w.character('alice').id};
    w.checkpoint([p]);
    const ammo=w.ammunition(p.characterId);
    const hits=[];
    const scene=createScene(null,{shoot:(_,action)=>hits.push(action.seq),view:()=>[],collect:()=>[]},null,w.ground);
    const frame=(seq,loaded,reported=loaded,reserve=32,shot=false)=>scene.update(p.pose,{
      seq,inventory:{weapon:'wpn_pm',loaded,hp:1,reserve,pm:{ready:true,loaded:reported,condition:0.84}},
      actions:shot?[{type:'shot',id:'wpn_pm',seq,count:loaded,ray:[0,0,0,0,0,1]}]:[],
    },seq*100,null,ammo);
    frame(1,8);
    frame(2,7,8,32,true);
    frame(3,8);
    frame(4,7,7,34,true);
    frame(5,8);
    assert.equal(frame(4,6,6,32,true),undefined);
    assert.equal(w.loadouts.get(p.characterId).loaded,8);
    assert.deepEqual(hits,[]);
    frame(6,7,7,32,true);
    assert.deepEqual(hits,[6]);
    assert.equal(w.loadouts.get(p.characterId).loaded,7);
  }finally{db.close()}
});

test('a confirmed native medkit grants exactly its remaining uses with one delivery across a fresh join',t=>{
  const db=new DatabaseSync(temp(t));
  try{
    const world=openWorld(db),id=world.character('scout').id;
    world.checkpoint([{...session('scout'),characterId:id}]);
    const aid=world.firstAid(id),empty=aid.initial;
    aid.observe({...empty,medkit:1});
    assert.equal(aid.ready(),false);
    aid.observe(empty);
    const item={id:randomUUID(),section:'medkit',count:1,condition:1,ammo:1};
    world.confirmLoot(id,item);
    aid.credited();
    aid.observe(empty);
    assert.equal(world.medical.get(id).medkit,1,'in-flight grant was not spent');
    assert.equal(aid.available('medkit',1),false);
    const incoming=world.firstAid(id);
    const gear=world.liveInventory(id,randomUUID(),world.ammunition(id),incoming);
    assert.equal(incoming.initial.medkit,1);
    incoming.observe(incoming.initial);
    assert.equal(incoming.available('medkit',1),true);
    assert.deepEqual(gear.next(),[]);
    assert.deepEqual(gear.track(),[]);
    incoming.observe(empty);
    world.confirmLoot(id,item);
    assert.equal(world.firstAid(id).initial.medkit,0);
    assert.deepEqual(world.loot.pending(id),[]);
    assert.throws(()=>world.confirmLoot(id,{...item,id:randomUUID(),ammo:3}));
    assert.deepEqual(world.loot.pending(id),[]);
  }finally{db.close()}
});
