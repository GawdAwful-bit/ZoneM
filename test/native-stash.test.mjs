import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { runNativeStash } from '../harness/native-stash.mjs';

function fixture(t, { loseNativeOnRestart = false } = {}) {
  const workspace = realpathSync(process.cwd());
  const temp = mkdtempSync(join(workspace,'.native-stash-test-'));
  assert.equal(dirname(realpathSync(temp)),workspace);
  t.after(() => rmSync(temp,{recursive:true,force:true}));
  const source = join(temp,'source');
  const destination = join(temp,'worker');
  mkdirSync(source);
  const marker = join(source,'source-evidence');
  writeFileSync(marker,'untouched');
  const entries = [];
  const published = join(destination,'appdata','zonem_saves','zonem-l01_escape.json');
  const readManifest = () => JSON.parse(readFileSync(published,'utf8'));
  let bootCount = 0, generation = 0;

  return {
    options:{source,destination,live:true}, entries, destination, marker,
    deps:{
      progress:() => {},
      provision(input,root) {
        assert.equal(input,source);
        assert.equal(root,destination);
        mkdirSync(join(root,'appdata','zonem_saves'),{recursive:true});
        entries.push('provision');
        return root;
      },
      stage(root,options) {
        assert.equal(options.disposable,true);
        const file = join(root,'staged');
        writeFileSync(file,'probe',{flag:'wx'});
        entries.push('stage');
        return () => { unlinkSync(file); entries.push('unstage'); };
      },
      async start(root,options) {
        assert.deepEqual(options,{level:'l01_escape',persist:true});
        assert.ok(existsSync(join(root,'staged')));
        const boot = ++bootCount;
        const saves = dirname(published);
        const child = {pid:10+boot,exitCode:null,signalCode:null};
        const restore = boot === 1 || loseNativeOnRestart ? [] :
          JSON.parse(readFileSync(join(saves,readManifest().stem+'.scoc'),'utf8'));
        const native = new Map(restore);
        entries.push('boot '+boot);

        function snapshot() {
          const stem = 'zonem_l01_escape_' + (++generation).toString(16).padStart(32,'0');
          function write(extension,data) {
            writeFileSync(join(saves,stem+extension),data);
            return {size:Buffer.byteLength(data),sha256:createHash('sha256').update(data).digest('hex')};
          }
          const main = write('.scop','fake native save ' + stem);
          const companion = write('.scoc',JSON.stringify([...native]));
          const previous = existsSync(published) ? readManifest() : undefined;
          if (previous) delete previous.previous;
          writeFileSync(published,JSON.stringify({version:1,level:options.level,stem,...main,companion,previous}));
          entries.push('save ' + generation);
          return {stem};
        }

        return {
          boot,child,native, snapshot,
          async stop() { snapshot(); child.exitCode = 0; entries.push('stop '+boot); },
        };
      },
      async ready(host) { return {seq:2,nearby:2,boot:host.boot}; },
      openChannel(host,options) {
        assert.equal(options.level,'l01_escape');
        const flag = join(destination,'channel');
        writeFileSync(flag,String(host.boot),{flag:'wx'});
        return {
          async send(op,{containerId,position}) {
            entries.push(op+' '+host.boot);
            if (op === 'probe') return {status:'anchor',position:{...position}};
            if (op === 'create' && !host.native.has(containerId))
              host.native.set(containerId,{status:'ready',nativeId:321,position,items:[]});
            return host.native.get(containerId) ?? {status:'missing'};
          },
          async snapshot() { return host.snapshot(); },
          async close() { unlinkSync(flag); entries.push('close '+host.boot); },
        };
      },
    },
  };
}

test('requires opt-in and a new destination outside the source before provisioning', async (t) => {
  const f = fixture(t);
  await assert.rejects(runNativeStash({...f.options,live:false},f.deps),/Usage/);
  await assert.rejects(runNativeStash({...f.options,destination:f.options.source},f.deps),/outside/);
  await assert.rejects(runNativeStash({...f.options,destination:join(f.options.source,'nested')},f.deps),/outside/);
  mkdirSync(f.destination);
  await assert.rejects(runNativeStash(f.options,f.deps),/new disposable/);
  assert.deepEqual(f.entries,[]);
});

test('reopens the isolated world and worker, retains evidence and never creates again on replay', async (t) => {
  const f = fixture(t);
  const report = await runNativeStash(f.options,f.deps);
  assert.equal(report.ok,true);
  assert.equal(report.checks.length,6);
  assert.equal(report.placement.container.containerId,report.restored.container.containerId);
  assert.equal(report.restartSave.previous,report.liveSave.stem);
  assert.deepEqual(report.workerPids,[11,12]);
  assert.deepEqual(f.entries,[
    'provision','stage','boot 1','probe 1','create 1','save 1','save 2','inspect 1','inspect 1','inspect 1',
    'close 1','save 3','stop 1','boot 2','inspect 2','inspect 2','close 2','save 4','stop 2','unstage',
  ]);
  assert.equal(readFileSync(f.marker,'utf8'),'untouched');
  assert.ok(existsSync(join(f.destination,'native-stash.sqlite')));
  assert.deepEqual(JSON.parse(readFileSync(join(f.destination,'native-stash-report.json'),'utf8')),report);
});

test('a missing native stash after restart fails closed and cleans both workers', async (t) => {
  const f = fixture(t,{loseNativeOnRestart:true});
  await assert.rejects(runNativeStash(f.options,f.deps),{code:'STASH_NATIVE_MISSING'});
  assert.deepEqual(f.entries.slice(-4),['close 2','save 4','stop 2','unstage']);
  assert.equal(f.entries.includes('create 2'),false);
  assert.equal(existsSync(join(f.destination,'channel')),false);
  const report = JSON.parse(readFileSync(join(f.destination,'native-stash-report.json'),'utf8'));
  assert.equal(report.ok,false);
  assert.equal(report.error,'STASH_NATIVE_MISSING');
});
