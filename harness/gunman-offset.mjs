import assert from 'node:assert/strict';
import { lstatSync,readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { projectTargetPlane } from './gunman-range.mjs';

const point = value => Array.isArray(value) && value.length===3 && value.every(Number.isFinite);
const rightOf = (delta,bearing) => delta[0]*bearing[1]-delta[2]*bearing[0];
const delta = (to,from) => to.map((n,index)=>n-from[index]);
const degrees = radians => radians*180/Math.PI;
const minRange = (range,cameraMin,bullet) => bullet.selected===true && Number.isFinite(bullet.range) &&
  Math.abs(bullet.range-range)<=Math.max(2,range*0.12) && Number.isFinite(bullet.cameraDistance) && bullet.cameraDistance>=cameraMin;
const indexBySerial = rows => new Map(rows.map(row=>[row.serial,row]));
const rangeRepeat = row => `${row.range}/${row.repeat}`;

function distribution(values) {
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
  if (!sorted.length) return null;
  const middle=(sorted.length-1)/2;
  return { n:sorted.length,min:sorted[0],median:(sorted[Math.floor(middle)]+sorted[Math.ceil(middle)])/2,max:sorted.at(-1) };
}

function frameContext(frames,at) {
  const before=frames.findLast(frame=>frame.at<=at);
  const after=frames.find(frame=>frame.at>=at);
  const tag=frame=>frame ? { gapMs:Math.abs(frame.at-at),visible:frame.visible,selected:frame.selected,updateAgeMs:frame.updateAgeMs } : null;
  return { before:tag(before),after:tag(after) };
}

function transitionSummary(bullets) {
  const transitions=[];
  for (let index=1;index<bullets.length;index++) {
    const previous=bullets[index-1],current=bullets[index];
    if (current.serial!==previous.serial+1 || !point(current.launch?.targetRoot) || !point(previous.launch?.targetRoot)) continue;
    const [x,,z]=delta(current.launch.targetRoot,previous.launch.targetRoot);
    if (Math.hypot(x,z)<0.25) continue;
    transitions.push({ x,z,ms:current.at-previous.at });
  }
  return { n:transitions.length,positiveX:transitions.filter(t=>t.x>0.25).length,
    negativeX:transitions.filter(t=>t.x< -0.25).length,intervalMs:distribution(transitions.map(t=>t.ms)) };
}

function measureShot(trace,bullet,trial,commanded) {
  const { launch }=bullet;
  assert(launch && launch.bulletId===trace.bulletId && launch.weaponId===trace.weaponId &&
    [launch.start,launch.targetRoot,launch.direction].every(point),'Projectile IDs or native launch do not match');
  const { start,targetRoot,targetBody }=launch;
  if (trace.before===null || trace.after===null) return { serial:bullet.serial,unprojectable:true };
  assert(point(trace.before?.point) && point(trace.after?.point),'Incomplete target-plane evidence');
  const reconstructed=projectTargetPlane({ start,direction:launch.direction,targetRoot,targetBody:targetBody ?? undefined });
  assert(reconstructed && Math.hypot(...delta(reconstructed.point,trace.after.point))<0.002,
    'Post-dispersion projection differs from the paired launch');
  const [x,,z]=delta(targetRoot,start), depth=Math.hypot(x,z), bearing=[x/depth,z/depth];
  const beforeRoot=rightOf(delta(trace.before.point,targetRoot),bearing);
  const afterRoot=rightOf(delta(trace.after.point,targetRoot),bearing);
  const bodyRight=point(targetBody) ? rightOf(delta(targetBody,targetRoot),bearing) : null;
  const rootShift=delta(targetRoot,commanded);
  const rootShiftRight=rightOf(rootShift,bearing);
  return { serial:bullet.serial,engineMs:bullet.at,observedMs:bullet.observedMs,rangeM:bullet.range,
    beforeRootRightM:beforeRoot,beforeBodyRightM:bodyRight===null ? null : beforeRoot-bodyRight,
    afterBodyRightM:bodyRight===null ? null : afterRoot-bodyRight,
    beforeHeightFromBodyM:bodyRight===null ? null : trace.before.point[1]-targetBody[1],
    bodyRightFromRootM:bodyRight,rootShift,rootShiftRightM:rootShiftRight,
    beforeFromCommandOnNativePlaneM:beforeRoot+rootShiftRight,preRayRightDeg:degrees(Math.atan2(beforeRoot,depth)),
    dispersionShiftRightM:afterRoot-beforeRoot,deflectionDeg:finiteDegrees(trace.deflectionRadians),
    nativeImpactCount:trace.proxyImpactSerials?.length ?? 0,frames:frameContext(trial.frames,bullet.at) };
}

const finiteDegrees = radians => Number.isFinite(radians) ? degrees(radians) : null;

export function analyzeGunmanOffsets(report,traces) {
  assert(report?.version===1 && report.controlled===true && Number.isFinite(report.cameraMin) && report.cameraMin>=0 &&
    Array.isArray(report.trials) && report.trials.length>=1 && report.trials.length<=12 &&
    report.trials.length===traces.length,'Expected one trace for each controlled trial');
  const byTrial=new Map(traces.map(trace=>[rangeRepeat(trace),trace]));
  assert(byTrial.size===traces.length,'Duplicate range and repeat');
  const trials=report.trials.map(trial=>{
    const trace=byTrial.get(rangeRepeat(trial));
    assert(trace && Number.isFinite(trial.range) && trial.range>0 && Number.isSafeInteger(trial.repeat) &&
      [trial.bullets,trial.frames,trial.impacts,trace.shots,trace.unresolved].every(rows=>Array.isArray(rows) && rows.length<=512),
    'Invalid or oversized controlled trial');
    byTrial.delete(rangeRepeat(trial));
    const commanded=['x','y','z'].map(axis=>trial.pose?.[axis]);
    assert(point(commanded),'Missing commanded proxy pose');
    const eligible=trial.bullets.filter(bullet=>minRange(trial.range,report.cameraMin,bullet));
    const bySerial=indexBySerial(eligible);
    assert.equal(bySerial.size,eligible.length,'Ambiguous eligible projectile serial');
    const accounted=trace.shots.concat(trace.unresolved);
    assert(accounted.length===eligible.length && indexBySerial(accounted).size===eligible.length &&
      accounted.every(row=>bySerial.has(row.serial)),'Trace coverage differs from the selected range and camera band');
    const shotRows=trace.shots.map(row=>measureShot(row,bySerial.get(row.serial),trial,commanded));
    const roots=trial.bullets.filter(b=>point(b.launch?.targetRoot)).map(b=>delta(b.launch.targetRoot,commanded));
    return { range:trial.range,repeat:trial.repeat,pass:trial.passed,outcome:trial.outcome,totalProjectiles:trial.bullets.length,
      eligibleProjectiles:eligible.length,matched:shotRows.length,unresolved:trace.unresolved.length,
      traceIncomplete:trace.incompleteTrace || trace.capReached || trace.projectileGaps>0,
      nativeImpacts:trial.impacts.length,qualifiedRouted:trial.routed,
      requestedToNativeX:distribution(roots.map(root=>root[0])),requestedToNativeZ:distribution(roots.map(root=>root[2])),
      horizontalJumps:transitionSummary(trial.bullets),shots:shotRows };
  });
  const ranges=[...new Set(trials.map(t=>t.range))].sort((a,b)=>a-b).map(range=>{
    const shots=trials.filter(t=>t.range===range).flatMap(t=>t.shots).filter(shot=>!shot.unprojectable);
    const pre=shots.map(s=>s.beforeBodyRightM);
    const post=shots.map(s=>s.afterBodyRightM);
    return { range,beforeBodyRightM:distribution(pre),afterBodyRightM:distribution(post),
      rightBefore:pre.filter(n=>n>0).length,rightAfter:post.filter(n=>n>0).length,
      beforeHeightFromBodyM:distribution(shots.map(s=>s.beforeHeightFromBodyM)),preRayRightDeg:distribution(shots.map(s=>s.preRayRightDeg)),
      maxSpineLateralFromRootM:distribution(shots.map(s=>s.bodyRightFromRootM===null ? null : Math.abs(s.bodyRightFromRootM)))?.max ?? null,
      maxCommandLateralFromRootM:distribution(shots.map(s=>Math.abs(s.rootShiftRightM)))?.max ?? null,
      shiftedProxy:distribution(shots.filter(s=>Math.abs(s.rootShiftRightM)>0.25).map(s=>s.beforeBodyRightM)),
      nearCommandProxy:distribution(shots.filter(s=>Math.abs(s.rootShiftRightM)<=0.25).map(s=>s.beforeBodyRightM)) };
  });
  return { cameraMin:report.cameraMin,trials,ranges };
}

function read(path) {
  const stat=lstatSync(path);
  assert(stat.isFile() && stat.size<=16*1024*1024,'Use a bounded regular gunman JSON file');
  return JSON.parse(readFileSync(path,'utf8'));
}

if (import.meta.main) {
  const { positionals:[report,...traces] }=parseArgs({ allowPositionals:true });
  if (!report || !traces.length) throw Error('Usage: node harness/gunman-offset.mjs RANGE-REPORT AIM-TRACE-JSON [...]');
  console.log(JSON.stringify(analyzeGunmanOffsets(read(report),traces.map(read)),null,2));
}
