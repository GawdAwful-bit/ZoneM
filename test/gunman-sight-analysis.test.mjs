import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeGunmanSight } from '../harness/gunman-sight-analysis.mjs';
import { parseGunmanSightTrace } from '../harness/gunman-sight-analysis-records.mjs';
import { parseGunmanPose,summarizeGunmanPose } from '../harness/gunman-range-pose.mjs';
import { marker as aimMarker } from '../native/worker-aim-trace.mjs';
import { enginePin } from '../native/worker-mode.mjs';
import { marker as sightMarker } from '../native/worker-sight-trace.mjs';

const shooter=25006,proxy=1020,weapon=25008,bulletId=9,pid=800,epoch='12345678901234567890123456789';
const origin=[0,1.5,0],root=[0,0,30],spine=[0,1.5,30],base=[0,1.5,30],predicted=[2,1.5,30],
  earlier=[-0.5,0,30],later=[0,0,30],straight=[0,0,1],command=[-0.5,0,30];
const unit=v=>v.map(x=>x/Math.hypot(...v));
const pre=unit([2,0,30]),post=unit([3,0,30]);
const yaw=Math.atan2(2,30);
const near=(actual,wanted)=>assert(Math.abs(actual-wanted)<1e-8,`${actual} differs from ${wanted}`);
const line=(marker,kind,...fields)=>`[12:00:00] ${marker} ${enginePin} ${kind} ${fields.flat().join(' ')}\n`;

function sight({ seq=1,at=990,frame=99,target=proxy,previous=earlier,current=later,previousAt=800,currentAt=900,
  horizon=0.4,aim=predicted,heading=yaw,currentHeading=heading }={}) {
  return line(sightMarker,'sight',pid,seq,at,frame,shooter,target,9,0,1,0,3,previousAt,currentAt,horizon,
    base,aim,root,previous,current,origin,currentHeading,0,heading,0);
}

function stockShot({ seq=1,at=1000,paramsAt=1000,head=yaw,branch='standing-eye',enemy=proxy,ray=pre,
  returned=pre,burst=0,process=pid }={}) {
  return line(sightMarker,'shot',process,seq,at,100,shooter,weapon,bulletId,burst,3,paramsAt,100,
    branch,enemy,origin,returned,origin,ray,origin,returned,head,0,head,0);
}

function aimShot({ process=pid }={}) {
  return line(aimMarker,'shot',process,1,1000,shooter,weapon,bulletId,0.19,origin,pre,post);
}

function report() {
  return { version:1,cameraMin:100,trials:[{ repeat:1,range:30,engineId:shooter,proxy:{ id:proxy },
    pose:{ x:command[0],y:command[1],z:command[2] },impacts:[{ serial:6,at:1040,source:shooter,target:proxy,weaponId:weapon,bulletId }],
    bullets:[{ serial:2,at:1000,range:29,cameraDistance:330,selected:true,
      launch:{ bulletId,weaponId:weapon,start:origin,direction:post,targetRoot:root,targetBody:spine } }] }] };
}

function rawPose(id=proxy) {
  const vec=p=>p.map(x=>x.toFixed(9)).join(' ');
  const spatial=(p,v)=>`${vec(p)} ${vec(straight)} ${v} 17`;
  const row=(seq,time,kind,pair,p)=>[`${seq} ${time} ${kind} ${pair} 4 ${id} 5 11`,vec(command),spatial(p,11),
    spatial([0,0,10],1),'-','-','-','-','-','-','-','-','-','-','-'].join('|');
  return [`ZMGUNPOSE1 ${epoch}`,'P -',row(1,960,'I',0,root),row(2,980,'B',1,command),row(3,980,'A',1,root),
    row(4,1000,'F',0,root),row(5,1000,'N',0,command),row(6,1015,'F',0,root),'END requested',''].join('\n');
}

