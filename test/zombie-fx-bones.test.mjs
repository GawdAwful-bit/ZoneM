import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { creatureMotionReader } from '../harness/creature-clip-coverage.mjs';
import { compareZombieBones, parseZombieBones } from '../harness/zombie-fx-bones.mjs';

const token = '2'.repeat(32);
const model = String.raw`monsters\zombie\zombie_2`;
const header = 'ZMZOMBIEBONES1 ' + token + ' ' + model + ' stand_walk_fwd_0 right';

function capture({ effect = 'position', phaseDrift = false, differentBone = false, frozen = false } = {}) {
  const lines = [header];
  for (const trial of [1,2]) {
    lines.push('TRIAL ' + trial + ' 8580');
    for (let id=0; id<20; id++) lines.push('B ' + id + ' bone_' + id);
    for (let time=0; time<=3650; time+=50) {
      lines.push('S ' + time);
      for (let id=0; id<20; id++) {
        const target = differentBone ? trial : 1;
        const cycle = frozen ? 0 : 0.02 * Math.sin(time / 125);
        const active = effect === 'spike' ? time === 750 : time >= 700 && time <= 900;
        const pair = [1,2].flatMap(slot => {
          const treated = active && slot === trial && id === target;
          const offset = (treated && (effect === 'position' || effect === 'spike') ? 0.025 : 0) +
            (phaseDrift && slot === trial && time < 450 ? 0.015 : 0);
          const angle = treated && effect === 'rotation' ? 0.12 : 0;
          return [cycle+offset,id*0.05,0,Math.cos(angle),Math.sin(angle),0,-Math.sin(angle),Math.cos(angle),0];
        });
        lines.push('P ' + id + ' ' + pair.map(n => n.toFixed(6)).join(' '));
      }
      if (time === 650) lines.push('H 650 ' + trial);
    }
    lines.push('STOP ' + trial);
  }
  return [...lines, 'END', ''].join('\n');
}

test('requires bone movement after the hit in both treatment slots', () => {
  for (const effect of ['position','rotation']) {
    const out = compareZombieBones(parseZombieBones(capture({ effect }), token));
    assert.deepEqual(out.replicatedBones, ['bone_1']);
    assert.deepEqual(out.results.map(trial => trial.treatedSlot), [1,2]);
    assert.ok(out.results.every(trial => trial.bones[0].samples>=3));
  }
});

test('rejects receipt-only, one-frame spikes, unmatched control phases, and an unrelated bone on the second trial', () => {
  for (const [options, reason] of [
    [{ effect:'none' }, /no sustained bone/],
    [{ effect:'spike' }, /no sustained bone/],
    [{ phaseDrift:true }, /unmatched base-cycle phase/],
    [{ differentBone:true }, /No affected bone reproduced/],
    [{ frozen:true }, /control cycle did not advance/],
  ]) assert.throws(() => compareZombieBones(parseZombieBones(capture(options), token)), reason);
});

test('requires a complete trace with the exact model, hit side, clock and cohort', () => {
  const data = capture();
  assert.equal(parseZombieBones(data.slice(0,-5), token), undefined);
  assert.throws(() => parseZombieBones(data, 'c'.repeat(32)), /session/);
  assert.throws(() => parseZombieBones(data.replace('zombie_2', 'zombie_3'), token), /model/);
  assert.throws(() => parseZombieBones(data.replace(' right\n', ' left\n'), token), /side/);
  assert.throws(() => parseZombieBones(data.replace('H 650 2', 'H 650 1'), token), /wrong-arm/);
  assert.throws(() => parseZombieBones(data.replace('TRIAL 2 8580', 'TRIAL 2 9000'), token), /clip duration/);
  assert.throws(() => parseZombieBones(data.replace('S 50\n', 'S 0\n'), token), /clock/);
  assert.throws(() => parseZombieBones(data.replace('B 1 bone_1', 'B 1 bone_0'), token), /manifest/);
  assert.throws(() => parseZombieBones(data.replace('1.000000', '0.000000'), token), /bone transform/);
});

const meshes = process.env.ZONEM_CREATURE_MESHES ??
  fileURLToPath(new URL('../.local/motions8-assets/ogf/meshes/monsters', import.meta.url));
test('stock zombie_2 has a finite base cycle and the directional FX track', { skip:!existsSync(meshes) }, () => {
  const motions = creatureMotionReader(meshes)(model);
  assert.deepEqual(motions.get('stand_walk_fwd_0'), { fx:false, stopAtEnd:true });
  assert.deepEqual(motions.get('fx_stand_r'), { fx:true, stopAtEnd:false });
});

