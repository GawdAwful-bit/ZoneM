import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { openStashProjectionMailbox, runPairedStashProjection, stageDisposableStashProjection } from '../harness/stash-projection.mjs';
import { openStashWorld } from '../harness/stash-world.mjs';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';
import { cordonSpawn } from '../src/world.mjs';

const level = 'l01_escape';
const origin = { ...cordonSpawn(0), level };
const scripts = new URL('../client/gamedata/scripts/zonem_stash_projection.script', import.meta.url);
const probe = new URL('../harness/stash-projection.script', import.meta.url);
const fixtureFiles = ['test.flag', 'replica.txt', 'link.txt', 'scene.txt', 'stash-projection.flag', 'stash-projection.view'];
const stock = { section: 'itm_backpack', count: 1, ammo: 0, condition: 1 };

function temp(t) {
  const root = mkdtempSync(join(resolve('.'), '.zonem-stash-projection-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

function mailbox(root, scope) {
  mkdirSync(root);
  writeFileSync(join(root, 'test.flag'), '');
  writeFileSync(join(root, 'replica.txt'), 'client');
  writeFileSync(join(root, 'link.txt'), 'online');
  writeScope(root, scope);
}

function writeScope(root, scope) {
  writeFileSync(join(root, 'scene.txt'), [scope.generation + ' 0 0 0 0',
    ['stash-session', scope.generation, scope.worldId, scope.characterId, scope.level].join(' '), 'END', ''].join('\n'));
}

async function nativePeer(t, root) {
  const lua = await Lua.create();
  t.after(() => lua.global.close());
  lua.ctx.addon = readFileSync(scripts, 'utf8');
  lua.ctx.probe = readFileSync(probe, 'utf8');
  await lua.doString(String.raw`
    local funcs, attachments = {}, {}
    files, report, check_receipt = {}, nil, nil
    created, removed, unsafe_flags, adjacent_box, stock_mesh = 0,0,false,false,true
    use_pressed,use_released,inventory_event = 0,0,false
    now, current_map, alive, registered = 0,'l01_escape',true,0
    os.time=function() return now end
    local game_clock=0
    function time_global() game_clock=game_clock+100; return game_clock end
    io={open=function(filename,mode)
        local name=filename:match('^zonem/(.+)$')
        assert(name)
        if mode=='rb' then
            local data=files[name]
            if data~=nil then return {read=function(_,max) return data:sub(1,max) end,close=function() return true end} end
        else
            assert(mode=='wb')
            return {write=function(_,...)
                local text=table.concat({...})
                if name:match('^stash%-projection%-[a-f0-9]+%.report$') then report=text
                else
                    assert(name:match('^stash%-projection%-[a-f0-9]+%.check$'))
                    check_receipt=text
                end
                return true
            end,close=function() return true end}
        end
    end}
    function getFS()
        return {
            update_path=function(_,alias,path) assert(alias=='$app_data_root$'); return path end,
            exist=function(_,alias,path)
                return stock_mesh and alias=='$game_meshes$' and path==[[dynamics\devices\dev_rukzak\dev_rukzak.ogf]]
            end,
        }
    end
    function system_ini()
        return {section_exist=function(_,id) return id=='inv_backpack' end,
            r_string=function(_,id,key) assert(id=='inv_backpack' and key=='visual')
                return [[dynamics\devices\dev_rukzak\dev_rukzak.ogf]]
            end}
    end
    function vector()
        return {set=function(_,x,y,z) return {x=x,y=y,z=z,getH=function() return 0 end} end}
    end
    function RegisterScriptCallback(key,fn) funcs[key]=fn; registered=registered+1 end
    local actor={alive=function() return alive end,id=function() return 1 end,
        get_current_holder=function() return nil end,get_actor_direction=function() return {} end,
        set_actor_direction=function() end}
    local item={id=function() return 12 end,name=function() return 'bandage_12' end,
        section=function() return 'bandage' end,parent=function() return actor end}
    actor.iterate_inventory=function(_,cb) cb(nil,item) end
    db={actor=actor}
    local camera={}
    function device() return camera end
    function camera_at(x,y,z)
        camera.cam_pos={x=x-1,y=y+0.2,z=z}
        camera.cam_dir={x=1,y=0,z=0}
    end
    function alife_create() error('spawned a local game object') end
    function alife_release() error('released a local game object') end
    function alife() return {iterate_objects=function() end} end
    function GetActorMenu() return {IsShown=function() return false end} end
    key_bindings={kUSE=1}
    function bind_to_dik(key) assert(key==1); return 18 end
    rq_target={rqtBoth=1,rqtObject=2}
    function rq_result() return {} end
    level={
        name=function() return current_map end,
        is_input_captured=function() return false end,
        get_target_obj=function() return nil end,
        ray_pick=function() return false end,
        press_action=function(key)
            assert(key==18); use_pressed=use_pressed+1; funcs.on_key_press(key)
            if inventory_event then funcs.actor_on_item_take() end
        end,
        release_action=function(key) assert(key==18); use_released=use_released+1 end,
        iterate_nearest=function(p,radius,call)
            assert(radius==0.5 and p.x and p.y and p.z)
            if adjacent_box then call({section=function() return 'inv_backpack' end}) end
        end,
        add_attachment=function() error('ordinary physics constructor used') end,
        add_visual_attachment=function(name,model)
            assert(not attachments[name] and model==[[dynamics\devices\dev_rukzak\dev_rukzak]])
            local p, visible
            visible=true
            local obj={
                set_position=function(_,x,y,z) p={x=x,y=y,z=z} end,
                set_visible=function(_,value) visible=value end,
                get_model=function() return model end,get_visible=function() return visible end,
                get_center=function() return {x=0,y=0.2,z=0} end,
                get_physics_shell=function() if unsafe_flags then return {} end end,
                get_collidable=function() return false end,get_obstacle=function() return false end,
                get_cam_collide=function() return false end,get_use_ph_shapes=function() return false end,
                get_toplevel_parent=function() return nil end,
                force_update_xform=function() end,get_transform=function() return {c=p} end,
            }
            attachments[name]=obj; created=created+1
            return obj
        end,
        get_attachment=function(name) return attachments[name] end,
        remove_attachment=function(obj)
            for name,candidate in pairs(attachments) do
                if candidate==obj then attachments[name]=nil; removed=removed+1; return end
            end
            error('removed an attachment the fixture did not own')
        end,
    }
    game={prefetch_model=function(model) assert(model==[[dynamics\devices\dev_rukzak\dev_rukzak]]) end}
    local function namespace(source)
        local env=setmetatable({},{__index=_G})
        assert(setfenv(assert(loadstring(source)),env))()
        return env
    end
    zonem_stash_projection=namespace(addon)
    namespace(probe).on_game_start()
    assert(registered==12)
    function step() funcs.actor_on_update() end
    function on_load() funcs.on_game_load() end
  `);
  await lua.doString('camera_at(' + origin.x + ',' + origin.y + ',' + origin.z + ')');
  return {
    lua,
    async update(now = Math.floor(Date.now() / 1000)) {
      for (const file of fixtureFiles) {
        const path = join(root, file);
        lua.ctx['input'] = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
        await lua.doString('files[' + JSON.stringify(file) + ']=input');
      }
      lua.ctx.now = now;
      const flag = existsSync(join(root, 'stash-projection.flag')) &&
        readFileSync(join(root, 'stash-projection.flag'), 'utf8').trim().split(' ')[1];
      if (flag) {
        const request = 'stash-projection-' + flag + '.request';
        const path = join(root, request);
        lua.ctx.input = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
        await lua.doString('files[' + JSON.stringify(request) + ']=input');
      }
      await lua.doString('step()');
      if (flag && lua.ctx.report) writeFileSync(join(root, 'stash-projection-' + flag + '.report'), lua.ctx.report);
      if (flag && lua.ctx.check_receipt) writeFileSync(join(root, 'stash-projection-' + flag + '.check'), lua.ctx.check_receipt);
    },
  };
}

test('stage refuses an untrusted layout and preserves preexisting files on teardown', (t) => {
  const game = temp(t);
  const layout = [
    ['$app_data_root$', '$fs_root$', 'appdata'], ['$arch_dir$', '$fs_root$', 'db'],
    ['$game_data$', '$fs_root$', 'gamedata'], ['$game_scripts$', '$game_data$', 'scripts'],
    ['$game_meshes$', '$game_data$', 'meshes'],
  ].map(([key,parent,folder]) => key + ' = true | false | ' + parent + ' | ' + folder + '\\').join('\n');
  mkdirSync(join(game, 'db'));
  const config = join(game, 'fsgame.ltx');
  writeFileSync(config, layout.replace('appdata', '..\\user-data'));
  assert.throws(() => stageDisposableStashProjection(game, { disposable: true }), /stock fsgame alias/);
  assert(!existsSync(join(game, 'gamedata')));
  writeFileSync(config, layout);
  assert.throws(() => stageDisposableStashProjection(game), /explicitly designated disposable/);
  const close = stageDisposableStashProjection(game, { disposable: true });
  const scriptDir = join(game, 'gamedata', 'scripts');
  const projection = join(scriptDir, 'zonem_stash_projection.script');
  const probe = join(scriptDir, 'zonem_stash_projection_probe.script');
  assert(existsSync(projection) && existsSync(probe));
  assert.throws(() => stageDisposableStashProjection(game, { disposable: true }), /overwrite/);
  writeFileSync(projection, 'independent fixture edit');
  close();
  assert.equal(readFileSync(projection, 'utf8'), 'independent fixture edit');
  assert(!existsSync(probe));
});

test('both admitted peers project the same empty worker stash and lose it on scope change or expiry', async (t) => {
  const root = temp(t);
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const world = openWorld(db);
  const players = ['alpha', 'bravo'].map((id) => ({ id, characterId: world.character(id).id, pose: { ...origin, id }, active: true }));
  world.checkpoint(players);
  const bag = randomUUID();
  openInventory(db, { isStockSection: () => true }).grant(players[0].characterId, bag, stock);
  const boxes = new Map();
  let saves = 0;
  const worker = {
    async send(operation, ref) {
      if (operation === 'probe') return { status: 'anchor', position: { ...ref.position, levelVertex: 10, gameVertex: 20 } };
      if (operation === 'create') boxes.set(ref.containerId, { status: 'ready',
        position: { ...ref.position, levelVertex: 10 }, nativeId: 41, items: [] });
      return boxes.get(ref.containerId);
    },
    async snapshot() { return { stem: 'save-' + ++saves }; },
  };
  const authority = openStashWorld(db, {
    enabled: true, worldId: world.worldId, liveSession: (player) => player, placement: () => origin,
    reachable: () => true, canSpend: (player, id) => player === players[0] && id === bag, workerFor: () => worker,
  });
  const placement = await authority.place(players[0], { request: 'place-empty', backpackId: bag, revision: 0 });
  const id = placement.container.containerId;
  const expected = [{ id, revision: 0, x: origin.x, y: origin.y, z: origin.z }];
  const peers = [];
  for (const player of players) {
    const folder = join(root, player.id);
    const scope = { generation: randomUUID(), worldId: world.worldId, characterId: player.characterId, level };
    mailbox(folder, scope);
    const publisher = openStashProjectionMailbox(folder, {
      disposable: true, readApproved: (id) => authority.read(player, id),
    });
    t.after(() => publisher.close());
    const game = await nativePeer(t, folder);
    peers.push({ scope, publisher, game, folder });
    assert.equal(await publisher.publish(scope, [id]), 1);
    await game.update();
    assert.deepEqual(publisher.report(), { sequence: 1, status: 'ok', boxes: expected });
    await game.update();
    assert.equal(game.lua.ctx.created, 1);
  }

  const [alpha, bravo] = peers;
  writeScope(alpha.folder, { ...alpha.scope, generation: randomUUID() });
  await alpha.game.update();
  assert.equal(alpha.publisher.report().status, 'clear');
  assert.equal(alpha.game.lua.ctx.removed, 1);
  const resumed = { ...alpha.scope, generation: randomUUID() };
  writeScope(alpha.folder, resumed);
  assert.equal(await alpha.publisher.publish(resumed, [id]), 2);
  await alpha.game.update();
  assert.deepEqual(alpha.publisher.report(), { sequence: 2, status: 'ok', boxes: expected });
  assert.equal(alpha.game.lua.ctx.created, 2);
  assert.equal(await alpha.publisher.publish(resumed, []), 3);
  await alpha.game.update();
  assert.deepEqual(alpha.publisher.report(), { sequence: 3, status: 'ok', boxes: [] });
  assert.equal(alpha.game.lua.ctx.removed, 2);
  await bravo.game.update(Math.floor(Date.now() / 1000) + 5);
  assert.deepEqual(bravo.publisher.report(), { sequence: 1, status: 'clear', boxes: [] });
  assert.equal(bravo.game.lua.ctx.removed, 1);
  await bravo.game.update();
  assert.equal(bravo.game.lua.ctx.created, 1);
  assert.equal(boxes.size, 1);
  assert.equal(db.prepare('SELECT units FROM inventory_consumption WHERE item_id = ?').get(bag).units, 1);
  assert.equal(saves, 2);
});

test('publisher withdraws on nonempty, uncommitted or stale approvals', async (t) => {
  const root = join(temp(t), 'peer');
  const scope = { generation: randomUUID(), worldId: '3'.repeat(32), characterId: randomUUID(), level };
  const id = randomUUID();
  const approved = { container: { worldId: scope.worldId, containerId: id, level, revision: 0 },
    position: origin, items: [], checkpoint: 'save-2' };
  mailbox(root, scope);
  let response = approved, pending;
  const publisher = openStashProjectionMailbox(root, {
    disposable: true, readApproved: () => pending?.promise ?? response,
  });
  t.after(() => publisher.close());
  const view = join(root, 'stash-projection.view');
  for (const bad of [
    { ...approved, items: [stock] }, { ...approved, checkpoint: undefined },
    { ...approved, container: { ...approved.container, worldId: '4'.repeat(32) } },
  ]) {
    response = approved;
    await publisher.publish(scope, [id]);
    assert(existsSync(view));
    response = bad;
    await assert.rejects(publisher.publish(scope, [id]), /checkpointed empty stash/);
    assert(!existsSync(view));
  }
  response = approved;
  await publisher.publish(scope, [id]);
  pending = Promise.withResolvers();
  const late = publisher.publish(scope, [id]);
  writeScope(root, { ...scope, generation: randomUUID() });
  pending.resolve(approved);
  await assert.rejects(late, /approved scope/);
  assert(!existsSync(view));
});

test('missing render-only support, unsafe flags and a local box all block projection', async (t) => {
  const root = join(temp(t), 'peer');
  const scope = { generation: randomUUID(), worldId: '5'.repeat(32), characterId: randomUUID(), level };
  const id = randomUUID();
  mailbox(root, scope);
  const publisher = openStashProjectionMailbox(root, { disposable: true, readApproved: () => ({
    container: { worldId: scope.worldId, containerId: id, level, revision: 0 },
    position: origin, items: [], checkpoint: 'save-2',
  }) });
  t.after(() => publisher.close());
  const game = await nativePeer(t, root);
  await game.lua.doString('original=level.add_visual_attachment; level.add_visual_attachment=nil');
  await publisher.publish(scope, [id]);
  await game.update();
  assert.equal(publisher.report().status, 'blocked');
  assert.equal(game.lua.ctx.created, 0);
  await game.lua.doString('level.add_visual_attachment=original; stock_mesh=false');
  await publisher.publish(scope, [id]);
  await game.update();
  assert.equal(publisher.report().status, 'mesh-unavailable');
  assert.equal(game.lua.ctx.created, 0);
  await game.lua.doString('stock_mesh=true');
  await game.lua.doString('level.add_visual_attachment=original; adjacent_box=true');
  await publisher.publish(scope, [id]);
  await game.update();
  assert.equal(publisher.report().status, 'blocked');
  assert.equal(game.lua.ctx.created, 0);
  await game.lua.doString('adjacent_box=false; unsafe_flags=true');
  await publisher.publish(scope, [id]);
  await game.update();
  assert.equal(publisher.report().status, 'blocked');
  assert.equal(game.lua.ctx.created, 1);
  assert.equal(game.lua.ctx.removed, 1);
  await game.lua.doString('unsafe_flags=false');
  await game.update();
  assert.equal(game.lua.ctx.created, 1);
  assert.equal(publisher.report().status, 'blocked');
  await publisher.publish(scope, [id]);
  await game.update();
  assert.equal(publisher.report().status, 'ok');
  await game.lua.doString('on_load()');
  await game.update();
  assert.equal(publisher.report().status, 'clear');
  assert.equal(game.lua.ctx.removed, 2);
});

async function runnerPeers(t, nativeEvent = false) {
  const root = temp(t);
  const stashId = randomUUID(), worldId = '6'.repeat(32);
  const clients = await Promise.all(['alpha', 'bravo'].map(async (label) => {
    const folder = join(root, label);
    const scope = { generation: randomUUID(), worldId, characterId: randomUUID(), level };
    mailbox(folder, scope);
    // The stock launcher backend exposes an ordinary scene generation and the
    // already verified welcome identity. It has no stash-session extension.
    writeFileSync(join(folder, 'scene.txt'), scope.generation + ' 0 0 0 0\nEND\n');
    const game = await nativePeer(t, folder);
    if (nativeEvent && label === 'bravo') await game.lua.doString('inventory_event=true');
    return { folder, scope, game };
  }));
  const peers = clients.map(({ folder, scope, game }) => ({
    mailbox: folder, admission: { worldId, characterId: scope.characterId, level },
    readApproved: (id, admission) => {
      assert.equal(id, stashId);
      assert.deepEqual(admission, scope);
      assert.equal(game.lua.ctx.alive, true);
      return { container: { worldId, containerId: id, level, revision: 0 },
        position: origin, items: [], checkpoint: 'save-2' };
    },
  }));
  async function run() {
    let done = false;
    const result = runPairedStashProjection({ peers, stashId, disposable: true, signal: t.signal })
      .then((value) => ({ value }), (error) => ({ error }))
      .finally(() => { done = true; });
    while (!done) {
      await Promise.all(clients.map(({ game }) => game.update()));
      await delay(35, undefined, { signal: t.signal });
    }
    const outcome = await result;
    if (outcome.error) throw outcome.error;
    return outcome.value;
  }
  return { stashId, clients, run };
}

test('paired runner uses a pinned launcher scene, pulses Use, withdraws and checks an actually absent alias',
  { timeout: 22000 }, async (t) => {
    const { stashId, clients, run } = await runnerPeers(t);
    const result = await run();
    assert.equal(result.stashId, stashId);
    for (const [index, { scope, folder, game }] of clients.entries()) {
      const peer = result.peers[index];
      assert.equal(peer.characterId, scope.characterId);
      assert.deepEqual(peer.visible.boxes, [{ id: stashId, revision: 0, x: origin.x, y: origin.y, z: origin.z }]);
      assert.deepEqual(peer.use, { items: 1, heldMs: 300, keyPresses: 1 });
      assert.deepEqual(peer.withdrawn.boxes, []);
      assert.equal(peer.missingMesh.status, 'mesh-unavailable');
      assert.deepEqual(peer.missingMesh.boxes, []);
      assert.equal(game.lua.ctx.created, 1);
      assert.equal(game.lua.ctx.removed, 1);
      assert.equal(game.lua.ctx.use_pressed, 1);
      assert.equal(game.lua.ctx.use_released, 1);
      assert(!existsSync(join(folder, 'stash-projection.flag')));
      assert(!existsSync(join(folder, 'stash-projection.view')));
      assert(!existsSync(join(folder, 'stash-projection-' + peer.run + '.request')));
      assert(existsSync(join(folder, 'stash-projection-' + peer.run + '.check')));
    }
  });

test('paired runner fails on a native inventory event and still releases both fixtures', { timeout: 22000 }, async (t) => {
  const { clients, run } = await runnerPeers(t, true);
  await assert.rejects(run(), /native object or inventory menu reacted/);
  for (const { folder, game } of clients) {
    await game.update();
    assert.equal(game.lua.ctx.use_pressed, 1);
    assert.equal(game.lua.ctx.use_released, 1);
    assert.equal(game.lua.ctx.removed, 1);
    assert(!existsSync(join(folder, 'stash-projection.flag')));
    assert(!existsSync(join(folder, 'stash-projection.view')));
  }
});
