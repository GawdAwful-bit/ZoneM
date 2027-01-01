import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { copyStashPickupCheckpoint, parseStashPickupActorReply, parseStashPickupPlacement, planStashPickupPreflight,
  runStashPickupPreflight } from '../harness/stash-pickup-preflight.mjs';
import { openStashWorld } from '../harness/stash-world.mjs';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';

const level='l01_escape';
const nativeId=127;
const point={level,x:2,y:1,z:3,levelVertex:9,gameVertex:10};
const digest = bytes=>({size:Buffer.byteLength(bytes),sha256:createHash('sha256').update(bytes).digest('hex')});
const stem = digit=>`zonem_${level}_${digit.repeat(32)}`;

function write(root,file,contents) {
  const path=join(root,file);
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,contents);
  return path;
}

async function fixture(t) {
  const root=mkdtempSync(join(realpathSync(resolve('.local')),'pickup-preflight-test-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const placement=join(root,'placement'), source=join(placement,'worker'), game=join(root,'matching-stock');
  for (const choice of [source,game]) write(choice,'bin/AnomalyDX11.exe','identical stock engine fixture');
  write(source,'.zonem-host','ZoneM host worker\n');
  function buildSave(digit) {
    const label=stem(digit), text=`ALife ${label}`, marshal=`Marshal ${label}`;
    write(source,`appdata/zonem_saves/${label}.scop`,text);
    write(source,`appdata/zonem_saves/${label}.scoc`,marshal);
    return {version:1,level,stem:label,...digest(text),companion:digest(marshal)};
  }
  const saves={...buildSave('f'),previous:buildSave('e')};
  const manifest=write(source,`appdata/zonem_saves/zonem-${level}.json`,JSON.stringify(saves)+'\n');
  let placed;
  const db=new DatabaseSync(join(placement,'world.sqlite'));
  const request='native-placement-fixture';
  try {
    const world=openWorld(db), characterId=world.character('operator').id;
    const session={active:true,characterId,pose:{...point,id:'operator'}};
    world.checkpoint([session]);
    const inventory=openInventory(db,{isStockSection:()=>true}), backpackId=randomUUID();
    inventory.grant(characterId,backpackId,{section:'itm_backpack',count:1,ammo:0,condition:1});
    let counter=0;
    const worker={
      async send(operation) {return operation==='probe' ? {status:'anchor',position:point} : {status:'ready',nativeId,position:point,items:[]};},
      async snapshot(){return {stem:stem(String(++counter))};},
    };
    const stashes=openStashWorld(db,{enabled:true,worldId:world.worldId,liveSession:()=>session,placement:()=>point,
      reachable:()=>true,canSpend:()=>true,workerFor:()=>worker});
    placed=await stashes.place({}, {request,backpackId,revision:0});
  } finally {db.close();}
  const {container,position}=placed;
  const evidence={containerId:container.containerId,nativeId,position,itemCount:0};
  const report={ok:true,creates:1,releases:1,workerSaves:[stem('1'),stem('2')],creation:{stage:'create',...evidence},
    reopened:{stage:'inspect',...evidence},result:{type:'stash-result',ok:true,request,container,position}};
  write(placement,'stash-place-native-report.json',JSON.stringify(report));
  const destination=join(root,'pilot');
  return {root,source,manifest,saves,report,options:{live:true,placement,game,destination}};
}

test('opt-in scope and placement evidence refuse a nested root, active checkpoint and mismatched native identity', async t=>{
  const f=await fixture(t);
  const proof=parseStashPickupPlacement(f.report);
  assert.equal(proof.placementStem,stem('2'));
  assert.equal(planStashPickupPreflight(f.options).source,f.source);
  assert.throws(()=>planStashPickupPreflight({...f.options,live:false}),/--live/);
  assert.throws(()=>planStashPickupPreflight({...f.options,destination:join(f.source,'nested')}),/fresh run/);
  assert.throws(()=>parseStashPickupPlacement({...f.report,reopened:{...f.report.reopened,nativeId:999}}),/does not prove/);
  write(f.source,'.zonem-host.lock','busy');
  assert.throws(()=>planStashPickupPreflight(f.options),/Close the source worker/);
  assert(!existsSync(f.options.destination));
});

test('copies and verifies both save pairs before loading and rejects same-size corruption', async t=>{
  const f=await fixture(t), first=join(f.root,'copy'), bad=join(f.root,'corrupt-copy');
  mkdirSync(first); mkdirSync(bad);
  const baseline=readFileSync(f.manifest);
  const copied=await copyStashPickupCheckpoint(f.source,first);
  assert.equal(copied.stem,f.saves.stem);
  assert.deepEqual(readFileSync(join(first,'appdata','zonem_saves',`zonem-${level}.json`)),baseline);
  await copied.verifySource();
  const broken=join(f.source,'appdata','zonem_saves',f.saves.stem+'.scoc');
  const initial=readFileSync(broken);
  writeFileSync(broken,Buffer.alloc(initial.length,61));
  await assert.rejects(copied.verifySource(),/Source worker save changed/);
  await assert.rejects(copyStashPickupCheckpoint(f.source,bad),/checksum mismatch/);
  assert(!existsSync(join(bad,'appdata','zonem_saves',`zonem-${level}.json`)));
  assert.deepEqual(readFileSync(f.manifest),baseline);
});

function privateRun(f,{badAlife=false}={}) {
  const order=[];
  let populationTimer;
  const stage = name=>()=>{order.push(`stage ${name}`); return ()=>order.push(`unstage ${name}`);};
  const loaded=parseStashPickupPlacement(f.report);
  const options={
    provision(game,directory) {
      assert.equal(game,f.options.game);
      mkdirSync(directory);
      order.push('provision');
      return directory;
    },
    stageHost:stage('host'),stagePickup:stage('pickup'),stagePosition:stage('position'),
    async start(directory,{persist,recoverReceipts}) {
      assert(persist);
      assert.equal(recoverReceipts({checkpoint:{stem:stem('0'),marshaled:true}}),false);
      assert(recoverReceipts({checkpoint:{stem:f.saves.stem,marshaled:true}}));
      order.push('load');
      const mail='appdata/zonem/population-out.txt';
      write(directory,mail,'1\nEND\n');
      populationTimer=setTimeout(()=>write(directory,mail,'2\nEND\n'),20);
      return {dir:join(directory,'appdata','zonem'),child:{exitCode:null,signalCode:null},async stop(){clearTimeout(populationTimer);order.push('stop');}};
    },
    connectHost() {
      return {async send(op,ref) {
        assert.equal(op,'inspect');
        assert.equal(ref.containerId,loaded.container.containerId);
        order.push('alife read');
        return {status:'ready',nativeId:badAlife ? nativeId+1 : nativeId,position:point,items:[]};
      },async close(){order.push('close host');}};
    },
    async position(_host,_proof,_signal,{move=true}={}) {
      order.push(move?'position':'confirm position');
      return move ? {status:'positioned',after:point,initiallyOnline:false} : {status:'nearby',after:point,onlineAtArrival:true};
    },
    connectPickup() {
      let first=true;
      return {async inspect(ref) {
        assert.equal(ref.nativeId,nativeId);
        order.push('online read');
        if (first) {first=false; return {status:'offline'};}
        return {status:'empty',worldId:ref.worldId,containerId:ref.containerId,nativeId,position:point,
          liveBox:{nativeId,section:'inv_backpack',empty:true}};
      },async close(){order.push('close pickup');}};
    },
  };
  return {options,order};
}

test('private pilot checks cold ALife identity before positioning and waits for the unchanged box online',async t=>{
  const f=await fixture(t), run=privateRun(f);
  const result=await runStashPickupPreflight(f.options,run.options);
  assert.equal(result.sourceReadbackVerified,true);
  assert.equal(result.online.liveBox.nativeId,nativeId);
  assert.deepEqual(run.order,['provision','stage host','stage pickup','stage position','load','alife read','position','online read','online read','confirm position',
    'close pickup','close host','stop','unstage position','unstage pickup','unstage host']);
  const log=JSON.parse(readFileSync(join(f.options.destination,'stash-pickup-preflight.json'),'utf8'));
  assert.equal(log.ok,true);
  assert.equal(log.generation.stem,stem('f'));
  assert.equal(log.debit.placementStem,stem('2'));
});

test('a different cold ALife ID stops the worker without positioning or reading online',async t=>{
  const f=await fixture(t), run=privateRun(f,{badAlife:true});
  await assert.rejects(runStashPickupPreflight(f.options,run.options),/exact empty tagged ALife stash/);
  assert(!run.order.includes('position') && !run.order.includes('online read'));
  assert(run.order.includes('stop'));
  const log=JSON.parse(readFileSync(join(f.options.destination,'stash-pickup-preflight.json'),'utf8'));
  assert.equal(log.ok,false);
  assert.equal(log.sourceReadbackVerified,true);
});

test('Lua positioning waits through a native tick and never moves the same actor twice',async t=>{
  const lua=await Lua.create();
  t.after(()=>lua.global.close());
  const boot='1'.repeat(29), lease='a'.repeat(32), request='b'.repeat(32), worldId='c'.repeat(32);
  const containerId='11111111-1111-4111-8111-111111111111';
  lua.ctx.driver=readFileSync(new URL('../harness/stash-pickup-preflight.script',import.meta.url),'utf8');
  Object.assign(lua.ctx,{boot,lease,request,worldId,containerId,levelId:level});
  const reply=await lua.doString(String.raw`
    local callbacks, files, moves = {}, {}, 0
    local prefix='zonem/stash-pickup-preflight-'
    function RegisterScriptCallback(name,fn) callbacks[name]=fn end
    function getFS() return {update_path=function(_,_,p) return p end} end
    io={open=function(path,mode)
        if mode=='rb' and files[path] then return {read=function(_,n) return files[path]:sub(1,n) end,close=function() end} end
        if mode=='wb' then
            assert(path==prefix..'output.txt')
            return {write=function(_,...) files[path]=table.concat({...});return true end,close=function() return true end}
        end
    end}
    USE_MARSHAL=true
    local target={x=2,y=1,z=3}
    local actorPos={x=10,y=1,z=3}
    local arrived
    local actor={afterFirstUpdate=true,alive=function() return true end,get_current_holder=function() end,
        position=function() return actorPos end,
        set_actor_position=function(_,p,a,b)
            assert(not a and not b and p.x > 3 and p.x < 4 and p.z==3)
            moves=moves+1; arrived=p
        end}
    db={actor=actor}
    local online=false
    level={name=function() return levelId end,object_by_id=function() if online then return {} end end,
        ray_pick=function(_,_,_,_,hit,who) assert(who==actor); hit.range=0.65; return true end,
        vertex_id=function() return 9 end,vertex_position=function() return {x=3.4,y=1,z=3} end}
    function rq_result() return {} end
    rq_target={rqtStatic=1}
    function vector() return {set=function(_,x,y,z) return {x=x,y=y,z=z} end} end
    local entity={id=127,position=target,parent_id=65535,name=function() return 'stash127' end,
        section_name=function() return 'inv_backpack' end}
    function alife() return {object=function(_,id) assert(id==127); return entity end} end
    local mark={name='stash127',zonem_worker_stash_v1=worldId..':'..containerId}
    alife_storage_manager={get_state=function() return {se_object={[127]=mark},
        zonem_worker_stash_world_v1={id=worldId,records={[containerId]={state='ready',name='stash127',map=levelId,
            position=target,nativeId=127}}}} end}
    function alife_release() error('preflight may not release the box') end
    assert(loadstring(driver))()
    on_game_start()
    files['zonem/worker-epoch.txt']=boot..'\n'
    files['zonem/worker-level.txt']=levelId..'\n'
    files[prefix..'request.txt']='PREFLIGHT1 '..boot..' '..lease..' '..request..' approach '..containerId..' 127 2 1 3\nEND\n'
    callbacks.actor_on_update()
    assert(moves==0)
    files[prefix..'flag']='PREFLIGHT1 '..boot..' '..lease..'\n'
    callbacks.actor_on_update()
    assert(moves==1 and not files[prefix..'output.txt'])
    actorPos,online=arrived,true
    callbacks.actor_on_update()
    assert(moves==1)
    local accepted=files[prefix..'output.txt']
    files[prefix..'request.txt']=files[prefix..'request.txt']:gsub(request,string.rep('d',32))
    callbacks.actor_on_update()
    assert(moves==1 and files[prefix..'output.txt']:find('unverified',1,true))
    files[prefix..'request.txt']=files[prefix..'request.txt']:gsub(string.rep('d',32),string.rep('e',32)):gsub(' approach ',' observe ')
    callbacks.actor_on_update()
    assert(moves==1 and files[prefix..'output.txt']:find('nearby',1,true))
    return accepted
  `);
  const parsed=parseStashPickupActorReply(reply,{boot,lease,request,position:point});
  assert.equal(parsed.status,'positioned');
  assert.equal(parsed.initiallyOnline,false);
  assert.equal(parsed.onlineAtArrival,true);
});
