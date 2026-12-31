import test from 'node:test';
import assert from 'node:assert/strict';
import {planEncounters,verifyStrikes} from '../harness/encounters.mjs';

const stock = [
  {id:'e53_100',section:'sim_default_bandit_1',held:true,kind:'s',hp:1,x:0,y:0,z:0},
  {id:'e55_100',section:'sim_default_bandit_2',held:true,kind:'s',hp:1,x:2,y:0,z:0},
  {id:'e82_100',section:'dog_weak',kind:'m',hp:1,x:15,y:0,z:2},
  {id:'e83_100',section:'boar_normal',kind:'m',hp:1,x:250,y:0,z:1},
];
const graph={nearestNode:point=>point,clearShot:()=>true};

test('two distant native encounters require visible graph nodes and distinct populations',()=>{
  const plan=planEncounters(stock,graph);
  assert.deepEqual(plan.map(p=>p.sources),[[53,55],[83]]);
  assert.throws(()=>planEncounters(stock.slice(0,3),graph),/No separated/);
  assert.throws(()=>planEncounters(stock,{...graph,clearShot:()=>false}),/No separated/);
  assert.throws(()=>planEncounters(stock,{...graph,nearestNode:()=>undefined}),/No separated/);
});

test('overlapping strikes need distinct acknowledged sources and local injury on both games',()=>{
  const plan=planEncounters(stock,graph);
  const a={hits:[{seq:2,type:1,source:55}],hp:0.3,ack:2};
  const b={hits:[{seq:3,type:2,source:83}],hp:0.4,ack:3};
  const receives=(left,right)=>verifyStrikes(plan,[left,right],[1,1]);
  assert.equal(receives(a,b),true);
  assert.equal(receives(a,{...b,hp:1}),false);
  assert.equal(receives({...a,ack:1},b),false);
  assert.equal(receives(a,{...b,hits:[{seq:3,type:2,source:999}]}),false);
  assert.throws(()=>receives(b,a),/wrong player/);
  assert.throws(()=>receives(a,{...b,hits:[...b.hits,...a.hits]}),/wrong player/);
});

test('same-family pairs still need separate source groups and matching damage types',()=>{
  const extended=[...stock,{...stock[1],x:320,id:'e73_101'}];
  for(const mode of ['gunmen','mutants']){
    const pair=planEncounters(extended,graph,mode);
    const type=mode==='gunmen'?1:2;
    const frames=pair.map((group,i)=>({hp:0.6,ack:i+1,hits:[{source:group.sources[0],seq:i+1,type}]}));
    assert.equal(verifyStrikes(pair,frames,[1,1]),true);
    frames[0].hits[0].type=type===1?2:1;
    assert.equal(verifyStrikes(pair,frames,[1,1]),false);
    assert.throws(()=>verifyStrikes(pair,frames.reverse(),[1,1]),/wrong player/);
  }
});
