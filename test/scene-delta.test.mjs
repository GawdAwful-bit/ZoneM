import test from 'node:test';
import assert from 'node:assert/strict';
import { decoder, scenePacket } from '../src/replication.mjs';
import { runSceneLoad } from '../harness/scene-load.mjs';

const npc = id => ({id,kind:'s',section:'stalker',model:'rookie',held:'wpn_pm',hp:1,
  x:0,y:1,z:2,yaw:0,impact:0,attack:0,target:'-'});
const frame = (rows,extra={}) => ({type:'scene',rows,peers:[],ack:7,...extra});
const wire = data => JSON.parse(JSON.stringify(data));

test('scene dictionaries preserve order, births, movement and full combat and loot metadata', () => {
  const peer = {npcDelta:true}, read = decoder('l01_escape');
  function check(rows,extra) {
    const original = frame(rows,extra);
    const packet = wire(scenePacket(peer,original));
    assert.deepEqual(read(packet),wire(original));
    return packet;
  }
  const a = npc('a'), b = npc('b'), c = npc('c');
  assert.equal(check([a,b]).npcRev,1);
  a.x=1.125; a.yaw=-1.7;
  assert.deepEqual(check([b,a,c]).npcDelta,[1,[0,a.x,1,2,a.yaw],c]);
  assert.deepEqual(check([c,b]).npcDelta,[2,0]);
  for (const event of [{target:'alpha'}, {attack:1}, {impact:1,hp:0.5}, {held:'wpn_ak74'}, {model:'bandit'}, {hp:0}]) {
    Object.assign(c,event);
    assert.deepEqual(check([c,b],{strikes:[{seq:4}],body:{id:'c'},rewards:[{section:'medkit'}]}).npcDelta,[c,1]);
  }
  delete c.target;
  assert.deepEqual(check([c]).npcDelta,[c]);
  assert.deepEqual(check([]).npcDelta,[]);
  assert.deepEqual(check([a]).npcDelta,[a]);
});

test('old clients get complete scenes, peers and levels have independent baselines and full heartbeats', () => {
  const one = {npcDelta:true}, two={npcDelta:true}, data = frame([Object.freeze(npc('x'))]);
  assert.equal(scenePacket({},data),data);
  const receive = decoder('l01_escape');
  for (let i=1;i<=61;i++) {
    const packet = wire(scenePacket(one,data));
    assert.equal(!!packet.rows,(i-1)%30===0);
    assert.deepEqual(receive(packet),data);
  }
  assert.equal(scenePacket(two,data).npcRev,1);
  for (const type of ['zone','welcome']) {
    receive({type,spawn:{level:'l02_garbage'}});
    assert.throws(()=>receive(wire(scenePacket(one,data))),/baseline/);
    one.sceneBase=undefined;
    assert.deepEqual(receive(wire(scenePacket(one,data))),data);
  }
  assert.deepEqual(receive(data),data);
  assert.throws(()=>receive(wire(scenePacket(one,data))),/baseline/);
});

test('reject broken scene references and sequence gaps without advancing the last good frame', () => {
  const read=decoder('l01_escape'), row=npc('x');
  const delta=(npcDelta,extra={})=>({type:'scene',npcRev:2,npcDelta,...extra});
  assert.throws(()=>read(delta([0])),/baseline/);
  read(frame([row],{npcRev:1}));
  for(const part of [[-1],[1],[0,0],[[0,1,2]],[[0,1,2,3,null]],[null],[{}],Array(113).fill(0)])
    assert.throws(()=>read(delta(part)),/Invalid NPC/);
  for (const extra of [{npcRev:0},{npcRev:3},{rows:[]}])
    assert.throws(()=>read(delta([0],extra)),/Invalid NPC/);
  assert.deepEqual(read(delta([0])).rows,[row]);
  assert.throws(()=>read(delta([0])),/baseline/);
  assert.throws(()=>scenePacket({npcDelta:true},frame([row,row])),/Duplicate/);
  assert.throws(()=>scenePacket({npcDelta:true},frame(Array(113).fill(row))),/interest/);
});

test('TCP scene benchmark negotiates compact rows at both poll rates', {timeout:20000},async()=>{
  const result=await runSceneLoad({clients:4,npcs:120,seconds:1,compact:true});
  for(const phase of result.phases) {
    assert.equal(phase.expectedNpcs,112);
    assert.equal(phase.server.rejected,0);
    assert.ok(phase.byClient.every(c=>c.responses>0));
  }
});