test('joins native projectile IDs, reconstructs stock lead, and brackets the proxy correction on the engine clock',()=>{
  const r=report(), text=rawPose();
  r.trials[0].proxyPose=summarizeGunmanPose(parseGunmanPose(text,epoch,proxy),r.trials[0].bullets);
  const pose=line(sightMarker,'pose',pid,1,980,98,proxy,command,command,root);
  const outcome=analyzeGunmanSight({ sightLog:sight()+pose+stockShot()+aimShot(),report:r,range:30,repeat:1,
    proxyPoseText:text,poseEpoch:epoch });
  const [shot]=outcome.shots;
  assert.equal(outcome.counts.joint,1);
  assert.equal(outcome.proxyPose.epochChecked,true);
  assert.equal(outcome.proxyPose.summaryChecked,true);
  assert.equal(outcome.proxyPose.offCommandImmediately,1);
  assert.equal(shot.sight.status,'prior-sight-candidate');
  assert.equal(shot.sight.targetAnglesAgree,true);
  assert.equal(shot.sight.prediction.status,'lead-reconstructed');
  assert.deepEqual(shot.sight.prediction.velocity,[5,0,0]);
  assert.equal(shot.firstObservedOffset,'offset-after-prediction');
  near(shot.chain.base.rightM,0);
  near(shot.chain.predicted.rightM,2);
  near(shot.chain.aimHead.rightM,2);
  near(shot.changesRightM.sightPrediction,2);
  near(shot.changesRightM.sightToFire,0);
  near(shot.changesRightM.dispersion,1);
  near(shot.root.fromCommandRightM,0.5);
  near(shot.root.fromCommandDistanceM,0.5);
  near(shot.root.preRightOfCommandOnNativePlaneM,2.5);
  assert.deepEqual(shot.proxyImpactSerials,[6]);
  assert.equal(shot.pose.nativeSetter.candidates[0].afterRightM,0.5);
  assert.equal(shot.pose.rawBracket.before.count,2);
  assert.equal(shot.pose.rawBracket.sameClockUnordered.count,2);
  assert.equal(shot.pose.rawBracket.after.count,1);
  assert.equal(shot.pose.reportBracket.sameClockSample,true);
  assert.equal(shot.pose.recentScriptCorrection.requestedDistanceAfter,0.5);
});

test('distinguishes a centered sight point from the returned and cached bullet rays',()=>{
  const outcome=analyzeGunmanSight({ sightLog:sight({ horizon:-1,aim:base,heading:0 })+
    stockShot({ head:0,returned:straight,burst:1 })+aimShot(),report:report() });
  const [shot]=outcome.shots;
  assert.equal(shot.sight.prediction.status,'lead-not-applied');
  assert.equal(shot.firstObservedOffset,'offset-between-sight-and-fired-ray');
  assert.equal(shot.burstStart,true);
  near(shot.chain.returned.rightM,0);
  near(shot.changesRightM.returnedToBullet,2);
  assert.equal(outcome.proxyPose.source,'absent');
});

test('leaves missing, stale, unordered and divergent sight associations distinguishable',()=>{
  const run=(s,sh=stockShot())=>analyzeGunmanSight({ sightLog:s+sh+aimShot(),report:report() }).shots[0];
  assert.equal(run('').sight.status,'missing-sight');
  assert.equal(run(sight({ at:750,frame:80 })).sight.status,'stale-sight');
  assert.equal(run(sight({ at:1000,frame:100 })).sight.status,'same-clock-unordered');
  const divergent=run(sight()+sight({ seq:2,aim:[1,1.5,30] }));
  assert.equal(divergent.sight.status,'divergent-sight-evidence');
  assert.equal(divergent.sight.count,2);
  assert.equal(divergent.sight.bounds.predictedRightM.min,1);
  assert.equal(divergent.sight.bounds.predictedRightM.max,2);
  assert.equal(divergent.chain.predicted,null);
  assert.equal(divergent.firstObservedOffset,'upstream-unresolved');
  assert.equal(run(sight({ target:1030 })).sight.status,'sight-target-mismatch');
  assert.equal(run(sight(),stockShot({ enemy:1030 })).sight.status,'fire-target-mismatch');
  assert.equal(run(sight(),stockShot({ branch:'unobserved',paramsAt:0 })).sight.status,'missing-fire-parameters');
  assert.equal(run(sight({ previousAt:900 })).sight.prediction.status,'invalid-saved-position-timing');
  assert.equal(run(sight({ aim:[2.6,1.5,30] })).sight.prediction.status,'lead-vector-mismatch');
  assert.equal(run(sight({ heading:0 })).firstObservedOffset,'upstream-unresolved');
});

test('combines repeated aim computations while retaining unordered head-angle observations',()=>{
  const a=sight({ at:1000,frame:100,currentHeading:yaw+0.03 });
  const b=sight({ seq:2,at:1000,frame:100,currentHeading:yaw-0.03 });
  const run=s=>analyzeGunmanSight({ sightLog:s+stockShot()+aimShot(),report:report() }).shots[0];
  const shot=run(a+b);
  assert.equal(shot.sight.status,'repeated-aim-evidence');
  assert.equal(shot.sight.sameClockUnordered,true);
  assert.deepEqual(shot.sight.sequences,[1,2]);
  assert(!Object.hasOwn(shot.sight.sample,'currentAngles'));
  assert(!Object.hasOwn(shot.sight.sample,'seq'));
  near(shot.sight.currentHeadDeltaRadians[0].min,-0.03);
  near(shot.sight.currentHeadDeltaRadians[0].max,0.03);
  near(shot.fireDirectionDegrees.preToCurrentHead,0);
  assert.equal(shot.sight.prediction.status,'lead-reconstructed');
  assert.deepEqual(run(b+a),shot);
});

