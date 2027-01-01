import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Lua } from 'wasmoon-lua5.1';

// Monolith Fmesh.h and SkeletonMotions.cpp. Read only the motion index,
// skipping compressed geometry and per-bone samples in the local install.
function chunks(data) {
  const result = new Map();
  for (let p = 0; p < data.length;) {
    if (p + 8 > data.length) throw Error('Truncated chunk header');
    const id = data.readUInt32LE(p), length = data.readUInt32LE(p + 4);
    p += 8;
    if (p + length > data.length || result.has(id)) throw Error('Invalid chunk');
    result.set(id, data.subarray(p, p + length));
    p += length;
  }
  return result;
}

function name(data, start) {
  const end = data?.indexOf(0, start);
  if (!(end > start && end - start < 128)) throw Error('Invalid motion string');
  return data.toString('latin1', start, end).toLowerCase();
}

export function readCycles(model, library) {
  const root = chunks(model);
  let motions = root.get(14);
  if (root.has(24) || root.has(19)) {
    const legacy = root.has(19);
    const refs = root.get(legacy ? 19 : 24);
    if ((legacy ? root.has(24) : refs.readUInt32LE() !== 1) || motions) throw Error('Expected one external library');
    const ref = name(refs, legacy ? 0 : 4);
    if (!/^monsters\\[a-z0-9_]+$/.test(ref)) throw Error('Unexpected library path');
    motions = chunks(library(ref.slice(9) + '.omf')).get(14);
  }
  if (!motions) return new Set();
  const table = chunks(motions);
  const count = table.get(0)?.readUInt32LE();
  if (!count || count >= 0x3fff || count + 1 !== table.size) throw Error('Invalid motion count');
  return new Set(Array.from({length:count}, (_, i) => name(table.get(i+1), 0)));
}

export async function auditMutantCycles(directory) {
  const read = file => {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw Error('Invalid model or motion library');
    return readFileSync(file);
  };
  const lua = await Lua.create();
  try {
    // Run the renderer tables directly so coverage stays tied to the client build.
    const source = readFileSync(new URL('../client/gamedata/scripts/zonem_render.script', import.meta.url), 'utf8');
    const rows = await lua.doString(source + String.raw`
      local result = {}
      for path in pairs(stock_visuals) do
        local family = path:match("^monsters\\([^\\]+)\\")
        if family then
          local cycles = mutant_family_cycles[family] or {}
          result[#result + 1] = table.concat({path, cycles.idle or '-', cycles.walk or '-', cycles.run or '-', lethal_impacts[family] or 'none'}, ' ')
        end
      end
      table.sort(result)
      return table.concat(result, '\n')
    `);
    if (!rows) throw Error('No whitelisted mutant models');
    const families = {};
    for (const row of rows.split('\n')) {
      const [path, ...expected] = row.split(' ');
      if (expected.at(-1) === 'none') expected.pop();
      const [,family,model] = path.split('\\');
      if (![family,model].every(x=>/^[a-z0-9_-]+$/.test(x))) throw Error('Invalid model name');
      const cycles = readCycles(read(join(directory,family,model+'.ogf')), file => read(join(directory,file)));
      const end = family === 'crow' ? ['death','death_idle'] : ['death_init'];
      for (const clip of [...expected,...end]) if (!cycles.has(clip)) throw Error(path+' lacks '+clip);
      const info = families[family] ??= { models:0, shared:[...cycles] };
      info.models++;
      info.shared = info.shared.filter(clip=>cycles.has(clip));
    }
    return families;
  } finally { lua.global.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw Error('Supply the privately extracted meshes/monsters folder');
  const families = await auditMutantCycles(process.argv[2]);
  for (const [family, info] of Object.entries(families)) {
    console.log(family, info.models, 'verified',
      info.shared.filter(x=>/^stand_(idle|walk|run)(_fwd)?_0$|^critical_hit_(head|torso)_0$/.test(x)).join(' '));
  }
}
