import { Lua } from 'wasmoon-lua5.1';

const script = String.raw`
local objects = {}
local models = {s=[[actors\stalker_bandit\stalker_bandit1a]], m=[[monsters\dog\dog]]}
local function noop() end
function getFS()
    return {exist=function(_,root,path)
        return root=='$game_meshes$' and (path==models.s..'.ogf' or path==models.m..'.ogf')
    end}
end
level = {
    get_attachment=function(name) return objects[name] end,
    remove_attachment=function(name) objects[name]=nil end,
    add_attachment=function(name, asset)
        assert(not objects[name] and asset==[[dynamics\devices\dev_bolt\dev_bolt]])
        local root = {
            ph_freeze=noop, set_collidable=noop, set_obstacle=noop, set_cam_collide=noop,
            set_ph_contact_callback=noop, set_rotation=noop,
            set_position=function(self,x,y,z) self.x,self.z=x,z end,
            get_attachment=function(self,child) return self[child] end,
            add_attachment=function(self,child,model)
                assert(child=='body' and (model==models.s or model==models.m))
                self.body={play_motion=function() return 0 end}
                return self.body
            end,
        }
        objects[name]=root
        return root
    end,
}
assert(loadstring(source))()
local result = {}
local previous, last_rows = nil, {}
for line in input:gmatch('[^\n]+') do
    local fields = {}
    for field in line:gmatch('%S+') do fields[#fields+1] = field end
    local now = assert(tonumber(fields[1]))
    if previous and (now < previous or now - previous > 650) then
        clear()
        previous, last_rows = nil, {}
    end
    local rows, next_rows, changed = {}, {}, false
    for i=2,#fields,4 do
        local id, kind, x, z = fields[i], fields[i+1], tonumber(fields[i+2]), tonumber(fields[i+3])
        local row = {id=id,kind=kind,model=models[kind],x=x,y=0,z=z,yaw=0,hp=1,target='-'}
        local old = last_rows[id]
        changed = changed or not old or old.x~=x or old.z~=z or old.kind~=kind
        rows[#rows+1], next_rows[id] = row, row
    end
    for id in pairs(last_rows) do changed = changed or not next_rows[id] end
    -- The actor update renders first, then reads the scene. A changed target
    -- first appears in the next frame's log, after it was already accepted.
    if changed then accept_population(rows, previous or now) end
    frame(now)
    for _,row in ipairs(rows) do
        local object = assert(objects['zonem_population_'..row.id], 'missing replica in the timing replay')
        result[#result+1] = string.format('%.9f %.9f',object.x,object.z)
    end
    previous, last_rows = now, next_rows
end
clear()
assert(not next(objects))
return table.concat(result,'\n')
`;

export async function replayTransforms(frames, source) {
  const lua = await Lua.create();
  let output;
  try {
    lua.ctx.source = source;
    lua.ctx.input = frames.map(({ time, rows }) => [time,
      ...rows.flatMap(({ id, kind, x, z }) => [id, kind, x, z])].join(' ')).join('\n');
    output = await lua.doString(script);
  } finally {
    lua.global.close();
  }
  const values = output ? output.split('\n').map((line) => line.split(' ').map(Number)) : [];
  if (values.length !== frames.reduce((count, { rows }) => count + rows.length, 0) ||
      values.some((row) => row.length !== 2 || !row.every(Number.isFinite))) throw Error('Incomplete renderer replay');
  let next = 0;
  return frames.map(({ time, rows }) => ({ time, rows: rows.map((row) => {
    const [px, pz] = values[next++];
    return { ...row, px, pz };
  }) }));
}
