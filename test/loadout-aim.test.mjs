import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { compareLoadoutAimPoses, exerciseLoadoutAim, parseLoadoutAim, stageLoadoutAim } from '../harness/loadout-aim.mjs';

const protocol='ZM_LOADOUT_AIM_1', token='1'.repeat(32), peer='alpha';
const mesh=String.raw`dynamics\weapons\wpn_pm\wpn_pm`;
const clips=['norm_torso_1_idle_0','norm_torso_1_aim_0','norm_torso_1_idle_0','cr_torso_1_aim_0'];
const phases=['draw','aim','lower','crouch-aim','stow'];
const options={ run:token,role:'bravo',peer };
const report=(role,run,seq,stage,row)=>[protocol+' '+run+' '+role+' '+seq+' '+stage,row,'END',''].join('\n');

function row(stage,{ frozen=false }={}) {
  const aimed=!frozen && (stage===2 || stage===4);
  const hand=[0.12,aimed ? 1.18 : 1.08,aimed ? 0.41 : 0.29];
  const values=[...hand,hand[0],hand[1],hand[2]+0.09,0,0,1,stage===4 ? 1.1 : 1.45,0.09,0.998];
  return ['drawn',peer,mesh,clips[stage-1],...values.map(v=>v.toFixed(6))].join(' ');
}

test('aim telemetry requires the current run, exact native PM mesh and finite transforms',()=>{
  const text=report('bravo',token,3,2,row(2));
  assert.equal(parseLoadoutAim(text,options).clip,'norm_torso_1_aim_0');
  assert.equal(parseLoadoutAim(text.slice(0,-4),options),undefined);
  assert.equal(parseLoadoutAim(text,{...options,run:'2'.repeat(32)}),undefined);
  assert.throws(()=>parseLoadoutAim(text,{...options,peer:'bravo'}),/telemetry row/);
  assert.throws(()=>parseLoadoutAim(text.replace(mesh,'wpn_other'),options),/telemetry row/);
  assert.throws(()=>parseLoadoutAim(text.replace('0.120000','NaN'),options),/telemetry row/);
  assert.equal(parseLoadoutAim(report('bravo',token,4,5,'hidden'),options).kind,'hidden');
  assert.equal(parseLoadoutAim(report('bravo',token,5,5,'absent alpha'),options).kind,'absent');
});

test('standing and crouched aim must move the measured skeleton and lowering must return',()=>{
  const group=(stage,opts)=>[1,2,3].map(seq=>parseLoadoutAim(report('bravo',token,seq,stage,row(stage,opts)),options));
  assert.ok(compareLoadoutAimPoses(group(1),group(2),group(3),group(4)).crouchDrop>0.3);
  assert.throws(()=>compareLoadoutAimPoses(group(1),group(2,{frozen:true}),group(3),group(4)),/without a distinct/);
  assert.throws(()=>compareLoadoutAimPoses(group(1),group(2),group(1).map(r=>({...r,height:1.45,hand:[3,3,3],gun:[3,3,3]})),
    group(4)),/did not recover/);
  assert.throws(()=>compareLoadoutAimPoses(group(1),group(2),group(3),group(4).map(r=>({...r,height:1.45}))),
    /did not lower/);
});

function fakeGame(root,label,id) {
  const game=join(root,label), scripts=join(game,'gamedata','scripts'), dir=join(game,'appdata','zonem');
  mkdirSync(scripts,{recursive:true});
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(game,'fsgame.ltx'),[
    '$app_data_root$ = true | false | $fs_root$ | appdata',
    '$game_data$ = true | false | $fs_root$ | gamedata',
    '$game_scripts$ = true | false | $game_data$ | scripts',
  ].join('\n'));
  for (const name of ['zonem.script','zonem_render.script']) writeFileSync(join(scripts,name),'-- fixture');
  assert.throws(()=>stageLoadoutAim(game),/disposable/);
  const unstage=stageLoadoutAim(game,{disposable:true});
  for (const [name,value] of [['test.flag',''],['replica.txt','client'],['link.txt','online']])
    writeFileSync(join(dir,name),value);
  assert.throws(()=>stageLoadoutAim(game,{disposable:true}),/before launching/);
  return { id,dir,unstage,welcomes:1,actor:{level:'l01_escape'} };
}

