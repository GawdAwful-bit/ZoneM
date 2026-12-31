import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Lua } from 'wasmoon-lua5.1';

const rendererPath = 'client/gamedata/scripts/zonem_render.script';
const project = new URL('../', import.meta.url);
const frameMs = 16;
const durationMs = 6528;
const warmupMs = 400;
const pauseMeters = 0.001;
const settledMeters = 0.03;
const sendGaps = [256, 288, 272, 256, 288, 272];
const arrivalDelays = [0, 0, 0, 96, 0, 0, 128, 0, 0];
const actors = [{ id: 'stalker', speed: 2.4, offset: 0 }, { id: 'dog', speed: 3.2, offset: 3 }];
const firstStopMs = 2192, restartMs = 3280, finalStopMs = 5200;
const segments = [
  { start: 0, end: 1856, yaw: 3.10, moving: true },
  { start: 1856, end: firstStopMs, yaw: -3.10, moving: true },
  { start: firstStopMs, end: restartMs, yaw: -3.10, moving: false },
  { start: restartMs, end: 4496, yaw: -Math.PI / 2, moving: true },
  { start: 4496, end: finalStopMs, yaw: 0, moving: true },
  { start: finalStopMs, end: durationMs + frameMs, yaw: 0, moving: false },
];

function poseAt(actor, time) {
  let x = actor.offset, z = 0, yaw = segments[0].yaw;
  for (const segment of segments) {
    if (time < segment.start) break;
    yaw = segment.yaw;
    if (!segment.moving) continue;
    const distance = actor.speed * (Math.min(time, segment.end) - segment.start) / 1000;
    x -= Math.sin(yaw) * distance;
    z += Math.cos(yaw) * distance;
  }
  return { x, z, yaw };
}

function buildDelivery() {
  const packets = [];
  let nextSend = 0;
  for (let sequence = 0; nextSend <= durationMs; sequence++) {
    const sentMs = nextSend;
    nextSend += sendGaps[sequence % sendGaps.length];
    const delayMs = arrivalDelays[sequence % arrivalDelays.length];
    const receivedMs = sentMs + delayMs;
    if (receivedMs > durationMs) continue;
    packets.push({ sequence, sentMs, receivedMs, delayMs, duplicate: false });
    if (sequence % 3 === 2 && receivedMs + 64 <= durationMs) {
      packets.push({ sequence, sentMs, receivedMs: receivedMs + 64, delayMs: delayMs + 64, duplicate: true });
    }
  }
  return packets.sort((a, b) => a.receivedMs - b.receivedMs);
}

// The stock level-attachment surface used in the replica tests. The renderer
// owns interpolation, clip selection, and every transform recorded here.
const luaReplay = String.raw`
local objects = {}
local stalker = [[actors\stalker_bandit\stalker_bandit1a]]
local dog = [[monsters\dog\dog]]
local function noop() end
function getFS()
    return {exist=function(_,root,path)
        assert(root=='$game_meshes$')
        return path==stalker..'.ogf' or path==dog..'.ogf'
    end}
end
level = {
    get_attachment=function(name) return objects[name] end,
    remove_attachment=function(name) objects[name]=nil end,
    add_attachment=function(name, asset)
        assert(not objects[name] and asset==[[dynamics\devices\dev_bolt\dev_bolt]])
        local root = {
            ph_freeze=noop, set_collidable=noop, set_obstacle=noop, set_cam_collide=noop,
            set_ph_contact_callback=noop,
            set_position=function(self,x,y,z) self.x,self.y,self.z=x,y,z end,
            set_rotation=function(self,yaw) self.yaw=yaw end,
            get_attachment=function(self,child) return self[child] end,
            add_attachment=function(self,child,model)
                assert(child=='body' and (model==stalker or model==dog))
                self.body={play_motion=function() return 0 end}
                return self.body
            end,
        }
        objects[name]=root
        return root
    end,
}
assert(loadstring(source))()
local packets = {}
for line in script_packets:gmatch('[^\n]+') do
    local fields = {}
    for value in line:gmatch('%S+') do fields[#fields+1]=assert(tonumber(value)) end
    local t,x,z,yaw,dx,dz,dyaw=unpack(fields)
    assert(not packets[t])
    packets[t]={
        {id='stalker',x=x,y=0,z=z,yaw=yaw,hp=1,kind='s',model=stalker,section='stalker',target='-'},
        {id='dog',x=dx,y=0,z=dz,yaw=dyaw,hp=1,kind='m',model=dog,section='dog',target='-'},
    }
end
local result={}
for now=0,script_duration,script_interval do
    frame(now)
    if packets[now] then accept_population(packets[now],now) end
    local a,b=objects.zonem_population_stalker,objects.zonem_population_dog
    assert(a and b and a.body and b.body, 'missing replica at frame '..now)
    result[#result+1]=string.format('%d %.9f %.9f %.9f %.9f %.9f %.9f',now,a.x,a.z,a.yaw,b.x,b.z,b.yaw)
end
clear()
assert(not next(objects))
return table.concat(result,'\n')
`;

const rounded = (n) => Number(n.toFixed(6));
const gap = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const yawGap = (a, b) => Math.abs(((a - b + 180) % 360 + 360) % 360 - 180);

