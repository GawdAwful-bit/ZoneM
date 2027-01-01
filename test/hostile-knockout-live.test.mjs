import assert from 'node:assert/strict';
import { existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync } from 'node:fs';
import { dirname,join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { planHostileKnockout,stageHostileKnockout,validHostilePositions,
  validateHostileKnockoutOptions } from '../harness/hostile-knockout-live.mjs';

const clientScript=readFileSync(new URL('../client/gamedata/scripts/zonem.script',import.meta.url),'utf8');
const payload='payload/client/gamedata/scripts/zonem.script', installed='Game/gamedata/scripts/zonem.script';
const write=(dir,path,content='fixture')=>{
  const file=join(dir,path);
  mkdirSync(dirname(file),{recursive:true});
  writeFileSync(file,content);
};

test('hostile knockout requires the isolated native mode and geometry inputs',()=>{
  const args={alpha:'a',bravo:'b',server:'s',worker:'w',geometry:'g',native:true,'hostile-knockout':true};
  assert.doesNotThrow(()=>validateHostileKnockoutOptions({...args,background:true}));
  for (const mode of ['internet','incoming','lethal-actor','lethal-pair','lag','combat','bandit','rejoin'])
    assert.throws(()=>validateHostileKnockoutOptions({...args,[mode]:true}),/alone/);
  for (const input of ['alpha','geometry','worker','native'])
    assert.throws(()=>validateHostileKnockoutOptions({...args,[input]:undefined}),/private/);
});

test('private copies preserve the rescuer and change only the recipient script, with no inherited state',t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'zonem-hostile-stage-')));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const [alpha,bravo,worker,report]=['alpha','bravo','worker','report'].map(name=>join(root,name));
  mkdirSync(report);
  for (const game of [join(alpha,'Game'),join(bravo,'Game'),worker]) {
    write(game,'bin/AnomalyDX11.exe');
    write(game,'db/stock.db');
    write(game,'appdata/savedgames/private.scop');
    write(game,'fsgame.ltx','$app_data_root$ = true | false | $fs_root$ | appdata\\\n');
  }
  for (const source of [alpha,bravo]) {
    for (const script of [payload,installed]) {
      write(source,script,clientScript);
      write(source,script.replace('zonem.script','zonem_render.script'),'renderer');
    }
    write(source,payload.replace('zonem.script','zonem_stash_view.script'),'optional');
    for (const file of ['node.exe','controller.mjs','Servers/invite.json','Profile/key']) write(source,file);
  }
  const options={disposable:true,alpha,bravo,worker,report};
  assert.throws(()=>stageHostileKnockout({...options,disposable:false}),/disposable/);
  assert.throws(()=>stageHostileKnockout({...options,bravo:alpha}),/separate/);
  write(worker,'.zonem-host.lock');
  assert.throws(()=>stageHostileKnockout(options),/stopped/);
  rmSync(join(worker,'.zonem-host.lock'));
  const stage=stageHostileKnockout(options);
  for (const path of stage.paths) {
    assert.equal(readFileSync(join(path,installed.replace('zonem.script','zonem_render.script')),'utf8'),'renderer');
    assert.equal(readFileSync(join(path,payload.replace('zonem.script','zonem_stash_view.script')),'utf8'),'optional');
    assert.equal(existsSync(join(path,installed.replace('zonem.script','zonem_stash_view.script'))),false);
  }
  assert.equal(readFileSync(join(stage.paths[0],installed),'utf8'),clientScript);
  const observer=readFileSync(join(stage.paths[1],installed),'utf8');
  assert.equal(observer,readFileSync(join(stage.paths[1],payload),'utf8'));
  assert.match(observer,/pcall\(hostile_knockout\.submit,t,impact\)\s+db.actor:hit\(impact\)/);
  assert.equal(observer.match(/db\.actor:hit\(impact\)/g).length,1);
  assert.match(observer,new RegExp(stage.nonce));
  for (const original of [alpha,bravo]) assert.equal(readFileSync(join(original,installed),'utf8'),clientScript);
  for (const path of stage.paths) for (const dir of ['Servers','Profile','Game/appdata'])
    assert.equal(existsSync(join(path,dir)),false);
  assert.equal(existsSync(join(stage.worker,'appdata')),false);
  assert.throws(()=>stageHostileKnockout(options),{code:'EEXIST'});
});

test('encounter plan requires stock armed hostility, navigation and a covered teammate within reach',()=>{
  const source={id:'e12_4',kind:'s',hp:1,held:true,section:'sim_default_bandit_2',x:0,y:0,z:0,yaw:0};
  const victim={x:0,y:0,z:6}, helper={x:0,y:0,z:7.8};
  const graph={
    nearestNode(p) {
      return [victim,helper].find(node=>Math.hypot(node.x-p.x,node.z-p.z)<0.3);
    },
    allowsMovement:()=>true, allows:()=>true,
    clearShot:(_from,to)=>to.z===victim.z,
  };
  const plan=planHostileKnockout([{...source,kind:'m'},source],graph);
  assert.equal(plan.source,source);
  assert.equal(plan.victim.level,'l01_escape');
  assert.deepEqual([plan.victim.z,plan.helper.z],[6,7.8]);
  assert.equal(validHostilePositions(source,plan.victim,plan.helper,graph),true);
  assert.equal(planHostileKnockout([{...source,section:'sim_default_stalker_2'}],graph),undefined);
  assert.equal(planHostileKnockout([{...source,held:false}],graph),undefined);
  assert.equal(planHostileKnockout([source],{...graph,clearShot:()=>true}),undefined);
  assert.equal(planHostileKnockout([source],{...graph,allows:()=>false}),undefined);
  assert.equal(validHostilePositions(source,victim,{...helper,z:8.26},graph),false);
});
