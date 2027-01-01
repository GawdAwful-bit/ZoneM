import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withStashViews } from '../client/stash-view.mjs';

const scope = {worldId:'a'.repeat(32),characterId:randomUUID(),level:'l01_escape',generation:randomUUID()};
const containerId = randomUUID();
const container = {worldId:scope.worldId,level:scope.level,containerId,revision:0};
const position = {level:scope.level,x:-222,y:-19,z:-160};
const nativeFrame = scope.generation + ' 123 0 wpn_pm 8 32\nEND\n';

function fixture(options) {
  let place;
  const seen = [];
  const stash = withStashViews({
    session() {}, reset() {}, rows: () => ['stash-session placeholder'],
    attach(_native,message) { if (place) message.stash = place; },
    receive(result) { seen.push(result); return result; },
  },options);
  return {stash,seen,place(payload) { place = payload; }};
}

function attach(stash,allowed=true,native=nativeFrame,now=performance.now()) {
  const message = {type:'scene',seq:123};
  stash.attach(native,message,now,allowed);
  return message.stash;
}

test('read requests use the admitted native scene and yield the same field to placement', () => {
  const f = fixture();
  const {stash} = f;
  assert.equal(stash.nearby(),undefined);
  stash.session(scope);
  assert.equal(stash.open('native-id-20'),undefined);
  const request = stash.nearby();
  assert.equal(stash.open(containerId),undefined);
  assert.equal(attach(stash,false),undefined);
  assert.equal(attach(stash,true,nativeFrame.replace(scope.generation,randomUUID())),undefined);

  const place = {request:'place',backpackId:randomUUID(),revision:0};
  f.place(place);
  assert.deepEqual(attach(stash),place);
  f.place();
  const now = performance.now();
  assert.deepEqual(attach(stash,true,nativeFrame,now),{action:'nearby',request});
  assert.equal(attach(stash,true,nativeFrame,now + 1000),undefined);
  assert.deepEqual(attach(stash,true,nativeFrame,now + 1500),{action:'nearby',request});
  const result = {type:'stash-result',action:'nearby',request,ok:true,stashes:[{container,position}]};
  assert.equal(stash.receive({...result,request:'wrong'}),undefined);
  assert.equal(stash.receive({...result,stashes:[{container,position},{container,position}]}),undefined);
  assert.deepEqual(stash.receive(result),{...result,generation:scope.generation});
  assert.equal(stash.receive(result),undefined);
  assert.deepEqual(stash.rows(),['stash-session placeholder']);
  const placed = {type:'stash-result',request:'place',ok:true,container,position};
  assert.deepEqual(stash.receive(placed),placed);
  assert.deepEqual(f.seen,[placed]);
});

test('a stock stash snapshot must match the selected container and current admission', () => {
  const {stash} = fixture();
  stash.session(scope);
  const request = stash.open(containerId);
  const item = {id:randomUUID(),section:'bandage',condition:0.74,revision:1,count:1,ammo:0};
  const result = {type:'stash-result',action:'view',request,ok:true,container,position,items:[item]};
  assert.equal(stash.receive(result),undefined);
  assert.deepEqual(attach(stash),{action:'view',request,containerId});
  assert.equal(stash.receive({...result,container:{...container,containerId:randomUUID()}}),undefined);
  assert.equal(stash.receive({...result,container:{...container,worldId:'0'.repeat(32)}}),undefined);
  assert.equal(stash.receive({...result,items:[{...item,condition:2}]}),undefined);
  assert.equal(stash.receive({...result,ok:false,code:'STASH_BUSY'}),undefined);
  const withInternals = {...result,checkpoint:'host_private',items:[{...item,owner:randomUUID(),nativeId:19}]};
  assert.deepEqual(stash.receive(withInternals),{...result,generation:scope.generation});

  const outstanding = stash.open(containerId);
  assert.ok(attach(stash));
  const next = {...scope,generation:randomUUID()};
  stash.session(next);
  assert.equal(stash.receive({...result,request:outstanding}),undefined);
  assert.equal(attach(stash),undefined);
  stash.reset();
  assert.equal(stash.open(containerId),undefined);
});

test('native interaction uses a current catalogue and emits only the correlated snapshot', () => {
  const {stash} = fixture({interaction:true});
  stash.session(scope);
  const nearby = attach(stash);
  assert.equal(nearby.action,'nearby');
  const catalogue = {type:'stash-result',action:'nearby',request:nearby.request,ok:true,stashes:[{container,position}]};
  assert(stash.receive(catalogue));
  assert(stash.rows().includes(`stashv-box ${containerId} 0 -222 -19 -160`));
  assert.equal(attach(stash,true,nativeFrame.replace('END',`stashv-use 1 ${randomUUID()}\nEND`)),undefined);
  const use = nativeFrame.replace('END',`stashv-use 1 ${containerId}\nEND`);
  const view = attach(stash,true,use);
  assert.deepEqual(view,{action:'view',request:view.request,containerId});
  assert.equal(attach(stash,true,use),undefined);
  const item = {id:randomUUID(),section:'bandage',condition:0.8,revision:1,count:1,ammo:0};
  const response = {type:'stash-result',action:'view',request:view.request,ok:true,container,position,items:[item]};
  assert(stash.receive(response));
  assert(stash.rows().includes(`stashv-open 1 ${containerId} 0 -222 -19 -160 1`));
  assert(stash.rows().includes(`stashv-item ${item.id} 1 0.8 bandage`));
  assert.equal(attach(stash,true,use),undefined);
  attach(stash,false,use);
  assert(!stash.rows().some(row => row.startsWith('stashv-')));
  stash.session({...scope,generation:randomUUID()});
  assert.equal(stash.receive(response),undefined);
});
