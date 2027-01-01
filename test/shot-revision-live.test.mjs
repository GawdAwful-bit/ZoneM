import assert from 'node:assert/strict';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { instrumentControllers, stageShotObserver } from '../harness/shot-revision-live.mjs';
import { buildShotRevisionOverlays } from '../harness/shot-revision-probe.mjs';

test('shot timing instrumentation only touches the fresh observer and report controller copies', async t => {
  const base = mkdtempSync(join(realpathSync(tmpdir()), 'zonem-revisions-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const source = join(base, 'client');
  const report = join(base, 'report'), server = join(base, 'server');
  const out = join(report, 'private-server');
  const lua = 'gamedata/scripts/zonem.script';
  const put = (target, original) => {
    mkdirSync(dirname(target), { recursive: true });
    if (original) copyFileSync(new URL('../' + original, import.meta.url), target);
    else writeFileSync(target, 'fixture');
  };
  put(join(source, 'controller.mjs'), 'launcher/controller.mjs');
  put(join(source, 'payload/client/bridge.mjs'), 'client/bridge.mjs');
  put(join(source, 'payload/client', lua), 'client/' + lua);
  put(join(source, 'Game', lua), 'client/' + lua);
  for (const name of ['Game/bin/AnomalyDX11.exe','Game/fsgame.ltx','Game/db/fixture.db','Game/appdata/other','Servers/invite.json','Profile/key','node.exe'])
    put(join(source, name));
  put(join(server, 'server.mjs'), 'dedicated/server.mjs');
  put(join(server, 'src/server.mjs'), 'src/server.mjs');
  for (const part of ['scene', 'simulation', 'zones']) put(join(server,'src',part+'.mjs'), 'src/'+part+'.mjs');
  cpSync(server, out, { recursive: true });
  const opts = { source, report, server, disposable: true };
  assert.throws(() => stageShotObserver({ ...opts, disposable: false }), /isolated/);
  const trial = stageShotObserver(opts);
  assert.throws(() => trial.installServer(server), /fresh playtest/);
  trial.installServer(out);
  const text = path => readFileSync(path, 'utf8');
  assert.match(text(join(out, 'server.mjs')), /startServer\(\{ shotRevisionProbe,/);
  assert.match(text(join(out, 'src/server.mjs')), /shotRevisionProbe\?\.scene/);
  assert.match(text(join(trial.out, 'controller.mjs')), /startBridge\(dir, config, \{ shotRevisionProbe,/);
  assert.match(text(join(trial.out, 'payload/client/bridge.mjs')), /shotRevisionProbe\?\.published/);
  assert.equal(text(join(trial.out, 'Game', lua)), text(join(trial.out, 'payload/client', lua)));
  assert.notEqual(text(join(trial.out, 'Game', lua)), text(join(source, 'Game', lua)));
  assert.equal(text(join(source, 'Game', lua)), text(join(source, 'payload/client', lua)));
  assert.doesNotMatch(text(join(server, 'src/server.mjs')), /shotRevisionProbe/);
  for (const name of ['Servers','Profile','Game/appdata']) assert.equal(existsSync(join(trial.out, name)), false);
  assert.throws(() => stageShotObserver(opts), /EEXIST/);
  assert.throws(() => instrumentControllers('', ''), /Unexpected/);
  const extended = join(base, 'evaluation'), staged = join(extended, 'private-server');
  cpSync(server, staged, {recursive:true});
  const review = stageShotObserver({...opts,report:extended,evaluation:true});
  const file = join(staged,'src/zones.mjs');
  writeFileSync(file, 'drift');
  assert.throws(() => review.installServer(staged), /fresh playtest/);
  assert.equal(text(join(staged,'src/server.mjs')),text(join(server,'src/server.mjs')));
  copyFileSync(join(server,'src/zones.mjs'),file);
  review.installServer(staged);
  assert.match(text(join(staged,'src/scene.mjs')), /observeShot/);
  assert.match(text(join(staged,'src/simulation.mjs')), /shotRevisionAuthority/);
  assert.match(text(file), /shotRevisionAuthority/);
  assert.match(text(join(review.out, 'payload/client/bridge.mjs')), /shotRevisionProbe\?\.received\?\.\(msg, connection\)/);
  review.observer.client.received({ type: 'scene' }, 'b'.repeat(32));
  const empty = await review.evaluate();
  assert.deepEqual(empty.results, []);
  assert.equal(empty.diagnostics[0].missingReceipts, 1);
});

test('the shot overlay preserves wounded peer dispatch in mixed native scene rows', async () => {
  const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
  const source = read('client/gamedata/scripts/zonem.script');
  const [, , staged] = buildShotRevisionOverlays({ lua: source, server: read('src/server.mjs'), bridge: read('client/bridge.mjs') });
  const dispatch = (lua) => {
    const start = lua.indexOf('    local sound_poses=shot_sound_positions()');
    const end = lua.indexOf('    if treatment then aid.spend(treatment) end', start);
    assert.ok(start >= 0 && end > start);
    return lua.slice(start, end);
  };
  const stock = dispatch(source);
  const overlay = dispatch(staged);
  assert.equal(overlay.replaceAll('\r\n', '\n'), stock.replaceAll('\r\n', '\n'));
  const foodOnly = stock.replace("data:gmatch('[^\\n]+')", "data:gmatch('\\n(u [^\\n]+)')");
  assert.notEqual(foodOnly, stock);
  const lua = await Lua.create();
  try {
    for (const [fragment, expected] of [[stock, 'bravo:true/bravo:false'], [overlay, 'bravo:true/bravo:false'], [foodOnly, '/']]) {
      lua.ctx.dispatch = fragment;
      const result = await lua.doString(String.raw`
        local apply = assert(loadstring([[
          return function(data)
            local events, ally_hp, now = {}, {}, 42
            local function shot_sound_positions() return {} end
            local function native_sound() end
            local number=tonumber
            local zonem_render = { wounded=function(id,down)
              events[#events+1] = id..':'..tostring(down)
            end }
        ]]..dispatch..[[
            return table.concat(events, ',')
          end
        ]]))()
        local header = 'fixture 0 0 0 0\nu medkit '..string.rep('a',32)..'\n'
        local ending = '\nzr 1 '..string.rep('b',32)..'\nEND\n'
        return apply(header..'p bravo 0 0 - 0 0 -'..ending)..'/'..apply(header..'p bravo 0.35 0 - 0 0 -'..ending)
      `);
      assert.equal(result, expected);
    }
  } finally {
    lua.global.close();
  }
});

test('every in-process restart retains the active playtest observer', () => {
  const script=readFileSync(new URL('../harness/playtest.mjs',import.meta.url),'utf8');
  assert.equal(script.match(/\brun\(root\s*,/g)?.length,1);
  assert.match(script,/startPlaytestHost=\(\)=>run\(root,[^;]+shotRevisionProbe: shotObserver\.observer\.server/);
  assert.match(script,/await startPlaytestHost\(\);\s*await check\([^;]+after relocation/);
});
