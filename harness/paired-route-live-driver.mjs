import { renderGatedPortalDriver } from './portal-gated-drive.mjs';

function replaceOnce(source, before, after) {
  if (source.indexOf(before) === -1 || source.indexOf(before) !== source.lastIndexOf(before)) {
    throw Error('The stock portal driver changed. Recheck the placement-free adapter.');
  }
  return source.replace(before, () => after);
}

const coords = ({ x, y, z }) => {
  if (![x, y, z].every(Number.isFinite)) throw Error('Invalid paired approach anchor');
  return `{${[x, y, z].join(', ')}}`;
};

export function renderPairedRouteLiveDriver(manifest, checkpoint, outboundAnchor, returnAnchor) {
  const initial = [checkpoint, manifest.plan.legs[0].arrival].map(coords).join(',');
  let lua = renderGatedPortalDriver(manifest).replaceAll('\r\n', '\n');
  lua = replaceOnce(lua, 'local function launch_leg(actor, step, route)', `
local initial = {${initial}}
local anchors = {${coords(outboundAnchor)},${coords(returnAnchor)}}

local function outside_path(zone, from, to)
    local dx, dz = to.x-from.x, to.z-from.z
    local steps = math.max(1, math.ceil(math.sqrt(dx*dx+dz*dz)/0.5))
    local last = from
    for n=1,steps do
        local s = n/steps
        local point = graph_floor(from.x+s*dx, last.y, from.z+s*dz)
        if not point or zone:inside(point) or math.abs(point.y-last.y)>0.45 or distance(point,last)>1.4 then return false end
        last = point
    end
    return distance(last,to)<=0.8
end

local function launch_leg(actor, step, route)`);
  lua = replaceOnce(lua, `    active = { step = step, route = route, start = start, aim = aim, since = time_global(), phase = 'settle', stable = 0 }
    -- The one test placement is on the source map, outside the stock shape.
    actor:set_actor_position(start)`, `    local current = actor:position()
    if distance(current, pose(unpack(initial[step]))) > 1.25 then stop('initial-actor-off-tested-approach'); return end
    if distance(start, pose(unpack(anchors[step]))) > 0.85 then stop('approach-differs-from-native-evidence'); return end
    local waypoint = step == 2 and start or nil
    if waypoint and not outside_path(zone, current, waypoint) then stop('return-corridor-unverified'); return end
    active = { step = step, route = route, zone = zone, start = pose(current.x,current.y,current.z), aim = aim,
        waypoint = waypoint, since = time_global(), phase = 'settle', stable = 0 }`);
  lua = replaceOnce(lua, "stop('placement-did-not-settle-outside')", "stop('source-did-not-settle-outside')");
  lua = replaceOnce(lua, '    local dx, dz = active.aim.x-p.x, active.aim.z-p.z', `    if active.waypoint then
        if active.zone:inside(p) then stop('return-corridor-entered-trigger'); return end
        local dx, dz = active.waypoint.x-p.x, active.waypoint.z-p.z
        if dx*dx+dz*dz <= 0.16 then active.waypoint = nil end
    end
    local target = active.waypoint or active.aim
    local dx, dz = target.x-p.x, target.z-p.z`);
  lua = replaceOnce(lua, '    return id == route.id and level.name() == route.from', '    return not active.waypoint and id == route.id and level.name() == route.from');
  lua = replaceOnce(lua, "    if read('quit') == tag .. '\\n' then release(); get_console():execute('quit'); return end",
    "    if read('halt') == tag .. '\\n' then failed = true; release(); return end");
  if (/set_actor_position|change_level_now|OnMsgOk|level\.send/.test(lua)) throw Error('Unexpected native position or travel command in paired driver');
  return lua;
}
