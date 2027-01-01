import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Lua } from 'wasmoon-lua5.1';
import { sceneDecoder, scenePacket } from '../src/replication.mjs';
import { createScene } from '../src/scene.mjs';
import { connectSimulation, trace } from '../src/simulation.mjs';

const level = 'l01_escape';
const shooter = { id: 'alpha', level, x: 0, y: 0, z: 0, yaw: 0 };
const clear = { clearShot: () => true };
const windowMs = 650;
const maxDispatchMs = 350;
const maxGapMs = 250;
const maxDisplacement = 1.2;
const coordinates = ['x', 'y', 'z'];
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const profiles = {
  clean: { up: [0], down: [0], rewindMs: 300 },
  relay60: { up: [60], down: [60], rewindMs: 450 },
  relay60Slow: { up: [60], down: [60], rewindMs: 450, speed: 1 },
  jitter: { up: [17, 26, 45, 20], down: [23, 60, 75, 30], rewindMs: 400 },
  gap: { up: [17, 26, 45, 20], down: [23, 60, 75, 30], pause: [2400, 2680], rewindMs: 400 },
};
const firePhases = [0, 2, 5, 8]; // Frame offsets within successive 176 ms scene periods.

export function createShotHistory(zone = level) {
  const frames = [];
  return {
    push(at, rows) {
      if (!Number.isFinite(at) || at <= (frames.at(-1)?.at ?? -Infinity) || !Array.isArray(rows) || rows.length > 112) return false;
      const byId = new Map();
      for (const row of rows) {
        if (!row?.id || !row.lifetime || byId.has(row.id) || !coordinates.every((axis) => Number.isFinite(row[axis])) ||
            !Number.isFinite(row.hp) || row.hp < 0 || row.hp > 1) return false;
        byId.set(row.id, Object.freeze({ ...row }));
      }
      frames.push({ at, byId });
      while (frames.length > 32 || at - frames[0].at > windowMs + maxDispatchMs + maxGapMs) frames.shift();
      return true;
    },
    getFrames: () => frames.slice(),
    zone,
  };
}

function sameLifetime(a, b) {
  return a && b && ['id', 'lifetime', 'kind', 'section', 'storyKey', 'migrationRevision'].every((field) => a[field] === b[field]);
}

function clearEndpoint(pose, ray, row, geometry) {
  const [x, y, z, dx, dy, dz] = ray;
  const depth = ((row.x - x) * dx + (row.z - z) * dz) / Math.max(0.001, dx * dx + dz * dz);
  const height = Math.max(row.y + 0.16, Math.min(row.y + (row.kind === 's' ? 1.72 : 0.9), y + depth * dy));
  return depth > 0 && depth < 120 && distance(pose, row) <= 120 && geometry.clearShot({ x, y, z }, { ...row, y: height });
}

function validateContact(interval, candidate, pose, ray, geometry) {
  for (const { byId } of interval) {
    const row = byId.get(candidate.id);
    if (!sameLifetime(row, candidate)) return 'lost-or-changed-lifetime';
    if (row.hp === 0) return 'dead-target';
    if (distance(row, candidate) > maxDisplacement) return 'displacement';
    if (!clearEndpoint(pose, ray, row, geometry)) return 'obstructed-endpoint';
    const first = trace(pose, ray, byId.values(), geometry);
    if (first && first.id !== candidate.id) return 'different-victim';
  }
}

