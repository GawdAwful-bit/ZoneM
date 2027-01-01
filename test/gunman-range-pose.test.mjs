import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { instrumentGunmanPose, parseGunmanPose, summarizeGunmanPose } from '../harness/gunman-range-pose.mjs';

const read = relative => readFileSync(new URL(relative, import.meta.url), 'utf8');
const epoch = '1'.repeat(29);
const observer = read('../harness/gunman-range-pose.script');
const targets = read('../dedicated/zonem_targets.script');
const host = read('../dedicated/zonem_host.script');

test('instrumentation preserves native setters and fails closed on changed or duplicate anchors', async () => {
  const staged = instrumentGunmanPose(targets,host,observer,epoch);
  assert.equal(staged.targets.match(/npc:set_npc_position\(pos\)/g).length,1);
  assert.match(staged.targets, /pcall\(gunpose_correction, true\)\s+npc:set_npc_position\(pos\)\s+pcall\(gunpose_correction, false\)/);
  assert.equal(staged.host.match(/db.actor:set_actor_position\(v,false,false\)/g).length,1);
  assert.match(staged.host, /pcall\(zonem_targets.gunman_range_pose_camera, true, v, id\)\s+db.actor:set_actor_position/);
  assert.match(staged.host, /db.actor:set_actor_direction[^\r\n]+\s+pcall\(zonem_targets.gunman_range_pose_camera, false, v, id\)/);
  assert.throws(() => instrumentGunmanPose(targets.replace('npc:set_npc_position(pos)','npc:set_npc_position(other)'),
    host,observer,epoch), /anchor changed/);
  assert.throws(() => instrumentGunmanPose(targets+targets,host,observer,epoch), /anchor changed/);
  assert.throws(() => instrumentGunmanPose(targets,host,observer,'not an epoch'), /worker epoch/);
  const lua = await Lua.create();
  try {
    const variant = instrumentGunmanPose(targets,host,observer,epoch,true);
    assert.equal(staged.targets.includes('math.abs(actual.y - pos.y)'),false);
    const rule = variant.targets.match(/if (dx\*dx .*?) then/)[1];
    const reassert=instrumentGunmanPose(targets,host,observer,epoch,false,true);
    assert.match(reassert.targets,/npc:set_enable_movement_collision\(false\)\s+npc:set_npc_position\(pos\)/);
    assert.equal(reassert.targets.includes('math.abs(actual.y - pos.y)'),false);
    lua.ctx.reassert=reassert.targets;
    await lua.doString('assert(loadstring(reassert))');
    lua.ctx.variant=variant.targets;
    await lua.doString(`assert(loadstring(variant))
      local function correct(dx,dy,dz)
        local actual, pos = {y=dy}, {y=0}
        return ${rule}
      end
      assert(not correct(0.00003,-0.0284,0.00008))
      assert(correct(0.021,0,0) and correct(0,-0.051,0) and correct(0,0,-0.021))
      assert(correct(0.016,0,0.016) and correct(0,0.051,0))`);
    lua.ctx.targetSource = staged.targets;
    lua.ctx.hostSource = staged.host;
    await lua.doString('assert(loadstring(targetSource));assert(loadstring(hostSource))');
  } finally {
    lua.global.close();
  }
});

