import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Lua } from 'wasmoon-lua5.1';
import { stagePacing } from '../harness/frame-pacing.mjs';
import { analyzeNpcWalkTrace, parseNpcWalkTrace } from '../harness/npc-walk-trace-analysis.mjs';
import { captureNpcWalkTrace, removeNpcWalkTrace, stageNpcWalkTrace } from '../harness/npc-walk-trace.mjs';

const generation = '00000000-0000-4000-8000-000000000001';
const stockAliases = [
  '$app_data_root$ = true| false| $fs_root$| appdata\\',
  '$game_data$ = true| true| $fs_root$| gamedata\\',
  '$game_scripts$ = true| false| $game_data$| scripts\\','',
].join('\n');
const trace = [
  'ZMWALK1 5000 1',
  'I 0 1 s 1 0.00000 0.00000',
  'I 200 1 s 1 0.20000 0.00000',
  'F 210 1 0.20000 0.00000 0.20000 0.00000',
  'F 250 1 0.20000 0.00000 0.20000 0.00000',
  'I 280 1 s 1 0.20000 0.00000',
  'F 300 1 0.20000 0.00000 0.20000 0.00000',
  'F 400 1 0.20000 0.00000 0.20000 0.00000',
  'F 450 1 0.20000 0.00000 0.20000 0.00000',
  'I 500 1 s 1 0.40000 0.00000',
  'F 510 1 0.20000 0.00000 0.30000 0.00000',
  'F 560 1 0.20000 0.00000 0.35000 0.00000',
  'F 600 1 0.35000 0.00000 0.40000 0.00000',
  'F 650 1 0.40000 0.00000 0.40000 0.00000',
  'I 700 1 s 1 0.60000 0.00000',
  'I 900 1 s 0 0.80000 0.00000',
  'END complete','',
].join('\n');

test('walking brackets distinguish no distinct input, renderer holds and observed catch-up', () => {
  const result = analyzeNpcWalkTrace(trace);
  assert.equal(result.status,'complete');
  assert.equal(result.measuredTracks,1);
  const [row] = result.tracks;
  assert.deepEqual([row.qualified,row.measuredMs,row.unobservedMs],[2,380,120]);
  assert.deepEqual([row.heldAtTargetMs,row.heldBehindTargetMs,row.heldWithRepeatMs,row.lateAtTargetMs],
    [240,50,170,10]);
  assert.equal(row.longestHoldMs,240);
  assert.deepEqual(row.catchUpMs,{count:2,p95:150,max:150,censored:0});
  assert.equal(row.bodyCarrierGapM.max,0.15);
  assert.equal(row.repeatedTargets,1);
});

test('missing frames are censored and combat or turn windows stay out of walking metrics', () => {
  const missing = trace.replace(/\nF (560|600|650) [^\n]+/g,'');
  const [row] = analyzeNpcWalkTrace(missing).tracks;
  assert.equal(row.unobservedMs,260);
  assert.equal(row.catchUpMs.censored,1);
  assert.equal(row.heldBehindTargetMs,0);
  const turn = trace.replace('I 500 1 s 1 0.40000 0.00000','I 500 1 s 1 0.20000 0.20000');
  assert.equal(analyzeNpcWalkTrace(turn).tracks[0].qualified,0);
  assert.equal(analyzeNpcWalkTrace(trace.replace('I 500 1 s 1','I 500 1 s 0')).measuredTracks,0);
});

test('the parser rejects partial, backwards, out-of-budget and recycled observations', () => {
  for (const invalid of [
    trace.replace('END complete\n','END comp'),
    trace.replace('F 250','F 209'),
    trace.replace('F 250 1','F 250 2'),
    trace.replace('I 900 1 s 0 0.80000 0.00000','X 700 1\nI 900 1 s 0 0.80000 0.00000'),
    trace.replace('I 900','I 6000'),
    trace.replace('F 250 1 0.20000','F 250 1 NaN'),
  ]) assert.throws(() => parseNpcWalkTrace(invalid), /NPC walk/);
});