function summarize(actor, frames) {
  const measures = [];
  let pausedFrames = 0, consecutive = 0, worstStallMs = 0, maxYawStepDeg = 0;
  for (let i = 1; i < frames.length; i++) {
    const prior = frames[i - 1], current = frames[i];
    const moving = (current.ms > warmupMs && current.ms < firstStopMs) ||
      (current.ms > restartMs + warmupMs && current.ms < finalStopMs);
    const step = gap(prior, current);
    maxYawStepDeg = Math.max(maxYawStepDeg, yawGap(current.yaw, prior.yaw));
    if (!moving) {
      consecutive = 0;
      continue;
    }
    if (step < pauseMeters) {
      pausedFrames++;
      consecutive++;
      worstStallMs = Math.max(worstStallMs, consecutive * frameMs);
    } else consecutive = 0;
    measures.push(step * 1000 / frameMs);
  }
  const mean = measures.reduce((sum, speed) => sum + speed, 0) / measures.length;
  const variance = measures.reduce((sum, speed) => sum + (speed - mean) ** 2, 0) / measures.length;
  const stops = segments.filter(({ moving }) => !moving).map(({ start, end, yaw }) => {
    const stop = poseAt(actor, start);
    const stationary = frames.filter(({ ms }) => ms >= start && ms < end);
    const ahead = stationary.map(({ x, z }) => -(x - stop.x) * Math.sin(yaw) + (z - stop.z) * Math.cos(yaw));
    const lastUnsettled = stationary.findLastIndex((sample) => gap(sample, stop) > settledMeters);
    const settled = stationary[lastUnsettled + 1];
    return { atMs: start, overshootMeters: rounded(Math.max(0, ...ahead)),
      settledAfterMs: settled ? settled.ms - start : null };
  });
  // Restart heads in +X. Only count forward travel in that leg.
  const restart = frames.find((current, i) =>
    current.ms > restartMs && current.ms < segments[3].end && current.x - frames[i - 1].x >= pauseMeters);
  return { movingFrames: measures.length, pausedFrames, worstStallMs, meanSpeedMps: rounded(mean),
    speedVarianceM2PerS2: rounded(variance), maxYawStepDeg: rounded(maxYawStepDeg),
    restartDelayMs: restart ? restart.ms - restartMs : null, stops };
}

export async function measureNpcCadence(source) {
  const packets = buildDelivery();
  const lua = await Lua.create();
  let output;
  try {
    lua.ctx.source = source;
    lua.ctx.script_duration = durationMs;
    lua.ctx.script_interval = frameMs;
    lua.ctx.script_packets = packets.map(({ sentMs, receivedMs }) => [receivedMs, ...actors.flatMap((actor) => {
      const { x, z, yaw } = poseAt(actor, sentMs);
      return [x, z, yaw];
    })].join(' ')).join('\n');
    output = await lua.doString(luaReplay);
  } finally {
    lua.global.close();
  }
  const frames = output.split('\n').map((line) => line.split(' ').map(Number));
  if (frames.length !== durationMs / frameMs + 1 || frames.some((row, i) =>
    row.length !== 7 || row[0] !== i * frameMs || !row.every(Number.isFinite))) throw Error('Incomplete Lua cadence trace');
  return Object.fromEntries(actors.map((actor, i) => [actor.id, summarize(actor, frames.map(([ms, ...pose]) => {
    const [x, z, yaw] = pose.slice(3 * i, 3 * i + 3);
    return { ms, x, z, yaw };
  }))]));
}

export async function runNpcCadence({ baseline = 'HEAD', workingOnly = false } = {}) {
  const git = (args) => execFileSync('git', args, { cwd: fileURLToPath(project), encoding: 'utf8' });
  if (!workingOnly && !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(baseline)) throw Error('Invalid baseline Git ref');
  const source = readFileSync(new URL(rendererPath, project), 'utf8');
  const packets = buildDelivery();
  const sha256 = (text) => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');
  const working = { sha256: sha256(source), actors: await measureNpcCadence(source) };
  const report = { frameMs, durationMs, sendGapsMs: [...new Set(sendGaps)].sort((a, b) => a - b),
    sourceSpeedMps: Object.fromEntries(actors.map(({ id, speed }) => [id, speed])), deliveries: packets, working };
  if (!workingOnly) {
    const revision = git(['rev-parse', '--verify', `${baseline}^{commit}`]).trim();
    const old = git(['show', `${revision}:${rendererPath}`]);
    report.baseline = { revision, sha256: sha256(old), actors: await measureNpcCadence(old) };
    report.workingMinusBaseline = Object.fromEntries(actors.map(({ id }) => {
      const a = working.actors[id], b = report.baseline.actors[id];
      return [id, { pausedFrames: a.pausedFrames - b.pausedFrames, worstStallMs: a.worstStallMs - b.worstStallMs,
        speedVarianceM2PerS2: rounded(a.speedVarianceM2PerS2 - b.speedVarianceM2PerS2),
        overshootMeters: a.stops.map((stop, i) => rounded(stop.overshootMeters - b.stops[i].overshootMeters)) }];
    }));
  }
  return report;
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { baseline: { type: 'string' }, 'working-only': { type: 'boolean' } } });
    console.log(JSON.stringify(await runNpcCadence({ baseline: values.baseline, workingOnly: values['working-only'] }), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