export function selectRevisionContact({ history, views, pose, ray, supportAt, receivedAt, dispatchAt, geometry }) {
  const reject = (reason) => ({ target: null, reason });
  if (![supportAt, receivedAt, dispatchAt].every(Number.isFinite) || supportAt > receivedAt || dispatchAt < receivedAt) return reject('future-or-invalid-time');
  if (receivedAt - supportAt > windowMs || dispatchAt - receivedAt > maxDispatchMs) return reject('stale-shot');
  if (pose.level !== history.zone || typeof geometry?.clearShot !== 'function') return reject('wrong-zone-or-missing-geometry');
  if (!views.length) return reject('missing-render-window');
  const candidates = views.map((rows) => trace(pose, ray, rows, geometry));
  const [candidate] = candidates;
  if (!candidates.some(Boolean)) return reject('rendered-miss');
  if (!candidate || !candidates.every((row) => sameLifetime(row, candidate))) return reject('ambiguous-render-contact');
  const frames = history.getFrames().filter(({ at }) => at <= dispatchAt);
  // Include a predecessor to reject actors appearing just at the supporting revision.
  const first = frames.findLastIndex(({ at }) => at < supportAt);
  if (first < 0 || dispatchAt - frames.at(-1).at > maxGapMs) return reject('missing-history');
  const interval = frames.slice(first);
  if (interval.slice(1).some(({ at }, index) => at - interval[index].at > maxGapMs)) return reject('missing-history');
  for (const contact of new Set(candidates)) {
    const rejected = validateContact(interval, contact, pose, ray, geometry);
    if (rejected) return reject(rejected);
  }
  return { target: candidate.id, reason: 'revision-contact' };
}

// viewAt is a server estimate fixed at receipt, and is never a client field.
// The returned contact is only evidence for the harness. Nothing is dispatched.
export function selectHistoricalShot({ history, pose, ray, receivedAt, dispatchAt, viewAt, geometry }) {
  const reject = (reason) => ({ target: null, reason });
  if (![receivedAt, dispatchAt, viewAt].every(Number.isFinite) || viewAt > receivedAt || dispatchAt < receivedAt) return reject('future-or-invalid-time');
  if (receivedAt - viewAt > windowMs || dispatchAt - receivedAt > maxDispatchMs) return reject('stale-shot');
  if (pose.level !== history.zone || typeof geometry?.clearShot !== 'function') return reject('wrong-zone-or-missing-geometry');
  const frames = history.getFrames().filter(({ at }) => at <= dispatchAt);
  const receipt = frames.findLastIndex(({ at }) => at <= receivedAt);
  const right = frames.findIndex(({ at }) => at >= viewAt);
  if (right < 1 || right > receipt || dispatchAt - frames.at(-1).at > maxGapMs) return reject('missing-history');
  const interval = frames.slice(right - 1);
  if (interval.slice(1).some(({ at }, index) => at - interval[index].at > maxGapMs)) return reject('missing-history');
  const [left, next] = interval;
  const fraction = (viewAt - left.at) / (next.at - left.at);
  const projected = [];
  const unpaired = [];
  for (const id of new Set([...left.byId.keys(), ...next.byId.keys()])) {
    const a = left.byId.get(id), b = next.byId.get(id);
    if (!sameLifetime(a, b) || a.hp === 0 || b.hp === 0) {
      for (const row of [a, b]) if (row?.hp > 0) unpaired.push(row);
      continue;
    }
    projected.push({ ...a, ...Object.fromEntries(coordinates.map((axis) => [axis, a[axis] + (b[axis] - a[axis]) * fraction])) });
  }
  if (trace(pose, ray, unpaired, geometry)) return reject('unpaired-history-contact');
  const candidate = trace(pose, ray, projected, geometry);
  if (!candidate) return reject('historical-miss');

  const rejected = validateContact(interval, candidate, pose, ray, geometry);
  if (rejected) return reject(rejected);
  return { target: candidate.id, reason: 'historical-contact', rewindMs: receivedAt - viewAt };
}

function targetAt(at, speed) {
  // One linear walk and a reversal. The second leg exposes excessive rewind
  // estimates that might otherwise appear to work on a uniform crossing.
  const travel = at <= 2850 ? at : 5700 - at;
  return { id: 'stalker', lifetime: 'fixture:1', kind: 's', section: 'sim_default_bandit_1', hp: 1,
    x: (travel - 2000) * speed / 1000, y: 0, z: 15, yaw: at <= 2850 ? -Math.PI / 2 : Math.PI / 2 };
}

