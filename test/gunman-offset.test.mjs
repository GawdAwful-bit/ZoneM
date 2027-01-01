import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeGunmanOffsets } from '../harness/gunman-offset.mjs';

const almost=(actual,expected)=>assert(Math.abs(actual-expected)<1e-8,`${actual} differs from ${expected}`);

function fixture() {
  function sample(serial,at,x) {
    return { serial,at,range:30,cameraDistance:300,selected:true,
      launch:{ bulletId:100+serial,weaponId:25008,start:[x,1.5,0],direction:[0,0,1],
        targetRoot:[x,0,30],targetBody:[x+0.05,1.5,30] } };
  }
  const bullets=[sample(1,25,0.5),sample(2,110,0),sample(3,195,0.5),sample(4,270,0.5)];
  bullets[2].range=22;
  bullets[3].cameraDistance=50;
  const trial={ range:30,repeat:1,pose:{ x:0,y:0,z:30 },bullets,impacts:[],routed:0,
    frames:[{ at:20,visible:true,selected:false },{ at:200,visible:true,selected:true }] };
  const trace={ range:30,repeat:1,shots:bullets.slice(0,2).map(({ serial,launch })=>({ serial,
    bulletId:launch.bulletId,weaponId:launch.weaponId,proxyImpactSerials:[],deflectionRadians:0.05,
    before:{ point:[launch.targetRoot[0]+2,1.4,30] },after:{ point:[launch.targetRoot[0],1.5,30] } })),unresolved:[] };
  return { report:{ version:1,controlled:true,cameraMin:100,trials:[trial] },trace,trial };
}

test('separates the native proxy shift, the spine offset and the before-dispersion aim direction',()=>{
  const { report,trace }=fixture();
  const result=analyzeGunmanOffsets(report,[trace]);
  const [trial]=result.trials;
  assert.equal(trial.totalProjectiles,4);
  assert.equal(trial.eligibleProjectiles,2);
  assert.equal(trial.matched,2);
  assert.deepEqual(trial.horizontalJumps,{ n:2,positiveX:1,negativeX:1,intervalMs:{ n:2,min:85,median:85,max:85 } });
  const [shifted,nearCommand]=trial.shots;
  almost(shifted.rootShiftRightM,0.5);
  almost(shifted.beforeFromCommandOnNativePlaneM,2.5);
  almost(nearCommand.beforeFromCommandOnNativePlaneM,2);
  almost(shifted.beforeBodyRightM,1.95);
  almost(shifted.afterBodyRightM,-0.05);
  almost(shifted.dispersionShiftRightM,-2);
  assert.equal(shifted.frames.before.selected,false);
  assert.equal(shifted.frames.after.selected,true);
  assert.equal(shifted.frames.before.gapMs,5);
  const [range]=result.ranges;
  assert.equal(range.rightBefore,2);
  assert.equal(range.rightAfter,0);
  assert.equal(range.shiftedProxy.n,1);
  almost(range.nearCommandProxy.median,1.95);
});

test('refuses duplicate or mismatched shot evidence and preserves an unresolved trace',()=>{
  const { report,trace }=fixture();
  const missing=trace.shots.pop();
  assert.throws(()=>analyzeGunmanOffsets(report,[trace]),/Trace coverage differs/);
  trace.unresolved.push({ serial:missing.serial,reason:'no-trace' });
  assert.equal(analyzeGunmanOffsets(report,[trace]).trials[0].unresolved,1);
  trace.shots[0].bulletId++;
  assert.throws(()=>analyzeGunmanOffsets(report,[trace]),/Projectile IDs/);
  trace.shots[0].bulletId--;
  trace.shots[0].after.point[0]+=0.05;
  assert.throws(()=>analyzeGunmanOffsets(report,[trace]),/projection differs/);
  trace.shots.push(trace.shots[0]);
  assert.throws(()=>analyzeGunmanOffsets(report,[trace]),/Trace coverage differs/);
});

test('retains an unprojectable shot and distinguishes absent spine data from a centered shot',()=>{
  const { report,trace,trial }=fixture();
  trace.shots[0].before=null;
  delete trial.bullets[1].launch.targetBody;
  const result=analyzeGunmanOffsets(report,[trace]);
  assert.equal(result.trials[0].shots[0].unprojectable,true);
  assert.equal(result.trials[0].shots[1].beforeBodyRightM,null);
  assert.equal(result.ranges[0].beforeBodyRightM,null);
});
