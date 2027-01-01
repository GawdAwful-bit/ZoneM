import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createMixedNpcWalkTrace, mixedWalkTraceWindowMs,
  validateMixedNpcWalkTrace } from '../harness/npc-walk-trace-mixed.mjs';

const firstMarker='{"v":1,"type":"steady-start","phase":"steady","elapsedMs":5200}';
const stockAliases=[
  '$app_data_root$ = true| false| $fs_root$| appdata\\',
  '$game_data$ = true| true| $fs_root$| gamedata\\',
  '$game_scripts$ = true| false| $game_data$| scripts\\','',
].join('\n');
const nativeTrace=[
  'ZMWALK1 30000 4',
  'I 0 1 s 1 0.00000 0.00000',
  'I 200 1 s 1 0.20000 0.00000',
  'F 220 1 0.01000 0.00000 0.01000 0.00000',
  'F 260 1 0.08000 0.00000 0.08000 0.00000',
  'F 300 1 0.15000 0.00000 0.15000 0.00000',
  'F 340 1 0.20000 0.00000 0.20000 0.00000',
  'I 400 1 s 1 0.40000 0.00000',
  'END complete','',
].join('\n');

async function eventually(predicate) {
  const until=performance.now()+4500;
  for (;;) {
    if (predicate()) return;
    assert.ok(performance.now()<until,'Missing NPC walk fixture transition');
    await wait(20);
  }
}

function fixture(t) {
  const game=mkdtempSync(join(realpathSync.native(tmpdir()),'zonem-mixed-walk-'));
  const mailbox=join(game,'appdata','zonem');
  const scripts=join(game,'gamedata','scripts');
  const log=join(game,'mixed-soak.ndjson');
  const output=join(game,'alpha-npc-walk-trace.txt');
  const flag=join(mailbox,'npc-walk-trace.flag');
  mkdirSync(mailbox,{recursive:true});
  mkdirSync(scripts,{recursive:true});
  writeFileSync(join(game,'fsgame.ltx'),stockAliases);
  writeFileSync(join(scripts,'zonem_render.script'),'existing renderer');
  const probe=createMixedNpcWalkTrace(game,{disposable:true,log,output});
  t.after(async()=>{
    await probe.finish();
    probe.cleanup();
    rmSync(game,{recursive:true,force:true});
  });
  return {probe,log,output,flag,scripts,mailbox,
    armed() {
      assert.ok(!['staging-failed','failed','cancelled'].includes(probe.report.status),
        probe.report.error ?? 'The NPC walk fixture failed before arming');
      return existsSync(flag) && readFileSync(flag,'utf8').endsWith('\n');
    },
    connect() {
      writeFileSync(join(mailbox,'replica.txt'),'client');
      writeFileSync(join(mailbox,'link.txt'),'online');
      writeFileSync(join(mailbox,'scene.txt'),'00000000-0000-4000-8000-000000000001 0 0 0 0\n');
    },
    raw() {
      const run=readFileSync(flag,'utf8').split(' ')[1];
      return join(mailbox,'npc-walk-trace-'+run+'.txt');
    },
  };
}

test('validates the requested mixed run and rejects early scheduled interruptions', async () => {
  const target={native:true,mixed:'32',durationMs:420000,zoneAtMs:[84000,168000,252000,336000],restart:true};
  assert.equal(mixedWalkTraceWindowMs,46000);
  validateMixedNpcWalkTrace(target);
  assert.throws(()=>validateMixedNpcWalkTrace({...target,mixed:false}),/with --native and --mixed/);
  assert.throws(()=>validateMixedNpcWalkTrace({...target,native:false}),/with --native and --mixed/);
  assert.throws(()=>validateMixedNpcWalkTrace({...target,durationMs:90000,zoneAtMs:[]}),/46 seconds/);
  assert.throws(()=>validateMixedNpcWalkTrace({...target,zoneAtMs:[45000]}),/46 seconds/);
  const playtest=fileURLToPath(new URL('../harness/playtest.mjs',import.meta.url));
  await assert.rejects(promisify(execFile)(process.execPath,[playtest,'--alpha','unused-a','--bravo','unused-b',
    '--server','unused-server','--native','--lag','--mixed','32','--mixed-seconds','40','--walk-trace']),
  error=>error.code===1 && error.stderr.includes('at least 46 seconds'));
});

