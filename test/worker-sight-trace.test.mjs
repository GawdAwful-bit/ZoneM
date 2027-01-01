import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,unlinkSync,writeFileSync } from 'node:fs';
import { dirname,join,relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sourcePath as detailSource,workerDetailGraphics } from '../harness/worker-detail-graphics-patch.mjs';
import { aimTraceSources,marker as aimMarker,workerAimTrace } from '../native/worker-aim-trace.mjs';
import { enginePin,workerMode,workerSources } from '../native/worker-mode.mjs';
import { offscreenSources,workerOffscreen } from '../native/worker-offscreen.mjs';
import { marker,sightTraceHeader,sightTraceLimits,sightTraceSources,workerSightTrace } from '../native/worker-sight-trace.mjs';
import { softwareSources,workerSoftware } from '../native/worker-software.mjs';

const reference = fileURLToPath(new URL('../.local/engine9',import.meta.url));
const scratch = fileURLToPath(new URL('../.local/temp98',import.meta.url));
const git = (root,...args)=>execFileSync('git',['--no-replace-objects','--no-lazy-fetch','-C',root,...args],
  { stdio:['ignore','pipe','pipe'],windowsHide:true }).toString('latin1');
const paths = [...new Set([...workerSources,...softwareSources,...offscreenSources,...aimTraceSources,detailSource,...sightTraceSources])];
const lf = bytes=>bytes.replaceAll('\r\n','\n');

function fixture(t) {
  mkdirSync(scratch,{ recursive:true });
  const temp = realpathSync.native(scratch);
  const root = mkdtempSync(join(temp,'zonem-sight-test-'));
  t.after(()=>{
    const path = realpathSync.native(root);
    assert.match(relative(temp,path),/^zonem-sight-test-[a-zA-Z0-9]+$/);
    rmSync(path,{ recursive:true,force:true,maxRetries:2 });
  });
  git(root,'init','-q');
  const objects = git(reference,'rev-parse','--path-format=absolute','--git-path','objects').trim();
  writeFileSync(join(root,'.git','objects','info','alternates'),objects+'\n');
  git(root,'update-ref','--no-deref','HEAD',enginePin);
  for (const path of paths) {
    const target = join(root,path);
    mkdirSync(dirname(target),{ recursive:true });
    writeFileSync(target,lf(git(reference,'show',`${enginePin}:${path}`)).replaceAll('\n','\r\n'),'latin1');
  }
  return { root,read:path=>readFileSync(join(root,path),'latin1') };
}

