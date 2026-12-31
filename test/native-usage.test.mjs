import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { sampleMixedUsage } from '../harness/mixed-usage.mjs';
import { summarizeNativeUsage } from '../harness/native-usage.mjs';

const sample={slot:0,pid:11,started:'2026-02-01T00:00:00Z',cpuMs:125,
  privateBytes:2*1048576,workingSetBytes:1048576,handles:3};
const row=(ms,...samples)=>JSON.stringify({ms,samples,slots:2});
const other={...sample,slot:1,pid:12};
test('native sampler separates restart and PID reuse, sums concurrent peaks and counts gaps',async()=>{
  const restarted={...sample,started:'2026-02-01T00:00:05Z',cpuMs:0,privateBytes:1048576};
  const result=await summarizeNativeUsage([
    row(0,sample,other),row(1000),
    row(2000,{...sample,cpuMs:3125,privateBytes:5*1048576,handles:7}),
    row(3000,restarted,{...other,cpuMs:3125}),
  ]);
  assert.equal(result.complete,2);
  assert.equal(result.peakCompletePrivateMiB,4);
  assert.deepEqual(result.workers.map(w=>[w.slot,w.cores,w.gaps,w.handleChange,w.peakMiB]),
    [[0,1.5,1,4,5],[0,null,0,0,1],[1,1,1,0,2]]);
  assert.equal(JSON.stringify(result).includes('pid'),false);
});
test('invalid or ambiguous observations cannot produce utilization',async()=>{
  for(const trace of [[],[row(0,sample,sample)],[row(1),row(1)],[row(2),row(1)],
    [row(0,{...sample,started:'wrong'})],[row(0,sample),row(1000,{...sample,cpuMs:10})]])
    await assert.rejects(summarizeNativeUsage(trace));
});
test('paired sampler refuses duplicate roots before creating a trace',()=>{
  assert.throws(()=>sampleMixedUsage({roots:['test','TEST'],report:'.',seconds:60}),/Duplicate/);
});

test('paired sampler passes roots as data and stops promptly, even without any games',
  {skip:process.platform!=='win32'}, async t=>{
    const report=mkdtempSync(join(tmpdir(),'zonem-mixed-usage-'));
    t.after(()=>rmSync(report,{recursive:true,force:true}));
    const roots=['alpha \'$','bravo & guest','cordon','garbage'].map(name=>join(report,name));
    for(const dir of roots){
      mkdirSync(join(dir,'bin'),{recursive:true});
      writeFileSync(join(dir,'bin','AnomalyDX11.exe'),'');
    }
    const end=sampleMixedUsage({roots,report,seconds:30});
    const data=await end();
    assert.equal(data.slots,4);
    assert.deepEqual(data.workers,[]);
    assert.throws(()=>sampleMixedUsage({roots,report,seconds:30}),/already exists/);
  });

test('Windows sampler ignores games outside its roots and will not overwrite an existing trace',
  {skip:process.platform!=='win32'},async t=>{
    const root=mkdtempSync(join(tmpdir(),'zonem-native-sampler-'));
    t.after(()=>rmSync(root,{recursive:true,force:true}));
    mkdirSync(join(root,'bin'));
    writeFileSync(join(root,'bin','AnomalyDX11.exe'),'');
    const file=join(root,'sample.ndjson');
    const run=()=>spawnSync('pwsh.exe',['-NoProfile','-NonInteractive','-File',
      'harness/native-usage.ps1','-Roots',root,'-Report',file,'-Seconds','1'],
      {windowsHide:true,encoding:'utf8',timeout:30000});
    const first=run();
    assert.equal(first.status,0,first.stderr);
    const before=readFileSync(file,'utf8');
    const data=await summarizeNativeUsage([before.trim()]);
    assert.deepEqual(data.workers,[]);
    assert.equal(data.peakCompletePrivateMiB,null);
    assert.notEqual(run().status,0);
    assert.equal(readFileSync(file,'utf8'),before);
  });
