export const populationLevel = 'l01_escape';
const radius = 120;
const radiusSquared = radius ** 2;
const staleMs = 5000;
const maxEntities = 2048;
const maxVisible = 112;
const maxFrameChars = 2 * 1024 * 1024;

const idToken = /^[A-Za-z0-9_.:-]{1,96}$/;
const sectionToken = /^[A-Za-z0-9_.-]{1,96}$/;
const numberToken = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const visualPath = /^[A-Za-z0-9_-]+(?:[\\/][A-Za-z0-9_-]+)*(?:\.ogf)?$/i;
const cell = (value) => Math.floor(value / radius);
const cellKey = (x, z) => `${x}:${z}`;
const validPoint = (pose) => pose && [pose.x, pose.y, pose.z].every(Number.isFinite);
const validId = (id) => idToken.test(id) && id !== '-' && id !== 'actor';

function parseRow(line) {
  const fields = line.split(/[ \t]+/);
  if (fields.length !== 11 && fields.length !== 12) return;
  const [prefix, id, sx, sy, sz, syaw, shp, kind, section, model, target, events] = fields;
  if (events!==undefined && !/^(?:[1-9][0-9]{0,9}|(?:0|[1-9][0-9]{0,9}):(?:[1-9][0-9]{0,9}|(?:0|[1-9][0-9]{0,9}):wpn_(?:pm|ak74|bm16)))$/.test(events)) return;
  const [hit,attack,held]=(events??'').split(':');
  if(held && (kind!=='s' || +shp<=0)) return;
  if (prefix !== 'n' || !validId(id) || (kind !== 's' && kind !== 'm') ||
      !sectionToken.test(section) || section === '-' || model.length > 256 || model === '-' || !visualPath.test(model) ||
      (target !== '-' && target !== 'actor' && (!validId(target) || target === id))) return;
  const numbers = [sx, sy, sz, syaw, shp];
  if (!numbers.every((value) => numberToken.test(value))) return;
  const [x, y, z, yaw, hp] = numbers.map(Number);
  if (![x, y, z, yaw, hp].every(Number.isFinite) || Math.abs(yaw) > Math.PI + 0.000001 || hp < 0 || hp > 1) return;
  return Object.freeze({ id, x, y, z, yaw, hp, kind, section, model, target, ...(+hit && {impact:Number(hit)}), ...(+attack && {attack:Number(attack)}), ...(held && {held}) });
}

export function createPopulation(level = populationLevel) {
  let current;

  function ingest(text, now) {
    if (typeof text !== 'string' || text.length > maxFrameChars || !text.endsWith('\nEND\n') ||
        !Number.isFinite(now) || (current && now < current.at)) return false;
    const lines = text.split('\n');
    if (lines.length - 3 > maxEntities || !/^\d+$/.test(lines[0])) return false;
    const seq = Number(lines[0]);
    if (!Number.isSafeInteger(seq) || (current && seq <= current.seq)) return false;

    const byId = new Map(), cells = new Map();
    for (let i = 1; i < lines.length - 2; i++) {
      const row = parseRow(lines[i]);
      if (!row || byId.has(row.id)) return false;
      byId.set(row.id, row);
      const key = cellKey(cell(row.x), cell(row.z));
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(row);
    }
    for (const { target } of byId.values()) {
      if (target !== '-' && target !== 'actor' && !byId.has(target)) return false;
    }

    current = { seq, at: now, byId, cells };
    return true;
  }

  function ready(now) {
    return Boolean(current && Number.isFinite(now) && now >= current.at && now - current.at < staleMs);
  }

  function view(pose, now) {
    if (!ready(now) || !validPoint(pose) || pose.level !== level) return [];
    const cx = cell(pose.x), cz = cell(pose.z);
    const nearby = [], visited = new Set();
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = current.cells.get(cellKey(cx + dx, cz + dz));
        if (!bucket || visited.has(bucket)) continue;
        visited.add(bucket);
        for (const row of bucket) {
          const distance = (row.x - pose.x) ** 2 + (row.y - pose.y) ** 2 + (row.z - pose.z) ** 2;
          if (distance <= radiusSquared) nearby.push({ row, distance });
        }
      }
    }
    nearby.sort((a, b) => a.distance - b.distance || (a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0));
    return nearby.slice(0, maxVisible).map(({ row }) => row);
  }

  function get(id, now) {
    return ready(now) ? current.byId.get(id) : undefined;
  }

  return { ingest, view, get, ready };
}