test('anonymous slots keep observations and gaps independent under mixed input', () => {
  const records=trace.trimEnd().split('\n').slice(1,-1);
  const sparse=records.filter(line=>!/^F (250|300|400|450|560|600|650) /.test(line)).map(line=>{
    const [type,at,,...rest]=line.split(' ');
    if (type==='I') rest[0]='m';
    return [type,+at+5,2,...rest].join(' ');
  });
  const joined=[...records,...sparse].sort((a,b)=>+a.split(' ')[1] - +b.split(' ')[1]);
  const [human,mutant]=analyzeNpcWalkTrace(['ZMWALK1 5000 2',...joined,'END complete',''].join('\n')).tracks;
  assert.deepEqual([human.slot,human.kind,human.measuredMs],[1,'s',380]);
  assert.deepEqual([mutant.slot,mutant.kind,mutant.measuredMs],[2,'m',0]);
  assert.equal(mutant.catchUpMs.count,1);
});

test('the probe wraps the Lua entry points without mutating transforms or exposing IDs', async () => {
  const lua=await Lua.create();
  try {
    lua.ctx.probeSource=readFileSync(new URL('../harness/npc-walk-trace.script',import.meta.url),'utf8');
    lua.ctx.key=generation;
    await lua.doString(String.raw`
      local run=string.rep('a',32)
      local filename='npc-walk-trace-'..run..'.txt'
      local files={
          ['npc-walk-trace.flag']='ZMWALK1 '..run..' '..key..' 5000 2\n',
          ['replica.txt']='client',['link.txt']='online',['scene.txt']=key..' 0 0 0 0\n',
      }
      function getFS() return {update_path=function(_,_,name) return name:sub(7) end} end
      io.open=function(name,mode)
          if mode=='rb' then
              if not files[name] or #files[name]==0 then return end
              return {read=function(_,n) return files[name]:sub(1,n) end,close=function() return true end}
          end
          assert(mode=='ab' and name:match('^npc%-walk%-trace%-%x+%.txt$'))
          return {write=function(_,...) files[name]=(files[name] or '')..table.concat({...});return true end,
              close=function() return true end}
      end
      local roots={position=100,x=100}
      local visible=function() return true end
      local function forbidden() error('unexpected native transform mutation') end
      local body={get_visible=visible,get_transform=function() return {c={x=roots.x,z=97}} end,
          force_update_xform=forbidden,set_position=forbidden}
      local root={get_visible=visible,get_transform=function() return {c={x=roots.position,z=97}} end,
          get_attachment=function(_,name) assert(name=='body');return body end,set_position=forbidden}
      level={get_attachment=function(id) assert(id=='zonem_population_private-id');return root end}
      local accepted,frames=0,0
      zonem_render={
          accept_population=function(rows) accepted=accepted+1;roots.position=rows[1].x end,
          frame=function() frames=frames+1;roots.x=math.min(roots.position,roots.x+0.05) end,
      }
      assert(loadstring(probeSource))()
      on_game_start()
      for now=0,5000,40 do
          if now%200==0 then
              zonem_render.accept_population({{id='private-id',kind='s',model='private-model',
                  section='private-section',x=100+now/1000,y=0,z=97,hp=1,impact=0,attack=0,target='-'}},now)
          end
          zonem_render.frame(now)
      end
      assert(accepted==26 and frames==126)
      output=assert(files[filename])
      assert(not output:find('private',1,true) and not output:find(run,1,true) and not output:find(key,1,true))
      local second=string.rep('b',32)
      files['npc-walk-trace.flag']='ZMWALK1 '..second..' '..key..' 5000 2\n'
      zonem_render.frame(5300)
      files['scene.txt']='00000000-0000-4000-8000-000000000002 0 0 0 0\n'
      zonem_render.frame(5600)
      assert(files['npc-walk-trace-'..second..'.txt']=='ZMWALK1 5000 2\nEND scope\n')
    `);
    const report=analyzeNpcWalkTrace(lua.global.get('output'));
    assert.equal(report.status,'complete');
    assert.equal(report.measuredTracks,1);
    assert.ok(report.tracks[0].visibleSamples>75);
    assert.ok(report.tracks[0].bodyCarrierGapM.max>0);
  } finally { lua.global.close(); }
});