const step = (time, cadence) => Math.ceil(time / cadence) * cadence;
function timeline(profile) {
  const host = [];
  const frames = [];
  const replies = [];
  const connection = { npcDelta: true };
  const decode = sceneDecoder();
  for (let t = 0; t <= 6000; t += 170) host.push({ at: step(t, 50), row: targetAt(t, profile.speed ?? 1.6) });
  const delayed = (t) => profile.pause && t >= profile.pause[0] && t < profile.pause[1] ? profile.pause[1] : t;
  let up = 0, down = 0;
  for (let t = 0, i = 0; t <= 5200; t += 176, i++) {
    up = Math.max(up, delayed(step(t, 40) + profile.up[i % profile.up.length]));
    down = Math.max(down, delayed(step(up + profile.down[i % profile.down.length], 40)));
    const snapshot = host.findLast((frame) => frame.at <= up);
    const { lifetime, ...visible } = snapshot.row;
    const packet = scenePacket(connection, { type: 'scene', rows: [visible] });
    const [decoded] = decode(packet).rows;
    replies.push({ rev: packet.npcRev, at: down, sentAt: up, sampleAt: snapshot.at, row: { ...decoded, lifetime } });
  }
  // Start with a delivered full baseline so no shot depends on startup state.
  let next = 0, row = host[0].row;
  for (let at = 0; at <= 5100; at += 16) {
    let fresh = at === 0;
    let applied;
    if (at % 176 === 0) {
      while (replies[next]?.at <= at) { applied = replies[next++]; row = applied.row; fresh = true; }
    }
    frames.push({ at, row: fresh ? row : undefined, latest: row, applied });
  }
  return { host, frames, replies, uplink: (at, index) => delayed(step(at, 40) + profile.up[index % profile.up.length]) };
}

const rendererScript = String.raw`
local objects = {}
local function noop() end
function getFS() return {exist=function() return true end} end
level = {
    get_attachment=function(name) return objects[name] end,
    remove_attachment=function(name) objects[name]=nil end,
    add_attachment=function(name)
        local o={ph_freeze=noop,set_collidable=noop,set_obstacle=noop,set_cam_collide=noop,set_ph_contact_callback=noop,
            set_position=function(self,x,_,z) self.x,self.z=x,z end, set_rotation=noop,
            add_attachment=function(self,key) self[key]={play_motion=function() return 0 end};return self[key] end,
            get_attachment=function(self,key) return self[key] end}
        objects[name]=o
        return o
    end,
}
assert(loadstring(renderer))()
local samples={}
for line in timetable:gmatch('[^\n]+') do
    local at,x,yaw=line:match('^(%d+) ([^ ]+) ([^ ]+)$')
    local now=assert(tonumber(at))
    frame(now)
    if x~='-' then accept_population({{ id='stalker',x=tonumber(x),y=0,z=15,yaw=tonumber(yaw),hp=1,kind='s',
        section='sim_default_bandit_1',model=[[actors\stalker_bandit\stalker_bandit1a]] }},now) end
    local o=assert(objects.zonem_population_stalker)
    samples[#samples+1]=string.format('%.8f %.8f',o.x,o.z)
end
clear()
return table.concat(samples,'\n')
`;

async function renderedTrack(lua, source, frames) {
  lua.ctx.renderer = source;
  lua.ctx.timetable = frames.map(({ at, row }) => `${at} ${row ? row.x : '-'} ${row ? row.yaw : '-'}`).join('\n');
  const raw = await lua.doString(rendererScript);
  const values = raw.split('\n').map((line) => line.split(' ').map(Number));
  assert.equal(values.length, frames.length);
  assert.ok(values.every((row) => row.length === 2 && row.every(Number.isFinite)));
  return values.map(([x, z], index) => ({ at: frames[index].at, latest: frames[index].latest, x, z }));
}

