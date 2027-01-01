import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { alignmentDecision, decodeAlignmentReply, runClockAlignment } from '../harness/clock-alignment.mjs';

const epoch = '1'.repeat(29), lease = 'a'.repeat(32), level = 'l01_escape';
const scope = { epoch, lease, level, serial: 1 };
const iso = '2018-10-25T10:40:47.820';
const wire = (state, date, rate = '6.000') =>
  `CLOCKALIGN1 ${epoch} ${lease} ${level} 1 ${state} ${date} ${rate} 0\nEND\n`;

test('clock frames validate full dates, normal rate and exact request scope', async () => {
  await assert.rejects(runClockAlignment({}), /--live/);
  const raw = wire('sample', iso);
  assert.equal(decodeAlignmentReply(raw, scope).gameMs, Date.parse(iso + 'Z'));
  assert.equal(decodeAlignmentReply(raw, { ...scope, serial: 2 }), undefined);
  assert.equal(decodeAlignmentReply(raw, { ...scope, epoch: '2'.repeat(29) }), undefined);
  assert.equal(decodeAlignmentReply(raw.slice(0, -2), scope), undefined);
  assert.equal(decodeAlignmentReply(wire('sample', '2018-02-29T10:40:47.820'), scope), undefined);
  assert.equal(decodeAlignmentReply(wire('sample', iso, '5.400'), scope), undefined);
  assert.equal(decodeAlignmentReply(wire('hazard-guard', '-'), scope).state, 'hazard-guard');
  assert.equal(decodeAlignmentReply(wire('hazard-guard', iso), scope), undefined);
});

test('full-calendar pair bounds include readback lag and only pulse a proved leading worker', () => {
  const a = { ...decodeAlignmentReply(wire('sample', iso), scope), issued: 100, received: 250 };
  const b = { ...a, level: 'l02_garbage', epoch: '2'.repeat(29), issued: 125, received: 300, gameMs: a.gameMs - 23628 };
  assert.deepEqual(alignmentDecision(a, b), {
    state: 'pulse', leader: level, basis: 1, minMs: 22878, maxMs: 24828, maxAbsMs: 24828,
  });
  assert.equal(alignmentDecision(b, a).leader, level);
  assert.equal(alignmentDecision(a, { ...b, received: 900 }).state, 'sample-window');
  assert.equal(alignmentDecision(a, { ...b, gameMs: a.gameMs + 59_000 }).state, 'outside-subminute');
  assert.equal(alignmentDecision(a, { ...b, calendar: '2018-10-26T10:40:47.820' }).state, 'calendar-day');
  assert.equal(alignmentDecision(a, { ...b, state: 'hazard-guard' }).state, 'unavailable');

  const aligned = { ...b, gameMs: a.gameMs - 10_900 };
  assert.equal(alignmentDecision(a, aligned).state, 'pulse');
  assert.equal(alignmentDecision(a, { ...aligned, gameMs: aligned.gameMs + 600 }).state, 'aligned');
});

test('one-sided pulses converge a 24-second lead at stock rate between pulses', () => {
  let lead = 24000, pulses = 0;
  const common = { state: 'sample', calendar: iso, rate: 6, gameMs: Date.parse(iso + 'Z'), issued: 10, received: 110 };
  const a = { ...common, level, epoch, serial: 1 };
  const b = { ...common, level: 'l02_garbage', epoch: '2'.repeat(29), serial: 2 };
  for (let i = 0; i < 150; i++) {
    const phase = alignmentDecision({ ...a, gameMs: a.gameMs + lead }, b);
    if (phase.state === 'aligned') break;
    assert.equal(phase.leader, level);
    pulses++;
    lead -= (6 - 5.4) * 650;
  }
  assert.ok(pulses > 25 && pulses < 55);
  assert.equal(alignmentDecision({ ...a, gameMs: a.gameMs + lead }, b).state, 'aligned');
});

