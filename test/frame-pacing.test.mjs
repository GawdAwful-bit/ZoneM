import test from 'node:test';
import assert from 'node:assert/strict';
import { afterStartup,pacingReport,stagePacing } from '../harness/frame-pacing.mjs';
import { mkdtempSync,mkdirSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('motion pacing counts deliberate plateaus only during sustained movement',()=>{
  const rows=[];
  for(let i=0;i<=80;i++) {
    const x=Math.min(Math.floor(i/10)*.2,1);
    const root=i>=20 && i<=25 ? .4 : i*.02;
    rows.push('f '+i*20,'id s '+x+' 1 '+root+' 1');
  }
  const report=pacingReport(rows.join('\n'));
  assert.equal(report.frameMedianMs,20);
  assert.equal(report.targetP95Ms,200);
  assert.equal(report.segments,4);
  assert.equal(report.stillMs,100);
  assert.equal(report.longestHoldMs,100);
  assert.equal(report.movingMs,800);
  assert.throws(()=>pacingReport('f 0\nid s 1 2 3 4\nid s 1 2 3 4'),/Duplicate/);
  assert.throws(()=>pacingReport('f 1\nid s 1 2 NaN 4'),/Invalid/);
});

test('an idle, missing or teleported actor does not create a moving segment',()=>{
  const report=pacingReport('f 0\nid m 1 0 1 0\nf 200\nid m 1.3 0 1 0\nf 400\nf 600\nid m 1.7 0 1 0\nf 800\nid m 22 0 1 0');
  assert.equal(report.segments,0);
});

test('separate engine startup and a partial batch before scoring steady play',()=>{
  const measurements=['f 0','f 4000',...Array.from({length:120},(_,i)=>'f '+(5000+i*20))].join('\n');
  assert.equal(pacingReport(measurements).frameMaxMs,4000);
  assert.equal(pacingReport(afterStartup(measurements,5)).frameMaxMs,20);
  assert.throws(()=>afterStartup(measurements,measurements.length),/Insufficient/);
});

test('probe never replaces an existing observer',t=>{
  const path=mkdtempSync(join(tmpdir(),'zm-observer-'));
  t.after(()=>rmSync(path,{recursive:true,force:true}));
  mkdirSync(join(path,'gamedata','scripts'),{recursive:true});
  const clear=stagePacing(path);
  assert.throws(()=>stagePacing(path),/EEXIST/);
  clear();
  stagePacing(path)();
});
