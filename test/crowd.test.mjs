import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { measureWalk, parseCrowdArgs, crowdHealth, readCrowdFrame, runCrowd } from '../harness/crowd.mjs';
import { cordonSpawn } from '../src/world.mjs';

test('isolated renderer control creates only visual roots, hides them, then removes each once',async()=>{
  const args=['--game','.','--output','trace.json','--disposable','--attachment-seconds','20'];
  assert.equal(parseCrowdArgs(args).hierarchyOnly,true);
  assert.throws(()=>parseCrowdArgs([...args,'--powers']),/standalone/);
  const lua=await Lua.create();
  try {
    const probe=readFileSync('harness/crowd-attachments.script','utf8');
    await lua.doString(String.raw`
      local call,reply,objects=nil,nil,{}
      local made,animated,hidden,removed=0,0,0,0
      local function getFS()return {update_path=function(_,_,path)return path end}end
      local function crowd_rows()return true end
      local db={actor={position=function()return {x=0,y=1,z=0}end}}
      local motions={idle='idle'}
      local function create_root(name)
        made=made+1
        local o={visible=true,set_position=function()end,get_attachment=function(self)return self.body end,
          set_visible=function(self,v)assert(v==false);hidden=hidden+1;self.visible=v end,
          get_visible=function(self)return self.visible end}
        objects[name]=o;return o,true
      end
      local function player_body(o)
        o.body={play_motion=function()animated=animated+1 end}
        return o.body
      end
      local level={add_visual_attachment=function()end,get_attachment=function(name)return objects[name]end,
        remove_attachment=function(name)objects[name]=nil;removed=removed+1 end}
      io.open=function()return {close=function()end,read=function()return call end,
        write=function(_,value)reply=value end}end
      ${probe}
      for _,phase in ipairs({'carriers','bodies','hidden','released'}) do
        call=phase..' 30\n'
        assert(crowd_rows({1},{}));assert(reply~=call)
        assert(crowd_rows({},{}));assert(crowd_rows({},{}));assert(reply==call)
      end
      assert(made==30 and animated==30 and hidden==30 and removed==30 and not next(objects))
    `);
  } finally {lua.global.close()}
});

const token = 'a'.repeat(32);

test('real test-only crowd observer records heap size without requesting collection',async()=>{
  const script=readFileSync('client/gamedata/scripts/zonem.script','utf8');
  const start=script.indexOf('local crowd, next_probe');
  const lua=await Lua.create();
  try {
    const raw=await lua.doString(String.raw`
      local function read_file(name)
        if name=='test.flag' then return '' end
        if name=='crowd-token.txt' then return string.rep('a',32)..'\n' end
      end
      local function path(name) return name end
      local zonem_render={crowd_rows=function() return {'p alpha 1 1 1 1'} end}
      local actor_status={get_satienty=function(visual)assert(not visual);return 0.75 end}
      local actor_status_thirst={get_water_deprivation=function()return 0.12 end}
      local db={actor={radiation=0.01,bleeding=0,power=0.41}}
      local level={get_time_hours=function()return 23 end,get_time_minutes=function()return 59 end}
      local mode,output=nil,''
      local function collectgarbage(arg) mode=arg;return 248.75 end
      io.open=function() return {
        write=function(_,...) output=output..table.concat({...}) end,close=function() end
      } end
      ${script.slice(start,script.indexOf('local function update()',start))}
      crowd_sample(0);crowd_sample(200)
      assert(mode=='count')
      return output
    `);
    const result=readCrowdFrame(raw,token);
    assert.equal(result.luaKiB,248);
    assert.deepEqual(result.conditions,{satiety:0.75,waterDeprivation:0.12,radiation:0.01,bleeding:0,stamina:0.41,minute:1439});
    assert.throws(()=>readCrowdFrame(raw.replace('1439','1440'),token),/condition/);
    assert.equal(result.peers[0].id,'alpha');
  } finally {lua.global.close()}
});
const frame = (...rows) => `ZMC1 ${token} 1 4 200 0\ndt 49 50 0 51\n${rows.map((row) => row + '\n').join('')}END\n`;

test('reads only complete telemetry for the test token and validates attachment hierarchy', () => {
  assert.equal(readCrowdFrame(frame().slice(0, -1), token), undefined);
  assert.equal(readCrowdFrame(frame(), 'b'.repeat(32)), undefined);
  assert.deepEqual(readCrowdFrame(frame(), token).durations, [49, 50, 0, 51]);
  assert.equal(readCrowdFrame(frame(),token).luaKiB,undefined);
  assert.equal(readCrowdFrame(frame('heap 35100','p alpha 1 1 1 1'),token).luaKiB,35100);
  assert.throws(()=>readCrowdFrame(frame('heap 4294967296'),token),/heap/);
  assert.throws(()=>readCrowdFrame(frame('heap 10','heap 11'),token),/peer row/);
  assert.throws(() => readCrowdFrame(frame('p crowd-0001 1 0 1 0'), token), /hierarchy/);
  assert.throws(() => readCrowdFrame(frame('p crowd-0001 1 1 1 1', 'p crowd-0001 1 1 1 1'), token), /peer row/);
  assert.throws(() => readCrowdFrame(frame().replace('49', '60001'), token), /timing/);
});

