import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { runNativeStashClaim } from '../harness/native-stash-claim.mjs';
import { claimWorkerManifest, openStashClaimWorker, parseStashClaimWorkerReply,
  stageStashClaimWorker } from '../harness/stash-claim-worker.mjs';

const level='l01_escape', worldId='b'.repeat(32), version='STASHCLAIM1';
const scope={level,worldId,epoch:randomUUID()};
function command(epoch=scope.epoch) {
  return {request:randomUUID(),containerId:randomUUID(),containerRevision:1,itemId:randomUUID(),itemRevision:1,
    section:'bandage',count:1,ammo:0,condition:1,x:-200.4,y:-20,z:-168,worldId,level,characterId:randomUUID(),
    epoch,boxNativeId:31,itemNativeId:32,operation:randomUUID()};
}

function fixture(t) {
  const root=mkdtempSync(join(resolve('.'),'.zonem-claim-worker-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const dir=join(root,'appdata','zonem'), saves=join(root,'appdata','zonem_saves');
  mkdirSync(dir,{recursive:true}); mkdirSync(saves);
  writeFileSync(join(root,'.zonem-host'),'disposable worker marker');
  let savesCount=0;
  const host={dir,child:{exitCode:null,signalCode:null},async snapshot() {
    savesCount++;
    const stem='zonem_'+level+'_'+randomUUID().replaceAll('-','');
    const sha256='a'.repeat(64), companion={sha256,size:6};
    writeFileSync(join(saves,stem+'.scop'),'native');
    writeFileSync(join(saves,stem+'.scoc'),'script');
    writeFileSync(join(saves,`zonem-${level}.json`),JSON.stringify({version:1,level,stem,sha256,companion,size:6}));
    return {stem};
  }};
  return {root,dir,saves,host,count:()=>savesCount,path:name=>join(dir,'stash-claim-worker.'+name)};
}

test('only complete synchronous worker evidence correlates to a request',()=>{
  const input=command(), nonce='a'.repeat(32), expected={scope,nonce,op:'observe',command:input};
  const header=`${version} ${scope.epoch} ${nonce} observe retired\n`;
  const proof=`PROOF ${Object.values(input).join(' ')}\n`;
  assert.equal(parseStashClaimWorkerReply(header+proof,expected),undefined);
  assert.equal(parseStashClaimWorkerReply(header.replace(nonce,'e'.repeat(32))+proof+'END\n',expected),undefined);
  assert.deepEqual(parseStashClaimWorkerReply(header+proof+'END\n',expected),{...input,status:'retired'});
  assert.throws(()=>parseStashClaimWorkerReply(header+proof.replace(input.itemId,randomUUID())+'END\n',expected),/Mismatched/);
  assert.throws(()=>parseStashClaimWorkerReply(header+proof.replace(' bandage 1 0 1 ',' bandage 1  1 ')+'END\n',expected),/numeric/);
});

test('stages only disposable scripts and rejects a launch without --live', async t=>{
  const {root}=fixture(t);
  assert.throws(()=>stageStashClaimWorker(root),/explicitly disposable/);
  const close=stageStashClaimWorker(root,{disposable:true});
  const script=join(root,'gamedata','scripts','zonem_stash_claim_worker.script');
  assert(existsSync(script));
  assert.throws(()=>stageStashClaimWorker(root,{disposable:true}),{code:'EEXIST'});
  close();
  assert(!existsSync(script));
  await assert.rejects(runNativeStashClaim({source:root,destination:join(root,'inside')}),/--live/);
  await assert.rejects(runNativeStashClaim({source:root,destination:join(root,'inside'),live:true}),/outside the source game/);
});

test('worker transport gates dispatch and persists only an observed exact operation',async t=>{
  const f=fixture(t);
  let allowed=false;
  const worker=openStashClaimWorker(f.host,{root:f.root,worldId,level,disposable:true,timeout:700,authorize:()=>allowed});
  t.after(worker.close);
  const input=command(worker.epoch);
  await assert.rejects(worker.retire(input),/unauthorized/);
  assert(!existsSync(f.path('command')) && !existsSync(f.path('permit')));
  await assert.rejects(worker.snapshot(input),/requires proven retirement/);
  allowed=true;
  const retire=worker.retire(input);
  const raw=readFileSync(f.path('command'),'utf8');
  assert.equal(readFileSync(f.path('permit'),'utf8'),raw);
  const nonce=raw.split(' ')[2];
  writeFileSync(f.path('output'),`${version} ${worker.epoch} ${nonce} retire pending\nEND\n`);
  assert.equal(await retire,'pending');
  assert(!existsSync(f.path('command')) && !existsSync(f.path('permit')));
  assert.equal(f.count(),0);

  const observe=worker.observe(input);
  const next=readFileSync(f.path('command'),'utf8').split(' ')[2];
  assert.notEqual(next,nonce);
  assert(!existsSync(f.path('permit')));
  writeFileSync(f.path('output'),`${version} ${worker.epoch} ${next} observe retired\nPROOF ${Object.values(input).join(' ')}\nEND\n`);
  assert.deepEqual(await observe,{...input,status:'retired'});
  await assert.rejects(worker.snapshot({...input,operation:randomUUID()}),/same item/);
  const first=await worker.snapshot(input), second=await worker.snapshot(input);
  assert.notEqual(first.stem,second.stem);
  assert.equal(f.count(),2);
  rmSync(join(f.saves,second.stem+'.scoc'));
  assert.throws(()=>claimWorkerManifest(f.root,level),/marshal sidecar/);
  worker.close();
  assert(!existsSync(f.path('flag')) && !existsSync(f.path('output')));
});

test('an ambiguous request times out without a replay and leaves no writable permit',async t=>{
  const f=fixture(t);
  const worker=openStashClaimWorker(f.host,{root:f.root,worldId,level,disposable:true,timeout:60,authorize:()=>true});
  const attempt=worker.retire(command(worker.epoch));
  await delay(0);
  assert(existsSync(f.path('permit')));
  await assert.rejects(attempt,/Timed out/);
  assert(!existsSync(f.path('command')) && !existsSync(f.path('permit')));
  worker.close();
});

test('Lua command loop rejects an unsigned retire and reports a full proof only for exact observed retirement',async t=>{
  const lua=await Lua.create();
  t.after(()=>lua.global.close());
  const input=command();
  lua.ctx.script=readFileSync(new URL('../harness/stash-claim-worker.script',import.meta.url),'utf8');
  lua.ctx.epoch=scope.epoch; lua.ctx.worldId=worldId; lua.ctx.levelId=level;
  lua.ctx.payload=Object.values(input).join(' ');
  const proof=await lua.doString(String.raw`
    local files,hook,release={},nil,0
    USE_MARSHAL=true
    db={actor={alive=function() return true end}}
    level={name=function() return levelId end}
    function alife() return {} end
    function getFS() return {update_path=function(_,_,name) return name:match('%.([^%.]+)$') end} end
    function RegisterScriptCallback(name,fn) assert(name=='actor_on_update'); hook=fn end
    io={open=function(name,mode)
        if mode=='rb' and files[name] then return {read=function() return files[name] end,close=function() end} end
        if mode=='wb' then return {write=function(_,text) files[name]=text;return true end,close=function() return true end} end
    end}
    zonem_stash_claim={attach=function(opts)
        assert(opts.enabled and opts.epoch==epoch)
        return {retire=function(command)
            assert(opts.authorize(command));release=release+1;return 'pending'
        end,observe=function(command)
            if release==1 then command.status='retired';return command end
        end}
    end}
    assert(loadstring(script))(); on_game_start()
    local prefix='STASHCLAIM1 '..epoch
    files.flag=prefix..' '..worldId..' '..levelId..' claim\n'
    local function issue(op,nonce,permit)
        files.command=prefix..' '..string.rep(nonce,32)..' '..op..' '..payload..'\nEND\n'
        files.permit=permit and files.command or nil
        hook()
    end
    issue('retire','a',false); assert(files.output:match('unavailable') and release==0)
    issue('retire','b',true); assert(files.output:match('pending') and release==1)
    hook(); assert(release==1)
    issue('observe','c',false)
    return files.output
  `);
  assert.deepEqual(parseStashClaimWorkerReply(proof,{scope,nonce:'c'.repeat(32),op:'observe',command:input}),
    {...input,status:'retired'});
});
