import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { createEmissionCoordinator, decodeEmissionObservation } from '../src/emission-coordinator.mjs';
import { openWorkerEmissionObserver, stageWorkerEmissionObserver } from '../dedicated/worker-emission-observer.mjs';

const cordon = 'l01_escape';
const garbage = 'l02_garbage';
const zero = '0 0 0 0 0 0 0';
const date = '2024 2 29 23 59 58 321';
const anchor = '2024 2 29 17 0 0 520';
const ident = { level: cordon,epoch: '1'.repeat(29),lease: 'b'.repeat(32) };

function report(scope,sequence,{
  clock = date, emission = '0 '+zero+' 8100 '+anchor, psi = '0 '+zero+' 16200 '+anchor,
  status = 'ready',
} = {}) {
  const head = ['EMISSIONS1',scope.epoch,scope.lease,scope.level,sequence,status].join(' ');
  const body = status === 'ready' ? 'CLOCK '+clock+'\nEMISSION '+emission+'\nPSI '+psi+'\n' : '';
  return head + '\n' + body + 'END\n';
}

test('decode binds complete native observations to one lease and retains both calendars', () => {
  const raw = report(ident,5,{ emission: '1 '+date+' 8100 '+anchor });
  const clean = decodeEmissionObservation(raw,ident);
  assert.equal(clean.sequence,5);
  assert.deepEqual(clean.gameTime,[2024,2,29,23,59,58,321]);
  assert.deepEqual(clean.emission,{
    active: true,startedAt: [2024,2,29,23,59,58,321],schedule: { last: [2024,2,29,17,0,0,520],delta: 8100 },
  });
  assert.equal(clean.psiStorm.active,false);
  assert.equal(clean.psiStorm.startedAt,null);
  assert.equal(clean.psiStorm.schedule.delta,16200);
  assert.equal(decodeEmissionObservation(report(ident,6,{ status: 'unavailable' }),ident).status,'unavailable');
  for (const malformed of [
    raw.slice(0,-1),
    raw.replace('PSI ','EMISSION '),
    raw.replace('2024 2 29','2023 2 29'),
    raw.replace('23 59 58 321','23 59 58 1000'),
    raw.replace(' 5 ready',' 005 ready'),
    raw.replace(' 5 ready',' 9007199254740992 ready'),
    raw.replace(' 8100 ',' 4294967296 '),
    raw.replace(' 0 '+zero,' 0 '+date),
    raw.replace(' 1 '+date,' 1 '+zero),
  ]) assert.equal(decodeEmissionObservation(malformed,ident),undefined);
  assert.equal(decodeEmissionObservation(raw,{ ...ident,epoch: '9'.repeat(29) }),undefined);
  assert.equal(decodeEmissionObservation(raw,{ ...ident,lease: 'a'.repeat(32) }),undefined);
  assert.equal(decodeEmissionObservation(raw,{ ...ident,level: garbage }),undefined);
});

