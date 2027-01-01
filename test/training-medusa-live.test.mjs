import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { loadMedusaSource, parseMedusaAudit, parseMedusaFrame, parseMedusaPda, renderMedusaDialog, renderMedusaProbe,
  runTrainingMedusaLive } from '../harness/training-medusa-live.mjs';
import { stageTaskCheckpoint } from '../harness/task-display-source.mjs';

const stock = new URL('../.local/unpacker/config/configs/gameplay/dialogs_escape.xml', import.meta.url);
const stockTasks = new URL('../.local/unpacker/config/configs/misc/task/tm_escape.ltx', import.meta.url);
const stockVillage = new URL('../.local/unpacker/config/configs/scripts/escape/esc_2_12_village_kmb_restr.ltx', import.meta.url);
const run = 'a'.repeat(32), epoch = '1'.repeat(29);
const scope = { run, epoch, mode: 'drive', actor: 0, medusa: 25, boxed: null };
const sha256 = data => createHash('sha256').update(data).digest('hex');

test('Medusa overlay preserves the stock boxed-item predicate, action and info transfer', { skip: !existsSync(stock) }, () => {
  const source = readFileSync(stock);
  const patched = renderMedusaDialog(source).toString('latin1');
  const marker = '<dialog id="fanat_training_artefact_taken" priority="1">';
  const start = patched.indexOf(marker), end = patched.indexOf('</dialog>', start);
  const before = patched.slice(start, end).replace(marker, '<dialog id="fanat_training_artefact_taken">')
    .replace('<text></text>', '<text>fanat_training_artefact_taken_2</text>');
  assert.equal(patched.slice(0, start) + before + patched.slice(end), source.toString('latin1'));
  assert.throws(() => renderMedusaDialog(Buffer.from('not the pinned XML')), /SHA-256/);
});

test('Medusa evidence rejects substitution, foreign boots and duplicate native take events', () => {
  const frame = `medusa-v2 ${run} ${epoch} drive 3 boxed task_fanat_training_1_8 esc_2_12_stalker_fanat 0 25 28 30 7200 0\nEND\n`;
  assert.equal(parseMedusaFrame(frame, scope).boxed, 30);
  assert.throws(() => parseMedusaFrame(frame, { ...scope, medusa: 26 }), /ownership/);
  assert.throws(() => parseMedusaFrame(frame, { ...scope, epoch: '2'.repeat(29) }), /scope/);
  assert.throws(() => parseMedusaFrame(frame.replace(' 28 30 ', ' 30 30 '), scope), /ownership/);
  const audit = lines => lines.map(line => `${run} ${epoch} ${line}\n`).join('');
  assert.throws(() => parseMedusaAudit(audit(['ready drive', 'pickup 25', 'taken 26']), scope), /pickup ID/);
  assert.throws(() => parseMedusaAudit(audit(['ready drive', 'pickup 25', 'taken 25', 'taken 25']), scope), /replayed/);
});

test('the village visit gates the exact returned objective and its bounded PDA proof', () => {
  const beforeVisit = `medusa-v2 ${run} ${epoch} drive 4 returned task_fanat_training_1_6 esc_2_14_village_kmb_restr 0 25 28 30 7200 0\nEND\n`;
  const visited = beforeVisit.replace('_1_6 esc_2_14_village_kmb_restr','_1_7 esc_2_12_stalker_fanat').replace('7200 0','7200 1');
  assert.equal(parseMedusaFrame(beforeVisit,scope).visited,false);
  assert.equal(parseMedusaFrame(visited,scope).visited,true);
  assert.throws(() => parseMedusaFrame(visited.replace('7200 1','7200 0'),scope), /PDA evidence/);
  assert.throws(() => parseMedusaFrame(visited.replace('_1_7','_1_8'),scope), /PDA evidence/);

  const nativeTitle = 'Training Day: Speak to Fanatic';
  const pda = `medusa-pda-v1 ${run} ${epoch} drive returned match 1 1 task_fanat_training_1_7 esc_2_12_stalker_fanat 19 ` +
    `task_fanat_training_1 1 1 0 selected task_fanat_training_1_7 19 ${Buffer.from(nativeTitle).toString('hex')} secondary_task_location 19\nEND\n`;
  assert.equal(parseMedusaPda(pda,scope).actual.nativeTitle,nativeTitle);
  assert.equal(parseMedusaPda(pda.slice(0,-1),scope),undefined);
  assert.throws(() => parseMedusaPda(pda,{...scope,epoch:'2'.repeat(29)}), /diagnostic scope/);
  assert.throws(() => parseMedusaPda(pda.replace('match 1 1','match 0 1'),scope), /expectation/);
  assert.throws(() => parseMedusaPda(pda.replace('secondary_task_location 19','secondary_task_location 20'),scope), /matching/);
  assert.throws(() => parseMedusaPda(pda.replace('selected task_fanat_training_1_7','selected task_fanat_training_1_8'),scope), /matching/);
});

