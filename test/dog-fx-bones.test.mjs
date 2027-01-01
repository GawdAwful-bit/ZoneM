import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Lua } from 'wasmoon-lua5.1';
import { creatureMotionReader } from '../harness/creature-clip-coverage.mjs';
import { compareDogBones, dogModels, parseDogBones } from '../harness/dog-fx-bones.mjs';

const token = '8'.repeat(32);
const model = 'dog_white';
const path = String.raw`monsters\dog\dog_white`;
const base = 'stand_walk_fwd_0';
const impact = 'critical_hit_torso_0';
const prefix = ['ZMDOGBONES1', token, path, base, impact].join(' ');
const boneName = index => index ? 'bone_' + index : 'bip01_head';

function fixture({ effect = 'full', mismatch, slowClock = false } = {}) {
  const lines = [prefix];
  for (const ordinal of [1,2]) {
    lines.push('TRIAL ' + ordinal + ' 2000');
    for (let i=0; i<25; i++) lines.push('B ' + i + ' ' + boneName(i));
    for (let time=0; time<=2050; time+=50) {
      if (slowClock && time>50 && time<250) continue;
      const phase = time<650 ? time : time<1300 ? time-650 : time-1300;
      const row = ['S', time];
      for (let i=0; i<25; i++) {
        for (const slot of [1,2]) {
          const flex = mismatch === 'frozen' ? 0 : 0.03*Math.sin(phase/105);
          const inWindow = effect === 'spike' ? time === 850 : time>650 && time<=1150;
          const affected = slot === ordinal && i === (mismatch === 'different-bones' ? ordinal : 0);
          const response = affected && inWindow && effect !== 'none' ? 0.025 : 0;
          const drift = affected && ((mismatch === 'baseline' && time<=650) ||
            (mismatch === 'recovery' && time>=1460)) ? 0.015 : 0;
          row.push((flex+response+drift).toFixed(6), (i*0.02).toFixed(6), '0.000000');
        }
      }
      lines.push(row.join(' '));
      if (time === 650) lines.push('H 650 ' + ordinal + ' 667');
      if (time === 1300) lines.push('R 1300');
    }
    lines.push('STOP ' + ordinal);
  }
  return [...lines,'END',''].join('\n');
}

test('crossing treatment slots must reproduce the same pelvis-relative bone response', () => {
  const evidence = compareDogBones(parseDogBones(fixture(), token, model));
  assert.deepEqual(evidence.replicatedBones, ['bip01_head']);
  assert.deepEqual(evidence.results.map(row => row.treatedSlot), [1,2]);
  assert.ok(evidence.results.every(row => row.bones[0].peakMeters > 0.024));
  for (const [options, reason] of [
    [{ effect:'none' }, /no sustained pelvis-relative movement/],
    [{ effect:'spike' }, /no sustained pelvis-relative movement/],
    [{ mismatch:'baseline' }, /unmatched walk pose/],
    [{ mismatch:'recovery' }, /unmatched walk pose/],
    [{ mismatch:'frozen' }, /control did not advance/],
    [{ mismatch:'different-bones' }, /after swapping/],
    [{ slowClock:true }, /continuous bone samples/],
  ]) assert.throws(() => compareDogBones(parseDogBones(fixture(options), token, model)), reason);
});

test('rejects partial files, model or clip drift and invalid treatment, recovery and bone records', () => {
  const raw = fixture();
  assert.equal(parseDogBones(raw.slice(0,-5), token, model), undefined);
  assert.throws(() => parseDogBones(raw, 'f'.repeat(32), model), /session/);
  assert.throws(() => parseDogBones(raw, token, 'dog_black'), /model/);
  assert.throws(() => parseDogBones(raw.replace(impact, 'stand_fx_r'), token, model), /clip/);
  assert.throws(() => parseDogBones(raw.replace('H 650 2', 'H 650 1'), token, model), /treated slot/);
  assert.throws(() => parseDogBones(raw.replace(' 667\n', ' 700\n'), token, model), /impact duration/);
  assert.throws(() => parseDogBones(raw.replace('R 1300', 'R 1299'), token, model), /walk recovery/);
  assert.throws(() => parseDogBones(raw.replace('B 0 bip01_head','B 0 bip01_pelvis'), token, model), /bone manifest/);
  assert.throws(() => parseDogBones(raw.replace('0.000000','nan'), token, model), /invalid dog skeletal frame/);
});

const meshes = process.env.ZONEM_CREATURE_MESHES ??
  fileURLToPath(new URL('../.local/motions8-assets/ogf/meshes/monsters', import.meta.url));
test('all reported dog visuals have stock finite walk and impact cycles', { skip:!existsSync(meshes) }, () => {
  const motions = creatureMotionReader(meshes);
  for (const name of Object.keys(dogModels)) {
    const clips = motions('monsters\\dog\\' + name);
    assert.deepEqual(clips.get(base), { fx:false, stopAtEnd:true });
    assert.deepEqual(clips.get(impact), { fx:false, stopAtEnd:true });
    assert.equal([...clips.values()].some(clip => clip.fx), false);
  }
});

