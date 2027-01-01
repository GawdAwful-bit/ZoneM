import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { loadConfig, run as runDedicated } from '../dedicated/server.mjs';
import { clearedStashUseMailbox, observeStashUse, parseStashUseReceipt, runPairedStashUse,
  stageDisposableStashUseProbe, stagePrivateStashScene } from '../harness/stash-use-live.mjs';

const probe = readFileSync(new URL('../harness/stash-use-live.script',import.meta.url),'utf8');
const prefix = 'ZM_STASH_USE_PROBE_1';
const level = 'l01_escape', worldId = 'a'.repeat(32), stashId = randomUUID();
const expected = {container:{worldId,level,containerId:stashId,revision:1},position:{level,x:0,y:0,z:2},items:[
  {id:randomUUID(),section:'bandage',revision:1,ammo:0,count:1,condition:1},
]};

function fixture(t) {
  const root = mkdtempSync(join(resolve('.'),'.zonem-stash-use-live-'));
  t.after(() => rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const peers = ['a','b'].map(name => {
    const mailbox = join(root,name);
    mkdirSync(mailbox);
    const admission = {worldId,characterId:randomUUID(),level,generation:randomUUID()};
    const scene = `${admission.generation} 0 0 0 0\nstash-session ${admission.generation} ${worldId} ${admission.characterId} ${level}\n`+
      `stashv-box ${stashId} 1 0 0 2\nEND\n`;
    for (const [name,text] of Object.entries({'scene.txt':scene,'test.flag':'','stash-view.flag':'ZM_STASH_USE_1\n',
      'replica.txt':'client','link.txt':'online'})) writeFileSync(join(mailbox,name),text);
    return {mailbox,admission,observed:observeStashUse(),flag:join(mailbox,'stash-use-probe.flag')};
  });
  return {root,peers};
}

function reply(peer, { reportRows=1, sendResult=true, sendRequest=true }={}) {
  const [tag,run,generation,,, ,id] = readFileSync(peer.flag,'utf8').trimEnd().split(' ');
  assert.equal(tag,prefix);
  assert.equal(id,stashId);
  const request = randomUUID();
  if (sendRequest) peer.observed.onEvent({type:'native',stash:{action:'view',request,containerId:stashId}});
  if (sendResult) peer.observed.onEvent({type:'stash-result',action:'view',ok:true,request,generation,...expected});
  writeFileSync(join(peer.mailbox,`stash-use-probe-${run}.result`),`${prefix} ${run} ${generation} ${id}\nPASS 1 1 ${reportRows} 4 1\nEND\n`);
}

test('stages only the observer and cleans up only its bytes', t => {
  const {root}=fixture(t);
  const game=join(root,'Game');
  const scripts=join(game,'gamedata','scripts');
  mkdirSync(scripts,{recursive:true});
  assert.throws(()=>stageDisposableStashUseProbe(game),/disposable/);
  const cleanup=stageDisposableStashUseProbe(game,{disposable:true});
  const file=join(scripts,'zonem_stash_use_probe.script');
  assert.equal(readFileSync(file,'utf8'),probe);
  assert.throws(()=>stageDisposableStashUseProbe(game,{disposable:true}),{code:'EEXIST'});
  cleanup();
  assert(!existsSync(file));
});

test('scene expansion is staged only into a disposable server copy and cannot overwrite a module', t => {
  const {root}=fixture(t);
  mkdirSync(join(root,'src'));
  const target=join(root,'src','stash-scene.mjs');
  assert.throws(()=>stagePrivateStashScene(root),/private server copy/);
  assert(!existsSync(target));
  stagePrivateStashScene(root,{disposable:true});
  assert.deepEqual(readFileSync(target),readFileSync(new URL('../src/stash-scene.mjs',import.meta.url)));
  assert.throws(()=>stagePrivateStashScene(root,{disposable:true}),{code:'EEXIST'});
});

test('dedicated config has no stash setting and an in-process opt-in rejects public or plain hosts before admission', async t => {
  const {root}=fixture(t);
  const cfg=join(root,'server.cfg');
  writeFileSync(cfg,'stashPlacement=true\n');
  assert.throws(()=>loadConfig(root),/Invalid or duplicate setting/);
  for (const text of ['public=true\ntlsCert=missing\ntlsKey=missing\n','public=false\n']) {
    writeFileSync(cfg,text);
    await assert.rejects(runDedicated(root,{stashPlacement:{enabled:true}}),/loopback TLS/);
    assert(!existsSync(join(root,'accounts.json')));
  }
});

test('staged scene and dedicated entry point resolve in the private package layout without a listener', async t => {
  const {root}=fixture(t);
  const pkg=join(root,'private-server');
  mkdirSync(pkg);
  for (const name of ['src','modules']) cpSync(resolve(name),join(pkg,name),{recursive:true,
    filter:path=>!path.endsWith('stash-scene.mjs')});
  mkdirSync(join(pkg,'master'));
  cpSync(resolve('master/official.json'),join(pkg,'master/official.json'));
  for (const name of ['server.mjs','receipt-runtime.mjs']) {
    const text=readFileSync(resolve('dedicated',name),'utf8').replaceAll("'../src/","'./src/")
      .replaceAll("'../launcher/","'./").replaceAll("'../modules/","'./modules/").replaceAll("'../master/","'./master/");
    writeFileSync(join(pkg,name),text);
  }
  const file=join(pkg,'src','stash-scene.mjs');
  assert(!existsSync(file));
  const entry=await import(pathToFileURL(join(pkg,'server.mjs')));
  writeFileSync(join(pkg,'server.cfg'),'public=false\n');
  assert.equal(entry.loadConfig(pkg).public,false);
  await assert.rejects(entry.run(pkg,{stashPlacement:{enabled:true}}),/loopback TLS/);
  stagePrivateStashScene(pkg,{disposable:true});
  assert.equal(typeof (await import(pathToFileURL(file))).createStashScene,'function');
});

test('mailbox reset needs a fresh admitted empty catalogue and a matching native frame', t => {
  const {peers:[peer]}=fixture(t);
  const scope=peer.admission;
  const fresh=randomUUID();
  function publish(generation, extra='') {
    const admission=`${generation} ${worldId} ${scope.characterId} ${level}`;
    writeFileSync(join(peer.mailbox,'scene.txt'),`${generation} 1 0 0 0\nstash-session ${admission}\nstashv-state ${admission} 1\n${extra}END\n`);
  }
  const send=(generation,extra='')=>writeFileSync(join(peer.mailbox,'native.txt'),`${generation} 2 1 wpn_pm 8 32\n${extra}END\n`);
  publish(scope.generation);
  send(scope.generation);
  assert.equal(clearedStashUseMailbox(peer.mailbox,scope),false);
  publish(fresh);
  assert.equal(clearedStashUseMailbox(peer.mailbox,scope),false);
  send(fresh,`stashv-use 1 ${stashId}\n`);
  assert.equal(clearedStashUseMailbox(peer.mailbox,scope),false);
  send(fresh);
  publish(fresh,`stashv-box ${stashId} 0 0 0 0\n`);
  assert.equal(clearedStashUseMailbox(peer.mailbox,scope),false);
  publish(fresh);
  assert.equal(clearedStashUseMailbox(peer.mailbox,scope),true);
});

test('pairs one admitted bridge snapshot with each native panel receipt', async t => {
  const {peers}=fixture(t);
  const worker={...expected,position:{...expected.position,levelVertex:34075,gameVertex:376}};
  const result=runPairedStashUse({peers,expected:worker,disposable:true,timeout:1600});
  await delay(0);
  assert(peers.every(peer=>existsSync(peer.flag)));
  peers.forEach(peer=>reply(peer));
  const proof=await result;
  assert.equal(proof.stashId,stashId);
  assert.equal(proof.peers.length,2);
  assert.notEqual(proof.peers[0].request,proof.peers[1].request);
  assert(proof.peers.every(peer=>peer.rows===1 && peer.inventory===4 && peer.presses===1 && existsSync(peer.report)));
  assert(peers.every(peer=>!existsSync(peer.flag)));
});

test('a panel receipt alone cannot pass and a mismatched panel fails immediately', async t => {
  const {peers}=fixture(t);
  const ac=new AbortController();
  const first=runPairedStashUse({peers,expected,disposable:true,signal:ac.signal,timeout:1500});
  await delay(0);
  peers.forEach(peer=>reply(peer,{sendRequest:false}));
  await delay(60);
  ac.abort();
  await assert.rejects(first,{name:'AbortError'});
  assert(peers.every(peer=>!existsSync(peer.flag)));
  const second=runPairedStashUse({peers,expected,disposable:true,timeout:1500});
  await delay(0);
  peers.forEach(peer=>reply(peer,{reportRows:0}));
  await assert.rejects(second,/differs from the authoritative snapshot/);
  assert(peers.every(peer=>!existsSync(peer.flag)));
});

test('parses only complete receipts for the expected run, generation and stash', () => {
  const scope={run:'b'.repeat(32),generation:randomUUID(),stashId};
  const header=`${prefix} ${scope.run} ${scope.generation} ${stashId}`;
  assert.equal(parseStashUseReceipt(`${header}\nPASS 3 1 1 4 1\n`,scope),undefined);
  assert.deepEqual(parseStashUseReceipt(`${header}\nPASS 3 1 1 4 1\nEND\n`,scope),
    {sequence:3,revision:1,rows:1,inventory:4,presses:1});
  assert.throws(()=>parseStashUseReceipt(`${header}\nFAIL native target\nEND\n`,scope),/native target/);
  assert.throws(()=>parseStashUseReceipt(`${header}\nPASS 3 1 1 4 1\nEND\n`,{...scope,generation:randomUUID()}),/scope/);
});

test('the Lua probe registers observations without input before its private flag', async t => {
  const lua=await Lua.create();
  t.after(()=>lua.global.close());
  lua.ctx.probe=probe;
  assert.equal(await lua.doString(`
    local hooks={}
    function RegisterScriptCallback(name,callback) hooks[name]=callback end
    function time_global() return 100 end
    function getFS() return {update_path=function(_,_,name) return name end} end
    io={open=function(path) assert(path=='zonem/test.flag') end}
    level={press_action=function() error('input without disposable flag') end}
    assert(loadstring(probe))()
    on_game_start()
    hooks.actor_on_update()
    return type(hooks.on_key_press)=='function'
  `),true);
});

for (const take of [false,true]) test('the Lua observer checks the stock panel and Use gesture, take='+take, async t => {
  const lua=await Lua.create();
  t.after(()=>lua.global.close());
  lua.ctx.probe=probe;
  lua.ctx.box=stashId;
  lua.ctx.item=expected.items[0].id;
  lua.ctx.gen=randomUUID();
  lua.ctx.char=randomUUID();
  lua.ctx.world=worldId;
  lua.ctx.run='c'.repeat(32);
  lua.ctx.take=take;
  const result=await lua.doString(String.raw`
    local hooks,files={},{}
    local clock,pressed,released,restored=100,0,0,0
    function time_global() return clock end
    function RegisterScriptCallback(name,cb) hooks[name]=cb end
    function getFS() return {update_path=function(_,_,name) return name:gsub('^zonem/','') end} end
    io={open=function(name,mode)
        if mode=='rb' and files[name] then return {read=function()
            if files[name]~='' then return files[name] end
        end,close=function() end} end
        if mode=='wb' then return {write=function(_,... ) files[name]=table.concat({...}) end,close=function() end} end
    end}
    local actor={id=function() return 0 end,alive=function() return true end,get_current_holder=function() end,
        get_actor_direction=function() return 'initial' end,
        set_actor_direction=function(_,prior) if prior=='initial' then restored=restored+1 end end}
    actor.iterate_inventory=function(_,fn)
        fn(nil,{id=function() return 1 end,parent=function() return actor end,section=function() return 'bread' end,
            name=function() return 'bread_1' end})
    end
    db={actor=actor}
    local proxy={get_visible=function() return true end,get_model=function() return [[dynamics\devices\dev_rukzak\dev_rukzak]] end,
        get_physics_shell=function() end,get_collidable=function() return false end,
        get_transform=function() return {c={x=0,y=0,z=2}} end,get_center=function() return {x=0,y=0,z=0} end}
    function vector() return {set=function(_,x,y,z) return {x=x,y=y,z=z,getH=function() return 0 end} end} end
    function device() return {cam_pos={x=0,y=0,z=0},cam_dir={x=0,y=0,z=1}} end
    function rq_result() return {} end
    rq_target={rqtBoth=1,rqtObject=2}
    key_bindings={kUSE=10}
    function bind_to_dik() return 10 end
    function GetActorMenu() return {IsShown=function() return false end} end
    function alife() return {iterate_objects=function() end} end
    level={name=function() return 'l01_escape' end,get_attachment=function(name)
        assert(name=='zonem_stash_view_'..gen:gsub('%-','')..'_'..box:gsub('%-',''));return proxy
    end,get_target_obj=function() end,ray_pick=function() return false end,is_input_captured=function() return false end,
        press_action=function(k) pressed=pressed+1; hooks.on_key_press(k) end,
        release_action=function(k) assert(k==10); released=released+1 end}
    files['test.flag'],files['replica.txt'],files['stash-view.flag'],files['link.txt']='','client','ZM_STASH_USE_1\n','online'
    files['stash-use-probe.flag']=table.concat({'ZM_STASH_USE_PROBE_1',run,gen,world,char,'l01_escape',box},' ')..'\n'
    if take then files['stash-use-probe.flag']=files['stash-use-probe.flag']:gsub('\n$',' TAKE\n') end
    local scene=gen..' 0 0 0 0\nstash-session '..gen..' '..world..' '..char..' l01_escape\nstashv-box '..box..' 1 0 0 2\n'
    files['scene.txt']=scene..'END\n'
    assert(loadstring(probe))(); on_game_start()
    hooks.actor_on_update()
    clock=200; hooks.actor_on_update()
    assert(pressed==1)
    zonem_stash_menu={GUI={IsShown=function() return true end,Close=function() zonem_stash_menu.GUI=nil end,
        cells={showcase=true,disable_drag=true,disable_stack=true,cell={{section='bandage'}}}}}
    files['scene.txt']=scene..'stashv-open 3 '..box..' 1 0 0 2 1\nstashv-item '..item..' 1 1 bandage\nEND\n'
    local base='stash-use-probe-'..run
    local clicked,selected=false,false
    if take then
        files['scene.txt']=files['scene.txt']:gsub('stashv%-open','stashv-take-enabled\nstashv-open')
        function zonem_stash_menu.GUI:On_CC_Mouse1(bag,index)
            assert(bag=='npc_bag' and index==1); clicked=true
        end
        function zonem_stash_menu.GUI:On_CC_Mouse1_DB(bag,index)
            assert(clicked and bag=='npc_bag' and index==1); selected=true
        end
    end
    clock=300; hooks.actor_on_update()
    if take then
        assert(files[base..'.result']:find('PASS ',1,true) and not clicked)
        files[base..'.go']=run..'\n'
        clock=320; hooks.actor_on_update()
        assert(selected)
        -- The game may have retired the original window by the time the reward arrives.
        local meta={__eq=function() error('retired native dialog compared') end}
        setmetatable(zonem_stash_menu.GUI,meta)
        local replacement=setmetatable({IsShown=function() return true end,
            Close=function() error('unrelated dialog closed') end},meta)
        zonem_stash_menu.GUI=replacement
        local original=actor.iterate_inventory
        actor.iterate_inventory=function(self,fn)
            original(self,fn)
            fn(nil,{id=function() return 2 end,parent=function() return actor end,
                section=function() return 'bandage' end,name=function() return 'new' end})
        end
        files[base..'.finish']=run..'\n'
        clock=340; hooks.actor_on_update()
        clock=850; hooks.actor_on_update()
        assert(files[base..'.taken']:find('TAKEN 1 2 1',1,true),files[base..'.taken'])
        assert(rawequal(zonem_stash_menu.GUI,replacement))
        zonem_stash_menu.GUI=nil
    end
    assert(pressed==1 and released==1 and restored==1 and zonem_stash_menu.GUI==nil)
    return files['stash-use-probe-'..run..'.result']
  `);
  assert.match(result,/\nPASS 3 1 1 1 1\nEND\n$/);
});