test('the stock village restrictor sets the flag for the higher-priority Fanatic objective', {
  skip: !existsSync(stockTasks) || !existsSync(stockVillage),
}, () => {
  const task = readFileSync(stockTasks,'latin1').match(/^\[task_fanat_training_1\]\r?\n([\s\S]+?)(?=^\[)/m)?.[1];
  assert.match(task, /^title = \{\+visit_esc_2_12_village_kmb_restr\} task_fanat_training_1_7, \{\+fanat_training_artefact_taken_done\} task_fanat_training_1_6,/m);
  assert.match(task, /^target = \{\+visit_esc_2_12_village_kmb_restr\} esc_2_12_stalker_fanat, \{\+fanat_training_artefact_taken_done\} esc_2_14_village_kmb_restr,/m);
  assert.match(readFileSync(stockVillage,'latin1'),
    /^on_actor_inside = \{\+fanat_training_artefact_taken_done\} %\+visit_esc_2_12_village_kmb_restr%/m);
});

test('selects the exact retained post-anomaly checkpoint with matching Medusa identity', async t => {
  await assert.rejects(runTrainingMedusaLive({}), /--live/);
  const root = mkdtempSync(join(tmpdir(), 'zonem-medusa-checkpoint-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const saves = join(root, 'anomaly-restore-worker', 'appdata', 'zonem_saves');
  mkdirSync(saves, { recursive: true });
  const stem = 'zonem_l01_escape_' + 'b'.repeat(32);
  const native = 'native fixture', marshal = 'marshal fixture';
  const previous = { version: 1, level: 'l01_escape', stem, size: native.length, sha256: sha256(native),
    companion: { size: marshal.length, sha256: sha256(marshal) } };
  const advanced = { phase: 'ready', title: 'task_fanat_training_1_9', target: '-', actor: 0, medusa: 25 };
  const source = { passed: true, phase: 'complete', run, driverEpoch: epoch, restoreEpoch: '2'.repeat(29),
    advanced, restored: { ...advanced }, checkpoint: stem,
    shutdown: Array.from({ length: 2 }, () => ({ code: 0, signal: null, lockReleased: true })),
    identity: { worldId: run, worker: 'c'.repeat(32), owner: 'alpha-id', other: 'bravo-id' },
    pin: { engineSha256: sha256('engine'), stockDialogSha256: '329b2c2306cdd8b57880fd4e4c00d3394ef70fee47d6ef9ebb0fe0f2b4b65191' } };
  const report = join(root, 'training-anomaly-live-report.json');
  writeFileSync(report, JSON.stringify(source));
  writeFileSync(join(saves, stem + '.scop'), native);
  writeFileSync(join(saves, stem + '.scoc'), marshal);
  writeFileSync(join(saves, 'zonem-l01_escape.json'), JSON.stringify({ ...previous, stem: 'zonem_l01_escape_' + 'd'.repeat(32), previous }));
  const input = loadMedusaSource(root);
  assert.equal(input.medusa, 25);
  const copy = join(root, 'copy');
  mkdirSync(copy);
  await stageTaskCheckpoint(input.input, copy);
  assert.equal(readFileSync(join(copy, 'appdata', 'zonem_saves', stem + '.scoc'), 'utf8'), marshal);
  writeFileSync(report, JSON.stringify({ ...source, restored: { ...advanced, medusa: 26 } }));
  assert.throws(() => loadMedusaSource(root), /matching cold-restore proof/);
  writeFileSync(report, JSON.stringify(source));
  writeFileSync(join(root, 'anomaly-restore-worker', '.zonem-host.lock'), 'held');
  assert.throws(() => loadMedusaSource(root), /still locked/);
});

test('Lua equips the native detector slot, waits for a real draw, then verifies and restores the Medusa', async () => {
  const lua = await Lua.create();
  try {
    const restoreEpoch = '2'.repeat(29);
    Object.assign(lua.ctx, { script: renderMedusaProbe(run, 'drive'), restoreScript: renderMedusaProbe(run, 'restore'),
      run, epoch, restoreEpoch });
    await lua.doString(String.raw`
      local callbacks, files, clock = {}, {}, 0
      local tasks = 'task_fanat_training_1'
      local dialog = 'fanat_training_artefact_taken'
      local returned, talking, selected, detector_slot, detector_live, target_id
      local visited, stale_pda, wrong_native_target
      local detector_state, detector_charge, show_count, holster_ready = 3, 0.02, 0, nil
      local battery_count = 0
      local actor_x, moves = 0, 0
      local take_count, pack_count, talk_count, companion_count = 0, 0, 0, 0
      local objects, cse = {}, {}
      local function point(x)
        return {x=x,y=0,z=0, distance_to=function(self, other) return math.abs(self.x-other.x) end,
          sub=function(self, other) self.x=self.x-other.x; return self end, getH=function() return 0 end}
      end
      function vector() return {set=function(_, other) return point(other.x) end} end
      local function item(id, section, parent, condition)
        cse[id] = {parent_id=parent, m_game_vertex_id=386, m_level_vertex_id=800, position=point(8),
          section_name=function() return section end}
        local object = {id=function() return id end, section=function() return section end, condition=function() return condition end,
          position=function() return point(8) end, center=function() return point(8) end, parent=function() return nil end}
        objects[id] = object
        return object
      end
      local medusa, box, detector = item(25, 'af_medusa', 65535, 0.72),
        item(28, 'lead_box', 0, 1), item(29, 'detector_simple', 0, 0.02)
      local pda, battery = item(31,'device_pda',0,1), item(32,'batteries_dead',0,0.74)
      detector.get_state=function() return detector_state end
      detector.condition=function() return detector_charge end
      detector.is_device_enabled=function() return true end
      local npc = {id=function() return 19 end, alive=function() return true end, position=function() return point(8) end,
        is_talking=function() return false end, is_talk_enabled=function() return true end,
        set_start_dialog=function(_, id) selected=id end, restore_default_start_dialog=function() selected=nil end}
      objects[19]=npc
      cse[19]={m_game_vertex_id=386, position=point(2)}
      local actor = { id=function() return 0 end, alive=function() return true end, position=function() return point(actor_x) end,
        get_task_state=function() return 1 end, is_active_task=function() return true end,
        object_id=function(_, id) if cse[id] and cse[id].parent_id == 0 then return objects[id] end end,
        object=function(_, section)
          for id, obj in pairs(objects) do
            if cse[id].parent_id == 0 and obj:section() == section then return obj end
          end
        end,
        iterate_ruck=function(_, cb, owner)
          for id, obj in pairs(objects) do if cse[id].parent_id == 0 and id ~= 29 then assert(cb(owner,obj) == false) end end
        end,
        item_in_slot=function(_, id) if id == 8 then return pda elseif id == 9 then return detector_slot end end,
        move_to_slot=function(_, obj, id, silent)
          assert(obj == detector and id == 9 and silent); detector_slot=obj
        end,
        active_slot=function() return holster_ready and clock >= holster_ready and 0 or 2 end,
        active_item=function() if not holster_ready or clock < holster_ready then return {} end end,
        activate_slot=function(_, id) assert(id == 0 and not holster_ready); holster_ready=clock+450 end,
        show_detector=function(_, fast)
          assert(not fast and clock >= holster_ready and detector_slot == detector and detector_charge == 0.74)
          show_count=show_count+1
          if show_count == 2 then detector_live=detector; detector_state=1 end
        end,
        active_detector=function() return detector_live end, hide_detector=function() detector_live=nil end,
        set_actor_position=function(_, pos, skip_collision, keep_speed)
          assert(pos.x == 6.55 and not skip_collision and not keep_speed)
          actor_x=pos.x; moves=moves+1
        end,
        set_actor_direction=function() end,
        take_item=function(_, obj)
          assert(obj == medusa and target_id == 25 and detector_live == detector and detector_state == 0 and take_count == 0)
          take_count=take_count+1
        end,
        is_talking=function() return talking == true end, get_talking_npc=function() return npc end,
        stop_talk=function() talking=false end
      }
      local function title()
        return 'task_fanat_training_1_' .. (returned and (visited and not stale_pda and '7' or '6')
          or (objects[30] and '8' or (cse[25].parent_id == 0 and '10' or '9')))
      end
      local function target() return returned and (visited and not stale_pda and 19 or 20) or (objects[30] and 19 or nil) end
      function actor:get_task()
        return {get_id=function() return tasks end, get_title=function() return game.translate_string(title()) end,
          get_map_object_id=function() return wrong_native_target or target() or 65535 end,
          get_map_location=function() return target() and 'secondary_task_location' or '' end}
      end
      local FAN='esc_2_12_stalker_fanat'
      local VIL='esc_2_14_village_kmb_restr'
      function get_story_object_id(key) return key == FAN and 19 or 20 end
      function get_object_story_id(id) return id == 19 and FAN or VIL end
      function get_story_se_object() return cse[19] end
      function get_story_object() return npc end
      function has_alife_info(id)
        return id == 'fanat_training_anomaly_reached_done' or (id == 'fanat_training_artefact_taken_done' and returned)
          or (id == 'visit_esc_2_12_village_kmb_restr' and visited)
      end
      db, task, game = {actor=actor}, {in_progress=1}, {translate_string=function(value)
        if value == 'task_fanat_training_1_7' or value == 'task_fanat_training_1_8' then return 'Training Day: Speak to Fanatic' end
        return value
      end}
      local vertices = {[800]=8.2, [801]=6.55, [802]=10.7, [803]=8.9}
      local links = {[800]={[0]=802,[1]=801,[2]=803,[3]=0x007fffff}, [801]={[0]=800}}
      level = {present=function() return true end, name=function() return 'l01_escape' end,
        object_by_id=function(id) return objects[id] end, get_target_obj=function() return objects[target_id] end,
        get_target_dist=function() return 2 end,
        vertex_position=function(id) return point(assert(vertices[id])) end,
        vertex_id=function(p) return p.x == 6.55 and 801 or (p.x == 10.7 and 802 or 800) end,
        vertex_link=function(id, dir) return (links[id] or {})[dir] or 0x03ffffff end,
        vertex_in_direction=function() error('directional endpoints cannot find an approach in this fixture') end}
      task_manager = {get_task_manager=function() return {task_info={
        [tasks]={stage=0,status='selected',current_title=title(),current_target=target()}
      }} end}
      function device() return {precache_frame=0, cam_pos=point(0)} end
      function time_global() return clock end
      function alife() return {object=function(_, id) return cse[id] end, level_name=function() return 'l01_escape' end} end
      function game_graph() return {valid_vertex_id=function(_, id) return id == 386 end,
        vertex=function() return {level_id=function() return 1 end} end} end
      bind_stalker_ext = {actor_on_item_before_pickup=function(obj) return obj == medusa end}
      inventory = {no_active=0,pda=8,detector=9}
      ini_sys = {r_bool_ex=function(_, section, key) return section == 'detector_simple' and key == 'use_condition' end,
        r_float_ex=function(_, section, key) if section == 'detector_simple' and key == 'power_critical' then return 0.05 end end}
      EDDListType = {iActorBag=1,iActorSlot=2}
      item_device = {device_battery='batteries_dead',dev_consumption={detector_simple={}}}
      function SendScriptCallback(name, first, second, from, to)
        assert(name=='ActorMenu_on_item_drag_drop' and first==battery and second==detector and from==1 and to==2)
        assert(cse[32].parent_id == 0 and detector_slot == detector and battery_count == 0)
        battery_count = battery_count+1
        detector_charge=battery:condition()
        cse[32], objects[32] = nil, nil
      end
      itms_manager = {ActorMenu_on_item_drag_drop=function(first, second, from, to)
        assert(first == medusa and second == box and from == 1 and to == 1 and cse[25].parent_id == 0)
        pack_count=pack_count+1
        item(30,'af_medusa_lead_box',0,first:condition())
        cse[25], cse[28], objects[25], objects[28] = nil,nil,nil,nil
      end}
      dialogs_mlr = {has_1_11_af_medusa_kmb=function() return objects[30] ~= nil end}
      dialogs_axr_companion = {become_actor_companion=function() companion_count=companion_count+1 end}
      function actor:run_talk_dialog(other, force)
        assert(other == npc and selected == dialog and not force and objects[30] and not detector_live)
        talking=true; returned=true; talk_count=talk_count+1
        callbacks.actor_on_info_callback(actor,'fanat_training_artefact_taken_done')
        dialogs_axr_companion.become_actor_companion(actor,npc,dialog,'1')
      end
      function getFS() return {update_path=function(_, _, leaf) return leaf end} end
      function RegisterScriptCallback(name, cb) callbacks[name]=cb end
      function printf(...) end
      io.open = function(path, mode)
        if mode == 'rb' and not files[path] then return end
        if mode == 'wb' then files[path]='' end
        return {read=function(_, n) return files[path]:sub(1,n) end,
          write=function(_, ...) files[path]=(files[path] or '')..table.concat({...}); return true end,
          close=function() return true end}
      end
      local function update() clock=clock+150; callbacks.actor_on_update() end
      local function arm(key) files['zonem/training-medusa-'..key..'.txt']=run..' '..epoch..'\n' end
      local out='zonem/training-medusa-out.txt'
      files['zonem/worker-epoch.txt']=epoch..'\n'
      files['zonem/training-medusa-scope.txt']=run..' '..epoch..' 0 25 -\n'
      assert(loadstring(script))(); on_game_start()
      update(); ground=files[out]; assert(take_count==0)
      arm('pickup')
      for i=1,8 do update() end
      assert(take_count==0 and moves==1 and battery_count==1 and show_count==1 and detector_state==3)
      assert(actor:item_in_slot(8)==pda and actor:item_in_slot(9)==detector)
      approachProof=files['zonem/training-medusa-approach.txt']
      target_id=25; clock=clock+2200; update(); assert(show_count==2 and detector_state==1)
      callbacks.actor_on_update_pickup(medusa); update(); assert(take_count==0)
      detector_state=0
      callbacks.actor_on_update_pickup(nil); update(); assert(take_count==0)
      detectorProof=files['zonem/training-medusa-detector.txt']
      callbacks.actor_on_update_pickup(box); update(); assert(take_count==0)
      callbacks.actor_on_update_pickup(medusa)
      clock=clock+600
      update(); assert(take_count==0)
      callbacks.actor_on_update_pickup(medusa); update(); update(); assert(take_count==1 and pack_count==0)
      cse[25].parent_id=0
      update(); assert(files[out]:find(' ground ',1,true))
      callbacks.actor_on_item_take(medusa)
      update(); carried=files[out]; assert(pack_count==0)
      arm('pack'); update(); update(); boxed=files[out]; assert(pack_count==1 and talk_count==0)
      arm('return'); update(); update(); assert(talk_count==1 and not talking and companion_count==1)
      beforeVillage=files[out]
      visited,stale_pda=true,true
      update()
      staleProof=files['zonem/training-medusa-pda.txt']
      assert(files[out]==beforeVillage)
      stale_pda,wrong_native_target=false,20
      update()
      targetProof=files['zonem/training-medusa-pda.txt']
      assert(files[out]==beforeVillage)
      wrong_native_target=nil
      update()
      result=files[out]
      pdaProof=files['zonem/training-medusa-pda.txt']
      proof=files['zonem/training-medusa-audit.txt']
      callbacks, files = {}, {}
      files['zonem/worker-epoch.txt']=restoreEpoch..'\n'
      files['zonem/training-medusa-scope.txt']=run..' '..restoreEpoch..' 0 25 30\n'
      assert(loadstring(restoreScript))(); on_game_start()
      update()
      cold=files[out]
      coldPda=files['zonem/training-medusa-pda.txt']
      coldProof=files['zonem/training-medusa-audit.txt']
      assert(take_count==1 and pack_count==1 and talk_count==1 and companion_count==1)
    `);
    assert.equal(parseMedusaFrame(lua.ctx.ground, scope).phase, 'ground');
    assert.match(lua.ctx.approachProof, /medusa 800 800 4 1 \d+ 801 145\n$/);
    assert.match(lua.ctx.detectorProof, /29 9 29 0 29 0 7400 500 1 2 32\n$/);
    assert.equal(parseMedusaFrame(lua.ctx.carried, scope).condition, 7200);
    assert.equal(parseMedusaFrame(lua.ctx.boxed, scope).boxed, 30);
    assert.equal(parseMedusaFrame(lua.ctx.beforeVillage, scope).title, 'task_fanat_training_1_6');
    assert.equal(parseMedusaPda(lua.ctx.staleProof, scope).result, 'lua-title');
    assert.equal(parseMedusaPda(lua.ctx.targetProof, scope).result, 'target-id');
    assert.equal(parseMedusaFrame(lua.ctx.result, scope).title, 'task_fanat_training_1_7');
    assert.equal(parseMedusaPda(lua.ctx.pdaProof, scope).actual.nativeTitle, 'Training Day: Speak to Fanatic');
    assert.equal(parseMedusaAudit(lua.ctx.proof, scope).complete, true);
    const restored = { ...scope, mode: 'restore', epoch: restoreEpoch, boxed: 30 };
    assert.equal(parseMedusaFrame(lua.ctx.cold, restored).condition, 7200);
    assert.equal(parseMedusaFrame(lua.ctx.cold, restored).title, 'task_fanat_training_1_7');
    assert.equal(parseMedusaPda(lua.ctx.coldPda, restored).result, 'match');
    assert.deepEqual(parseMedusaAudit(lua.ctx.coldProof, restored).seen, []);
  } finally { lua.global.close(); }
});