test('native Lua pulses return to stock, reject stale commands and release before stock captures its rate', async () => {
  const lua = await Lua.create();
  try {
    Object.assign(lua.ctx, { script: readFileSync(new URL('../harness/clock-alignment.script', import.meta.url), 'utf8'),
      epoch, lease, map: level });
    await lua.doString(String.raw`
      local files, callbacks, clock, rate, writes = {}, {}, 0, 6, {}
      local paused, weather, started, old_rate = false, false, 0, nil
      local now = {get=function() return 2018,10,25,10,40,24,192 end, diffSec=function() return 12 end}
      local function manager(anchor)
        return {_state_loaded=true, first_update=true, started=false, finished=true, _delta=3600, [anchor]={}}
      end
      local surge, psi = manager('last_surge_time'), manager('last_psi_storm_time')
      local function stock(self)
        old_rate=rate
        started=started+1
        self.started=true
        rate=10
        return 'stock-result'
      end
      surge_manager={SurgeManager=surge, CSurgeManager={start=stock}}
      psi_storm_manager={PsiStormManager=psi, CPsiStormManager={start=stock}}
      level_weathers={valid_levels={[map]=true}}
      level={present=function() return true end, name=function() return map end,
        get_time_factor=function() return rate end, set_time_factor=function(next) rate=next; writes[#writes+1]=next end,
        is_wfx_playing=function() return weather end,
        change_game_time=function() error('time jump') end, set_weather=function() error('weather write') end}
      game={get_game_time=function() return now end}
      db={actor={afterFirstUpdate=true, alive=function() return true end}}
      function has_alife_info() return false end
      function alife() return {} end
      function device() return {precache_frame=0, is_paused=function() return paused end} end
      function time_global() return clock end
      function ini_file() return {r_float_ex=function() return 6 end} end
      function getFS() return {update_path=function(_, _, leaf) return leaf end} end
      function RegisterScriptCallback(name, cb) callbacks[name]=cb end
      io.open=function(path, access)
        if access=='rb' and not files[path] then return nil end
        return {read=function(_, n) return files[path]:sub(1,n) end,
          write=function(_, value) files[path]=value; return true end, close=function() return true end}
      end
      local output='zonem/clock-alignment-reply.txt'
      local function tick(ms) clock=clock+ms; callbacks.actor_on_update() end
      local function send(seq, verb, from)
        files['zonem/clock-alignment-request.txt']='CLOCKALIGN1 '..epoch..' '..lease..' '..seq..' '..verb..' '..from..'\n'
        tick(80)
      end
      local function state(word) assert(files[output]:find(' '..word..' ',1,true), files[output]) end
      files['zonem/worker-level.txt']=map..'\n'
      files['zonem/worker-epoch.txt']=epoch..'\n'
      files['zonem/clock-alignment.flag']='CLOCKALIGN1 '..epoch..' '..lease..' '..map..'\n'
      assert(loadstring(script))(); on_game_start()
      send(1,'sample',0); state('sample')
      send(2,'pulse',1); assert(rate==5.4)
      tick(650); state('released'); assert(rate==6 and #writes==2)
      tick(100); assert(#writes==2)
      send(3,'pulse',1); state('stale-basis'); assert(#writes==2)
      send(4,'sample',0); tick(700); send(5,'pulse',4); state('stale-basis')
      send(6,'sample',0); send(7,'pulse',6)
      rate=6; tick(140); state('stock-reset'); assert(#writes==3)
      surge._delta=60
      send(8,'sample',0); state('hazard-guard'); assert(#writes==3)
      surge._delta=3600
      send(9,'sample',0); send(10,'pulse',9); assert(rate==5.4)
      assert(surge_manager.CSurgeManager.start(surge)=='stock-result')
      state('hazard-start'); assert(old_rate==6 and rate==10 and started==1 and #writes==5)
      surge.started=false; rate=6
      send(11,'sample',0); send(12,'pulse',11)
      rate=10; tick(50); state('rate-override'); assert(rate==10 and #writes==6)
      -- A replacement probe may not resume the same boot's commands.
      callbacks={}
      assert(loadstring(script))(); on_game_start(); assert(not callbacks.actor_on_update)
      writes_after_override = #writes
      -- A separate fixture mailbox exercises the terminal stock-rate handoff.
      files['zonem/clock-alignment-boot.txt']=nil
      files['zonem/clock-alignment-request.txt']=nil
      rate=6
      local previous_start = surge_manager.CSurgeManager.start
      assert(loadstring(script))(); on_game_start()
      assert(surge_manager.CSurgeManager.start ~= previous_start)
      send(1,'sample',0); state('sample')
      send(2,'handoff',1); state('handed-off')
      assert(surge_manager.CSurgeManager.start == previous_start and rate==6)
      send(3,'pulse',1); state('handed-off'); assert(#writes==6)
    `);
    assert.equal(lua.ctx.writes_after_override, 6);
  } finally { lua.global.close(); }
});