async function simulatePair(fault,verify) {
  const parent=tmpdir();
  const root=mkdtempSync(join(parent,'zonem-aim-probe-'));
  let timer;
  const a=fakeGame(root,'one','alpha'), b=fakeGame(root,'two','bravo');
  let seq=0, maxStage=0, stowFrames=0;
  timer=setInterval(()=>{
    const flag=join(a.dir,'loadout-aim.flag');
    if (!existsSync(flag)) return;
    const run=readFileSync(flag,'utf8').split(' ')[1];
    const stage=phases.reduce((last,_,i)=>existsSync(join(a.dir,'loadout-aim-'+run+'.stage-'+(i+1))) ? i+1 : last,0);
    if (!stage) return;
    maxStage=Math.max(maxStage,stage);
    seq++;
    const aim=stage===2 || stage===4;
    const nativeAim=aim && !(stage===2 && fault==='input');
    const sceneAim=nativeAim && !(stage===2 && fault==='scene');
    const crouch=stage>=4, stowed=stage===5;
    a.native={seq,inventory:{weapon:stowed ? '-' : 'wpn_pm',aim:nativeAim,loaded:stowed ? 0 : 7}};
    b.scene={peers:[{id:'alpha',hp:1,weapon:stowed ? undefined : 'wpn_pm',aim:sceneAim}]};
    b.state={players:[{id:'alpha',flags:crouch ? 1 : 0}]};
    if (stowed) stowFrames++;
    for (const [side,role,data,end] of [
      [a,'alpha',`native 32 ${stowed ? '-' : '32'} ${+nativeAim} ${+crouch} 7`,'clean'],
      [b,'bravo',stowed ? (stowFrames<=2 ? 'hidden' : 'absent alpha') : row(stage===2 && !sceneAim ? 1 : stage),'closed'],
    ]) {
      const restore=existsSync(join(side.dir,'loadout-aim-'+run+'.restore'));
      writeFileSync(join(side.dir,'loadout-aim-'+run+'.report'),report(role,run,seq,stage,restore ? end : data));
    }
  },20);
  try {
    await verify(exerciseLoadoutAim({alpha:a,bravo:b,disposable:true,timeoutMs:1500}),
      ()=>({ maxStage,stowFrames }));
    for (const side of [a,b]) assert.equal(existsSync(join(side.dir,'loadout-aim.flag')),false);
  } finally {
    clearInterval(timer);
    a.unstage();b.unstage();
    if (dirname(root)===parent) rmSync(root,{recursive:true,force:true});
  }
}

test('paired driver requires wire aim and visible geometry and cleans both sidecars',async()=>{
  await simulatePair(undefined,async (run,metrics)=>{
    const evidence=await run;
    assert.equal(metrics().maxStage,5);
    assert.ok(metrics().stowFrames>2);
    assert.equal(evidence.cleanup,true);
    assert.ok(evidence.pose.aimGunMeters>0.1);
    assert.equal(evidence.stages['crouch-aim'].scene.crouch,true);
    assert.equal(evidence.stages.stow.replica[0].kind,'absent');
  });
});

