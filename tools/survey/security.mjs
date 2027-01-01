// Offline lead finder. Use --json to retain every witness for in-game follow-up.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { shell } from './shell.mjs';
import { terrain } from './terrain.mjs';
import { spawn } from './spawn.mjs';
import { panelCollision, repairMeshes } from './security-mesh.mjs';

const project = new URL('../../', import.meta.url);
const source = new URL('modules/packages/zm_housing/gamedata/', project);
const rad = value => value * Math.PI / 180;
const xyz = p => p.map(x => +x.toFixed(2));
const lifted = (p, y) => [p[0], p[1] + y, p[2]];
const flatDistance = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);

export function packageHomes(lua) {
  const houses = {};
  // Read the conventional package data without running any script or callback.
  for (const match of lua.matchAll(/(?:^|\n)(?:    |homes\.)(\w+) = \{\r?\n([\s\S]*?)(?:\r?\n    }(?:\r?\n|$)|\r?\n}(?:\r?\n|$))/g)) {
    const [, id, body] = match;
    const h = { map: /\bmap = "([^"\r\n]+)"/.exec(body)?.[1] };
    for (const key of ['door', 'outside', 'entry', 'locker', 'low', 'high']) {
      h[key] = new RegExp(`\\b${key} = \\{([^}]+)\\}`).exec(body)?.[1].split(',').map(Number);
      assert(h[key]?.length === 3 && h[key].every(Number.isFinite), `${id} has invalid ${key}`);
    }
    h.repairs = [...body.matchAll(/\{"(\w+)",([^}]+)\}/g)].map(([, kind, dims]) => [kind, ...dims.split(',').map(Number)]);
    const zoneText = /\bzones = \{(\{[^\r\n]+\})\}/.exec(body)?.[1];
    if (zoneText) h.zones = [...zoneText.matchAll(/\{([^{}]+)\}/g)].map(([, v]) => v.split(',').map(Number));
    assert(h.map && h.repairs.length && !houses[id], `Invalid survey house ${id}`);
    houses[id] = h;
  }
  return houses;
}

function rooms(h) {
  const [a,,b] = h.low, [x,,z] = h.high;
  return (h.zones ?? [[(a+x)/2, (b+z)/2, 0, (x-a)/2, (z-b)/2]])
    .map(([x,z,angle,w,d]) => ({ x,z,c:Math.cos(rad(angle)),s:Math.sin(rad(angle)),w,d }));
}

function point(room, u, v, y) {
  const {x,z,c,s} = room;
  return [x + u*c - v*s, y, z + u*s + v*c];
}

function contains(r, p) {
  const x = p[0]-r.x, z = p[2]-r.z;
  return Math.abs(x*r.c+z*r.s) < r.w && Math.abs(z*r.c-x*r.s) < r.d;
}

function groundNear(nav, desired, altitudeOffsets) {
  for (const offset of altitudeOffsets) {
    const ground = nav.ground(lifted(desired, offset), .62);
    if (ground && flatDistance(ground, desired) <= .5) return ground;
  }
}

function strongest(seen, witness, key, score) {
  if (!seen.has(key) || score < seen.get(key).score) seen.set(key, { witness, score });
}

