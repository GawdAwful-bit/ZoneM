import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { decodeEmissionFollowerAck, prepareWorkerEmissionFollower } from '../dedicated/emission-follower.mjs';
import { runEmissionFollowerLive } from '../harness/emission-follower-live.mjs';

const level = 'l02_garbage';
const source = { level: 'l01_escape',epoch: '1'.repeat(29) };
const epoch = '2'.repeat(29);
const stamp = (sec) => [2024,2,29,12,0,sec,0];
const schedule = { last: stamp(1),delta: 8100 };
const psiSchedule = { last: stamp(2),delta: 15900 };

function view({ surge = null, psi = null, t = 10 } = {}) {
  return { status: 'ready',source,gameTime: stamp(t),
    emission: { active: surge !== null,startedAt: surge,schedule },
    psiStorm: { active: psi !== null,startedAt: psi,schedule: psiSchedule } };
}

function setup(t) {
  mkdirSync(resolve('.local'),{ recursive: true });
  const root = mkdtempSync(join(resolve('.local'),'emission-follower-test-'));
  t.after(() => rmSync(root,{ recursive: true,force: true,maxRetries: 3 }));
  writeFileSync(join(root,'.zonem-host'),'fixture');
  return root;
}

test('Lua applies both stock schedules, authorizes an early native start once and denies local or stale starts',async (t) => {
  const root = setup(t);
  assert.throws(() => prepareWorkerEmissionFollower(root,{ disposable: true,level,source }),/opt-in/);
  const ready = prepareWorkerEmissionFollower(root,{ enabled: true,disposable: true,level,source });
  const dir = join(root,'appdata','zonem');
  mkdirSync(dir,{ recursive: true });
  writeFileSync(join(dir,'worker-epoch.txt'),epoch+'\n');
  writeFileSync(join(dir,'worker-level.txt'),level+'\n');
  assert.equal(ready.authorizeBoot({ level,epoch: '9'.repeat(29) }),false);
  assert.equal(ready.authorizeBoot({ level,epoch }),true);
  const worker = { dir,child: { exitCode: null } };
  const link = ready.connect(worker);
  const lua = await Lua.create();
  const staged = join(root,'gamedata','scripts','zonem_emission_follower.script');
  const flag = join(dir,'emission-follow.flag');
  const input = join(dir,'emission-follow.txt');
  const output = join(dir,'emission-follow-ack.txt');
  try {
    lua.ctx.flag = readFileSync(flag,'utf8');
    lua.ctx.epochMarker = epoch+'\n';
    lua.ctx.levelMarker = level+'\n';
    await lua.doString(String.raw`
      local callbacks = {}
      function RegisterScriptCallback(k,v) callbacks[k]=v end
      function getFS() return {update_path=function(_,_,p) return p end} end
      local files={["zonem/worker-epoch.txt"]=epochMarker,["zonem/worker-level.txt"]=levelMarker}
      io={open=function(p,m)
        if m=="wb" then
          assert(p=="zonem/emission-follow-ack.txt")
          return {write=function(_,...) report=table.concat({...}) end,close=function() end}
        end
        local text
        if p=="zonem/emission-follow.flag" then text=flag
        elseif p=="zonem/emission-follow.txt" then text=command
        else text=files[p] end
        if text then return {read=function(_,limit) return text:sub(1,limit) end,close=function() end} end
      end}
      os={time=function() return wall end}
      local tick=0
      function time_global() return tick end
      function alife() return {} end
      db={actor={afterFirstUpdate=true}}
      level={name=function() return "l02_garbage" end}
      level_weathers={valid_levels={l02_garbage=true}}
      local function seconds(t) return t[4]*3600 + t[5]*60 + t[6] + t[7]/1000 end
      local function ctime(s)
          local v={2024,2,29,12,0,s,0}
          return {get=function() return unpack(v) end,
            set=function(_,...) v={...} end,
            diffSec=function(_,b) return seconds(v)-seconds({b:get()}) end}
      end
      game={get_game_time=function() return ctime(local_seconds) end}
      local calls={0,0}
      local effects={0,0}
      local function manager(i,last,redraw)
        local class={}
        function class:start(manual)
            assert(manual)
            calls[i]=calls[i]+1
            self.started=true
            self.inited_time=game.get_game_time()
        end
        class[redraw]=function() error("Autonomous redraw reached stock code") end
        function class:update()
            if self.started then effects[i]=effects[i]+1
            else self:start(false); self[redraw](self) end
        end
        return class,setmetatable({_state_loaded=true,first_update=true,started=false,_delta=30,[last]=ctime(0)},
            {__index=class})
      end
      local a,surge=manager(1,"last_surge_time","new_surge_time")
      local b,psi=manager(2,"last_psi_storm_time","new_psi_storm_time")
      surge_manager={CSurgeManager=a,SurgeManager=surge}
      psi_storm_manager={CPsiStormManager=b,PsiStormManager=psi}
      function update_native() surge:update(); psi:update() end
      function counts() return table.concat({calls[1],calls[2],effects[1],effects[2]}," ") end
      function local_end()
        surge.started=false
        surge.inited_time:set(2024,2,29,12,0,0,0)
        surge._delta=77
      end
      function reload() callbacks.on_game_load() end
      function pulse()
        tick=tick+1000
        report=nil
        callbacks.actor_on_update()
      end
    `);
    await lua.doString(readFileSync(staged,'utf8')+'\non_game_start()');
    lua.ctx.local_seconds = 10;

    async function publish(value,{ clock = 10,offset = 0 } = {}) {
      const sequence = link.publish(value);
      lua.ctx.command = readFileSync(input,'utf8');
      const issued = Number(lua.ctx.command.split(' ')[6]);
      lua.ctx.wall = issued+offset;
      lua.ctx.local_seconds = clock;
      await lua.doString('pulse()');
      if (lua.ctx.report) writeFileSync(output,lua.ctx.report);
      return link.report(sequence);
    }

    await lua.doString('update_native()');
    assert.equal(await lua.doString('return counts()'),'0 0 0 0');
    await assert.rejects(async () => link.publish({ ...view(),source: { ...source,epoch } }),/authority changed/);
    const idle = await publish(view());
    assert.equal(idle.status,'applied');
    assert.deepEqual(idle.emission.schedule,schedule);
    assert.deepEqual(idle.psiStorm.schedule,psiSchedule);
    assert.equal(idle.gatedStarts,2);
    const surgeView = view({ surge: stamp(8) });
    assert.equal(await publish(surgeView,{ offset: 8 }),undefined);
    const admitted = await publish(surgeView);
    assert.deepEqual(admitted.starts,{ emission: 1,psiStorm: 0 });
    assert.deepEqual(admitted.emission.startedAt,stamp(8));
    await lua.doString('update_native(); local_end()');
    const repeated = await publish(surgeView);
    assert.deepEqual(repeated.starts,{ emission: 1,psiStorm: 0 });
    assert.equal(repeated.emission.active,false);
    assert.deepEqual(repeated.emission.schedule,schedule);
    assert.equal(await lua.doString('return counts()'),'1 0 1 0');

    const psiView = view({ psi: stamp(8) });
    const skewed = await publish(psiView,{ clock: 50 });
    assert.equal(skewed.psiStorm.active,false);
    const overlap = await publish(view({ surge: stamp(9),psi: stamp(8) }));
    assert.deepEqual(overlap.starts,{ emission: 1,psiStorm: 0 });
    const psi = await publish(psiView);
    assert.deepEqual(psi.starts,{ emission: 1,psiStorm: 1 });
    const unavailable = await publish({ status: 'unavailable' });
    assert.equal(unavailable.status,'unavailable');
    assert.deepEqual(unavailable.starts,psi.starts);
    await lua.doString('update_native()');
    assert.equal(await lua.doString('return counts()'),'1 1 1 1');

    await lua.doString('reload(); update_native()');
    assert.equal(await lua.doString('return counts()'),'1 1 1 1');
    assert.equal((await publish(psiView)).status,'blocked');
    const lease = readFileSync(flag,'utf8').split(' ')[2];
    assert.equal(decodeEmissionFollowerAck(readFileSync(output,'utf8'),{ epoch,level,lease,sourceEpoch: epoch }),undefined);
  } finally {
    lua.global.close();
    ready.close();
  }
  assert.equal(existsSync(flag),false);
  assert.equal(existsSync(staged),false);
  assert.equal(existsSync(input),false);
});