for (const fault of ['input','scene']) {
  test(`aim timeout preserves ${fault} failure evidence before cleanup`,async()=>{
    await simulatePair(fault,async run=>{
      await assert.rejects(run,error=>{
        const prefix='Timed out waiting for native and observed aim ';
        assert.ok(error.message.startsWith(prefix));
        const { observed,last }=JSON.parse(error.message.slice(prefix.length));
        assert.equal(last.native.aim,fault==='scene');
        assert.equal(last.bridge.aim,fault==='scene');
        assert.equal(last.scene.aim,false);
        assert.equal(last.mesh.clip,'norm_torso_1_idle_0');
        assert.deepEqual(observed,fault==='scene' ? ['native','bridge','stance'] : ['stance']);
        assert.deepEqual(last.pending,fault==='scene' ? ['scene','mesh'] : ['native','bridge','scene','mesh']);
        return true;
      });
    });
  });
}

for (const toggle of [false,true]) {
  test(`Lua uses native bindings for ${toggle ? 'toggle' : 'hold'} aim and crouch, and restores the original PM`,async()=>{
    const lua=await Lua.create();
    try {
      lua.ctx.source=readFileSync(new URL('../harness/loadout-aim.script',import.meta.url),'utf8');
      lua.ctx.token=token;
      lua.ctx.toggle=toggle;
      await lua.doString(String.raw`
        local files={['test.flag']='',['replica.txt']='client',['link.txt']='online'}
        files['loadout-aim.flag']='ZM_LOADOUT_AIM_1 '..token..' alpha bravo\n'
        local now,zoom,crouch,active=0,false,false,2
        local presses,releases,holds,callbacks={},{},{},{}
        local function on(key,counts) counts[key]=(counts[key] or 0)+1 end
        key_bindings={kWPN_ZOOM=1,kCROUCH=2}
        function getFS() return {update_path=function(_,_,name) return name:sub(7) end} end
        function bind_to_dik(key) return key+79 end
        function IsMoveState(name) assert(name=='mcCrouch');return crouch end
        function time_global() return now end
        function RegisterScriptCallback(name,fn) callbacks[name]=fn end
        level={name=function() return 'l01_escape' end,
          press_action=function(key)
            on(key,presses)
            if key==80 then if toggle then zoom=not zoom else zoom=true end
            elseif key==81 and toggle then crouch=not crouch end
          end,
          release_action=function(key)
            on(key,releases)
            if not toggle then if key==80 then zoom=false elseif key==81 then crouch=false end end
          end,
          hold_action=function(key) assert(key==81);on(key,holds);if not toggle then crouch=true end end}
        local pm={id=function() return 50 end,section=function() return 'wpn_pm' end,
          is_weapon=function() return true end,cast_Weapon=function(self) return self end,
          IsZoomed=function() return zoom end,get_ammo_in_magazine=function() return 7 end}
        db={actor={id=function() return 10 end,alive=function() return true end,get_current_holder=function() end,
          item_in_slot=function(_,slot) if slot==2 then return pm end end,
          active_item=function() if active==2 then return pm end end,active_slot=function() return active end,
          activate_slot=function(_,slot) assert(slot==0 or slot==2);active=slot;if slot==0 then zoom=false end end}}
        function io.open(path,mode)
          if mode=='rb' then
            if files[path]==nil then return end
            return {read=function(_,n) return files[path]:sub(1,n) end,close=function() return true end}
          end
          files[path]=''
          return {write=function(_,...) files[path]=files[path]..table.concat({...});return true end,close=function() return true end}
        end
        assert(loadstring(source))()
        on_game_start()
        local commands={'draw','aim','lower','crouch-aim','stow'}
        local states={'50 0 0 7','50 1 0 7','50 0 0 7','50 1 1 7','- 0 1 7'}
        local base='loadout-aim-'..token
        for stage,command in ipairs(commands) do
          files[base..'.stage-'..stage]=token..' '..command..'\n'
          for i=1,20 do now=now+45;callbacks.actor_on_update() end
          assert(files[base..'.report']:find('native 50 '..states[stage]..'\n',1,true),files[base..'.report'])
        end
        files[base..'.restore']=token..'\n'
        for i=1,20 do now=now+45;callbacks.actor_on_update() end
        assert(files[base..'.report']:find('\nclean\n',1,true) and active==2 and not zoom and not crouch)
        assert(presses[80]==(toggle and 3 or 2) and presses[81]==(toggle and 2 or 1))
        assert(releases[80]==presses[80] and releases[81]==presses[81] and holds[81]>0)
      `);
    } finally { lua.global.close(); }
  });
}