export function scanHouse(h, nav, mesh, panels, stockObjects) {
  const zones = rooms(h), wallLines = new Map(), seams = new Map(), bodyLines = new Map();
  const roofLines = [], roofReaches = [], ladders = [];
  const floor = h.entry[1], protectedPoint = p => zones.some(r => contains(r, p));
  const clear = (a, b, purpose) => !panels(a, b, purpose) && !mesh.blocked(a, b);
  const houseTarget = lifted(h.locker, 1.1);
  const slices = new Map();
  const precision = .10;
  for (const [index, zone] of zones.entries()) {
    for (const axis of ['X', 'Z']) for (const sign of [-1, 1]) {
      const [edge, length] = axis === 'X' ? [zone.w, zone.d] : [zone.d, zone.w];
      const label = `${index + 1}:${axis}${sign > 0 ? '+' : '-'}`;
      const location = (depth, along, y) => axis === 'X'
        ? point(zone, sign*(edge+depth), along, y) : point(zone, along, sign*(edge+depth), y);
      // Slice through the actual perimeter outside the deed inset. This can
      // find narrow seams with no stable nav vertex at the matching angle.
      const local = ([x,z]) => {
        const u = (x-zone.x)*zone.c + (z-zone.z)*zone.s;
        const v = (z-zone.z)*zone.c - (x-zone.x)*zone.s;
        return axis === 'X' ? [u*sign-edge, v] : [v*sign-edge, u];
      };
      for (let band = 0; band < 22; band++) {
        const y = floor + .20 + band*precision;
        if (!slices.has(y)) slices.set(y, mesh.slice(y));
        const cuts = slices.get(y).map(([a,b]) => [local(a), local(b)]).filter(([a,b]) =>
          Math.min(a[0],b[0]) < 1.38 && Math.max(a[0],b[0]) > -.22);
        let run = 0;
        for (let t = -length + precision/2; t < length; t += precision) {
          const from = location(1.38,t,y), to = location(-.22,t,y);
          const shared = [0.10, .48, .95].some(offset => protectedPoint(location(offset,t,y)));
          const wall = cuts.some(([a,b]) => {
            if ((a[1] > t) === (b[1] > t)) return false;
            const depth = a[0] + (b[0]-a[0])*(t-a[1])/(b[1]-a[1]);
            return depth >= -.22 && depth <= 1.38;
          });
          if (shared || wall || panels(from, to, 'ray')) { run = 0; continue; }
          run++;
          if (run < 2) continue;
          const center = t-(run-1)*precision/2;
          const a = location(1.38,center,y), b = location(-.22,center,y);
          if (!clear(a,b,'ray')) continue;
          strongest(seams, { side: label, from: xyz(a), to: xyz(b), bandWidth: +(run*precision).toFixed(2) },
            label, -run + flatDistance(b, h.locker) * .002);
        }
      }
      for (let t = -length + .16; t < length; t += .24) {
        const outside = groundNear(nav, location(1.45, t, floor), [0, -.5, .5, -1, 1]);
        if (!outside || protectedPoint(outside)) continue;
        for (const drift of [0, -.55, .55]) {
          const base = groundNear(nav, location(-.9, t + drift, floor), [0, -.5, .5]);
          if (!base || !protectedPoint(base)) continue;
          for (const height of [.78, 1.25, 1.67]) {
            const from = lifted(outside, height), to = [base[0], from[1], base[2]];
            if (to[1] < base[1] + .48 || to[1] > base[1] + 2.1 || !clear(from, to, 'ray')) continue;
            strongest(wallLines, { side: label, from: xyz(from), to: xyz(to), standingAt: xyz(outside) },
              label, flatDistance(to, houseTarget) + Math.abs(height - 1.25) * .25);
          }
          if (drift || Math.abs(base[1] - outside[1]) > 1.35) continue;
          // Three parallel cross-sections, with a low/mid/high body sample. This
          // is a clearance probe, not Jump, crouch animation, vaulting or AI physics.
          const tangent = axis === 'X' ? [-zone.s, 0, zone.c] : [zone.c, 0, zone.s];
          for (const rise of [0, .35, .7, 1.05]) {
            const startY = Math.max(base[1], outside[1]) + rise;
            const slide = (p, sideways, height) => [p[0]+tangent[0]*sideways, startY+height, p[2]+tangent[2]*sideways];
            if (![-.29, 0, .29].every(offset => [.12, .54, 1.01].every(height =>
              clear(slide(outside, offset, height), slide(base, offset, height), 'body')))) continue;
            const from = slide(outside, 0, .54), to = slide(base, 0, .54);
            strongest(bodyLines, { side: label, from: xyz(from), to: xyz(to), standingAt: xyz(outside), landing: xyz(base), rise },
              label, rise + flatDistance(to, h.locker) * .02);
            break;
          }
        }
      }
    }
    for (let u = -zone.w + .22; u < zone.w; u += .48) for (let v = -zone.d + .22; v < zone.d; v += .48) {
      const target = point(zone, u, v, floor + 1.25);
      const start = lifted(target, 5.25);
      if (!clear(start, target, 'ray')) continue;
      roofLines.push({ from: xyz(start), to: xyz(target) });
      // A column that is clear across this footprint is large enough to merit a drop test.
      if ([-.28, 0, .28].every(a => [-.28, 0, .28].every(b => {
        const at = point(zone, u+a, v+b, floor+.15);
        return protectedPoint(at) && clear(lifted(at, 6.35), at, 'body');
      }))) roofReaches.push({ from: xyz(start), to: xyz(lifted(target, -1.1)) });
    }
  }
  for (const o of stockObjects) {
    if (o.map !== h.map || !/climable|clmbl#/.test(`${o.section} ${o.name}`)) continue;
    const x = Math.max(h.low[0]-o.pos[0], o.pos[0]-h.high[0], 0);
    const z = Math.max(h.low[2]-o.pos[2], o.pos[2]-h.high[2], 0);
    if (Math.hypot(x,z) > 2.75 || o.pos[1] < floor - 5 || o.pos[1] > h.high[1] + 5) continue;
    ladders.push({ name: o.name, center: xyz(o.pos), horizontalGap: +Math.hypot(x,z).toFixed(2) });
  }
  const values = m => [...m.values()].map(row => row.witness);
  const nearLocker = (a, b) => flatDistance(a.to, houseTarget) - flatDistance(b.to, houseTarget);
  // Find a solid rim beside an open column. This is a ledge sample, not proof
  // that a player can reach it from the ground or stand there on a sloped roof.
  for (const gap of roofReaches) {
    const probe = (x, z) => {
      let low = floor+1.9, high = gap.from[1];
      if (clear([x,high,z], [x,low,z], 'body')) return;
      for (let i = 0; i < 9; i++) {
        const mid = (high+low)/2;
        if (clear([x,high,z], [x,mid,z], 'body')) high = mid;
        else low = mid;
      }
      if (clear([x,high+.06,z], [x,high+1.76,z], 'body')) return xyz([x,high,z]);
    };
    for (const distance of [.72,1.1,1.55,2.05]) {
      for (const angle of [0,90,180,270,45,135,225,315]) {
        const rim = probe(gap.from[0]+distance*Math.cos(rad(angle)), gap.from[2]+distance*Math.sin(rad(angle)));
        if (rim) { gap.rim = rim; break; }
      }
      if (gap.rim) break;
    }
  }
  return { wallLines: values(wallLines), seams: values(seams), bodyLines: values(bodyLines), roofLines: roofLines.sort(nearLocker),
    roofReaches: roofReaches.sort((a,b) => Number(Boolean(b.rim)) - Number(Boolean(a.rim)) || nearLocker(a,b)),
    ladders: ladders.sort((a,b) => a.horizontalGap - b.horizontalGap) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const json = args.includes('--json'), strict = args.includes('--strict');
  const [levels, spawnFile, ...meshRoots] = args.filter(arg => !arg.startsWith('--'));
  assert(levels && spawnFile && meshRoots.length,
    'Usage: node tools/survey/security.mjs LEVELS ALL.SPAWN MESH_ROOT [MESH_ROOT...] [--json] [--strict]');
  const houses = packageHomes(readFileSync(new URL('scripts/zm_properties.script', source), 'utf8'));
  assert.equal(Object.keys(houses).length, 15, 'Expected all 15 current package houses');
  const models = repairMeshes(readFileSync(new URL('configs/mod_system_zm_housing.ltx', source), 'utf8'), meshRoots);
  const stock = spawn(spawnFile), result = {};
  for (const [map, entries] of Object.entries(Object.groupBy(Object.entries(houses), ([,h]) => h.map))) {
    const dir = join(levels, map), nav = terrain(dir);
    for (const [id, h] of entries) {
      const mesh = shell(dir, lifted(h.low,-1.8), lifted(h.high,5));
      result[id] = { map, ...scanHouse(h, nav, mesh, panelCollision(h.repairs, models), stock.objects) };
    }
  }
  if (json) console.log(JSON.stringify(result, null, 2));
  else for (const [id, r] of Object.entries(result)) {
    console.log(`${id} (${r.map})`);
    for (const name of ['wallLines', 'seams', 'bodyLines', 'roofLines', 'roofReaches', 'ladders']) {
      const witness = r[name][0];
      console.log(`  ${name}: ${r[name].length}${witness ? `; ${JSON.stringify(witness)}` : ''}`);
    }
  }
  if (strict && Object.values(result).some(row => row.wallLines.length || row.seams.length || row.bodyLines.length || row.roofLines.length || row.roofReaches.length))
    process.exitCode = 1;
}
