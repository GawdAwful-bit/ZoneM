import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Lua } from 'wasmoon-lua5.1';

export const poses = ['idle', 'walk', 'run', 'impact', 'attack', 'death', 'lethalImpact', 'corpse'];
// Monolith motion.h and SkeletonMotions.cpp separate additive FX from cycles.
const motionFx = 1, stopAtEnd = 2;

function motionParameters(data, tracks) {
  let offset = 0;
  const skip = size => {
    offset += size;
    if (offset > data.length) throw Error('Truncated motion parameters');
  };
  const u16 = () => { skip(2); return data.readUInt16LE(offset - 2); };
  const u32 = () => { skip(4); return data.readUInt32LE(offset - 4); };
  function str(endByte = 0) {
    const end = data.indexOf(endByte, offset);
    if (end < offset || end - offset >= 128) throw Error('Invalid motion parameter string');
    const value = data.toString('latin1', offset, end).toLowerCase();
    offset = end + 1;
    return value;
  }
  const version = u16(), partitions = u16();
  if (version < 1 || version > 4 || partitions > 4) throw Error('Unsupported motion parameters');
  for (let part = 0; part < partitions; part++) {
    str();
    const bones = u16();
    for (let bone = 0; bone < bones; bone++) { str(); skip(4); }
  }
  const count = u16();
  if (count !== tracks.length) throw Error('Motion definitions and tracks differ in count');
  const motions = new Map();
  for (let index = 0; index < count; index++) {
    const name = str(), flags = u32();
    skip(2);
    const motion = u16();
    skip(16);
    if (tracks[motion] !== name || motions.has(name)) throw Error('Motion definition does not match its track');
    if (version === 4) {
      const marks = u32();
      for (let mark = 0; mark < marks; mark++) { str(10); skip(u32() * 8); }
    }
    motions.set(name, { fx: Boolean(flags & motionFx), stopAtEnd: Boolean(flags & stopAtEnd) });
  }
  if (offset !== data.length) throw Error('Unexpected trailing motion parameters');
  return motions;
}

function readIndex(path, inspect) {
  const fd = openSync(path, 'r');
  try {
    const info = fstatSync(fd);
    const { size } = info;
    if (!info.isFile() || size > 64 * 1024 * 1024) throw Error('Invalid or oversized motion asset');
    function read(offset, length) {
      const data = Buffer.alloc(length);
      if (offset < 0 || offset + length > size || readSync(fd, data, 0, length, offset) !== length)
        throw Error('Truncated motion asset');
      return data;
    }
    function chunks(start, end) {
      const result = new Map();
      for (let offset = start; offset < end;) {
        if (end - offset < 8 || result.size >= 16384) throw Error('Invalid chunk header');
        const header = read(offset, 8);
        const id = header.readUInt32LE(0), length = header.readUInt32LE(4);
        offset += 8;
        if (length > end - offset || result.has(id)) throw Error('Invalid chunk extent');
        result.set(id, { offset, length });
        offset += length;
      }
      return result;
    }
    function string(chunk, skip = 0) {
      if (!chunk || chunk.length <= skip) throw Error('Missing motion name');
      const bytes = read(chunk.offset + skip, Math.min(128, chunk.length - skip));
      const end = bytes.indexOf(0);
      if (end < 1) throw Error('Invalid motion name');
      return bytes.toString('latin1', 0, end).toLowerCase();
    }
    function motions(root) {
      const chunk = root.get(14), params = root.get(15);
      if (!chunk) throw Error('Motion index is absent');
      if (!params || params.length > 2 * 1024 * 1024) throw Error('Motion parameters are absent or oversized');
      const table = chunks(chunk.offset, chunk.offset + chunk.length);
      const countChunk = table.get(0);
      if (countChunk?.length !== 4) throw Error('Invalid motion count record');
      const count = read(countChunk.offset, 4).readUInt32LE();
      if (count < 1 || count >= 16383 || count + 1 !== table.size) throw Error('Invalid motion count');
      const tracks = Array.from({ length: count }, (_, index) => string(table.get(index + 1)));
      return motionParameters(read(params.offset, params.length), tracks);
    }
    return inspect(chunks(0, size), motions, string, read);
  } catch (error) {
    throw Error(`${path}: ${error.message}`, { cause: error });
  } finally { closeSync(fd); }
}

export function creatureMotionReader(directory) {
  const libraries = new Map();
  return path => {
    const match = /^monsters\\([a-z0-9_-]+)\\([a-z0-9_-]+)$/.exec(path);
    if (!match) throw Error('Unsupported creature model path');
    return readIndex(join(directory, match[1], match[2] + '.ogf'), (root, clips, string, read) => {
      const legacy = root.get(19), counted = root.get(24), embedded = root.get(14);
      if (!legacy && !counted) return clips(root);
      if (embedded || root.has(15) || (legacy && counted)) throw Error('Conflicting motion sources');
      if (counted && (counted.length < 6 || read(counted.offset, 4).readUInt32LE() !== 1))
        throw Error('Expected one external motion library');
      const ref = /^monsters\\([a-z0-9_-]+)$/.exec(string(legacy ?? counted, counted ? 4 : 0));
      if (!ref) throw Error('Unsupported creature library path');
      if (!libraries.has(ref[1])) {
        const motions = readIndex(join(directory, ref[1] + '.omf'), (index, clips) => clips(index));
        libraries.set(ref[1], motions);
      }
      return libraries.get(ref[1]);
    });
  };
}

