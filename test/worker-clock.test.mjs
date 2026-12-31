import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { Lua } from 'wasmoon-lua5.1';
import { connectSimulation } from '../src/simulation.mjs';
import { createZones } from '../src/zones.mjs';
import { clockSample } from '../harness/worker-clock.mjs';
import { startServer } from '../src/server.mjs';

test('live clock evidence requires a complete sample from the correct worker, request and day wrap',()=>{
  const id='1'.repeat(29);
  const frame=id+' 14 3 1439 1 4 advance 6 w_clear1\nEND\n';
  assert.equal(clockSample(frame,id,14).gap,4);
  assert.equal(clockSample(frame,id,15),undefined);
  assert.equal(clockSample(frame,'0'.repeat(29),14),undefined);
  assert.equal(clockSample(frame.slice(0,-2),id,14),undefined);
  assert.throws(()=>clockSample(frame.replace('4 advance','5 advance'),id,14),/Invalid/);
});

test('two independent map workers keep receiving the same persistent clock with no clients',async t=>{
  const root=mkdtempSync(join(tmpdir(),'zonem-map-clocks-'));
  const dirs={}, levels=['l01_escape','l02_garbage'];
  const zones=createZones({enabled:levels,async start(level){
    const dir=dirs[level]=mkdtempSync(join(root,'zone-'));
    const clockEpoch=String(levels.indexOf(level)+1).repeat(29);
    writeFileSync(join(dir,'worker-epoch.txt'),clockEpoch+'\n');
    const simulation=connectSimulation(dir,level,{clockEpoch});
    return {simulation,stop:async()=>simulation.close()};
  }});
  const server=await startServer({host:'127.0.0.1',port:0,dbPath:join(root,'world.sqlite'),accounts:{test:'a'.repeat(64)},playtest:true,zones});
  t.after(async()=>{await server.close();await zones.stop();rmSync(root,{recursive:true,force:true})});
  await Promise.all(levels.map(level=>zones.ensure(level)));
  function sample(i) {return readFileSync(join(dirs[levels[i]],'clock-target.txt'),'utf8').trim().split(' ')}
  await delay(2400);
  assert.equal(server.stats().online,0);
  assert.equal(sample(0)[0],'1'.repeat(29));
  assert.equal(sample(1)[0],'2'.repeat(29));
  assert.deepEqual(sample(0).slice(1),sample(1).slice(1));
  writeFileSync(join(dirs[levels[1]],'worker-epoch.txt'),'3'.repeat(29)+'\n');
  const prior=sample(1);
  zones.simulation.syncClock({minute:12,weather:'w_clear1'});
  assert.deepEqual(sample(1),prior);
  assert.equal(sample(0)[2],'12');
  const prev=sample(0);
  const attached=connectSimulation(dirs[levels[0]],levels[0],{clockEpoch:prev[0]});
  try {
    attached.syncClock({minute:13,weather:'w_clear1'});
    assert.equal(Number(sample(0)[1]),Number(prev[1])+1);
  } finally { attached.close(); }
  attached.syncClock({minute:14,weather:'w_clear1'});
  assert.equal(sample(0)[2],'13');
});

test('real worker Lua clock defers effects and scripted time and bounds advance across three simulated days',async()=>{
  const lua=await Lua.create();
  const source=readFileSync('dedicated/zonem_host.script','utf8');
  const clock=source.slice(source.indexOf('local worker_clock\n'),source.indexOf('local function worker_snapshot('));
  try {
    await lua.doString(String.raw`
local namespace=string.rep('1',29)
local files={['worker-epoch.txt']=namespace..'\n',['clock-mode.txt']='align '..namespace..'\n'}
function path(name) return name end
function read_file(name) return files[name] end
local game,rate,sky,wfx,jumps,seq,now=1439,6,'w_cloudy1',false,0,0,0
local sample
io.open=function()return {write=function(_,data)sample=data end,close=function()end} end
level={
    get_time_factor=function() return rate end,set_time_factor=function(f)rate=f end,
    get_time_hours=function()return math.floor(game/3600)%24 end,
    get_time_minutes=function()return math.floor(game/60)%60 end,
    is_wfx_playing=function() return wfx end,
    change_game_time=function(d,h,m)
        assert(d==0 and h==0 and m>0 and m<=2)
        game=game+m*60;jumps=jumps+1
    end,
    get_weather=function()return sky end,set_weather=function(w)sky=w end
}
${clock}
local function tick(target)
    now=now+2000;seq=seq+1
    files['clock-target.txt']=namespace..' '..seq..' '..target..' w_clear1\n'
    worker_clock(now,false)
end
game=1439*60
tick(2)
assert(jumps==1 and game==1441*60 and sky=='w_clear1')
game=60
tick(1439)
assert(jumps==1 and rate==5.4)
rate=6
tick(1439)
assert(rate==5.4)
worker_clock(now+6500,false)
assert(rate==6)
now=now+6500
tick(1439)
assert(rate==5.4)
worker_clock(now,true)
assert(rate==6)
rate=10
tick(9)
assert(rate==10 and jumps==1 and sample:match('script'))
rate=6;wfx=true;sky='storm'
tick(9)
assert(sky=='storm' and jumps==1)
wfx=false
tick(900)
assert(sample:match('outside') and jumps==1)
local server=1438*60
game=server+120
for i=1,21600 do
    tick(math.floor(server/60)%1440)
    if i==5000 then game=game-300 end
    if i>=5000 and i<5005 then
        assert(math.abs(server-game)<=300)
    elseif i>120 then
        assert(math.abs(server-game)<=120,i.." "..(game-server).." "..rate.." "..tostring(sample))
    end
    server=server+12;game=game+2*rate
end
assert(jumps>=2 and rate==6)
files['clock-mode.txt']='observe '..namespace..'\n'
${clock}
files['clock-target.txt']=namespace..' 1 5 w_clear1\n'
local saved=jumps
game=0;sky='w_cloudy1'
worker_clock(now,false)
assert(jumps==saved and game==0 and rate==6 and sky=='w_cloudy1' and sample:match('observed'))
files['clock-mode.txt']='align '..namespace..' fresh\n'
${clock}
game=540*60
for n=1,30 do
    files['clock-target.txt']=namespace..' '..n..' 600 w_clear1\n'
    worker_clock(now+n*2000,false)
end
assert(game==599*60)
files['clock-target.txt']=namespace..' 31 660 w_clear1\n'
worker_clock(now+62000,false)
assert(game==599*60 and sample:match('outside'))
`);
  } finally { lua.global.close(); }
});