test('the stager waits for an armed capture before supplying disposable fixture data', { timeout: 12000 }, async t => {
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'zonem-npc-walk-'));
  const control=new AbortController();
  let task, removeScratch;
  t.after(async()=>{
    control.abort();
    await task?.catch(()=>{});
    try { removeScratch?.(); }
    finally { rmSync(root,{recursive:true,force:true}); }
  });
  const scripts=join(root,'gamedata','scripts'), mailbox=join(root,'appdata','zonem');
  mkdirSync(scripts,{recursive:true});
  mkdirSync(mailbox,{recursive:true});
  const aliases=join(root,'fsgame.ltx');
  const original=join(scripts,'zonem_render.script');
  writeFileSync(original,'stock renderer');
  writeFileSync(aliases,stockAliases.replace('appdata\\','elsewhere\\'));
  assert.throws(()=>stageNpcWalkTrace(root,{disposable:true}),/stock aliases/);
  writeFileSync(aliases,stockAliases);
  assert.throws(()=>stageNpcWalkTrace(root),/disposable/);
  stageNpcWalkTrace(root,{disposable:true});
  assert.throws(()=>stageNpcWalkTrace(root,{disposable:true}),{code:'EEXIST'});
  for (const [name,text] of [['replica.txt','client'],['link.txt','online'],['scene.txt',generation+' 0 0 0 0\n']])
    writeFileSync(join(mailbox,name),text);
  const armed=Promise.withResolvers();
  task=captureNpcWalkTrace(root,{disposable:true,seconds:5,tracks:1,signal:AbortSignal.any([t.signal,control.signal]),
    onArmed(cleanup) { removeScratch=cleanup; armed.resolve(); },
  });
  await Promise.race([armed.promise,task]);
  const flag=join(mailbox,'npc-walk-trace.flag');
  const run=readFileSync(flag,'utf8').split(' ')[1];
  assert.throws(()=>removeNpcWalkTrace(root,{disposable:true}),/still armed/);
  const output=join(mailbox,'npc-walk-trace-'+run+'.txt');
  writeFileSync(output,trace);
  const {report,data}=await task;
  assert.equal(report.measuredTracks,1);
  assert.equal(data.toString(),trace);
  assert.equal(existsSync(flag),false);
  assert.equal(existsSync(output),false);
  removeNpcWalkTrace(root,{disposable:true});
  assert.equal(readFileSync(original,'utf8'),'stock renderer');
});

