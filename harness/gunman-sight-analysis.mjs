import assert from 'node:assert/strict';
import { lstatSync,readFileSync } from 'node:fs';
import { isDeepStrictEqual,parseArgs } from 'node:util';
import { compareGunmanAimTrace,parseWorkerAimTrace,selectGunmanAimTrial } from './gunman-aim-trace.mjs';
import { parseGunmanPose,summarizeGunmanPose } from './gunman-range-pose.mjs';
import { maxEngineLog,parseGunmanSightTrace } from './gunman-sight-analysis-records.mjs';

const noEnemy = 65535;
const maxPoseBytes = 5*1024*1024;
const finite = Number.isFinite;
const point = value => Array.isArray(value) && value.length===3 && value.every(finite);
const delta = (a,b) => a.map((x,i)=>x-b[i]);
const length = vector => Math.hypot(...vector);
const dot = (a,b) => a.reduce((sum,x,i)=>sum+x*b[i],0);
const closeVector = (a,b) => a.every((x,i)=>Math.abs(x-b[i])<=1e-6+Math.abs(x)*5e-9);
const nativeKey = (shooter,weapon,bullet,at) => `${shooter}:${weapon}:${bullet}:${at}`;
const wrap = angle => Math.atan2(Math.sin(angle),Math.cos(angle));

function indexRows(rows,key) {
  const index = new Map();
  for (const row of rows) {
    const id = key(row);
    index.set(id,index.has(id) ? null : row);
  }
  return index;
}

function stats(values) {
  const samples = values.filter(finite).sort((a,b)=>a-b);
  if (!samples.length) return null;
  const midpoint = (samples.length-1)/2;
  return { n:samples.length,min:samples[0],median:(samples[Math.floor(midpoint)]+samples[Math.ceil(midpoint)])/2,max:samples.at(-1) };
}

function countBy(values) {
  const counts = new Map();
  for (const value of values) counts.set(value,(counts.get(value) ?? 0)+1);
  return Object.fromEntries(counts);
}

function targetPlane(origin,root,body) {
  const [x,,z] = delta(root,origin), range = Math.hypot(x,z);
  if (range<0.1) return;
  const normal = [x/range,0,z/range], right = [z/range,0,-x/range];
  const reference = body ?? root;
  return {
    reference:body ? 'spine' : 'root',
    lateral:(a,b)=>dot(delta(a,b),right),
    ray(start,direction) {
      const advance = dot(direction,normal), distance = dot(delta(root,start),normal);
      if (advance<=1e-8 || distance<=0) return null;
      const spot = start.map((coordinate,i)=>coordinate+direction[i]*distance/advance);
      return { rightM:dot(delta(spot,reference),right),upM:spot[1]-reference[1] };
    },
  };
}

function headRay([yaw,pitch]) {
  // The pinned Stalker calls setHP(-yaw, -pitch).
  return [Math.cos(pitch)*Math.sin(yaw),-Math.sin(pitch),Math.cos(pitch)*Math.cos(yaw)];
}