test('reports a bounded lead for distinct agreeing alternatives and withholds a point estimate',()=>{
  const first = sight();
  const other = sight({ seq:2,previous:[-0.45,0,30],aim:[1.8,1.5,30],heading:Math.atan2(1.8,30) });
  const evidence=analyzeGunmanSight({ sightLog:first+other+stockShot()+aimShot(),report:report() }).shots[0];
  assert.equal(evidence.sight.status,'bounded-sight-evidence');
  assert.equal(evidence.sight.count,2);
  assert.equal(evidence.sight.distinct,2);
  near(evidence.sight.bounds.predictedRightM.min,1.8);
  near(evidence.sight.bounds.predictedRightM.max,2);
  assert.equal(evidence.firstObservedOffset,'offset-after-prediction');
  assert.equal(evidence.chain.predicted,null);
  assert.equal(evidence.changesRightM.sightPrediction,null);
  const wrongTarget=analyzeGunmanSight({ sightLog:first+sight({ seq:2,target:1088 })+stockShot()+aimShot(),report:report() }).shots[0];
  assert.equal(wrongTarget.sight.status,'divergent-sight-evidence');
  assert.equal(wrongTarget.firstObservedOffset,'upstream-unresolved');
  assert.equal(wrongTarget.sight.bounds.predictedRightM.n,1);
});

test('never promotes missing, duplicate, wrong-time or conflicting projectile evidence to an exact join',()=>{
  const run=(log)=>analyzeGunmanSight({ sightLog:log,report:report() });
  assert.equal(run(sight()+stockShot()).aimUnresolved[0].reason,'no-trace');
  assert.equal(run(sight()+aimShot()).shots[0].status,'missing-native-shot');
  assert.equal(run(stockShot({ at:1001 })+aimShot()).shots[0].status,'sight-shot-clock-mismatch');
  assert.equal(run(stockShot()+stockShot({ seq:2 })+aimShot()).shots[0].status,'ambiguous-native-shot');
  assert.equal(run(stockShot({ ray:straight })+aimShot()).shots[0].status,'sight-aim-ray-mismatch');
  assert.throws(()=>run(stockShot()+aimShot({ process:pid+1 })),/different worker processes/);
  assert.throws(()=>parseGunmanSightTrace(sight()+sight()),/Duplicate sight trace sequence/);
  assert.throws(()=>parseGunmanSightTrace(sight().replace(enginePin,'unknown')),/unexpected sight-trace pin/);
  const partial=parseGunmanSightTrace(sight({ seq:3 })+line(sightMarker,'limit',pid,'sight',4096));
  assert.deepEqual(partial.coverage.sight,{ count:1,capReached:true,incomplete:true });
});

test('validates raw pose identity, leaves unsealed capture visible and uses summary-only evidence when requested',()=>{
  const log=stockShot()+aimShot();
  const r=report(), raw=rawPose();
  assert.throws(()=>analyzeGunmanSight({ sightLog:log,report:r,proxyPoseText:raw,poseEpoch:'0'.repeat(29) }),/epoch/);
  assert.throws(()=>analyzeGunmanSight({ sightLog:log,report:r,proxyPoseText:rawPose(proxy+1) }),/identity/);
  const unsealed=analyzeGunmanSight({ sightLog:log,report:r,proxyPoseText:raw.replace('END requested\n','') });
  assert.equal(unsealed.proxyPose.sealed,false);
  assert.equal(unsealed.proxyPose.epochChecked,false);
  r.trials[0].proxyPose=summarizeGunmanPose(parseGunmanPose(raw.replace('END requested\n',''),epoch,proxy),r.trials[0].bullets);
  assert.equal(analyzeGunmanSight({ sightLog:log,report:r,proxyPoseText:raw }).proxyPose.summaryMatch,'unsealed-summary-prefix');
  r.trials[0].proxyPose=summarizeGunmanPose(parseGunmanPose(raw,epoch,proxy),r.trials[0].bullets);
  assert.equal(analyzeGunmanSight({ sightLog:log,report:r }).proxyPose.source,'report-summary');
  r.trials[0].proxyPose.corrections[0].requestedDistanceAfter=19;
  assert.throws(()=>analyzeGunmanSight({ sightLog:log,report:r,proxyPoseText:raw }),/disagrees with the selected trial/);
});