test('standalone orchestration requires opt-in, seeds and replays through the same authority and cleans both workers',async (t) => {
  const root = setup(t);
  const game = join(root,'stock');
  const destination = join(root,'run');
  mkdirSync(game);
  let tick=0,observers=0,samples=0,serial=0,pending;
  const workers=[];
  const closed=[];
  const deps = {
    provision(_source,path) { mkdirSync(path); return path; },
    stageObserver() { return () => closed.push('source-overlay'); },
    prepareFollower(_path,scope) {
      assert.deepEqual(scope.source,source);
      return {
        authorizeBoot(boot) { return boot.level === level; },
        close() { closed.push('follower-overlay'); },
        connect() {
          return {
            publish(v) { pending=v; return ++serial; },
            report(seq) {
              if (seq !== serial) return undefined;
              if (pending.status === 'unavailable') return { status: 'unavailable',starts: { emission: 0,psiStorm: 0 } };
              return { status: 'applied',starts: { emission: 0,psiStorm: 0 },
                emission: pending.emission,psiStorm: pending.psiStorm };
            },
          };
        },
      };
    },
    async start(path,{ level: map,authorizeBoot }) {
      assert(!authorizeBoot || authorizeBoot({ level: map,epoch }));
      const dir = join(path,'appdata','zonem');
      mkdirSync(dir,{ recursive: true });
      const child = { exitCode: null,pid: 30+workers.length };
      const mock = { dir,child,sample: 0,
        async snapshot() { return { stem: 'fresh_'+map }; },
        async stop() { child.exitCode=0; closed.push(map); },
      };
      workers.push(mock);
      return mock;
    },
    openObserver() {
      const lease = (++observers).toString(16).repeat(32);
      let detached=false;
      return {
        ...source,lease,
        poll() { return { ...view(),...source,lease,sequence: ++samples,status: detached ? 'detached' : 'ready' }; },
        close() { detached=true; },
      };
    },
    now: () => tick,
    async pause(ms) {
      tick+=ms;
      for (const w of workers) writeFileSync(join(w.dir,'population-out.txt'),(++w.sample)+'\nEND\n');
    },
  };
  await assert.rejects(runEmissionFollowerLive({ live: false,source: game,destination },deps),/Usage/);
  const result=await runEmissionFollowerLive({ live: true,source: game,destination },deps);
  assert(result.ok);
  assert.equal(result.checks.length,4);
  assert.equal(observers,2);
  assert.deepEqual(closed,[source.level,level,'source-overlay','follower-overlay']);
  assert.deepEqual(JSON.parse(readFileSync(join(destination,'emission-follower-live.json'),'utf8')),result);
});