test('arms only after a complete steady marker and archives anonymous native evidence', async t => {
  const fx=fixture(t);
  fx.probe.stage();
  fx.connect();
  fx.probe.start();
  writeFileSync(fx.log,'{"v":1,"type":"sample","phase":"ramp"}\n'+firstMarker);
  await wait(220);
  assert.equal(fx.probe.report.status,'waiting-for-steady');
  assert.equal(existsSync(fx.flag),false);
  appendFileSync(fx.log,'\n');
  await eventually(fx.armed);
  writeFileSync(fx.raw(),nativeTrace);
  await eventually(()=>fx.probe.report.ok);
  assert.equal(fx.probe.report.summary.measuredTracks,1);
  assert.equal(fx.probe.report.trace,'alpha-npc-walk-trace.txt');
  assert.equal(readFileSync(fx.output,'utf8'),nativeTrace);
  await fx.probe.finish();
  fx.probe.cleanup();
  assert.equal(existsSync(fx.flag),false);
  assert.equal(existsSync(join(fx.scripts,'zonem_npc_walk_trace.script')),false);
  assert.equal(readFileSync(join(fx.scripts,'zonem_render.script'),'utf8'),'existing renderer');
});

for (const [kind,terminal] of [['empty','complete'],['incomplete','scope']]) {
  test('records a '+kind+' probe separately from mixed trial completion', async t => {
    const fx=fixture(t);
    fx.probe.stage();
    fx.connect();
    writeFileSync(fx.log,firstMarker+'\n');
    fx.probe.start();
    await eventually(fx.armed);
    writeFileSync(fx.raw(),'ZMWALK1 30000 4\nEND '+terminal+'\n');
    await eventually(()=>fx.probe.report.status===kind);
    assert.equal(fx.probe.report.ok,false);
    assert.equal(fx.probe.report.summary.measuredTracks,0);
    assert.ok(fx.probe.report.error);
    assert.ok(existsSync(fx.output));
  });
}

test('finishing a failed mixed run disarms and later removes only its partial probe', async t => {
  const fx=fixture(t);
  fx.probe.stage();
  fx.connect();
  writeFileSync(fx.log,firstMarker+'\n');
  fx.probe.start();
  await eventually(fx.armed);
  const partial=fx.raw();
  writeFileSync(partial,'ZMWALK1 30000 4\n');
  await fx.probe.finish();
  assert.equal(fx.probe.report.status,'cancelled');
  assert.equal(fx.probe.report.ok,false);
  assert.equal(existsSync(fx.flag),false);
  assert.equal(existsSync(partial),true);
  fx.probe.cleanup();
  assert.equal(existsSync(partial),false);
  assert.ok(existsSync(fx.log));
});

test('malformed capture and missing mixed startup leave explicit optional failures', async t => {
  const neverStarted=fixture(t);
  neverStarted.probe.stage();
  await neverStarted.probe.finish();
  neverStarted.probe.cleanup();
  assert.equal(neverStarted.probe.report.status,'not-captured');
  assert.ok(neverStarted.probe.report.error);

  const fx=fixture(t);
  fx.probe.stage();
  fx.connect();
  writeFileSync(fx.log,firstMarker+'\n');
  fx.probe.start();
  await eventually(fx.armed);
  const partial=fx.raw();
  writeFileSync(partial,'ZMWALK1 30000 4\nbad private fixture\nEND complete\n');
  await eventually(()=>fx.probe.report.status==='failed');
  assert.equal(fx.probe.report.ok,false);
  assert.match(fx.probe.report.error,/NPC walk/);
  assert.doesNotMatch(fx.probe.report.error,/private fixture/);
  assert.equal(existsSync(fx.output),false);
  fx.probe.cleanup();
  assert.equal(existsSync(partial),false);
});