test('observer Lua reads the actual mounted mesh and body-space pose, and distinguishes hidden from absent',async()=>{
  const lua=await Lua.create();
  try {
    lua.ctx.source=readFileSync(new URL('../harness/loadout-aim.script',import.meta.url),'utf8');
    lua.ctx.token=token;
    lua.ctx.mesh=mesh;
    const observations=[];
    lua.ctx.observe=text=>observations.push(parseLoadoutAim(text,options));
    await lua.doString(String.raw`
      local now,callback=100,nil
      local files={['test.flag']='',['replica.txt']='client',['link.txt']='online',
        ['loadout-aim.flag']='ZM_LOADOUT_AIM_1 '..token..' bravo alpha\n'}
      local base='loadout-aim-'..token
      files[base..'.stage-1']=token..' draw\n'
      function time_global() return now end
      function getFS() return {update_path=function(_,_,name) return name:sub(7) end} end
      function RegisterScriptCallback(name,fn) if name=='actor_on_update' then callback=fn end end
      function io.open(path,mode)
        if mode=='rb' then
          if files[path]==nil then return end
          return {read=function(_,n) return files[path]:sub(1,n) end,close=function() return true end}
        end
        files[path]=''
        return {write=function(_,...) files[path]=files[path]..table.concat({...});return true end,close=function() return true end}
      end
      local function v(x,y,z) return {x=x,y=y,z=z} end
      local function matrix(c) return {c=c,i=v(1,0,0),j=v(0,1,0),k=v(0,0,1)} end
      local noop=function() end
      local shown=true
      local gun={get_model=function() return mesh..'.ogf' end,get_visible=function() return shown end,
        get_parent_bone=function() return 1 end,force_update_xform=noop,
        get_transform=function() return matrix(v(7.12,6.08,9.38)) end}
      local mounted=gun
      local body={get_attachment=function(_,name) assert(name=='zonem_held_gun');return mounted end,
        get_visible=function() return true end,bone_visible=function() return true end,force_update_xform=noop,
        get_transform=function() return matrix(v(7,5,9)) end,
        bone_id=function(_,name)
          return ({bip01_r_finger1=1,bip01_r_finger11=2,bip01_head=3,bip01_l_foot=4})[name]
        end,
        bone_position=function(_,id)
          return ({v(7.12,6.08,9.29),v(7.12,6.08,9.32),v(7,6.45,9),v(7,5,9)})[id]
        end}
      local root={get_attachment=function(_,name) assert(name=='body');return body end,get_visible=function() return true end}
      level={name=function() return 'l01_escape' end,get_attachment=function(name)
        assert(name=='zonem_player_alpha');return root
      end,press_action=function() error('observer must not press action') end}
      db={actor={id=function() return 11 end,alive=function() return true end,get_current_holder=noop}}
      zonem_render={inspect_held=function() return {'alpha wpn_pm 0 0 0 0 0 1 0.09 norm_torso_1_idle_0'} end}
      assert(loadstring(source))()
      on_game_start()
      callback();observe(files[base..'.report'])
      shown=false;now=now+50
      callback();observe(files[base..'.report'])
      mounted=nil;now=now+50
      callback();observe(files[base..'.report'])
    `);
    assert.deepEqual(observations.map(o=>o.kind),['drawn','hidden','absent']);
    assert.deepEqual(observations[0].hand,[0.12,1.08,0.29]);
    assert.deepEqual(observations[0].gun,[0.12,1.08,0.38]);
    assert.equal(observations[0].grip,0.09);
  } finally { lua.global.close(); }
});