function productionReplay(dir) {
  const original = globalThis.setInterval;
  let callback;
  globalThis.setInterval = (fn, ms) => {
    assert.equal(ms, 50);
    callback = fn;
    const timer = original(fn, ms);
    clearInterval(timer);
    return timer;
  };
  let simulation;
  try { simulation = connectSimulation(dir, level); }
  finally { globalThis.setInterval = original; }
  let time = 0, sequence = 0, command;
  function tick(at) {
    const clock = Object.getOwnPropertyDescriptor(performance, 'now');
    Object.defineProperty(performance, 'now', { configurable: true, value: () => at });
    try { callback(); }
    finally {
      if (clock) Object.defineProperty(performance, 'now', clock);
      else delete performance.now;
    }
  }
  function frame(sample, base) {
    const { id, x, y, z, yaw, hp, kind, section } = sample.row;
    const population = `${++sequence}\nn ${id} ${x} ${y} ${z} ${yaw} ${hp} ${kind} ${section} actors/model -\nEND\n`;
    writeFileSync(join(dir, 'population-out.txt'), population);
    tick(base + sample.at);
  }
  return {
    close: () => simulation.close(),
    shot({ host, ray, receivedAt, ammoAt, dispatchAt }) {
      const base = time += 10000;
      const frames = host.filter(({ at }) => at >= receivedAt - 1000 && at <= dispatchAt);
      let next = 0;
      function advance(until) {
        while (frames[next]?.at <= until) frame(frames[next++], base);
      }
      advance(receivedAt);
      let receiptTarget;
      const scene = createScene(clear, { ...simulation, captureShot(...args) {
        const contact = simulation.captureShot(...args);
        receiptTarget = contact?.authority.target ?? null;
        return contact;
      } });
      const witness = { ...shooter, id: 'bravo' };
      const update = (seq, loaded, at, actions = [], pose = shooter) => scene.update(pose, { seq, actions,
        inventory: { weapon: 'wpn_pm', loaded, reserve: 32, hp: 1 } }, base + at);
      update(1, 8, receivedAt - 1);
      update(2, 8, receivedAt, [{ seq: 1, id: 'wpn_pm', type: 'shot', count: 8, ray }]);
      advance(ammoAt);
      update(3, 7, ammoAt);
      assert.equal(update(1, 8, ammoAt, [], witness).peers.find(({ id }) => id === shooter.id)?.shots, 1);
      advance(dispatchAt);
      tick(base + dispatchAt);
      let current;
      try { current = readFileSync(join(dir, 'commands.txt'), 'utf8'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (current === command) return { receiptTarget, dispatchTarget: null };
      command = current;
      const [, serial, id] = /^(\d+) hit (\S+) wpn_pm /.exec(command);
      writeFileSync(join(dir, 'results.txt'), `${serial} hit\n`);
      tick(base + dispatchAt + 50);
      return { receiptTarget, dispatchTarget: id };
    },
  };
}

const p95 = (samples) => {
  const ascending = [...samples].sort((a, b) => a - b);
  return +ascending[Math.ceil(ascending.length * 0.95) - 1].toFixed(3);
};

function compare(shots) {
  const aimed = shots.filter(({ expected }) => expected);
  const misses = shots.filter(({ expected }) => !expected);
  const count = (rows, key) => rows.filter((row) => row[key] === 'stalker').length;
  const rejectionReasons = {};
  for (const { historical } of aimed) {
    if (!historical.target) rejectionReasons[historical.reason] = (rejectionReasons[historical.reason] ?? 0) + 1;
  }
  return {
    aimed: aimed.length, deliberateMisses: misses.length,
    missesWithLatestClientPose: aimed.length - count(aimed, 'unblendedTarget'),
    lostWithInterpolation: aimed.filter(({ unblendedTarget, localFireTarget }) => unblendedTarget && !localFireTarget).length,
    missesAtLocalFire: aimed.length - count(aimed, 'localFireTarget'),
    missesAtReceipt: aimed.length - count(aimed, 'receiptTarget'),
    lostBetweenFireAndReceipt: aimed.filter(({ localFireTarget, receiptTarget }) => localFireTarget && !receiptTarget).length,
    lostAfterReceipt: aimed.filter(({ receiptTarget, dispatchTarget }) => receiptTarget && !dispatchTarget).length,
    productionHitsDispatched: count(aimed, 'dispatchTarget'),
    historicalHits: aimed.filter(({ historical }) => historical.target).length,
    productionWrongHits: count(misses, 'dispatchTarget'),
    historicalWrongHits: misses.filter(({ historical }) => historical.target).length,
    p95SendToReceiptMs: p95(aimed.map(({ firedAt, receivedAt }) => receivedAt - firedAt)),
    maxSendToReceiptMs: Math.max(...aimed.map(({ firedAt, receivedAt }) => receivedAt - firedAt)),
    p95BlendDistanceM: p95(aimed.map(({ blendDistance }) => blendDistance)),
    p95RenderErrorAtFiringM: p95(aimed.map(({ atFireError }) => atFireError)),
    p95RenderErrorAtReceiptM: p95(aimed.map(({ atReceiptError }) => atReceiptError)),
    rejectionReasons,
  };
}

export async function runShotRewind({ profile, details = false, revisionFactory } = {}) {
  if (profile !== undefined && !Object.hasOwn(profiles, profile)) throw Error('Unknown rewind timing profile');
  const root = mkdtempSync(join(tmpdir(), 'zonem-shot-rewind-'));
  let production, lua;
  try {
    const source = readFileSync(new URL('../client/gamedata/scripts/zonem_render.script', import.meta.url), 'utf8');
    production = productionReplay(root);
    lua = await Lua.create();
    const result = {};
    for (const [name, settings] of Object.entries(profiles)) {
      if (profile && name !== profile) continue;
      const { host, frames, replies, uplink } = timeline(settings);
      const rendered = await renderedTrack(lua, source, frames);
      const revisionProbe = revisionFactory?.({ settings, frames, replies, uplink,
        replay: (schedule) => renderedTrack(lua, source, schedule) });
      const shots = [];
      const triggers = rendered.filter(({ at }, index) => at >= 1056 && index % 11 === firePhases[Math.floor(index / 11) % firePhases.length]);
      for (const [index, { at: firedAt, latest, x, z }] of triggers.entries()) {
        const receivedAt = uplink(firedAt, index);
        const ammoAt = receivedAt + 55;
        const dispatchAt = step(ammoAt + 1, 50);
        const viewAt = receivedAt - settings.rewindMs;
        const historical = createShotHistory();
        for (const { at, row } of host) if (at <= dispatchAt) historical.push(at, [row]);
        const revision = await revisionProbe?.({ firedAt, receivedAt, dispatchAt, historical });
        const localRow = host.findLast(({ at }) => at <= firedAt).row;
        const receiptRow = host.findLast(({ at }) => at <= receivedAt).row;
        const direct = Math.hypot(latest.x, latest.z);
        const unblendedTarget = trace(shooter, [0, 1.25, 0, latest.x / direct, 0, latest.z / direct], [localRow], clear)?.id ?? null;
        for (const offset of [0, -0.56, 0.56]) {
          const aimX = x + offset;
          const length = Math.hypot(aimX, z);
          const ray = [0, 1.25, 0, aimX / length, 0, z / length];
          const expected = trace(shooter, ray, [{ ...localRow, x, z }], clear)?.id ?? null;
          const selected = selectHistoricalShot({ history: historical, pose: shooter, ray, receivedAt, dispatchAt, viewAt, geometry: clear });
          const current = production.shot({ host, ray, receivedAt, ammoAt, dispatchAt });
          shots.push({ firedAt, receivedAt, dispatchAt, expected, unblendedTarget, blendDistance: Math.abs(x - latest.x),
            localFireTarget: trace(shooter, ray, [localRow], clear)?.id ?? null,
            atFireError: Math.abs(x - localRow.x), atReceiptError: Math.abs(x - receiptRow.x), ...current, historical: selected,
            ...(revision && { revision: revision(shooter, ray, clear) }) });
        }
      }
      const revised = revisionProbe && {
        revisionHits: shots.filter(({ expected, revision }) => expected && revision.target).length,
        revisionWrongHits: shots.filter(({ expected, revision }) => !expected && revision.target).length,
        revisionReasons: Object.fromEntries([...new Set(shots.filter(({ expected }) => expected).map(({ revision }) => revision.reason))]
          .map((reason) => [reason, shots.filter(({ expected, revision }) => expected && revision.reason === reason).length])),
      };
      result[name] = { speedMps: settings.speed ?? 1.6, rewindMs: settings.rewindMs, ...compare(shots), ...revised, ...(details && { shots }) };
    }
    return { historyWindowMs: windowMs, profiles: result };
  } finally {
    try { lua?.global.close(); production?.close(); }
    finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { profile: { type: 'string' }, details: { type: 'boolean' } } });
    console.log(JSON.stringify(await runShotRewind(values), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