test('checks visible attachment health and roster identity', () => {
  const good = readCrowdFrame(frame('p crowd-0001 1 1 1 1'), token);
  assert.equal(crowdHealth(good, 1, ['crowd-0001']).ok, true);
  assert.equal(crowdHealth(good, 1, ['crowd-0002']).ok, false);
  const broken = readCrowdFrame(frame('p crowd-0001 1 1 0 0', 'p crowd-0002 0 1 1 1'), token);
  assert.deepEqual(crowdHealth(broken, 1, ['crowd-0001']), {
    ok: false, expected: 1, deployed: 0, matches: true, missing: ['crowd-0001'], orphaned: ['crowd-0002'], errors: 0,
  });
});

function syntheticGame(_root, dir) {
  const token = readFileSync(join(dir, 'crowd-token.txt'), 'utf8').trim();
  const { level, x, y, z, yaw } = cordonSpawn(0);
  let pose = [x, y, z, yaw], ack = 0, seq = 0, frame = 0, done;
  const exited = new Promise((resolve) => { done = resolve; });
  const stop = () => { clearInterval(ticks); done({ code: 0, signal: null }); };
  const ticks = setInterval(() => {
    const worldFile = join(dir, 'world.txt');
    const [head, ...rows] = existsSync(worldFile) ? readFileSync(worldFile, 'utf8').trimEnd().split('\n') : [''];
    const [, command, verb, , ...place] = head.split(' ');
    if (verb === 'quit') return stop();
    if (verb === 'place') { ack = Number(command); pose = place.map(Number); }
    const [x, y, z, yaw] = pose;
    const ids = rows.filter((row) => row.startsWith('crowd-')).map((row) => row.split(' ')[0]);
    frame++;
    writeFileSync(join(dir, 'actor.txt'), `ZM2 ${frame} ${level} ${x} ${y} ${z} ${ack} ${ids.length} ${yaw}\n`);
    if (frame % 4) return;
    const telemetry = [`ZMC1 ${token} ${++seq} ${frame} ${frame * 50} 0`, 'dt 50 50 50 50',
      'heap '+(200+ids.length), ...ids.map((id) => `p ${id} 1 1 1 1`), 'END', ''];
    writeFileSync(join(dir, 'crowd-render.txt'), telemetry.join('\n'));
  }, 50);
  return { pid: process.pid, exited, dispose: stop };
}

function demo(t, settings) {
  const game = mkdtempSync(join(tmpdir(), 'zonem-crowd-'));
  t.after(() => rmSync(game, { recursive: true, force: true }));
  const output = join(game, 'report.json');
  const args = { game, output, peers: 2, baselineSeconds: 0.52, seconds: 0.74, startupMs: 12000, minSamples: 8, ...settings };
  return { game, output, execute: () => runCrowd(args, { launchGame: syntheticGame, sampleProcess: () => null }) };
}

test('real loopback server and bridge cap a moving crowd and clean up after departure', { timeout: 20000 }, async (t) => {
  const instance = demo(t, { peers: 48, p95Ms: 50, afterSeconds:0.6, stationarySeconds:0.65 });
  const report = await instance.execute();
  assert.equal(report.phases.baseline.expectedPerBatch, 0);
  assert.equal(report.phases.baseline.luaKiB.first,200);
  assert.equal(report.phases.stationary.luaKiB.peak,247);
  assert.equal(report.phases.crowd.luaKiB.peak,247);
  assert.deepEqual(report.phases.after.luaKiB,{first:200,peak:200,last:200});
  assert.equal(report.phases.crowd.expectedPerBatch, 47);
  assert.equal(report.phases.crowd.distinctPeers, 47);
  assert.equal(report.phases.crowd.timing.p95MsUpper, 50);
  assert.equal(report.movingPeers, 48);
  assert.equal(report.departureVerified, true);
  assert.equal(report.ok, true);
  assert.equal(JSON.parse(readFileSync(instance.output, 'utf8')).ok, true);
  assert.equal(existsSync(join(instance.game, 'appdata', 'zonem')), false);
  assert.equal(existsSync(join(instance.game, '.zonem-crowd.lock')), false);
});

test('a missed frame budget records failure and still cleans up', { timeout: 12000 }, async (t) => {
  const instance = demo(t, { p95Ms: 49 });
  await assert.rejects(instance.execute(), /exceeded the 49 ms budget/);
  const report = JSON.parse(readFileSync(instance.output, 'utf8'));
  assert.equal(report.ok, false);
  assert.equal(report.departureVerified, true);
  assert.equal(existsSync(join(instance.game, 'appdata', 'zonem')), false);
  assert.equal(existsSync(join(instance.game, '.zonem-crowd.lock')), false);
});

test('NPC walk ignores warmup, records long stalls and requires a moving target', () => {
  const args = ['--game', '.', '--output', 'trace.json', '--disposable', '--npc-walk'];
  assert.equal(parseCrowdArgs(args).npcWalk, true);
  assert.throws(() => parseCrowdArgs([...args, '--seconds', '31']), /short NPC walk/);
  const frames = Array.from({ length: 301 }, (_, i) => [i * 10, i / 100, Math.floor(i / 25) / 4]);
  assert.equal(measureWalk(frames).pausedFrames, 0);
  for (let i = 151; i <= 165; i++) frames[i][1] = 1.5;
  assert.deepEqual(measureWalk(frames), { movingFrames: 169, pausedFrames: 15, worstStallMs: 150 });
  assert.throws(() => measureWalk(frames.map(([time, x]) => [time, x, 0])), /movement/);
});

test('busy weapon injection requires the disposable owner menu test', () => {
  const args = ['--game', '.', '--output', 'trace.json', '--disposable', '--busy-pm'];
  assert.throws(() => parseCrowdArgs(args), /requires --owner-menu/);
  assert.equal(parseCrowdArgs([...args,'--owner-menu']).busyPm,true);
});