test('captures exact setter and camera boundaries, ALife state and independent motion between corrections', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.source = 'local gunpose_epoch="' + epoch + '"\n' + observer;
    lua.ctx.epoch = epoch;
    let output;
    lua.ctx.capture = text => { output = text; };
    await lua.doString(String.raw`
      local files,callbacks={},{}
      local now=1000
      local function point(x,y,z) return {x=x,y=y,z=z} end
      local function object(id,name,x,lv,gv)
          return {x=x,dir=point(0,0,1),lv=lv,gv=gv,id=function() return id end,
              name=function() return name end,section=function() return 'sim_default_stalker_0' end,
              position=function(self) return point(self.x,2.3,95.9) end,
              direction=function(self) return self.dir end,
              level_vertex_id=function(self) return self.lv end,game_vertex_id=function(self) return self.gv end}
      end
      local proxy=object(1020,'proxy',-15.4,281338,249)
      local actor=object(1,'viewer',-100,700,82)
      db={actor=actor}
      level={
          object_by_id=function(id) if id==1020 then return proxy end end,
          vertex_id=function(pos) if pos.x> -15 then return 282266 end return 281338 end,
          vertex_position=function(id)
              if id==281338 then return point(-15.4,2.39549,95.9) end
              return point(-14.7,2.411592,95.9)
          end
      }
      local native={position=point(-15.4,2.39549,95.9),angle=point(0,1.5,0),
          m_level_vertex_id=281338,m_game_vertex_id=249,name=function() return 'proxy' end,
          section_name=function() return 'sim_default_stalker_0' end}
      function alife() return {object=function(_,id) if id==1020 then return native end end} end
      function game_graph()
          return {valid_vertex_id=function(_,id) return id<65535 end,vertex=function()
              return {level_id=function() return 1 end,level_vertex_id=function() return 281338 end,
                  level_point=function() return point(-15.4,2.39549,95.9) end,
                  game_point=function() return point(30,10,50) end}
          end}
      end
      function getFS() return {update_path=function(_,_,p) return p end} end
      function RegisterScriptCallback(event,fn) callbacks[event]=fn end
      function time_global() return now end
      function device() return {cam_dir=point(1,0,0)} end
      io.open=function(name,mode)
          if mode=='rb' then
              if not files[name] then return end
              return {read=function(_,size) return files[name]:sub(1,size) end,close=function() return true end}
          end
          if mode=='wb' then files[name]='' end
          return {write=function(_,text) files[name]=(files[name] or '')..text;return true end,
              close=function() return true end}
      end
      local run=[[
          local record={player='token',name='proxy',section='sim_default_stalker_0',engine=1020}
          local pos=point(-15.4,2.39549,95.9)
          gunpose_remember_spawn(record,pos,281338,249)
          gunpose_mark(proxy,pos,record,'4',281338)
          now=1025;gunpose_correction(true)
          proxy.x=-14.885
          gunpose_correction(false)
          now=1045;callbacks.npc_on_update(proxy)
          now=1060;proxy.x=-15.4
          callbacks.actor_on_update()
          now=1070;gunman_range_pose_camera(true,point(-26,2.5,91),500)
          actor.x=-26
          actor.dir=point(1,0,0)
          gunman_range_pose_camera(false,point(-26,2.5,91),500)
          now=1150;files['zonem/gunman-range-pose-stop.txt']=epoch..'\n'
          callbacks.actor_on_update()
          capture(files['zonem/gunman-range-pose-trace.txt'])
      ]]
      -- Supply the implementation and the stimulus as one chunk so the exact setter
      -- witnesses retain the same local scope they have in the instrumented module.
      local environment=setmetatable({
          proxy=proxy,actor=actor,point=point,callbacks=callbacks,files=files,
      },{__index=_G,__newindex=function(t,k,v) if k=='now' then now=v else rawset(t,k,v) end end})
      setfenv(assert(loadstring(source..'\n'..run)),environment)()
    `);
    const parsed = parseGunmanPose(output, epoch, 1020);
    assert.equal(parsed.reason, 'requested');
    assert.deepEqual(parsed.samples.map(s => s.kind), ['I','B','A','N','F','C','D']);
    const after = parsed.samples[2];
    assert.deepEqual(parsed.spawn, { levelVertex:281338, gameVertex:249, position:[-15.4,2.39549,95.9] });
    assert.deepEqual(parsed.samples[0].spawnGame.gamePoint, [30,10,50]);
    assert.equal(after.mappedOnlineVertex, 282266);
    assert.equal(after.proxy.levelVertex, 281338);
    assert.deepEqual(after.alife.position, [-15.4,2.39549,95.9]);
    assert.deepEqual(after.alife.angles, [0,1.5,0]);
    assert.deepEqual(after.requestedNode, [-15.4,2.39549,95.9]);
    const report = summarizeGunmanPose(parsed, [
      { serial:1,at:1050,launch:{ targetRoot:[-14.885,2.3,95.9] } },
      { serial:2,at:1070,launch:{ targetRoot:[-15.4,2.3,95.9] } },
    ]);
    assert.equal(report.offCommandImmediately,1);
    assert.ok(report.maxBetweenCorrectionDrift > 0.51);
    assert.deepEqual(report.cameraMoves[0].actorDelta, [74,0,0]);
    assert.equal(report.shotBrackets[0].toBefore,0);
    assert.equal(report.shotBrackets[1].sameClockSample,true);
    assert.equal(report.unmatched,0);
    assert.equal(parseGunmanPose(output.slice(0,-9), epoch).reason,null);
    assert.throws(() => parseGunmanPose(output, '2'.repeat(29)), /epoch mismatch/);
    assert.throws(() => parseGunmanPose(output, epoch, 1021), /sample identity/);
  } finally {
    lua.global.close();
  }
});