test('patches only a private exact checkout with both prerequisites and preserves the existing aim trace',
  { skip:!existsSync(reference) },t=>{
    const { root,read } = fixture(t);
    assert.throws(()=>workerSightTrace(reference,{ apply:true }),/read-only/);
    assert.throws(()=>workerSightTrace(root),/experimental worker patch first/);
    workerMode(root,{ apply:true });
    workerSoftware(root,{ apply:true });
    workerOffscreen(root,{ apply:true });
    workerDetailGraphics(root,{ apply:true });
    assert.throws(()=>workerSightTrace(root),/aim trace and detail graphics stack/);
    workerAimTrace(root,{ apply:true });
    const originals = new Map(paths.map(path=>[path,read(path)]));
    const expected = { pin:enginePin,files:[...sightTraceSources,sightTraceHeader],applied:false };
    assert.deepEqual(workerSightTrace(root),expected);
    assert(!existsSync(join(root,sightTraceHeader)));
    for (const path of paths) assert.equal(read(path),originals.get(path));

    const last = sightTraceSources.at(-1);
    const target = join(root,last), alias = join(root,'alias.cpp');
    linkSync(target,alias);
    assert.throws(()=>workerSightTrace(root,{ apply:true }),/Unsafe/);
    unlinkSync(alias);
    writeFileSync(target,originals.get(last)+'\r\n// drift','latin1');
    assert.throws(()=>workerSightTrace(root,{ apply:true }),/differs/);
    assert.equal(read(sightTraceSources[0]),originals.get(sightTraceSources[0]));
    assert(!existsSync(join(root,sightTraceHeader)));
    writeFileSync(target,originals.get(last),'latin1');
    writeFileSync(join(root,detailSource),originals.get(detailSource)+'\r\n// drift','latin1');
    assert.throws(()=>workerSightTrace(root,{ apply:true }),/DetailManager.cpp/);
    writeFileSync(join(root,detailSource),originals.get(detailSource),'latin1');
    assert.deepEqual(workerSightTrace(root,{ apply:true }),{ ...expected,applied:true });
    assert.throws(()=>workerSightTrace(root,{ apply:true }),/header already exists/);
    for (const path of paths.filter(path=>!sightTraceSources.includes(path))) assert.equal(read(path),originals.get(path));
    for (const path of expected.files) assert.doesNotMatch(read(path),/(?<!\r)\n/);

    const [sight,fire,weapon,shooting,pose,header] = expected.files.map(path=>lf(read(path)));
    assert.match(header,/!IsZoneMWorkerMode\(\) \|\| GetEnvironmentVariableW\(L"ZONEM_WORKER_SIGHT_TRACE"/);
    assert.match(header,/id == Settings\(\)\.shooter && IsGameTypeSingle\(\)/);
    assert.match(header,/ReadId\(L"ZONEM_WORKER_SIGHT_SHOOTER", 0\)/);
    assert.match(header,/Settings\(\)\.target != noObject && target != Settings\(\)\.target/);
    assert.match(header,/inline thread_local FireParams\* activeParams = nullptr/);
    assert.match(header,/inline thread_local const ShotScope\* activeShot = nullptr/);
    assert.match(header,/while \(value <= limit\)[\s\S]+compare_exchange_weak[\s\S]+limit %lu %s %u/);
    for (const [kind,cap] of Object.entries(sightTraceLimits)) assert(header.includes(`Reserve<${cap}>(count, "${kind}")`));
    for (const [kind,count] of Object.entries({ sight:36,shot:35,pose:14 })) {
      const first = header.indexOf(`Msg("${marker} ${enginePin} ${kind} `);
      assert(first>=0);
      const format = header.slice(first,header.indexOf('GetCurrentProcessId()',first));
      assert.equal([...format.matchAll(/%lu|%[uds]|%\.9g/g)].length,count,`${kind} format fields`);
      assert(format.length<4096);
    }
    assert.match(sight,/ps_Element\(count - i\);\s+if \(trace.sequence\)[\s\S]+trace.previous = previous_position.vPosition;[\s\S]+trace.current = current_position.vPosition;[\s\S]+m_vector3d\.mad\(velocity, predict_time\);\s+if \(trace.sequence\) trace.horizon = predict_time;/);
    assert.match(sight,/m_vector3d = m_object->sight\(\).object_position\(\);\s+if \(trace.sequence\) trace.base = m_vector3d;\s+logSight\(false\);\s+return;/);
    assert.match(sight,/execute_position\(m_object->eye_matrix.c\);\s+logSight\(true\);/);
    const fireBlock = fire.slice(fire.indexOf('void CAI_Stalker::g_fireParams'),fire.indexOf('void CAI_Stalker::g_WeaponBones'));
    assert.equal([...fireBlock.matchAll(/sniper_fire_mode\(\)/g)].length,3);
    assert.match(fireBlock,/D = weapon->get_LastFD\(\);\s+VERIFY[^\n]+\s+recordSightParams\(sniper \? "animation-sniper" : "animation-last"\);/);
    assert.match(fireBlock,/sample->origin = P;\s+sample->direction = D;\s+sample->eye = eye_matrix.c;\s+sample->eyeDirection = eye_matrix.k;/);
    assert.match(weapon,/ZoneMWorkerSight::ParamsScope capture\(traceParams\);\s+E->g_fireParams\(this, p1, d\);/);
    assert.match(weapon,/ShotScope sightShot\([^\n]+\);\s+if \(m_iShotNum > m_iBaseDispersionedBulletsCount\)\s+FireTrace\(p1, d\);\s+else\s+FireTrace\(m_vStartPos, m_vStartDir\);\s+}\s+if \(bMisfire\)/);
    assert.match(shooting,/traceAim = shot_dir;[\s\S]+random_dir\(dir, shot_dir, fire_disp\);[\s\S]+\(traceSequence \|\| sightSequence\) \? &tracedBulletId : nullptr\);\s+if \(sightSequence\)\s+ZoneMWorkerSight::LogShot/);
    assert(shooting.includes(`${aimMarker} ${enginePin} shot`));
    assert.match(pose,/BeginPose\(obj->ID\(\)\);\s+const Fvector sightBefore[^;]+;[\s\S]+obj->ForceTransform\(F\);\s+if \(sightPose\) ZoneMWorkerSight::LogPose/);
  });
