import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { adjudicatePeerWalk, loadPeerLane, parsePeerWalk } from '../harness/remote-peer-walk.mjs';

const token = '4'.repeat(32);
const course = { left:-1.75, right:1.75, x:0, y:0, z:0 };
const pair = (leg, { step = 30, lateral = 0, bodyX = 0, outcome = 'reached', pointY = 0 } = {}) => {
  const direction = leg % 2 ? 1 : -1;
  const rows = Array.from({ length:21 }, (_, index) => {
    const x = (-1.75 + index * 0.175) * direction;
    const actor = [x, pointY, lateral].map(value => value.toFixed(6)).join(' ');
    const body = [bodyX,0,0,bodyX,0,0].map(value => value.toFixed(6)).join(' ');
    return `s ${index * step} ${actor} ${leg >= 3 ? body : '-'}`;
  });
  return ['ZMPEERWALK1 ' + token + ' ' + leg, ...rows, outcome, 'END', ''].join('\n');
};
const decoded = (leg, options) => parsePeerWalk(pair(leg, options), token, leg);

test('requires actual sampled overlap with the attachment axis on both accepted directions', () => {
  const legs = [1,2,3,4].map(leg => decoded(leg));
  const results = adjudicatePeerWalk(legs, course);
  assert.deepEqual(results.map(({ direction }) => direction), [1,-1,1,-1]);
  assert.equal(results[2].minBodyDistance, 0);
  assert.ok(results[3].closeSamples >= 2);
  assert.throws(() => adjudicatePeerWalk([legs[0], legs[1], decoded(3, { outcome:'timeout' }), legs[3]], course),
    /did not walk/);
  assert.throws(() => adjudicatePeerWalk([legs[0], legs[1], decoded(3, { lateral:0.19 }), legs[3]], course),
    /no observed overlap/);
  assert.throws(() => adjudicatePeerWalk([legs[0], legs[1], decoded(3, { pointY:0.35 }), legs[3]], course),
    /no observed overlap/);
  assert.throws(() => adjudicatePeerWalk([legs[0], legs[1], decoded(3, { bodyX:0.26 }), legs[3]], course),
    /off the peer anchor/);
  assert.throws(() => adjudicatePeerWalk([legs[0], legs[1], decoded(3, { step:150 }), legs[3]], course),
    /discontinuous/);
  assert.throws(() => adjudicatePeerWalk([legs[0], legs[1], decoded(3, { step:100 }), legs[3]], course),
    /relative to control/);
});

test('rejects stale sessions, incomplete traces, invalid positions and the wrong attachment presence', () => {
  const text = pair(3);
  assert.equal(parsePeerWalk(text.slice(0,-4), token, 3), undefined);
  assert.throws(() => parsePeerWalk(text, 'b'.repeat(32), 3), /session/);
  assert.throws(() => parsePeerWalk(text, token, 4), /session/);
  assert.throws(() => parsePeerWalk(text.replace('0.000000','nan'), token, 3), /coordinate/);
  assert.throws(() => parsePeerWalk(text.replace('s 30 ','s 0 '), token, 3), /sample/);
  assert.throws(() => parsePeerWalk(pair(2).replace('ZMPEERWALK1 ' + token + ' 2', 'ZMPEERWALK1 ' + token + ' 3'), token, 3),
    /sample/);
});

test('pinned Cordon preflight places the lane on clear stock geometry', {
  skip: !process.env.ZONEM_CORDON_GEOMETRY,
}, () => {
  const { course:stock } = loadPeerLane(process.env.ZONEM_CORDON_GEOMETRY);
  assert.equal(stock.right - stock.left, 3.5);
  assert.ok(Math.abs(stock.y - stock.startY) < 0.05);
});