function angle(a,b) {
  const cross=[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  return Math.atan2(length(cross),dot(a,b));
}

function sightAssociation(samples,shot,proxy,maxAge) {
  if (shot.branch==='unobserved') return { status:'missing-fire-parameters' };
  if (shot.enemy!==proxy) return { status:shot.enemy===noEnemy ? 'no-native-enemy' : 'fire-target-mismatch' };
  const eligible = samples.filter(s=>s.shooter===shot.shooter && s.at<=shot.paramsAt && s.frame<=shot.paramsFrame);
  if (!eligible.length) return { status:'missing-sight' };
  eligible.sort((a,b)=>b.at-a.at || b.frame-a.frame);
  const newest = eligible[0];
  const ageMs = shot.paramsAt-newest.at;
  if (ageMs>maxAge) return { status:'stale-sight',ageMs };
  const tied = eligible.filter(s=>s.at===newest.at && s.frame===newest.frame);
  if (tied.length===1 && newest.target!==proxy)
    return { status:'sight-target-mismatch',ageMs,target:newest.target,sequence:newest.seq };
  const sameClockUnordered = newest.at===shot.paramsAt && newest.frame===shot.paramsFrame;
  return { status:sameClockUnordered ? 'same-clock-unordered' : 'prior-sight-candidate',
    ageMs,frameAge:shot.paramsFrame-newest.frame,sameClockUnordered,tied };
}

function prediction(sample,plane) {
  const measured = delta(sample.predicted,sample.base);
  if (sample.leadSeconds===-1) return { status:length(measured)<=0.002 ? 'lead-not-applied' : 'unexpected-aim-point-delta',measured };
  if (!sample.visible || sample.historyCount<2 || sample.previousAt>=sample.currentAt || sample.currentAt>sample.at ||
      sample.at-sample.previousAt>=300) return { status:'invalid-saved-position-timing',measured };
  const dtMs = sample.currentAt-sample.previousAt;
  const velocity = delta(sample.current,sample.previous).map((v,i)=>i===1 ? 0 : v*1000/dtMs);
  const reconstructed = velocity.map(v=>v*sample.leadSeconds);
  const residualM = length(delta(measured,reconstructed));
  const toleranceM = 0.002+3e-7*Math.max(length(sample.base),length(sample.predicted));
  return { status:residualM<=toleranceM ? 'lead-reconstructed' : 'lead-vector-mismatch',dtMs,velocity,reconstructed,measured,
    lateralM:plane.lateral(sample.predicted,sample.base),residualM };
}

const poseFields = ['reason','spawn','samples','unmatched','correctionCount','offCommandImmediately','maxImmediateSetterMotion',
  'maxBetweenCorrectionDrift','driftingBetweenCorrectionSamples','corrections','cameraMoves','shotBrackets'];

function readPoseEvidence(trial,raw,expectedEpoch) {
  const embedded = trial.proxyPose;
  const hasSummary = embedded && Number.isSafeInteger(embedded.samples) && embedded.samples>=0 && embedded.samples<=6000 &&
    ['corrections','cameraMoves','shotBrackets'].every(key=>Array.isArray(embedded[key]) && embedded[key].length<=6000 &&
      embedded[key].every(row=>row && finite(row.at)));
  if (raw===undefined) return hasSummary ? { source:'report-summary',summary:embedded } :
    { source:'absent',...(typeof embedded?.error==='string' && { reportError:embedded.error }) };
  if (typeof raw!=='string' || raw.length>maxPoseBytes) throw Error('Expected a bounded raw proxy pose trace');
  const text = raw.replaceAll('\r\n','\n');
  const epoch = /^ZMGUNPOSE1 (\d{29})\n/.exec(text)?.[1];
  if (!epoch || (expectedEpoch!==undefined && epoch!==expectedEpoch)) throw Error('Proxy pose epoch does not match the selected worker');
  const capture = parseGunmanPose(text,epoch,trial.proxy.id);
  const summary = summarizeGunmanPose(capture,trial.bullets);
  let summaryMatch = null;
  if (hasSummary) {
    // JSON removes signed zero from the original run report.
    const agrees = candidate => {
      const plain = JSON.parse(JSON.stringify(candidate));
      return poseFields.every(key=>isDeepStrictEqual(embedded[key],plain[key]));
    };
    if (agrees(summary)) summaryMatch='complete-summary';
    else if (!embedded.reason && capture.samples.length>=embedded.samples &&
      agrees(summarizeGunmanPose({ ...capture,reason:null,samples:capture.samples.slice(0,embedded.samples) },trial.bullets)))
      summaryMatch='unsealed-summary-prefix';
    else
      throw Error('Raw proxy pose capture disagrees with the selected trial summary');
  }
  return { source:'raw',epoch,epochChecked:expectedEpoch!==undefined,summaryChecked:!!summaryMatch,summaryMatch,summary,
    samples:capture.samples };
}

function poseContext(probe,nativePoses,bullet,shot,root,plane,proxy,maxAge) {
  const before = [], same = [], after = [];
  for (const sample of probe.samples ?? []) {
    const distance = sample.time-shot.at;
    if (Math.abs(distance)>maxAge) continue;
    const group = distance<0 ? before : distance>0 ? after : same;
    const closest = group[0]?.time;
    if (closest===undefined || Math.abs(distance)<Math.abs(closest-shot.at)) group.length=0;
    if (!group.length || sample.time===group[0].time) group.push(sample);
  }
  const bracketGroup = group => !group.length ? null : { count:group.length,ageMs:Math.abs(group[0].time-shot.at),
    candidates:group.slice(0,4).map(s=>({ seq:s.seq,kind:s.kind,root:s.proxy.position,
      toLaunchRootM:length(delta(s.proxy.position,root)),rightOfLaunchRootM:plane.lateral(s.proxy.position,root) })) };
  const reportBrackets = probe.summary?.shotBrackets.filter(row=>row.serial===bullet.serial && row.at===shot.at) ?? [];
  const native = nativePoses.filter(row=>row.target===proxy && Math.abs(row.at-shot.at)<=maxAge)
    .sort((a,b)=>Math.abs(a.at-shot.at)-Math.abs(b.at-shot.at));
  const nearest = native[0] ? Math.abs(native[0].at-shot.at) : null;
  const near = native.filter(row=>Math.abs(row.at-shot.at)===nearest);
  const correction = probe.summary?.corrections.filter(row=>row.at<shot.at && shot.at-row.at<=maxAge).at(-1);
  return { rawBracket:{ before:bracketGroup(before),sameClockUnordered:bracketGroup(same),after:bracketGroup(after) },
    reportBracket:reportBrackets.length===1 ? reportBrackets[0] : null,ambiguousReportBracket:reportBrackets.length>1,
    recentScriptCorrection:correction ?? null,
    nativeSetter:{ count:near.length,candidates:near.slice(0,4).map(row=>({ seq:row.seq,deltaMs:row.at-shot.at,
      sameClockUnordered:row.at===shot.at,frameDelta:row.frame-shot.frame,
      beforeRightM:plane.lateral(row.before,row.requested),afterRightM:plane.lateral(row.after,row.requested),
      afterDistanceM:length(delta(row.after,row.requested)),toLaunchRootM:length(delta(row.after,root)) })) } };
}

function firstOffset(sight,chain,tolerance) {
  if (!chain.pre) return 'unprojectable-bullet-ray';
  if (Math.abs(chain.pre.rightM)<=tolerance) return 'centered-pre-dispersion';
  if (!sight.sample || !sight.targetAnglesAgree || !chain.base || !chain.predicted) return 'upstream-unresolved';
  const leadStatus = sight.prediction.status;
  if (leadStatus!=='lead-reconstructed' && leadStatus!=='lead-not-applied') return 'upstream-unresolved';
  if (Math.abs(chain.base.rightM)>tolerance) return 'offset-at-sight-base';
  if (Math.abs(chain.predicted.rightM)>tolerance && leadStatus==='lead-reconstructed') return 'offset-after-prediction';
  return 'offset-between-sight-and-fired-ray';
}

function assessSight(association,shot,proxy,plane,pre,tolerance) {
  const { tied,...context } = association;
  const noCandidate = firstOffset({}, { pre },tolerance);
  if (!tied) return { sight:context,base:null,predicted:null,firstObservedOffset:noCandidate };
  const distinct = new Map();
  for (const row of tied) {
    // Current head angles describe how far the actor has turned as the action
    // repeats. They are a separate observation from the common aim computation.
    const { seq,currentAngles,...aim } = row;
    const key = JSON.stringify(aim);
    const group = distinct.get(key);
    if (group) group.sequences.push(seq);
    else distinct.set(key,{ aim,sequences:[seq] });
  }
  const currentHeadDeltaRadians = ['yaw','pitch'].map((axis,i)=>({ axis,
    ...stats(tied.map(row=>wrap(row.currentAngles[i]-shot.currentAngles[i]))) }));
  const candidates = [...distinct.values()].map(({ aim,sequences })=>{
    const headingDelta = aim.targetAngles.map((value,i)=>wrap(value-shot.targetAngles[i]));
    const sameTarget = aim.target===proxy;
    const base = sameTarget ? plane.ray(aim.eye,delta(aim.base,aim.eye)) : null;
    const predicted = sameTarget ? plane.ray(aim.eye,delta(aim.predicted,aim.eye)) : null;
    const evidence = { sample:aim,targetAngleDeltaRadians:headingDelta,
      targetAnglesAgree:sameTarget && Math.max(...headingDelta.map(Math.abs))<=0.01,
      prediction:sameTarget ? prediction(aim,plane) : null };
    return { ...evidence,base,predicted,count:sequences.length,sequences:sequences.sort((a,b)=>a-b),
      stage:firstOffset(evidence,{ base,predicted,pre },tolerance) };
  }).sort((a,b)=>a.sequences[0]-b.sequences[0]);
  if (candidates.length===1) {
    const [{ sample,base,predicted,stage,...shared }] = candidates;
    if (!shared.prediction) return { sight:{ ...context,status:'sight-target-mismatch',target:sample.target },
      base:null,predicted:null,firstObservedOffset:noCandidate };
    const repeated = tied.length>1;
    return { sight:{ ...context,...shared,status:repeated ? 'repeated-aim-evidence' : context.status,
      sample:repeated ? sample : tied[0],currentHeadDeltaRadians },base,predicted,firstObservedOffset:stage };
  }
  const bounds = {
    baseRightM:stats(candidates.map(c=>c.base?.rightM)),predictedRightM:stats(candidates.map(c=>c.predicted?.rightM)),
    predictionRightM:stats(candidates.map(c=>c.prediction?.lateralM ?? (c.prediction?.status==='lead-not-applied' ? 0 : null))),
  };
  const side = value => value>tolerance ? 'right' : value< -tolerance ? 'left' : 'center';
  const agreesInSide = stat => stat?.n===candidates.length && side(stat.min)===side(stat.max);
  const stages = new Set(candidates.map(candidate=>candidate.stage));
  const canBound = candidates.every(c=>c.targetAnglesAgree && c.base && c.predicted &&
    ['lead-reconstructed','lead-not-applied'].includes(c.prediction?.status)) && stages.size===1 &&
    Object.values(bounds).every(agreesInSide) && new Set(candidates.map(c=>c.prediction.status)).size===1;
  return { sight:{ ...context,status:canBound ? 'bounded-sight-evidence' : 'divergent-sight-evidence',count:tied.length,
    distinct:candidates.length,bounds,currentHeadDeltaRadians,
    possibleStages:countBy(candidates.map(c=>c.stage)),candidates:candidates.slice(0,4).map(candidate=>({
      sequences:candidate.sequences.slice(0,4),count:candidate.count,target:candidate.sample.target,action:candidate.sample.action,
      state:candidate.sample.state,targetAnglesAgree:candidate.targetAnglesAgree,baseRightM:candidate.base?.rightM ?? null,
      predictedRightM:candidate.predicted?.rightM ?? null,prediction:candidate.prediction,stage:candidate.stage,
    })) },base:null,predicted:null,firstObservedOffset:canBound ? stages.values().next().value : noCandidate };
}

function pairedShot(native,aim,bullet,trial,sightTrace,probe,options) {
  const launch = bullet.launch;
  const root = launch.targetRoot;
  const command = ['x','y','z'].map(axis=>trial.pose?.[axis]);
  const plane = targetPlane(native.origin,root,launch.targetBody ?? undefined);
  if (!plane) return { status:'unprojectable-target-plane' };
  const association = sightAssociation(sightTrace.streams.sight,native,trial.proxy.id,options.sightAgeMs);
  const params = native.branch!=='unobserved';
  const commandLateral = point(command) ? plane.lateral(root,command) : null;
  const spineLateral = launch.targetBody ? plane.lateral(launch.targetBody,root) : null;
  const pre = plane.ray(native.origin,native.pre);
  const { sight,base,predicted,firstObservedOffset } = assessSight(association,native,trial.proxy.id,plane,pre,options.referenceMeters);
  const sample = sight.sample;
  const targetHeadRay = params ? headRay(native.targetAngles) : null;
  const currentHeadRay = params ? headRay(native.currentAngles) : null;
  const chain = {
    base,predicted,
    aimHead:params ? plane.ray(native.eye,targetHeadRay) : null,
    currentHead:params ? plane.ray(native.eye,currentHeadRay) : null,
    eye:params ? plane.ray(native.eye,native.eyeDirection) : null,
    returned:params ? plane.ray(native.returnedOrigin,native.returnedDirection) : null,
    pre,post:plane.ray(aim.origin,aim.launch),
  };
  return { status:'paired',at:native.at,frame:native.frame,shotSequence:native.seq,aimSequence:aim.seq,branch:native.branch,
    engineEnemy:native.enemy,weapon:native.weapon,bullet:native.bullet,paramsAt:native.paramsAt,paramsFrame:native.paramsFrame,
    burstStart:native.burstStart,shotNumber:native.shotNumber,reference:plane.reference,chain,
    preOrigin:native.origin,preDirection:native.pre,postDirection:aim.launch,returnedOrigin:params ? native.returnedOrigin : null,
    returnedDirection:params ? native.returnedDirection : null,eyeOrigin:params ? native.eye : null,
    headAngles:params ? { current:native.currentAngles,target:native.targetAngles } : null,
    fireDirectionDegrees:params && length(native.pre)>1e-8 ? {
      preToCurrentHead:angle(native.pre,currentHeadRay)*180/Math.PI,
      preToTargetHead:angle(native.pre,targetHeadRay)*180/Math.PI,
      currentToTargetHead:angle(currentHeadRay,targetHeadRay)*180/Math.PI,
    } : null,
    dispersionRadians:aim.dispersion,sight,firstObservedOffset,
    root:{ observed:root,commanded:point(command) ? command : null,spine:launch.targetBody ?? null,
      fromCommandRightM:commandLateral,
      fromCommandDistanceM:point(command) ? length(delta(root,command)) : null,
      fromSightRightM:sample ? plane.lateral(root,sample.root) : null,
      spineFromRootRightM:spineLateral,
      preRightOfCommandOnNativePlaneM:commandLateral!==null && chain.pre ? chain.pre.rightM+commandLateral+(spineLateral ?? 0) : null },
    changesRightM:{
      sightPrediction:chain.base && chain.predicted ? chain.predicted.rightM-chain.base.rightM : null,
      sightToFire:chain.predicted && chain.pre ? chain.pre.rightM-chain.predicted.rightM : null,
      returnedToBullet:chain.returned && chain.pre ? chain.pre.rightM-chain.returned.rightM : null,
      dispersion:chain.pre && chain.post ? chain.post.rightM-chain.pre.rightM : null,
    },pose:poseContext(probe,sightTrace.streams.pose,bullet,native,root,plane,trial.proxy.id,options.poseAgeMs) };
}

function coveragePose(probe) {
  const { source,epoch,epochChecked,summaryChecked,summaryMatch,summary,reportError } = probe;
  return { source,epoch,epochChecked,summaryChecked,summaryMatch,reportError,...(summary && {
    sealed:!!summary.reason,stopReason:summary.reason ?? null,samples:summary.samples,corrections:summary.correctionCount,
    unmatched:summary.unmatched,offCommandImmediately:summary.offCommandImmediately,
    maxBetweenCorrectionDrift:summary.maxBetweenCorrectionDrift,driftingBetweenCorrectionSamples:summary.driftingBetweenCorrectionSamples,
  }) };
}

export function analyzeGunmanSight({ sightLog,aimLog=sightLog,report,range,repeat,proxyPoseText,poseEpoch,
  sightAgeMs=120,poseAgeMs=120,referenceMeters=0.3 }={}) {
  assert([sightAgeMs,poseAgeMs].every(n=>Number.isSafeInteger(n) && n>=1 && n<=1000) &&
    finite(referenceMeters) && referenceMeters>0 && referenceMeters<=5,'Invalid gunman sight analysis options');
  assert(poseEpoch===undefined || (/^\d{29}$/.test(poseEpoch) && proxyPoseText!==undefined),'A pose epoch requires the raw pose trace');
  const { trial,cameraMin } = selectGunmanAimTrial(report,{ range,repeat });
  const comparison = compareGunmanAimTrace(aimLog,{ trial,cameraMin,referenceMeters });
  const sightTrace = parseGunmanSightTrace(sightLog);
  const aimTrace = parseWorkerAimTrace(aimLog);
  if (sightTrace.pid!==null && aimTrace.pid!==null && sightTrace.pid!==aimTrace.pid)
    throw Error('Sight and aim traces are from different worker processes');
  const probe = readPoseEvidence(trial,proxyPoseText,poseEpoch);
  const nativeIndex = indexRows(sightTrace.streams.shot,s=>nativeKey(s.shooter,s.weapon,s.bullet,s.at));
  const nativeIds = new Set(sightTrace.streams.shot.map(s=>`${s.shooter}:${s.weapon}:${s.bullet}`));
  const aimIndex = indexRows(aimTrace.shots,s=>nativeKey(s.parent,s.weapon,s.bullet,s.at));
  const bySerial = indexRows(trial.bullets,b=>b.serial);
  const options = { referenceMeters,sightAgeMs,poseAgeMs };
  const shots = comparison.shots.map(shot=>{
    const status = { serial:shot.serial,weapon:shot.weaponId,bullet:shot.bulletId,proxyImpactSerials:shot.proxyImpactSerials,
      aimOnly:{ before:shot.before,after:shot.after,pattern:shot.pattern } };
    const bullet = bySerial.get(shot.serial);
    if (!bullet) return { ...status,status:'ambiguous-report-serial' };
    const key = nativeKey(trial.engineId,shot.weaponId,shot.bulletId,bullet.at);
    const sight = nativeIndex.get(key), aim = aimIndex.get(key);
    if (sight===null) return { ...status,status:'ambiguous-native-shot' };
    if (!sight) return { ...status,status:nativeIds.has(`${trial.engineId}:${shot.weaponId}:${shot.bulletId}`) ?
      'sight-shot-clock-mismatch' : 'missing-native-shot' };
    if (!aim || !closeVector(sight.origin,aim.origin) || !closeVector(sight.pre,aim.pre))
      return { ...status,status:'sight-aim-ray-mismatch' };
    return { ...status,...pairedShot(sight,aim,bullet,trial,sightTrace,probe,options) };
  });
  const paired = shots.filter(row=>row.status==='paired');
  const survey = rows=>({ count:rows.length,
    preRightM:stats(rows.map(row=>row.chain.pre?.rightM)),predictionShiftRightM:stats(rows.map(row=>row.changesRightM.sightPrediction)),
    sightToFireRightM:stats(rows.map(row=>row.changesRightM.sightToFire)),proxyFromCommandRightM:stats(rows.map(row=>row.root.fromCommandRightM)),
    firstObservedOffset:countBy(rows.map(row=>row.firstObservedOffset)) });
  return { version:1,range:trial.range,repeat:trial.repeat ?? null,shooter:trial.engineId,proxy:trial.proxy.id,cameraMin,
    pid:sightTrace.pid ?? aimTrace.pid,options,trace:{ sightPresent:sightTrace.pid!==null,aimPresent:aimTrace.pid!==null,
      aimIncomplete:comparison.incompleteTrace,aimCapReached:comparison.capReached,projectileGaps:comparison.projectileGaps,
      projectilesTruncated:trial.projectilesTruncated===true,streams:sightTrace.coverage },proxyPose:coveragePose(probe),
    counts:{ eligible:comparison.shots.length+comparison.unresolved.length,aimMatched:comparison.shots.length,
      joint:paired.length,shotStatus:countBy(shots.map(row=>row.status)),sightStatus:countBy(paired.map(row=>row.sight.status)) },
    summaries:{ ...Object.fromEntries(['spine','root'].map(reference=>[reference,survey(paired.filter(row=>row.reference===reference))])) },
    aimUnresolved:comparison.unresolved,shots };
}

function read(path,max) {
  const info=lstatSync(path);
  assert(info.isFile() && info.size<=max,'Use a bounded regular evidence file');
  return readFileSync(path,'utf8');
}

if (import.meta.main) {
  try {
    const { positionals:[log,report,...extra],values }=parseArgs({ allowPositionals:true,options:{
      range:{ type:'string' },repeat:{ type:'string' },'aim-log':{ type:'string' },'proxy-pose':{ type:'string' },
      'pose-epoch':{ type:'string' },'sight-age-ms':{ type:'string' },'pose-age-ms':{ type:'string' },'reference-meters':{ type:'string' },
    } });
    if (!log || !report || extra.length) throw Error('Usage: node harness/gunman-sight-analysis.mjs LOG RANGE_REPORT [--range N --repeat N --proxy-pose FILE]');
    const numeric = name=>values[name]===undefined ? undefined : Number(values[name]);
    const evidence=analyzeGunmanSight({ sightLog:read(log,maxEngineLog),report:JSON.parse(read(report,16*1024*1024)),
      ...(values['aim-log'] && { aimLog:read(values['aim-log'],maxEngineLog) }),
      ...(values['proxy-pose'] && { proxyPoseText:read(values['proxy-pose'],maxPoseBytes) }),
      poseEpoch:values['pose-epoch'],range:numeric('range'),repeat:numeric('repeat'),referenceMeters:numeric('reference-meters'),
      sightAgeMs:numeric('sight-age-ms'),poseAgeMs:numeric('pose-age-ms') });
    console.log(JSON.stringify(evidence,null,2));
    if (!evidence.counts.joint) process.exitCode=2;
  } catch (error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