test('coordinate the same stock transitions across maps, with no fallback and no stale refresh', () => {
  let time = 100, raw, current = ident;
  const coordinator = createEmissionCoordinator({
    enabled: true,sourceLevel: cordon,levels: [cordon,garbage],maxAgeMs: 4000,now: () => time,
  });
  const reader = (scope) => ({ ...scope,poll: () => decodeEmissionObservation(raw,current) });
  assert.throws(() => createEmissionCoordinator({ sourceLevel: cordon,levels: [cordon] }),/explicit/);
  assert.throws(() => coordinator.attachSource(reader({ ...ident,level: garbage })),/configured/);
  const retire = coordinator.attachSource(reader(ident));
  assert.throws(() => coordinator.attachSource(reader(ident)),/existing/);
  assert.deepEqual(coordinator.view(cordon),{ status: 'unavailable',revision: 0 });
  assert.equal(coordinator.view('l03_agroprom'),undefined);

  raw = report(ident,1);
  coordinator.poll();
  assert.deepEqual(coordinator.view(garbage),coordinator.view(cordon));
  assert.equal(coordinator.view(garbage).revision,1);
  assert.equal(coordinator.view(garbage).emission.schedule.delta,8100);

  raw = report(ident,2,{ psi: '0 '+zero+' 17200 '+anchor });
  coordinator.poll();
  assert.equal(coordinator.view(cordon).revision,2);
  assert.equal(coordinator.view(garbage).psiStorm.schedule.delta,17200);

  raw = report(ident,3,{ emission: '1 '+date+' 8100 '+anchor });
  coordinator.poll();
  const active = coordinator.view(cordon);
  assert.equal(active.revision,3);
  assert(active.emission.active);
  assert.deepEqual(coordinator.view(garbage),active);

  time += 1000;
  raw = report(ident,4,{ clock: '2024 3 1 0 0 5 232',emission: '1 '+date+' 8100 '+anchor });
  coordinator.poll();
  assert.equal(coordinator.view(cordon).revision,3);
  assert.deepEqual(coordinator.view(cordon).emission.startedAt,active.emission.startedAt);

  time += 3999;
  coordinator.poll();
  assert.equal(coordinator.view(garbage).status,'ready');
  time++;
  coordinator.poll();
  assert.deepEqual(coordinator.view(garbage),{ status: 'unavailable',revision: 4 });

  retire();
  const replacement = { ...ident,epoch: '2'.repeat(29),lease: 'c'.repeat(32) };
  const retireReplacement = coordinator.attachSource(reader(replacement));
  retire();
  coordinator.poll();
  assert.equal(coordinator.view(garbage).status,'unavailable');
  current = replacement;
  raw = report(replacement,1,{ emission: '1 '+date+' 8100 '+anchor });
  coordinator.poll();
  assert.equal(coordinator.view(garbage).revision,5);
  assert.equal(coordinator.view(garbage).source.epoch,replacement.epoch);
  assert.deepEqual(coordinator.view(garbage).emission.startedAt,active.emission.startedAt);

  raw = report(replacement,2,{ status: 'unavailable' });
  coordinator.poll();
  assert.deepEqual(coordinator.view(garbage),{ status: 'unavailable',revision: 6 });
  raw = report(replacement,3,{ emission: '0 '+zero+' 8100 '+date,
    psi: '1 2024 3 1 0 0 9 20 16200 '+anchor });
  coordinator.poll();
  assert.equal(coordinator.view(garbage).emission.active,false);
  assert.equal(coordinator.view(garbage).psiStorm.active,true);
  retireReplacement();
  assert.equal(coordinator.view(cordon).status,'unavailable');
});

