import { createSquadCopyFence } from './squad-copy-fence.mjs';

const maxCatalogueBytes = 16 * 1024 * 1024;
const tag = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);

function record(value, required, optional = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !required.every(key => Object.hasOwn(value, key)) ||
      Reflect.ownKeys(value).some(key => !required.includes(key) && !optional.includes(key)))
    throw Error('Malformed squad seed catalogue');
  return value;
}

function sorted(rows, normalize, key) {
  if (!Array.isArray(rows) || !rows.length) throw Error('Malformed squad seed catalogue');
  const result = Array.from(rows, normalize).sort((a, b) => {
    if (a[key] < b[key]) return -1;
    return a[key] === b[key] ? 0 : 1;
  });
  if (result.some((row, i) => i > 0 && row[key] === result[i - 1][key])) throw Error('Repeated squad seed identity');
  return result;
}

function canonical(seed) {
  record(seed, ['branches', 'cohorts']);
  const branches = sorted(seed.branches, branch => {
    const { level, world } = record(branch, ['level', 'world']);
    if (typeof level !== 'string' || !tag(world)) throw Error('Malformed squad seed worker binding');
    return { level, world };
  }, 'world');
  const cohorts = sorted(seed.cohorts, cohort => {
    const { group, roster } = record(cohort, ['group', 'roster']);
    if (!tag(group)) throw Error('Malformed squad seed group');
    const members = sorted(roster, binding => {
      const { member, engineId, section, lifetime } = record(binding, ['member', 'engineId', 'section'], ['lifetime']);
      if (!tag(member) || !Number.isSafeInteger(engineId) || typeof section !== 'string' ||
          (lifetime !== undefined && typeof lifetime !== 'string')) throw Error('Malformed squad seed member binding');
      return { member, engineId, section, ...(lifetime !== undefined && { lifetime }) };
    }, 'member');
    return { group, roster: members };
  }, 'group');
  return { branches, cohorts };
}

function seedTable(db) {
  return db.prepare("SELECT type FROM main.sqlite_schema WHERE name = 'squad_seed_fence'").get();
}

function readStored(db, table) {
  if (!table) return;
  if (table.type !== 'table') throw Error('Malformed stored squad seed table');
  const rows = db.prepare(`SELECT slot, version, CASE WHEN length(CAST(catalogue AS BLOB)) <= ? THEN catalogue END AS catalogue
    FROM main.squad_seed_fence LIMIT 2`).all(maxCatalogueBytes);
  const [row] = rows;
  if (rows.length !== 1 || row.slot !== 1 || row.version !== 1 || typeof row.catalogue !== 'string')
    throw Error('Malformed stored squad seed metadata');
  let seed;
  try { seed = canonical(JSON.parse(row.catalogue)); }
  catch (error) { throw Error('Malformed stored squad seed catalogue', { cause: error }); }
  if (JSON.stringify(seed) !== row.catalogue) throw Error('Noncanonical stored squad seed catalogue');
  return { seed, json: row.catalogue };
}

function verifyExtension(db, stored, supplied) {
  if (JSON.stringify(stored.cohorts) !== JSON.stringify(supplied.cohorts)) throw Error('Squad seed cohort cannot change');
  const accepted = new Map(stored.branches.map(({ world, level }) => [world, level]));
  const requested = new Map(supplied.branches.map(({ world, level }) => [world, level]));
  if ([...accepted].some(([world, level]) => requested.get(world) !== level))
    throw Error('Squad seed extension must retain every worker binding');
  if (requested.size === accepted.size) return;

  const lookup = db.prepare('SELECT source_world FROM main.squad_world_checkpoint_targets WHERE world = ?');
  const verified = new Set(accepted.keys());
  for (const world of requested.keys()) {
    const path = new Set();
    let current = world;
    while (!verified.has(current)) {
      if (!requested.has(current) || path.has(current)) throw Error('Squad seed worker is outside the stored checkpoint lineage');
      path.add(current);
      current = lookup.get(current)?.source_world;
    }
    for (const descendant of path) verified.add(descendant);
  }
}

/** Load the private common-seed fence from the authoritative world database. */
export function openSquadSeedFence(db, authority, seed) {
  if (seed === undefined && !seedTable(db)) return;
  const supplied = seed === undefined ? undefined : canonical(seed);
  db.exec('BEGIN IMMEDIATE');
  try {
    const table = seedTable(db);
    const stored = readStored(db, table);
    if (!supplied && !stored) throw Error('Stored squad seed table disappeared before validation');
    if (stored && supplied) verifyExtension(db, stored.seed, supplied);
    const catalogue = supplied ?? stored.seed;
    const json = JSON.stringify(catalogue);
    if (Buffer.byteLength(json) > maxCatalogueBytes) throw Error('Squad seed catalogue exceeds storage limit');
    const worker = db.prepare('SELECT level FROM main.squad_workers WHERE world = ?');
    for (const { world, level } of catalogue.branches)
      if (worker.get(world)?.level !== level) throw Error('Squad seed worker is not bound to the supplied level');
    const fence = createSquadCopyFence({ authority, ...catalogue });

    if (!table) {
      db.exec(`CREATE TABLE main.squad_seed_fence (
        slot INTEGER PRIMARY KEY CHECK (slot = 1),
        version INTEGER NOT NULL CHECK (version = 1),
        catalogue TEXT NOT NULL
      ) STRICT`);
      if (db.prepare('INSERT INTO main.squad_seed_fence VALUES (1, 1, ?)').run(json).changes !== 1)
        throw Error('Squad seed catalogue was not saved');
    } else if (json !== stored.json) {
      if (db.prepare('UPDATE main.squad_seed_fence SET catalogue = ? WHERE slot = 1').run(json).changes !== 1)
        throw Error('Squad seed extension was not saved');
    }
    db.exec('COMMIT');
    return fence;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
