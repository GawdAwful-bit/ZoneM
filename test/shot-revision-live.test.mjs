import assert from 'node:assert/strict';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { instrumentControllers, stageShotObserver } from '../harness/shot-revision-live.mjs';

test('shot timing instrumentation only touches the fresh observer and report controller copies', t => {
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
});
