import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { renderCohortInventoryProbe, runSquadCommonRoot } from '../harness/squad-common-root.mjs';

const cordon = 'l01_escape', garbage = 'l02_garbage', third = 'l05_bar', fourth = 'l06_rostok';
const primary = { id: 12, members: [50, 51, 52], map: third };
const auxiliary = { id: 20, members: [81, 82, 83], map: fourth };

function inventory({ group, tag, seq, status, actor, epoch, dead = false, drift = false }) {
  const members = dead ? group.members.slice(1) : group.members;
  return [`squad-inventory-v1 ${tag} ${seq} ${status} ${actor} ${epoch}`,
    `s ${group.id} squad_${group.id} stalker_sim_squad_novice ${members[0]} ${group.map} ${members.length}`,
    ...members.flatMap((id) => [`m ${id} stalker_${id} sim_default_stalker_0 0 1`,
      `i ${id + 100} ${id} weapon_${id} wpn_pm 0 weapon 0.95 0.95 ${drift ? '4 4' : '7 7'}`]), 'END', ''].join('\n');
}

function read(path) { return existsSync(path) ? readFileSync(path, 'utf8') : ''; }
function fingerprint(text) { return { size: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') }; }

function fixture(t, { drift = false } = {}) {
  const base = mkdtempSync(join(realpathSync(tmpdir()), 'zonem-native-cohort-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const source = join(base, 'Game'), root = join(base, 'run');
  mkdirSync(join(source, 'bin'), { recursive: true });
  mkdirSync(join(source, 'db'));
  writeFileSync(join(source, 'bin', 'AnomalyDX11.exe'), 'inert native fixture');
  writeFileSync(join(source, 'fsgame.ltx'), '$app_data_root$ = true|false|$fs_root$|appdata\\\n');
  const active = new Set(), launches = [], kills = [];

  async function start(directory, { level, persist }) {
    assert.equal(persist, true);
    const name = basename(directory), descendant = basename(dirname(directory)) === 'owner-descendant';
    const dir = join(directory, 'appdata', 'zonem'), saves = join(directory, 'appdata', 'zonem_saves');
    const lock = join(directory, '.zonem-host.lock'), manifest = join(saves, `zonem-${level}.json`);
    const selected = read(join(dir, 'squad-inventory-control.txt')).trim().split(' ');
    const tag = selected[1], status = selected[0] === 'restore' ? 'restored' : 'selected';
    if (status === 'restored') assert.equal(selected[2], '12');
    launches.push({ directory, descendant, level });
    const epoch = String(launches.length).padStart(29, '0');
    const child = { pid: launches.length, exitCode: null, signalCode: null };
    const stored = read(manifest);
    const loaded = stored ? JSON.parse(read(join(saves, JSON.parse(stored).stem + '.scop'))) : undefined;
    let actor = level, dead = loaded?.dead ?? false, seq = 0;
    mkdirSync(saves, { recursive: true });
    writeFileSync(join(dir, 'worker-epoch.txt'), epoch + '\n');
    writeFileSync(join(dir, 'worker-level.txt'), level + '\n');
    writeFileSync(lock, name, { flag: 'wx' });
    active.add(child);
    const readMail = (file) => read(join(dir, file + '.txt'));
    const writeMail = (file, text) => writeFileSync(join(dir, file + '.txt'), text);
    const hop = `${epoch} ${tag} 12\n`;
    const casualty = `${epoch} ${tag} 12 50 ${third} stalker_50 sim_default_stalker_0\n`;
    const nativeSave = (stem, assigned) => {
      const native = JSON.stringify({ dead, actor });
      const marshal = `fixture native roster ${tag} ${readMail('squad-cohort-inventory-control').split(' ')[1]}`;
      writeFileSync(join(saves, stem + '.scop'), native);
      writeFileSync(join(saves, stem + '.scoc'), marshal);
      return { version: 1, level: assigned, stem, ...fingerprint(native), companion: fingerprint(marshal) };
    };
    const close = () => {
      if (!active.delete(child)) return;
      clearInterval(timer);
      child.exitCode = 0;
      unlinkSync(lock);
    };
    child.kill = close;

    const tick = () => {
      if ([readMail('squad-common-quit'), readMail('squad-common-reconcile-close')].includes(hop) ||
          readMail('squad-common-casualty-quit') === casualty) { close(); return; }
      if (readMail('squad-common-travel') === hop && actor === cordon) {
        writeMail('squad-common-travel-sent', hop);
        actor = garbage;
      }
      if (readMail('squad-common-export') === hop && !readMail('squad-world-handoff-ready')) {
        nativeSave(`zonem_${garbage}_${tag}`, garbage);
        writeMail('squad-world-handoff-ready', tag + '\n');
      }
      if (actor === cordon && !dead && readMail('squad-common-casualty-travel') === casualty) {
        actor = third;
        writeMail('squad-common-casualty-travel-sent', casualty);
      }
      if (actor === third && !dead && readMail('squad-common-casualty-kill') === casualty) {
        dead = true;
        kills.push(directory);
        writeMail('squad-common-casualty-kill-sent', casualty);
      }
      if (actor === third && dead && readMail('squad-common-casualty-return') === casualty) {
        actor = cordon;
        writeMail('squad-common-casualty-return-sent', casualty);
        writeMail('squad-common-casualty-returned', casualty);
      }
      seq++;
      writeMail('squad-inventory-out', inventory({ group: primary, tag, seq, status, actor, epoch, dead }));
      const extraControl = readMail('squad-cohort-inventory-control').trim().split(' ');
      if (extraControl[1]) {
        const extraStatus = extraControl[0] === 'restore' ? 'restored' : 'selected';
        assert.equal(extraControl[2], extraStatus === 'restored' ? '20' : third);
        writeMail('squad-cohort-inventory-out', inventory({ group: auxiliary, tag: extraControl[1], seq, status: extraStatus, actor, epoch,
          drift: drift && descendant && name === 'garbage-worker' }));
      }
      if (!readMail('squad-casualty-watch')) return;
      const online = Number(actor === third), commander = dead ? 51 : 50;
      const header = `common-casualty-v1 ${tag} ${epoch} ${actor} ${seq} 12 ${dead ? 2 : 3} ${commander}`;
      const members = primary.members.map((id) => {
        const corpse = dead && id === 50;
        return `${id} stalker_${id} sim_default_stalker_0 ${third} ${corpse ? 0 : 1} ${online} ${online} ${corpse ? 65535 : 12} ${corpse ? 65535 : commander}`;
      });
      writeMail('squad-casualty-sample', [header, ...members, 'END', ''].join('\n'));
      if (readMail('squad-reconcile-items')) {
        const items = primary.members.map((id) => `${id + 100} weapon_${id} wpn_pm ${id} ${online} weapon 7 7 0.95 ${online ? '0.95' : '-'}`);
        writeMail('squad-reconcile-items-out', [header, ...items, 'END', ''].join('\n'));
      }
    };
    const timer = setInterval(tick, 35);
    t.after(() => clearInterval(timer));
    return { dir, child, stop: async () => close(), snapshot: async () => {
      const stem = `zonem_${level}_${epoch.padStart(32, '0')}`;
      writeFileSync(manifest, JSON.stringify(nativeSave(stem, level)));
      writeMail('worker-snapshot-saved', `${stem} marshal\n`);
      return { stem };
    } };
  }
  return { source, root, start, launches, kills, active };
}

test('cohort observer retains the stock roster mechanism and uses its own bound mailboxes', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.source = renderCohortInventoryProbe();
    await lua.doString(`assert(loadstring(source))`);
    assert.match(lua.ctx.source, /group\.map ~= request\.excluded/);
    assert.match(lua.ctx.source, /se_save_var\(group\.id, group\.name, tag_key/);
    assert.match(lua.ctx.source, /squad-cohort-inventory-control\.txt/);
    assert.match(lua.ctx.source, /squad-cohort-inventory-out\.txt/);
  } finally { lua.global.close(); }
});

test('adopts the stock casualty and intact cohort together and verifies a fresh receiver boot', async (t) => {
  const { source, root, start, launches, kills, active } = fixture(t);
  const result = await runSquadCommonRoot({ live: true, source, root, 'owner-cohort-checkpoint': true }, { start, timeoutMs: 3000 });
  const replay = result.reconciliation, { source: owner, destination } = replay.lineage.batch;
  assert.equal(result.outcome, 'passed');
  assert.equal(result.cohort.original.squad.id, auxiliary.id);
  assert.equal(replay.handoff.status, 'adopted-fresh-cohort');
  assert.deepEqual(replay.authority.squads.map((row) => [row.revision, row.dead.length, row.staleOwnerDenied]), [[3, 1, true], [2, 0, true]]);
  assert.ok(replay.authority.squads.every(({ independentCloneDenied }) => independentCloneDenied));
  assert.equal(launches.filter(({ directory }) => directory === destination.root).length, 2);
  assert.deepEqual(kills, [owner.root]);
  assert.notEqual(replay.lineage.restartedEpoch, destination.epoch);
  assert.ok(destination.last.sequence > destination.first.sequence);
  assert.ok(replay.lineage.cohort.advancing.auxiliary.sequence > replay.lineage.cohort.cold.auxiliary.sequence);
  assert.equal(active.size, 0);
  const db = new DatabaseSync(join(root, 'casualty-authority.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM squad_world_checkpoint_moves').get().n, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM squad_world_checkpoint_squads WHERE source_world=?').get(owner.worker.world).n, 2);
  } finally { db.close(); }
});

test('a divergent cold observation of the intact squad prevents any ownership change', async (t) => {
  const { source, root, start, active } = fixture(t, { drift: true });
  await assert.rejects(runSquadCommonRoot({ live: true, source, root, 'owner-cohort-checkpoint': true }, { start, timeoutMs: 3000 }),
    /Intact cohort identity or measured inventory diverged at cold/);
  const result = JSON.parse(readFileSync(join(root, 'report.json'), 'utf8'));
  assert.equal(result.cohort.rejected.phase, 'cold');
  assert.equal(result.reconciliation.handoff.status, 'withheld');
  const db = new DatabaseSync(join(root, 'casualty-authority.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM squad_world_checkpoint_moves').get().n, 0);
    assert.deepEqual(db.prepare('SELECT DISTINCT owner_world FROM squad_authority').all().map((row) => row.owner_world), [result.casualty.worlds.owner.world]);
  } finally { db.close(); }
  assert.equal(active.size, 0);
});
