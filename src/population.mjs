export const populationLevel = 'l01_escape';
const radius = 120;
const radiusSquared = radius ** 2;
const staleMs = 5000;
const maxEntities = 2048;
const maxVisible = 112;
const maxFrameChars = 2 * 1024 * 1024;

const idToken = /^[A-Za-z0-9_.:-]{1,96}$/;
const sectionToken = /^[A-Za-z0-9_.-]{1,96}$/;
const storyToken = /^story=(-|0|[1-9][0-9]{0,9}):([A-Za-z0-9_.-]{1,80})$/;
const impactToken = /^hit=([1-9][0-9]{0,9}):(front|back|left|right)$/;
const numberToken = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const visualPath = /^[A-Za-z0-9_-]+(?:[\\/][A-Za-z0-9_-]+)*(?:\.ogf)?$/i;
const cell = (value) => Math.floor(value / radius);
const cellKey = (x, z) => `${x}:${z}`;
const validPoint = (pose) => pose && [pose.x, pose.y, pose.z].every(Number.isFinite);
const validId = (id) => idToken.test(id) && id !== '-' && id !== 'actor';
const hasTarget = ({ target }, rows) => target === '-' || target === 'actor' || rows.has(target);
const observedFields = ['x', 'y', 'z', 'yaw', 'hp', 'kind', 'section', 'model', 'impact', 'impactSide', 'attack', 'held'];
const authorityFields = ['nativeStoryId', 'scriptStoryId', 'storyKey', 'migrationRevision'];

function parseRow(line) {
  const fields = line.split(/[ \t]+/);
  let nativeStoryId, scriptStoryId;
  if (fields.length > 11 && fields.at(-1).startsWith('story=')) {
    const story = storyToken.exec(fields.pop());
    if (!story || (story[1] === '-' && story[2] === '-') || story[2] === 'actor') return;
    if (story[1] !== '-') {
      nativeStoryId = Number(story[1]);
      if (nativeStoryId === 65535 || nativeStoryId >= 0xffffffff) return;
    }
    if (story[2] !== '-') scriptStoryId = story[2];
  }
  let directional;
  if (fields.length > 11 && fields.at(-1).startsWith('hit=')) {
    directional = impactToken.exec(fields.pop());
    if (!directional) return;
  }
  if (fields.length !== 11 && fields.length !== 12) return;
  const [prefix, id, sx, sy, sz, syaw, shp, kind, section, model, target, events] = fields;
  if (events!==undefined && !/^(?:[1-9][0-9]{0,9}|(?:0|[1-9][0-9]{0,9}):(?:[1-9][0-9]{0,9}|(?:0|[1-9][0-9]{0,9}):wpn_[a-z0-9_]{1,59}))$/.test(events)) return;
  const [hit,attack,held]=(events??'').split(':');
  if(held && (kind!=='s' || +shp<=0)) return;
  if (prefix !== 'n' || !validId(id) || (kind !== 's' && kind !== 'm') ||
      !sectionToken.test(section) || section === '-' || model.length > 256 || model === '-' || !visualPath.test(model) ||
      (target !== '-' && target !== 'actor' && (!validId(target) || target === id))) return;
  const numbers = [sx, sy, sz, syaw, shp];
  if (!numbers.every((value) => numberToken.test(value))) return;
  const [x, y, z, yaw, hp] = numbers.map(Number);
  if (![x, y, z, yaw, hp].every(Number.isFinite) || Math.abs(yaw) > Math.PI + 0.000001 || hp < 0 || hp > 1) return;
  if (directional && (kind !== 'm' || hp === 0 || directional[1] !== hit)) return;
  return Object.freeze({ id, x, y, z, yaw, hp, kind, section, model, target, ...(+hit && {impact:Number(hit)}), ...(+attack && {attack:Number(attack)}), ...(held && {held}),
    ...(directional && { impactSide: directional[2] }),
    ...(nativeStoryId !== undefined && { nativeStoryId }), ...(scriptStoryId !== undefined && { scriptStoryId }) });
}

