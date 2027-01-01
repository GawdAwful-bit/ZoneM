import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { stagePairedRouteLive } from '../harness/paired-route-live.mjs';
import { renderPairedRouteLiveDriver } from '../harness/paired-route-live-driver.mjs';

const roles = ['alpha', 'bravo'];
const audit = '.local/portal-batch/combined-coverage.json';
const legTest = { skip: !existsSync(audit) };
const coord = ({ x, y, z }) => [x, y, z].map(v => v.toFixed(8)).join(' ');

function stage(t) {
  const root = mkdtempSync(join(tmpdir(), 'paired-route-live-'));
  let run;
  t.after(() => {
    try { run?.cleanup(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });
  const games = Object.fromEntries(roles.map(role => [role, join(root, role)]));
  Object.values(games).forEach(path => mkdirSync(path));
  const work = join(root, 'evidence');
  run = stagePairedRouteLive({ games, work, disposable: true });
  const { tag, plan } = JSON.parse(readFileSync(join(work, 'stage', 'plan.json'), 'utf8'));
  return { run, tag, plan, work, games };
}

test('live driver has no placement or direct transition commands and compiles in Lua', async () => {
  const position = { x: 0, y: 0, z: 0 };
  const manifest = { tag: 'a'.repeat(32), plan: { knownFactions: ['general'], legs: [
    ['esc_space_restrictor_to_darkscape_1', 'l01_escape', 'k01_darkscape'],
    ['ds_space_restrictor_to_escape', 'k01_darkscape', 'l01_escape'],
  ].map(([id, from, to]) => ({ id, from, to, trigger: position, handoff: position, arrival: position,
    path: 'stock_path', changer: 'stock_changer', gate: { groups: ['general'] } })) } };
  const source = renderPairedRouteLiveDriver(manifest, position, position, position);
  assert.doesNotMatch(source, /set_actor_position|change_level_now|OnMsgOk|level\.send|execute\('quit'\)/);
  assert.match(source, /return-corridor-unverified/);
  assert.match(source, /level\.hold_action\(key\)/);
  const lua = await Lua.create();
  try {
    lua.ctx.source = source;
    await lua.doString('assert(loadstring(source))()');
  } finally { lua.global.close(); }
});

test('four armed native legs wait for both separation and reunion views', legTest, async t => {
  const { run, tag, plan, work, games } = stage(t);
  const dirs = Object.fromEntries(roles.map(role => [role, join(games[role], 'appdata', 'zonem')]));
  const arm = role => join(dirs[role], 'portal-drive-arm.txt');
  function trace(role, rows, paired = rows) {
    appendFileSync(join(dirs[role], `portal-gated-${tag}.txt`), rows.map(row => `portal-gated-v1 ${tag} ${row}\n`).join(''));
    appendFileSync(join(dirs[role], `paired-route-${role}.txt`), paired.map(row => `paired-route-v1 ${tag} ${role} ${row}\n`).join(''));
  }
  for (const role of roles) {
    run.onEvent(role, { type: 'welcome', id: role, worldId: 'world', spawn: run.startPoses[role] });
    trace(role, [`actor 100 l01_escape 0 ${coord(run.startPoses[role])}`]);
  }
  const state = (tick, together) => roles.forEach((role, i) => run.onEvent(role, {
    type: 'state', tick, players: together ? [{ id: roles[1 - i] }] : [],
  }));
  state(1, true);

  const phases = [];
  const promise = run.run({ timeoutMs: 3000, onState: ({ phase, transfers }) => phases.push([phase, transfers]) });
  const settled = promise.catch(() => {});
  try {
    for (const [i, expected] of plan.order.entries()) {
      const { role } = expected;
      const n = Math.floor(i / 2);
      for (let tries = 0; tries < 14; tries++) {
        if (existsSync(arm(role)) && readFileSync(arm(role), 'utf8') === `${tag} ${n + 1}\n`) break;
        await delay(25);
      }
      const leg = plan.legs[n];
      assert.equal(readFileSync(arm(role), 'utf8'), `${tag} ${n + 1}\n`);
      const at = n ? 4000 : 400;
      const start = { ...leg.trigger, x: leg.trigger.x + 1 };
      const packet = `packet ${at + 500} ${leg.from} ${leg.id} ${leg.arrival.gameVertexId} ${leg.arrival.levelVertexId} ${coord(leg.handoff)} ${coord(leg.arrival)} ${leg.angles.y.toFixed(8)}`;
      const rows = [`actor ${at} ${leg.from} 0 ${coord(start)}`, `actor ${at + 250} ${leg.from} 0 ${coord(leg.trigger)}`,
        `prompt ${at + 275} ${leg.from} ${leg.id} confirm 0 stalker ${coord(leg.trigger)}`,
        `confirm ${at + 300} ${leg.from} ${leg.id}`, packet,
        ...[800, 1100, 1400].map(dt => `actor ${at + dt} ${leg.to} 0 ${coord(leg.arrival)}`)];
      const gate = [`prereq ${at + 275} ${leg.from} ${leg.id} ${coord(leg.handoff)} ${coord(leg.trigger)}`, `gate ${at + 275} ${leg.from} ${leg.id} 1`];
      for (const key of ['approach', 'enter']) writeFileSync(join(dirs[role], `portal-drive-${key}-${n + 1}.txt`), `${tag}\n`);
      trace(role, [...rows.slice(0, 3), ...gate, ...rows.slice(3)], rows);
      run.onEvent(role, { type: 'zone', accepted: true, spawn: leg.arrival });
      await delay(140);
      assert.equal(phases.length, i + 1);
      state(i + 2, i % 2 === 1);
      for (let tries = 0; phases.length < i + 2 && tries < 14; tries++) await delay(25);
      assert.equal(phases.length, i + 2);
    }
    const result = await promise;
    assert.deepEqual(result.bridge, { accepted: 4, welcomes: 2, separatePhases: 2, reunionPhases: 2 });
    assert.equal(result.actions.length, 4);
    run.cleanup();
    assert.ok(existsSync(join(work, 'alpha-native.txt')));
    assert.ok(!existsSync(arm('alpha')));
    assert.ok(!existsSync(join(games.alpha, 'gamedata', 'scripts', 'zonem_paired_route_live_drive.script')));
  } finally { await settled; }
});

test('rejects an unarmed bridge transfer and removes owned files on close', legTest, async t => {
  const { run, plan, games } = stage(t);
  run.onEvent('alpha', { type: 'zone', accepted: true, spawn: plan.legs[0].arrival });
  await assert.rejects(run.run({ timeoutMs: 100 }), /Unexpected or rejected paired bridge transfer/);
  run.cleanup();
  assert.ok(!existsSync(join(games.bravo, 'appdata', 'zonem', 'portal-drive-halt.txt')));
});
