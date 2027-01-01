import { test } from 'node:test';
import assert from 'node:assert/strict';
import { squadInput } from '../harness/raylink-native.mjs';
import { referenceTrial } from '../harness/raylink-reference.mjs';

function report() {
  return { outcome:'passed', tag:'fixture',
    original:{tag:'fixture',squad:{id:23},members:[{id:7,items:[{id:32}]},{id:8,items:[]}]},
    casualty:{outcome:'passed',nativeVictim:7},
    reconciliation:{outcome:'passed',ownerAfterDeath:{
      frame:{members:[{id:8,alive:true,group:23},{id:7,alive:false,group:65535}]},
      items:[{id:32,state:'absent'}],
    }},
  };
}
test('RayLink replay passes both observations and the world-local native ID intact',()=>{
  const r=report();
  const [id,before,after]=squadInput(r).split('\n');
  assert.equal(id,'23');
  assert.deepEqual(JSON.parse(before),r.original);
  assert.deepEqual(JSON.parse(after),r.reconciliation.ownerAfterDeath);
});
test('RayLink replay rejects mixed or incomplete casualty evidence',()=>{
  for (const change of [
    r=>r.tag='different',r=>r.casualty.nativeVictim=8,r=>r.original.squad.id=65535,
    r=>r.reconciliation.outcome='failed',r=>r.reconciliation.ownerAfterDeath.frame.members[0].group=42,
    r=>r.reconciliation.ownerAfterDeath.items=[],r=>r.original.members[0].id=8,
  ]) {
    const r=report();
    change(r);
    assert.throws(()=>squadInput(r));
  }
});
test('the reference runner accepts only the reviewed test suite names',async()=>{
  await assert.rejects(referenceTrial('unused','../../example'),/Unknown reference suite/);
});