test('stage and poll the actual Lua observer with stock-shaped manager fixtures and disposable mailboxes', async () => {
  const root = mkdtempSync(join(tmpdir(),'zonem-emission-observer-'));
  const dir = join(root,'appdata','zonem');
  mkdirSync(dir,{ recursive: true });
  writeFileSync(join(root,'.zonem-host'),'ZoneM host worker\n');
  const epochPath = join(dir,'worker-epoch.txt');
  const levelPath = join(dir,'worker-level.txt');
  writeFileSync(epochPath,ident.epoch+'\n');
  writeFileSync(levelPath,cordon+'\n');
  const worker = { dir,child: { exitCode: null } };
  let observer,unstage,lua;
  try {
    assert.throws(() => stageWorkerEmissionObserver(root),/disposable/);
    unstage = stageWorkerEmissionObserver(root,{ disposable: true });
    assert.throws(() => stageWorkerEmissionObserver(root,{ disposable: true }),{ code: 'EEXIST' });
    observer = openWorkerEmissionObserver(worker,{ disposable: true,level: cordon });
    assert.throws(() => openWorkerEmissionObserver(worker,{ disposable: true,level: cordon }),{ code: 'EEXIST' });
    const flag = join(dir,'emission-observe.flag');
    const output = join(dir,'emission-observation.txt');
    const script = join(root,'gamedata','scripts','zonem_emission_observer.script');
    lua = await Lua.create();
    lua.ctx.flag = readFileSync(flag,'utf8');
    lua.ctx.levelMarker = readFileSync(levelPath,'utf8');
    lua.ctx.epochMarker = readFileSync(epochPath,'utf8');
    await lua.doString(String.raw`
      callbacks={}
      function RegisterScriptCallback(key,fn) assert(not callbacks[key]); callbacks[key]=fn end
      function getFS() return {update_path=function(_,_,p) return p end} end
      local files={ ["zonem/worker-epoch.txt"]=epochMarker, ["zonem/worker-level.txt"]=levelMarker }
      io={open=function(p,m)
        if m=='wb' then
          assert(p=="zonem/emission-observation.txt")
          return {write=function(_,...) output=table.concat({...}) end,close=function() end}
        end
        local bytes=p=="zonem/emission-observe.flag" and flag or files[p]
        if bytes then return {read=function(_,limit) return bytes:sub(1,limit) end,close=function() end} end
      end}
      local function ctime(h,m,s,ms) return {get=function() return 2024,2,29,h,m,s,ms end,
        set=function() error("observer must not write CTime") end} end
      clock=0
      function time_global() return clock end
      function alife() return {} end
      db={actor={afterFirstUpdate=true}}
      game={get_game_time=function() return ctime(23,59,59,420) end}
      level={name=function() return "l01_escape" end}
      level_weathers={valid_levels={l01_escape=true}}
      surge_manager={get_surge_manager=function() error("must not initialize") end,
        SurgeManager={_state_loaded=false,first_update=true,started=false,_delta=8100,last_surge_time=ctime(17,0,0,520)}}
      psi_storm_manager={get_psi_storm_manager=function() error("must not initialize") end,
        PsiStormManager={_state_loaded=true,first_update=true,started=false,_delta=16200,last_psi_storm_time=ctime(17,0,0,520)}}
      function pulse(at) clock=at; output=nil; callbacks.actor_on_update() end
      function native_surge() surge_manager.SurgeManager.started=true; surge_manager.SurgeManager.inited_time=ctime(23,58,1,314) end
    `);
    await lua.doString(readFileSync(script,'utf8')+'\non_game_start(); on_game_start()');
    async function pulse(at) {
      await lua.doString('pulse('+at+')');
      const sample = lua.ctx.output;
      if (!sample) return;
      writeFileSync(output,sample);
      // The fixture polls synchronously. Windows can stamp a just-closed
      // file slightly ahead of Date.now(), which the observer rejects.
      const fresh = new Date(Date.now() - 100);
      utimesSync(output,fresh,fresh);
      return observer.poll();
    }
    assert.equal((await pulse(0)).status,'unavailable');
    assert.equal(await pulse(100),undefined);
    await lua.doString('surge_manager.SurgeManager._state_loaded=true; native_surge()');
    const active = await pulse(1000);
    assert.equal(active.status,'ready');
    assert.equal(active.sequence,2);
    assert.deepEqual(active.emission.startedAt,[2024,2,29,23,58,1,314]);
    assert.equal(active.psiStorm.schedule.delta,16200);
    const coordinator = createEmissionCoordinator({
      enabled: true,sourceLevel: cordon,levels: [cordon,garbage],
    });
    const detach = coordinator.attachSource(observer);
    coordinator.poll();
    assert.deepEqual(coordinator.view(garbage),coordinator.view(cordon));
    assert.deepEqual(coordinator.view(garbage).emission,active.emission);
    await lua.doString('surge_manager.SurgeManager.started=false; psi_storm_manager.PsiStormManager._delta=17523');
    await lua.doString('callbacks.on_game_load()');
    const changed = await pulse(40);
    assert.equal(changed.sequence,3);
    assert.equal(changed.emission.active,false);
    assert.equal(changed.psiStorm.schedule.delta,17523);

    await lua.doString('level_weathers.valid_levels.l01_escape=nil');
    assert.equal((await pulse(1040)).status,'unavailable');
    const future = new Date(Date.now()+10_000);
    utimesSync(output,future,future);
    assert.equal(observer.poll(),undefined);
    const old = new Date(Date.now()-10_000);
    utimesSync(output,old,old);
    assert.equal(observer.poll(),undefined);
    writeFileSync(output,'partial response');
    assert.equal(observer.poll(),undefined);
    writeFileSync(epochPath,'9'.repeat(29)+'\n');
    assert.equal(observer.poll().status,'detached');
    coordinator.poll();
    assert.equal(coordinator.view(garbage).status,'unavailable');
    detach();
    writeFileSync(epochPath,ident.epoch+'\n');
    assert.equal(observer.poll().status,'detached');
    observer.close();
    assert.equal(existsSync(flag),false);

    writeFileSync(script,'other owner');
    unstage();
    assert.equal(readFileSync(script,'utf8'),'other owner');
  } finally {
    lua?.global.close();
    observer?.close();
    unstage?.();
    rmSync(root,{ recursive: true,force: true,maxRetries: 3 });
  }
});
