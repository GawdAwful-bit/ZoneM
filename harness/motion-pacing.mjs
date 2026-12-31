import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Lua } from 'wasmoon-lua5.1';

const project = new URL('../', import.meta.url);
const renderer = 'client/gamedata/scripts/zonem_render.script';
const walkSpeed = 1.6;
const actorKinds = ['npc', 'peer'];
const profiles = {
  regular: [12],
  jitter: [10, 20, 48, 12, 72, 25, 12, 95],
  burst: [10, 12, 260, 5, 4, 12, 230, 5, 8],
  delayed: [10, 38, 10, 130, 60, 8, 14, 175, 12],
};
const phases = [
  { start: 0, end: 4060, axis: 'x' },
  { start: 4060, end: 5100 },
  { start: 5100, end: 7280, axis: 'x' },
  { start: 7280, end: 9110, axis: 'z' },
  { start: 9110, end: 10400 },
];
const frameSteps = [16, 17, 15, 19, 13, 16, 16, 22, 11, 18, 16, 17];
const finish = phases.at(-1).end;
const stops = phases.filter(({ axis }) => !axis);
const round = (value) => Math.round(value * 1000) / 1000;

function pose(time) {
  const point = { x: 0, z: 0, yaw: -Math.PI / 2 };
  for (const { start, end, axis } of phases) {
    if (time <= start) break;
    if (axis) {
      point[axis] += Math.min(end - start, time - start) * walkSpeed / 1000;
      if (axis === 'z') point.yaw = 0;
    }
  }
  return point;
}

function packets(kind, profile) {
  const delays = profiles[profile];
  const spacing = kind === 'npc' ? [240, 268, 234, 257] : [85, 105, 96, 114];
  const output = [{ sent: 0, arrival: 0 }];
  let sent = 0, arrival = 0;
  for (let n = 0; sent < finish; n++) {
    sent += profile === 'regular' ? (kind === 'npc' ? 250 : 100) : spacing[n % spacing.length];
    const delay = delays[n % delays.length] * (kind === 'npc' ? 1 : 0.55);
    arrival = Math.max(arrival, sent + delay);
    output.push({ sent, arrival });
    if (n % 3 === 0 && profile !== 'regular') output.push({ sent, arrival: arrival += 22 });
  }
  return output;
}

function makeTrace(profile) {
  const lanes = actorKinds.map((kind) => ({ kind, poll: kind === 'npc' ? 165 : 100, last: -Infinity,
    packets: packets(kind, profile), next: 0, collapsed: 0, repeats: 0, longestGapMs: 0 }));
  const frames = [];
  for (let time = 0, index = 0; time <= finish; time += frameSteps[index++ % frameSteps.length]) {
    const updates = [];
    for (const lane of lanes) {
      if (time - lane.last < lane.poll) continue;
      lane.last = time;
      const first = lane.next;
      while (lane.packets[lane.next]?.arrival <= time) lane.next++;
      if (lane.next === first) continue;
      lane.collapsed += lane.next - first - 1;
      const { sent } = lane.packets[lane.next - 1];
      if (sent === lane.sent) lane.repeats++;
      else {
        if (lane.received !== undefined) lane.longestGapMs = Math.max(lane.longestGapMs, time - lane.received);
        lane.received = time;
        lane.sent = sent;
      }
      const { x, z, yaw } = pose(sent);
      updates.push({ kind: lane.kind, x, z, yaw });
    }
    frames.push({ time, updates });
  }
  return { frames, delivery: Object.fromEntries(lanes.map(({ kind, collapsed, repeats, longestGapMs }) =>
    [kind, { collapsed, repeats, longestGapMs }])) };
}

const replay = String.raw`
local objects = {}
local npcModel = [[actors\stalker_bandit\stalker_bandit1a]]
local function noop() end
function getFS() return {exist = function() return true end} end
level = {
  get_attachment = function(name) return objects[name] end,
  remove_attachment = function(name) objects[name] = nil end,
  add_attachment = function(name)
    assert(not objects[name])
    local object = {
      ph_freeze=noop, set_collidable=noop, set_obstacle=noop, set_cam_collide=noop, set_ph_contact_callback=noop,
      set_position = function(self, x, _, z) self.x, self.z = x, z end,
      set_rotation = function(self, yaw) self.yaw = yaw end,
      add_attachment = function(self, child)
        self[child] = {play_motion = function(_, motion) self.clip = motion; return 0 end}
        return self[child]
      end,
      get_attachment = function(self, child) return self[child] end,
    }
    objects[name] = object
    return object
  end,
}
assert(loadstring(renderer))()
local out = {}
for line in trace:gmatch('[^\n]+') do
  local fields = {}
  for field in line:gmatch('%S+') do fields[#fields + 1] = field end
  local now = assert(tonumber(fields[1]))
  frame(now)
  for i = 2, #fields, 4 do
    local id = fields[i]
    local row = {id=id, x=tonumber(fields[i+1]), y=0, z=tonumber(fields[i+2]), yaw=tonumber(fields[i+3]),
      hp=1, kind='s', model=npcModel, section='sim_default_bandit_1'}
    if id == 'npc' then accept_population({row}, now) else accept({row}, now) end
  end
  local npc, peer = assert(objects.zonem_population_npc), assert(objects.zonem_player_peer)
  out[#out + 1] = string.format('%.8f %.8f %.8f %.8f %.8f %.8f', npc.x, npc.z, npc.yaw, peer.x, peer.z, peer.yaw)
end
clear()
assert(not next(objects))
return table.concat(out, '\n')
`;