for (const articulated of [true,false]) {
  test(articulated ? 'Lua starts the matched sham, samples articulation and restores both walks' :
    'Lua pelvis-space capture excludes an attachment-wide shift and rotation', async () => {
    const lua = await Lua.create();
    try {
      lua.ctx.source = readFileSync(new URL('../harness/dog-fx-bones.script', import.meta.url), 'utf8');
      lua.ctx.token = token;
      lua.ctx.modelPath = path;
      lua.ctx.articulated = articulated;
      let trace;
      lua.ctx.saveTrace = raw => { trace = raw; };
      await lua.doString(String.raw`
        local directory='zonem-dog-fx-bones/'
        local files={[directory..'request.txt']=token..' dog_white\n'}
        local callbacks,roots,starts={},{},{}
        local now,removed,placed,quit=0,0,0,0
        function time_global() return now end
        function device() return {precache_frame=0} end
        function RegisterScriptCallback(name,fn) callbacks[name]=fn end
        function getFS() return {update_path=function(_,_,name) return name end} end
        function vector() return {set=function(_,x,y,z) return {x=x,y=y,z=z,getH=function() return -x end} end} end
        function get_console() return {execute=function(_,command) assert(command=='quit');quit=quit+1 end} end
        local function noop() end
        game={prefetch_model=noop}
        db={actor={alive=function() return true end,set_actor_direction=noop,
          set_actor_position=function(_,_,exact,keep) assert(exact and not keep);placed=placed+1 end}}
        io.open=function(name,mode)
          if mode=='rb' then
            if not files[name] then return end
            return {read=function(_,limit) return files[name]:sub(1,limit) end,close=function() return true end}
          end
          if mode=='wb' then files[name]='' end
          return {write=function(_,data) files[name]=files[name]..data;return true end,close=function() return true end}
        end
        local function passive()
          return {get_visible=function() return true end,get_toplevel_parent=noop,get_physics_shell=noop,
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
            root.set_position=function(_,x,y,z) root.x,root.y,root.z=x,y,z end
            root.set_rotation=noop
            root.add_attachment=function(_,child,asset)
              assert(child=='body' and asset==modelPath)
              local body=passive()
              body.bone_id=function(_,bone) assert(bone=='bip01_pelvis');return 0 end
              body.list_bones=function()
                local found={[0]='bip01_pelvis',[1]='bip01_head'}
                for i=2,25 do found[i]='bone_'..i end
                return found
              end
              body.bone_visible=function() return true end
              body.play_motion=function(_,clip,mix,speed,callback)
                assert(not mix)
                starts[#starts+1]={now=now,name=name,clip=clip}
                body.start=now
                body.hit=clip=='critical_hit_torso_0'
                if body.hit then
                  assert(speed==1 and type(callback)=='function')
                  return 667
                end
                assert(clip=='stand_walk_fwd_0' and speed==0.5 and not callback)
                return 2000
              end
              local function frame()
                local angle=body.hit and 0.24 or 0
                local shift=body.hit and 0.3 or 0
                return {c={x=root.x+shift,y=root.y,z=root.z},i={x=math.cos(angle),y=0,z=math.sin(angle)},
                  j={x=0,y=1,z=0},k={x=-math.sin(angle),y=0,z=math.cos(angle)}}
              end
              body.bone_transform=function(_,id) assert(id==0);return frame() end
              body.bone_position=function(_,id)
                local pelvis=frame()
                local x=0.03*math.sin((now-body.start)/105)
                if body.hit and articulated and id==1 then x=x+0.025 end
                return {x=pelvis.c.x+x*pelvis.i.x,y=pelvis.c.y+id*0.02,z=pelvis.c.z+x*pelvis.i.z}
              end
              return body
            end
            return root
          end}
        assert(loadstring(source))()
        on_game_start()
        for i=1,105 do now=now+50;callbacks.actor_on_update() end
        assert(not files[directory..'error.txt'],files[directory..'error.txt'])
        assert(placed==1 and removed==4 and next(roots)==nil)
        assert(#starts==12)
        for i=1,11,2 do assert(starts[i].now==starts[i+1].now) end
        assert(starts[3].clip=='critical_hit_torso_0' and starts[3].name=='zonem_dog_fx_left')
        assert(starts[9].clip=='critical_hit_torso_0' and starts[9].name=='zonem_dog_fx_right')
        assert(starts[4].clip=='stand_walk_fwd_0' and starts[10].clip=='stand_walk_fwd_0')
        assert(files[directory..'done.txt']==token..'\n')
        saveTrace(files[directory..'trace.txt'])
        files[directory..'quit.txt']=token..'\n'
        callbacks.actor_on_update()
        assert(quit==1 and files[directory..'quit-ack.txt']==token..'\n')
      `);
      const parsed = parseDogBones(trace, token, model);
      if (articulated) assert.deepEqual(compareDogBones(parsed).replicatedBones, ['bip01_head']);
      else assert.throws(() => compareDogBones(parsed), /no sustained pelvis-relative movement/);
    } finally {
      lua.global.close();
    }
  });
}
