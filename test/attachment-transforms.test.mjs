import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {graphBlobs,patchGraph} from '../native/attachment-transforms.mjs';
import {visualOnlyPin} from '../native/visual-only.mjs';

test('only dynamic world packets retain the submission and UI icon cleanup remains independent',
  {skip:!existsSync('.local/engine9/.git')},t=>{
    const temp=mkdtempSync(join(tmpdir(),'zonem-transform-'));
    t.after(()=>rmSync(temp,{recursive:true,force:true,maxRetries:3}));
    const git=(cwd,...args)=>execFileSync('git',['--no-lazy-fetch','-C',cwd,...args],{stdio:['ignore','pipe','pipe']}).toString().trim();
    git(temp,'init');
    const objects=git('.local/engine9','rev-parse','--path-format=absolute','--git-path','objects');
    writeFileSync(join(temp,'.git','objects','info','alternates'),objects+'\n');
    git(temp,'update-ref','--no-deref','HEAD',visualOnlyPin);
    const paths=Object.keys(graphBlobs).map(n=>'src/Layers/xrRender/'+n);
    git(temp,'checkout','HEAD','--',...paths);
    const [header,source]=paths.map(p=>join(temp,p));
    const before=readFileSync(header);
    assert.equal(patchGraph(temp),2);
    const old=readFileSync(source);
    writeFileSync(source,'drift');
    assert.throws(()=>patchGraph(temp,true),/Unexpected/);
    assert.deepEqual(readFileSync(header),before);
    writeFileSync(source,old);
    assert.equal(patchGraph(temp,true),2);
    assert.equal(patchGraph(temp,true),0);
    const graph=readFileSync(source,'utf8');
    assert.equal(graph.split('owned_transforms.push_back').length-1,1);
    assert.equal(graph.split('pVisual, submitted,').length-1,28);
    assert.ok(graph.includes('Fmatrix* icon_transform = &owned_transforms.back()'));
    assert.ok(readFileSync(header,'utf8').includes('matrix_owner = transform.snapshot;'));
  });