test('launcher script verification preserves both staged probes and their boot hooks compose', async t => {
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'zonem-walk-launcher-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const controllerPath=join(root,'controller.mjs');
  writeFileSync(controllerPath,readFileSync(new URL('../launcher/controller.mjs',import.meta.url)));
  const {payloadFiles,verifyGameScripts}=await import(pathToFileURL(controllerPath).href);
  const game=join(root,'Game'), scripts=join(game,'gamedata','scripts');
  mkdirSync(scripts,{recursive:true});
  mkdirSync(join(root,'payload','client','gamedata','scripts'),{recursive:true});
  writeFileSync(join(game,'fsgame.ltx'),stockAliases);
  for (const path of payloadFiles.filter(path=>path.startsWith('client/gamedata/scripts/'))) {
    const bytes=Buffer.from('-- fixture copy for '+path+'\n');
    writeFileSync(join(root,'payload',path),bytes);
    writeFileSync(join(game,path.slice(7)),bytes);
  }
  const stopPacing=stagePacing(game);
  stageNpcWalkTrace(game,{disposable:true});
  assert.doesNotThrow(verifyGameScripts);
  const sources=['zonem_frame_pacing.script','zonem_npc_walk_trace.script'].map(name=>readFileSync(join(scripts,name),'utf8'));
  const lua=await Lua.create();
  try {
    lua.ctx.pacingSource=sources[0];
    lua.ctx.walkSource=sources[1];
    lua.ctx.generation=generation;
    await lua.doString(String.raw`
      local function boot(source)
          local environment=setmetatable({}, {__index=_G})
          local module=assert(loadstring(source))
          setfenv(module,environment)
          module()
          environment.on_game_start()
      end
      for _,order in ipairs({{pacingSource,walkSource},{walkSource,pacingSource}}) do
          local run=string.rep('a',32)
          local trace='npc-walk-trace-'..run..'.txt'
          local files={
              ['pacing.flag']='',
              ['npc-walk-trace.flag']='ZMWALK1 '..run..' '..generation..' 5000 2\n',
              ['replica.txt']='client',['link.txt']='online',['scene.txt']=generation..' 0 0 0 0\n',
          }
          function getFS() return {update_path=function(_,_,name) return name:sub(7) end} end
          io.open=function(name,mode)
              if mode=='rb' then
                  if files[name]==nil then return end
                  return {read=function(_,n) if #files[name]>0 then return files[name]:sub(1,n) end end,
                      close=function() return true end}
              end
              assert(mode=='ab' and (name==trace or name=='pacing.txt'))
              return {write=function(_,...) files[name]=(files[name] or '')..table.concat({...});return true end,
                  close=function() return true end}
          end
          local x,frames,inputs,forced=0,0,0,0
          local function transform() return {c={x=x,z=0}} end
          local function visible() return true end
          local body={get_visible=visible,get_transform=transform,force_update_xform=function() forced=forced+1 end}
          local root={get_visible=visible,get_transform=transform,get_attachment=function() return body end}
          level={get_attachment=function() return root end}
          zonem_render={
              frame=function() frames=frames+1 end,
              accept_population=function(rows) inputs=inputs+1;x=rows[1].x end,
          }
          for _,source in ipairs(order) do boot(source) end
          for now=0,5000,40 do
              if now%200==0 then
                  zonem_render.accept_population({{id='fixture',kind='s',model='fixture',x=now/1000,
                    y=0,z=0,hp=1,target='-'}},now)
              end
              zonem_render.frame(now)
          end
          assert(inputs==26 and frames==126 and forced>0)
          assert(files['pacing.txt']:find('f 0\n',1,true))
          assert(files[trace]:find('\nEND complete\n',1,true))
      end
    `);
  } finally {
    lua.global.close();
    stopPacing();
    removeNpcWalkTrace(game,{disposable:true});
  }
});

test('a redirected Game ancestor or replacement mailbox cannot arm the probe', async t => {
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'zonem-walk-reparse-'));
  const game=join(root,'owned','Game');
  const ancestor=join(root,'redirect');
  const mailbox=join(game,'appdata','zonem');
  const outside=join(root,'other-mailbox');
  t.after(()=>{
    for (const link of [ancestor,mailbox]) if (existsSync(link)) unlinkSync(link);
    rmSync(root,{recursive:true,force:true});
  });
  mkdirSync(join(game,'gamedata','scripts'),{recursive:true});
  mkdirSync(join(game,'appdata'));
  mkdirSync(outside);
  writeFileSync(join(game,'fsgame.ltx'),stockAliases);
  const type=process.platform==='win32' ? 'junction' : 'dir';
  symlinkSync(join(root,'owned'),ancestor,type);
  assert.throws(()=>stageNpcWalkTrace(join(ancestor,'Game'),{disposable:true}),/physical disposable/);

  const gameSpelling=process.platform==='win32' ? game.toUpperCase() : game;
  const capture=stageNpcWalkTrace(gameSpelling,{disposable:true});
  symlinkSync(outside,mailbox,type);
  await assert.rejects(capture({seconds:5,tracks:1}),/physical disposable/);
  assert.equal(existsSync(join(outside,'npc-walk-trace.flag')),false);
});