test('Lua samples model-local bone transforms and reverses the treated attachment', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.source = readFileSync(new URL('../harness/zombie-fx-bones.script', import.meta.url), 'utf8');
    lua.ctx.token = token;
    lua.ctx.model = model;
    let text;
    lua.ctx.capture = trace => { text = trace; };
    await lua.doString(String.raw`
      local files={['zonem-zombie-fx-bones/request.txt']=token..'\n'}
      local callbacks, roots, effected, starts={},{},{},{}
      local now,places,removed,quit=0,0,0,0
      function RegisterScriptCallback(name,fn) callbacks[name]=fn end
      function time_global() return now end
      function device() return {precache_frame=0} end
      function getFS() return {update_path=function(_,_,name) return name end} end
      function vector() return {set=function(_,x,y,z) return {x=x,y=y,z=z,getH=function() return -x end} end} end
      function get_console() return {execute=function(_,command) assert(command=='quit');quit=quit+1 end} end
      local function noop() end
      game={prefetch_model=noop}
      db={actor={alive=function() return true end,set_actor_direction=noop,
        set_actor_position=function(_,_,exact,keep) assert(exact and not keep);places=places+1 end}}
      io.open=function(path,mode)
        if mode=='rb' then
          if not files[path] then return end
          return {read=function(_,limit) return files[path]:sub(1,limit) end,close=function() return true end}
        end
        if mode=='wb' then files[path]='' end
        return {write=function(_,str) files[path]=files[path]..str;return true end,close=function() return true end}
      end
      local function frame(x,y,z)
        return {c={x=x,y=y,z=z},i={x=1,y=0,z=0},j={x=0,y=1,z=0},k={x=0,y=0,z=1}}
      end
      local function passive()
        return {get_visible=function() return true end,get_physics_shell=noop,get_toplevel_parent=noop,
          get_collidable=function() return false end,get_obstacle=function() return false end,
          get_cam_collide=function() return false end,force_update_xform=noop}
      end
      level={name=function() return 'l01_escape' end,
        get_attachment=function(name) return roots[name] end,
        remove_attachment=function(name) assert(roots[name]);roots[name]=nil;removed=removed+1 end,
        add_visual_attachment=function(name)
          assert(not roots[name])
          local root=passive()
          roots[name]=root
          root.set_position=function(_,x,y,z) root.anchor={x=x,y=y,z=z} end
          root.set_rotation=noop
          root.add_attachment=function(_,child,asset)
            assert(child=='body' and asset==model)
            local body=passive()
            body.play_motion=function(_,clip,mix,speed)
              assert(clip=='stand_walk_fwd_0' and not mix and speed==0.4)
              body.begin=now
              starts[#starts+1]=now
              return 8580
            end
            body.play_creature_hit_fx=function(_,side)
              assert(side=='right' and not body.hit)
              body.hit=now
              effected[#effected+1]=name
              return true
            end
            body.list_bones=function()
              local names={}
              for i=0,19 do names[i]='bone_'..i end
              return names
            end
            body.bone_visible=function() return true end
            body.get_transform=function() return frame(root.anchor.x,root.anchor.y,root.anchor.z) end
            body.bone_transform=function(_,id)
              local sway=0.02*math.sin((now-body.begin)/125)
              local difference=body.hit and now>body.hit and now-body.hit<=250 and id==1 and 0.03 or 0
              return frame(root.anchor.x+sway+difference,root.anchor.y+id*0.05,root.anchor.z)
            end
            return body
          end
          return root
        end}
      assert(loadstring(source))()
      on_game_start()
      for i=1,170 do now=now+50;callbacks.actor_on_update() end
      assert(not files['zonem-zombie-fx-bones/error.txt'],files['zonem-zombie-fx-bones/error.txt'])
      assert(places==1 and removed==4 and next(roots)==nil and #effected==2)
      assert(starts[1]==starts[2] and starts[3]==starts[4])
      assert(effected[1]=='zonem_zombie_fx_left' and effected[2]=='zonem_zombie_fx_right')
      assert(files['zonem-zombie-fx-bones/done.txt']==token..'\n')
      capture(files['zonem-zombie-fx-bones/trace.txt'])
      files['zonem-zombie-fx-bones/quit.txt']=token..'\n'
      callbacks.actor_on_update()
      assert(quit==1 and files['zonem-zombie-fx-bones/quit-ack.txt']==token..'\n')
    `);
    const report = compareZombieBones(parseZombieBones(text, token));
    assert.deepEqual(report.replicatedBones, ['bone_1']);
    assert.ok(report.results.every(trial => trial.bones[0].meters >= 0.029));
  } finally {
    lua.global.close();
  }
});