export function createPopulation(level = populationLevel, { project, isCurrent } = {}) {
  if ((project !== undefined && typeof project !== 'function') || (isCurrent !== undefined && typeof isCurrent !== 'function'))
    throw new TypeError('Population projection and freshness checks must be functions');
  let current;

  function ingest(text, now) {
    if (typeof text !== 'string' || text.length > maxFrameChars || !text.endsWith('\nEND\n') ||
        !Number.isFinite(now) || (current && now < current.at)) return false;
    const lines = text.split('\n');
    if (lines.length - 3 > maxEntities || !/^\d+$/.test(lines[0])) return false;
    const seq = Number(lines[0]);
    if (!Number.isSafeInteger(seq) || (current && seq <= current.seq)) return false;

    const observed = new Map();
    for (let i = 1; i < lines.length - 2; i++) {
      const row = parseRow(lines[i]);
      if (!row || observed.has(row.id)) return false;
      observed.set(row.id, row);
    }
    for (const row of observed.values()) if (!hasTarget(row, observed)) return false;

    // The worker sends an awake ragdoll's root even after it is resting.
    // Anchor small shifts before projection so every viewer and loot check
    // uses one pose. A fall, relocation or new lifetime gets a fresh root.
    const resting = new Map();
    for (const row of observed.values()) {
      if (row.hp !== 0) continue;
      // A canceled or completed inter-zone transfer invalidates even an
      // apparently identical body. Check the prior projection before publishing.
      const last = current?.byId.get(row.id);
      const prior = last && now - current.at < staleMs && (!isCurrent || isCurrent(last)) && current.resting.get(row.id);
      if (prior && prior.kind === row.kind && prior.section === row.section && prior.model === row.model &&
          prior.nativeStoryId === row.nativeStoryId && prior.scriptStoryId === row.scriptStoryId &&
          Math.abs(row.y - prior.y) <= 0.5 && Math.hypot(row.x - prior.x, row.y - prior.y, row.z - prior.z) <= 1) {
        const { x, y, z, yaw } = prior;
        observed.set(row.id, Object.freeze({ ...row, x, y, z, yaw }));
      }
      resting.set(row.id, observed.get(row.id));
    }

    let byId = observed;
    if (project) {
      const projected = project(Object.freeze([...observed.values()]));
      if (!Array.isArray(projected) || projected.length > observed.size) return false;
      byId = new Map();
      for (const row of projected) {
        const original = observed.get(row?.id);
        if (!original || byId.has(row.id) || (row.target !== '-' && row.target !== original.target) ||
            observedFields.some((field) => original[field] !== row[field])) return false;
        byId.set(row.id, row);
      }
      for (const row of byId.values()) if (!hasTarget(row, byId)) return false;
    }

    const cells = new Map();
    for (const row of byId.values()) {
      Object.freeze(row);
      const key = cellKey(cell(row.x), cell(row.z));
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(row);
    }

    current = { seq, at: now, byId, cells, resting };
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
          if (distance <= radiusSquared && (!isCurrent || isCurrent(row))) nearby.push({ row, distance });
        }
      }
    }
    nearby.sort((a, b) => a.distance - b.distance || (a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0));
    return nearby.slice(0, maxVisible).map(({ row }) => {
      const target = isCurrent && row.target !== '-' && row.target !== 'actor' && !get(row.target, now) ? '-' : row.target;
      if (target === row.target && !authorityFields.some((field) => Object.hasOwn(row, field))) return row;
      // The scene can be serialized to a client. Keep identity evidence and
      // the registry's exact projected object on the authority lookup path.
      const { nativeStoryId, scriptStoryId, storyKey, migrationRevision, ...visible } = row;
      return Object.freeze({ ...visible, target });
    });
  }

  function get(id, now) {
    const row = ready(now) ? current.byId.get(id) : undefined;
    if (row && (!isCurrent || isCurrent(row))) return row;
  }

  return { ingest, view, get, ready };
}
