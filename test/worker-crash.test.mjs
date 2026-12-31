import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { runWorkerCrash } from '../harness/worker-crash.mjs';

function write(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

function fixture(t) {
  const parent = mkdtempSync(join(tmpdir(), 'zonem-worker-crash-'));
  t.after(() => rmSync(parent, { recursive: true, force: true, maxRetries: 3 }));
  const source = join(parent, 'game');
  write(join(source, 'bin', 'AnomalyDX11.exe'), 'This fixture is never executed');
  write(join(source, 'db', 'base.db0'), 'Stock fixture archive');
  write(join(source, 'fsgame.ltx'), '$app_data_root$ = true | false | $fs_root$ | appdata\\\n' +
    '$game_saves$ = true | false | $app_data_root$ | savedgames\\ | *.scop\n');
  const nativeFixture = join(parent, 'native.mjs');
  write(nativeFixture, String.raw`
    import { readFileSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const args = JSON.parse(process.argv[2]);
    const dir = join('appdata', 'zonem');
    const saves = join('appdata', 'zonem_saves');
    const file = (name) => join(dir, name);
    const get = path => {
      try { return readFileSync(path, 'utf8'); }
      catch (error) {
        if (!['ENOENT', 'EBUSY', 'EACCES', 'EPERM'].includes(error.code)) throw error;
      }
    };
    const restore = args.map(arg => /^server\((zonem_l01_escape_[a-f0-9]{32})\/single\/alife\/load\)$/.exec(arg)).find(Boolean);
    const select = /^select ([a-f0-9]{32})\n$/.exec(get(file('squad-world-control.txt')));
    const tag = restore ? get(join(saves, restore[1] + '.scoc')) : select?.[1];
    if (!/^[a-f0-9]{32}$/.test(tag)) throw Error('Could not recover fixture tag');
    const requests = new Set();
    let seq = 0;
    const loop = setInterval(() => {
      seq++;
      writeFileSync(file('population-out.txt'), seq + '\nn e1_stock 0 0 0 0 1 s stalker actors/test.ogf -\nEND\n');
      writeFileSync(file('squad-world-out.txt'), [
        ['squad-world-v1', tag, seq, restore ? 'restored' : 'selected', 'l01_escape'].join(' '),
        's 5 squad_5 simulation_stalker 10 1 1 l01_escape 7 8',
        'm 10 stalker_10 sim_default_stalker_1 1 1',
        'END', '',
      ].join('\n'));
      for (const [request, ack, stop] of [
        ['snapshot.txt', 'worker-snapshot-saved.txt', false],
        ['quit.txt', 'worker-saved.txt', true],
      ]) {
        const match = /^save (zonem_l01_escape_[a-f0-9]{32})\n$/.exec(get(file(request)));
        if (!match || requests.has(match[1])) continue;
        const stem = match[1];
        requests.add(stem);
        writeFileSync(join(saves, stem + '.scop'), 'Stock fixture frame ' + seq);
        writeFileSync(join(saves, stem + '.scoc'), tag);
        writeFileSync(file(ack), stem + ' marshal\n');
        if (stop) {
          clearInterval(loop);
          process.exit(0);
        }
      }
    }, 30);
    setTimeout(() => process.exit(91), 15000).unref();
  `);
  return { source, root: join(parent, 'disposable server'), fixture: nativeFixture };
}

test('real supervisor restarts after loss of its native child and reloads the durable checkpoint',
  { timeout: 25000 }, async t => {
    const options = fixture(t);
    const report = await runWorkerCrash({ ...options, signal: t.signal, timeout: 12000 });
    assert.equal(report.passed, true);
    assert.equal(report.native, false);
    assert.equal(report.crash.noPendingSave, true);
    assert.equal(report.crash.server.code, 1);
    assert.equal(report.crash.server.lockPresent, false);
    assert.ok(report.crash.worker.signal || report.crash.worker.code !== 0);
    assert.equal(report.recovery.launch, 'server(' + report.committed.stem + '/single/alife/load)');
    assert.equal(report.recovery.squad.id, 5);
    assert.equal(report.recovery.squad.leaderId, 10);
    assert.ok(report.recovery.advancingSequence > report.recovery.firstSequence);
    assert.equal(report.shutdown.previous.stem, report.committed.stem);
    assert.equal(existsSync(join(options.root, 'worker', '.zonem-host.lock')), false);
    assert.deepEqual(JSON.parse(readFileSync(join(options.root, 'report.json'), 'utf8')), report);
  });

test('worker crash harness refuses overlap with the source and existing output folders', async t => {
  const { source, fixture: nativeFixture } = fixture(t);
  await assert.rejects(runWorkerCrash({ source, root: source, fixture: nativeFixture }), /new disposable run root/);
  const child = join(source, 'inside');
  await assert.rejects(runWorkerCrash({ source, root: child, fixture: nativeFixture }), /outside the source/);
  assert.equal(existsSync(child), false);
});