export async function rendererCreaturePlans(source = readFileSync(new URL('../client/gamedata/scripts/zonem_render.script', import.meta.url), 'utf8')) {
  const lua = await Lua.create();
  try {
    const rows = await lua.doString(source + String.raw`
      local noop = function() end
      local clip
      local body = {play_motion=function(_, name) clip=name; return 300 end}
      local object = {get_attachment=function() return body end,set_position=noop,set_rotation=noop}
      local function plan(path, family)
        local function track(dead)
          return {kind='m',path=path,dead=dead,at=0,impact=0,
            target={x=0,y=0,z=0,yaw=0,hp=1},asset={cycles=mutant_family_cycles[family],lift_mutant=0}}
        end
        local attempts = {path}
        for _, gait in ipairs({'idle','walk','run'}) do
          clip=nil; population_motion(object,track(false),gait,1); attempts[#attempts+1]=clip or '-'
        end
        for _, attacking in ipairs({false,true}) do
          clip=nil; flinch(object,track(false),{attack=1,impact=1},1,attacking); attempts[#attempts+1]=clip or '-'
        end
        for _, impact in ipairs({0,1}) do
          clip=nil; update_population(object,track(false),{x=0,y=0,z=0,yaw=0,hp=0,impact=impact},1)
          attempts[#attempts+1]=clip or '-'
        end
        clip=nil; population_motion(object,track(true),'idle',1); attempts[#attempts+1]=clip or '-'
        return table.concat(attempts,' ')
      end
      local rows = {}
      for path in pairs(stock_visuals) do
        local family = path:match('^monsters\\([^\\]+)\\')
        if family then rows[#rows+1]=plan(path,family) end
      end
      table.sort(rows)
      return table.concat(rows,'\n')
    `);
    if (!rows) throw Error('Renderer has no allowlisted creatures');
    return rows.split('\n').map(row => {
      const [path, ...clips] = row.split(' ');
      if (clips.length !== poses.length) throw Error('Unexpected renderer probe output');
      return { path, clips: Object.fromEntries(poses.map((pose, i) => [pose, clips[i] === '-' ? null : clips[i]])) };
    });
  } finally { lua.global.close(); }
}

export function compareCreatureClips(plans, readMotions) {
  const families = new Map();
  for (const { path, clips } of plans) {
    const family = path.split('\\')[1];
    if (!families.has(family)) families.set(family, {
      family, count: 0, unavailable: [], shared: null, sharedFx: null,
      poses: Object.fromEntries(poses.map(pose => [pose, { verified: 0, missing: [] }])),
    });
    const group = families.get(family);
    group.count++;
    let stock;
    try { stock = readMotions(path); }
    catch (error) { group.unavailable.push({ path, reason: error.message }); continue; }
    group.shared = group.shared === null ? [...stock.keys()].filter(clip => !stock.get(clip).fx) :
      group.shared.filter(clip => stock.has(clip) && !stock.get(clip).fx);
    group.sharedFx = group.sharedFx === null ? [...stock.keys()].filter(clip => stock.get(clip).fx) :
      group.sharedFx.filter(clip => stock.get(clip)?.fx);
    for (const pose of poses) {
      const clip = clips[pose] ?? null;
      const definition = stock.get(clip);
      if (definition && !definition.fx) group.poses[pose].verified++;
      else group.poses[pose].missing.push({ path, clip, ...definition && { fxOnly: true } });
    }
  }
  return [...families.values()].map(({ shared, sharedFx, ...group }) => ({ ...group,
    sharedCandidates: group.unavailable.length ? [] : shared?.filter(clip => /attack|hit|death/.test(clip)).sort() ?? [],
    sharedFx: group.unavailable.length ? [] : sharedFx?.sort() ?? [],
  }));
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { meshes: { type: 'string' }, json: { type: 'boolean' } } });
  if (!values.meshes) throw Error('Usage: node harness/creature-clip-coverage.mjs --meshes PRIVATE_MESHES/monsters [--json]');
  const families = compareCreatureClips(await rendererCreaturePlans(), creatureMotionReader(values.meshes));
  if (values.json) console.log(JSON.stringify(families, null, 2));
  else {
    for (const family of families) {
      const gaps = poses.filter(pose => family.poses[pose].missing.length).map(pose => `${pose} ${family.poses[pose].missing.length}`);
      console.log(`${family.family} (${family.count})  ${gaps.join(', ') || 'no missing clips'}${family.unavailable.length ? `, unreadable ${family.unavailable.length}` : ''}`);
    }
  }
  if (families.some(family => family.unavailable.length)) process.exitCode = 1;
}
