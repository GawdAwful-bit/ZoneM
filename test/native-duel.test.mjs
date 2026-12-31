import { spawnSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSchedule, copyFixture, parseDuelSample } from '../harness/native-duel.mjs';
import { planEncounters } from '../harness/encounters.mjs';

test('two distant armed patrols must be distinct and have separate lines of sight',()=>{
  const bandit={kind:'s',id:'e1_1',section:'sim_default_bandit_0',held:'wpn_pm',x:1,y:0,z:0,hp:1};
  const soldier={...bandit,id:'e2_1',section:'sim_default_military_2',x:345};
  const map={nearestNode:p=>p,clearShot:()=>true};
  assert.deepEqual(planEncounters([bandit,soldier],map,'patrols').map(group=>group.sources),[[1],[2]]);
  for (const invalid of [{x:130},{held:undefined},{section:'esc_3_16_military_trader'},{hp:0}])
    assert.throws(()=>planEncounters([bandit,{...soldier,...invalid}],map,'patrols'),/No separated/);
});

test('duel copies only a verified checkpoint pair into a fresh worker', t=>{
  const root=mkdtempSync(join(tmpdir(),'zonem-duel-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const source=join(root,'stock'), folder=join('appdata','zonem_saves'), saves=join(source,folder);
  const worker=join(root,'worker'), target=join(worker,folder);
  mkdirSync(saves,{recursive:true});
  mkdirSync(worker);
  const bytes=Buffer.from('test data');
  const fingerprint={size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  const name='zonem-l01_escape.json', stem='zonem_l01_escape_'+'3'.repeat(32);
  const data={version:1,level:'l01_escape',stem,...fingerprint,companion:fingerprint,previous:{old:true}};
  const manifest=join(saves,name);
  writeFileSync(manifest,JSON.stringify({...data,stem:'../invalid'}));
  assert.throws(()=>copyFixture(source,worker),/checkpoint/);
  assert.equal(existsSync(target),false);
  writeFileSync(manifest,JSON.stringify(data));
  for (const ext of ['.scop','.scoc']) writeFileSync(join(saves,stem+ext),bytes);
  writeFileSync(join(saves,'other.scop'),bytes);
  copyFixture(source,worker);
  assert.equal(JSON.parse(readFileSync(join(target,name))).previous,undefined);
  assert.equal(readdirSync(target).length,3);
  assert.deepEqual(JSON.parse(readFileSync(manifest)),data);
  assert.throws(()=>copyFixture(source,worker),/EEXIST/);
  const other=join(root,'other');
  mkdirSync(other);
  writeFileSync(join(saves,stem+'.scoc'),'different data');
  assert.throws(()=>copyFixture(source,other),/checksum/);
  assert.equal(existsSync(join(other,folder,name)),false);
  writeFileSync(join(source,'.zonem-host.lock'),'busy');
  assert.throws(()=>copyFixture(source,other),/stopped/);
});

test('duel requires the requested native mode in the worker log',()=>{
  const peer='* ZoneM worker: peer schedule published';
  const active='* ZoneM worker: multiplayer active-object updates enabled';
  assert.throws(()=>checkSchedule('',{active:true,peers:true}),/either/);
  assert.equal(checkSchedule('',{peers:true}).matched,false);
  assert.equal(checkSchedule(active,{peers:true}).matched,false);
  assert.equal(checkSchedule(peer,{peers:true}).matched,true);
  assert.equal(checkSchedule(active+peer,{peers:true}).matched,false);
  assert.equal(checkSchedule(active,{active:true}).matched,true);
  assert.equal(checkSchedule(peer).matched,false);
  const sample = '* ZoneM worker: peer bones sample anchors=2 camera=15 added=41 duplicates=7';
  assert.throws(()=>checkSchedule(peer,{bones:true}),/with --peers/);
  assert.equal(checkSchedule(peer,{peers:true,bones:true}).matched,false);
  assert.equal(checkSchedule(peer+sample,{peers:true}).matched,false);
  assert.equal(checkSchedule(peer+sample.replace('added=41','added=0'),{peers:true,bones:true}).matched,false);
  const result=checkSchedule(peer+sample,{peers:true,bones:true});
  assert.equal(result.matched,true);
  assert.deepEqual(result.boneSamples,[{anchors:2,camera:15,added:41,duplicates:7}]);
  assert.equal(checkSchedule('').matched,true);
});

test('duel samples match both accepted target positions and require a complete frame',()=>{
  const plan=[{entry:{x:2,y:0,z:0}},{entry:{x:512,y:0,z:0}}];
  const frame='27 1 20 0 0\n2 0 0 377 5 1 1 1 wpn_pm\n512 0 0 501 22 1 0 1 -\nEND\n';
  const sample=parseDuelSample(frame,plan);
  assert.equal(sample.encounters[0].selected,1);
  const focused=parseDuelSample(frame.replace('wpn_pm','1 0 1 -0.43 8.9 wpn_pm'),plan);
  assert.deepEqual(focused.encounters[0], {...sample.encounters[0],hostile:1,remembered:0,clear:1,facing:-0.43,distance:8.9});
  assert.equal(parseDuelSample(frame.replace('wpn_pm','1 0 1 NaN 8.9 wpn_pm'),plan),undefined);
  assert.equal(sample.encounters[1].gvid,22);
  assert.equal(parseDuelSample(frame.slice(0,-1),plan),undefined);
  assert.equal(parseDuelSample(frame,plan.reverse()),undefined);
});

test('sight probe returns stock visibility without counting unrelated objects', async t=>{
  const {Lua}=await import('wasmoon-lua5.1');
  const lua=await Lua.create();
  t.after(()=>lua.global.close());
  lua.ctx.source=readFileSync(new URL('../harness/duel-sight.script',import.meta.url),'utf8');
  await lua.doString(`
    function get_visible_value(n,w,dt,q,l,x) return x end
    assert(loadstring(source))()
    local a,b={id=function() return 1 end},{id=function() return 2 end}
    assert(zonem_track(1,2)==0)
    assert(get_visible_value(nil,nil,0,0,0,2)==2)
    assert(get_visible_value(a,a,1,1,1,5)==5)
    assert(get_visible_value(a,b,1,1,.5,-2)==-2)
    assert(get_visible_value(a,b,1,1,.7,9)==9)
    local calls,positive,light,value=zonem_track(1,2)
    assert(calls==2 and positive==1 and light==.7 and value==9)
    assert(zonem_track(1,5)==0)
  `);
});

test('peer light trials require actual engine sampling on the scheduled worker',()=>{
  const peer='ZoneM worker: peer schedule published';
  const trace=peer+'\nZoneM worker: peer light sampling active';
  const options={peers:true,light:true};
  assert.throws(()=>checkSchedule(trace,{light:true}),/--peers/);
  assert.equal(checkSchedule(peer,options).matched,false);
  assert.equal(checkSchedule(trace,options).matched,true);
  assert.equal(checkSchedule(trace,{peers:true}).matched,false);
});

test('a previous duel report blocks the run before staging or loading geometry', t=>{
  const source=mkdtempSync(join(tmpdir(),'zonem-stale-report-'));
  t.after(()=>rmSync(source,{recursive:true,force:true}));
  const root=join(source,'unused');
  writeFileSync(join(source,'duel.json'),'{"passed":true}');
  const child=spawnSync(process.execPath,['harness/native-duel.mjs','--live','--source',source,
    '--root',root,'--checkpoint',root,'--geometry',root],{encoding:'utf8'});
  assert.equal(child.status,1);
  assert.match(child.stderr,/without a previous duel report/);
  assert.equal(existsSync(root),false);
});