function summarize(kind, frames, results) {
  let latest = pose(0), stalls = 0, streak = 0, worstStallMs = 0, slowMs = 0, backwardsM = 0, overshootM = 0;
  const lag = [], speeds = [];
  let maxYawStepDeg = 0, worstStallAtMs = null;
  for (const [i, { time, updates }] of frames.entries()) {
    const previous = results[i - 1], point = results[i];
    if (previous) {
      const dt = time - frames[i - 1].time;
      const live = phases.some(({ start, end, axis }) => axis && time >= start + 320 && time < end);
      overshootM = Math.max(overshootM, point.x - latest.x, point.z - latest.z);
      backwardsM = Math.max(backwardsM, previous.x - point.x, previous.z - point.z);
      maxYawStepDeg = Math.max(maxYawStepDeg, Math.abs(((point.yaw - previous.yaw + 540) % 360) - 180));
      if (live) {
        const step = Math.hypot(point.x - previous.x, point.z - previous.z);
        const speed = step * 1000 / dt;
        if (step < 0.001) { stalls++; streak += dt; } else streak = 0;
        if (streak > worstStallMs) { worstStallMs = streak; worstStallAtMs = time - streak; }
        if (speed < 0.25) slowMs += dt;
        const truth = pose(time);
        lag.push(Math.max(0, (truth.x + truth.z - point.x - point.z) * 1000 / walkSpeed));
        speeds.push(speed);
      } else streak = 0;
    }
    const update = updates.find((next) => next.kind === kind);
    if (update) latest = update;
  }
  const mean = speeds.reduce((sum, value) => sum + value, 0) / speeds.length;
  const p95LagMs = lag.sort((a, b) => a - b)[Math.ceil(lag.length * 0.95) - 1];
  const settleMs = stops.map(({ start, end }) => {
    const stop = pose(start);
    const first = frames.findIndex(({ time }) => time >= start);
    const last = frames.findLastIndex(({ time }) => time < end);
    let index = last;
    while (index >= first && Math.hypot(results[index].x - stop.x, results[index].z - stop.z) <= 0.03) index--;
    return index < last ? frames[index + 1].time - start : null;
  });
  return { stalls, worstStallMs, worstStallAtMs, slowMs, p95LagMs: round(p95LagMs),
    meanSpeedMps: round(mean), speedVariance: round(speeds.reduce((sum, s) => sum + (s - mean) ** 2, 0) / speeds.length),
    maxYawStepDeg: round(maxYawStepDeg), overshootM: round(overshootM), backwardsM: round(backwardsM), settleMs };
}

export async function measureMotion(source, profile) {
  if (!Object.hasOwn(profiles, profile)) throw Error('Unknown motion profile');
  const { frames, delivery } = makeTrace(profile);
  const lua = await Lua.create();
  let output;
  try {
    lua.ctx.renderer = source;
    lua.ctx.trace = frames.map(({ time, updates }) => [time, ...updates.flatMap(({ kind, x, z, yaw }) => [kind, x, z, yaw])].join(' ')).join('\n');
    output = await lua.doString(replay);
  } finally { lua.global.close(); }
  const values = output.split('\n').map((line) => line.split(' ').map(Number));
  if (values.length !== frames.length || values.some((row) => row.length !== 6 || !row.every(Number.isFinite))) throw Error('Invalid rendered motion samples');
  return { delivery, ...Object.fromEntries(actorKinds.map((kind, index) => [kind, summarize(kind, frames, values.map((row) => {
    const [x, z, yaw] = row.slice(index * 3, index * 3 + 3);
    return { x, z, yaw };
  }))])) };
}

if (import.meta.main) {
  const { values: { baseline = 'HEAD', profile } } = parseArgs({ options: { baseline: { type: 'string' }, profile: { type: 'string' } } });
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(baseline)) throw Error('Invalid baseline Git ref');
  const git = (args) => execFileSync('git', args, { cwd: fileURLToPath(project), encoding: 'utf8' });
  const revision = git(['rev-parse', '--verify', `${baseline}^{commit}`]).trim();
  const old = git(['show', `${revision}:${renderer}`]);
  const working = readFileSync(new URL(renderer, project), 'utf8');
  const selected = profile ? [profile] : Object.keys(profiles);
  const reports = {};
  for (const name of selected) reports[name] = { baseline: await measureMotion(old, name), working: await measureMotion(working, name) };
  console.log(JSON.stringify({ baseline: revision, profiles: reports }));
}