for (const disappear of [false,true]) {
  test(disappear ? 'Lua releases input if the body disappears mid-walk' : 'Lua places once and drives all four legs with stock inputs', async () => {
    const lua = await Lua.create();
    try {
      lua.ctx.source = readFileSync(new URL('../harness/remote-peer-walk.script', import.meta.url), 'utf8');
      lua.ctx.token = token;
      lua.ctx.disappear = disappear;
      const traces = [];
      lua.ctx.addTrace = trace => traces.push(trace);
      await lua.doString(String.raw`
        local prefix = 'zonem/remote-peer-walk-'
        local files = { [prefix..'plan.txt']=token..' -1.75 1.75 0 0 visual\n' }
        local now, position, direction, attached = 0,nil,0,false
        local presses,holds,releases,placements=0,0,0,0
        local callbacks={}
        function RegisterScriptCallback(name, fn) callbacks[name]=fn end
        function getFS() return {update_path=function(_,_,leaf) return leaf end} end
        function time_global() return now end
        function device() return {precache_frame=0} end
        function IsMoveState() return false end
        local slope=0
        function vector()
          return {set=function(_,x,y,z) return {x=x,y=y,z=z,getH=function() slope=z;return -x end} end}
        end
        key_bindings={kFWD=1}
        function bind_to_dik(key) assert(key==1);return 17 end
        io.open=function(path,mode)
          if mode=='rb' then
            if not files[path] then return end
            return {read=function(_,n) return files[path]:sub(1,n) end,close=function() return true end}
          end
          if mode=='wb' then files[path]='' end
          return {write=function(_,data) files[path]=files[path]..data;return true end,close=function() return true end}
        end
        local body={get_visible=function() return true end, get_transform=function() return {c={x=0,y=0,z=0}} end,
          get_collidable=function() return false end,get_obstacle=function() return false end,
          get_cam_collide=function() return false end,get_physics_shell=function() return nil end,
          bone_position=function(_,name) return {y=name=='bip01_head' and 1.5 or 0} end,
          force_update_xform=function() end}
        local root=setmetatable({get_attachment=function() return body end},{__index=body})
        level={name=function() return 'l01_escape' end,
          add_visual_attachment=function() error('The probe must never create the peer') end,
          get_attachment=function(name) assert(name=='zonem_player_walk-peer');if attached then return root end end,
          press_action=function(key) assert(key==17);presses=presses+1 end,
          hold_action=function(key)
            assert(key==17);holds=holds+1;position.x=position.x+0.175*direction
            -- A fixed heading would accumulate enough drift to miss start four.
            position.z=position.z+0.175*slope+0.003
            if disappear and presses==3 and math.abs(position.x)<1 then attached=false end
          end,
          release_action=function(key) assert(key==17);releases=releases+1 end}
        db={actor={alive=function() return true end,get_current_holder=function() end,
          position=function() return position end,
          set_actor_position=function(_,p,exact,keep)
            assert(exact and not keep);position=p;placements=placements+1
          end,
          set_actor_direction=function(_,x,pitch) assert(pitch==0);direction=x end}}
        assert(loadstring(source))()
        on_game_start()
        local function tick(n)
          for _=1,n do now=now+30;callbacks.actor_on_update() end
        end
        tick(12)
        assert(files[prefix..'ready.txt']==token..' visual\n')
        for leg=1,4 do
          attached=leg>=3
          files[prefix..'go.txt']=token..' '..leg..'\n'
          tick(45)
          if disappear and leg==3 then
            assert(files[prefix..'error.txt']:find('peer presence changed during walk',1,true))
            assert(placements==1 and presses==3 and releases==3)
            return
          end
          assert(not files[prefix..'error.txt'],files[prefix..'error.txt'])
          addTrace(files[prefix..'leg-'..leg..'.txt'])
        end
        attached=false;tick(1)
        assert(placements==1 and presses==4 and holds>=80 and releases==4)
        assert(files[prefix..'departed.txt']==token..'\n')
      `);
      if (!disappear)
        assert.equal(adjudicatePeerWalk(traces.map((trace, index) => parsePeerWalk(trace, token, index + 1)), course).length, 4);
    } finally {
      lua.global.close();
    }
  });
}
