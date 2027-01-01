import { lstatSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { surfaceLevels } from './maps.mjs';

const hex = (value, length) => typeof value === 'string' && value.length === length && !/[^0-9a-f]/.test(value);
const tag = (value) => hex(value, 32);
const digest = (value) => hex(value, 64);
const sameWorld = (a, b) => a?.level === b.level && a?.world === b.world;

function checkedWorld(worker) {
  if (!surfaceLevels.includes(worker?.level) || !tag(worker.world))
    throw new TypeError('Expected a stable squad worker world identity');
  return { level: worker.level, world: worker.world };
}

function checkedSquad(squad) {
  const { id, commander, members } = squad ?? {};
  if (!tag(id) || !tag(commander) || !Array.isArray(members) || members.length < 1 || members.length > 64)
    throw new TypeError('Expected a tagged squad with a complete roster');
  const roster = [...members];
  if (!roster.every(tag) || new Set(roster).size !== roster.length || !roster.includes(commander))
    throw new TypeError('Expected distinct tagged members and a commander in the roster');
  return { id, commander, members: roster.sort() };
}

/** Server authority for an intact squad. Evidence must come from trusted worker adapters. */
export function openSquadAuthority(path) {
  const db = new DatabaseSync(path, { timeout: 250 });
  try {
    if (db.prepare('PRAGMA journal_mode = WAL').get().journal_mode !== 'wal')
      throw Error('Squad authority requires durable SQLite WAL storage');
    db.exec(`PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS squad_authority (
        id TEXT PRIMARY KEY, roster TEXT NOT NULL,
        owner_level TEXT NOT NULL, owner_world TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
        lease TEXT UNIQUE, destination_level TEXT, destination_world TEXT, checkpoint TEXT,
        CHECK ((lease IS NULL AND destination_level IS NULL AND destination_world IS NULL AND checkpoint IS NULL)
          OR (lease IS NOT NULL AND destination_level IS NOT NULL AND destination_world IS NOT NULL
            AND checkpoint IS NOT NULL AND destination_level <> owner_level AND destination_world <> owner_world))
      ) STRICT`);
    // Index the immutable roster so the same member cannot be registered
    // under a second squad during a handoff. Backfill old fixtures atomically.
    const indexed = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='squad_authority_members'");
    if (!indexed.get()) {
      db.exec('BEGIN IMMEDIATE');
      try {
        if (!indexed.get()) db.exec(`
          CREATE TABLE squad_authority_members (
            member_id TEXT PRIMARY KEY, squad_id TEXT NOT NULL REFERENCES squad_authority(id)
          ) STRICT;
          INSERT INTO squad_authority_members
            SELECT member.value, squad.id FROM squad_authority AS squad, json_each(squad.roster,'$.members') AS member;
          CREATE TRIGGER index_squad_authority_members AFTER INSERT ON squad_authority BEGIN
            INSERT INTO squad_authority_members SELECT value, NEW.id FROM json_each(NEW.roster,'$.members');
          END;
        `);
        db.exec('COMMIT');
      } catch (error) {
        if(db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    }
    db.exec(`CREATE TABLE IF NOT EXISTS squad_workers (
      directory TEXT PRIMARY KEY, level TEXT NOT NULL, world TEXT NOT NULL UNIQUE
    ) STRICT`);
    // The registration roster stays immutable. A native death retires one slot
    // permanently and invalidates earlier actions, including an older checkpoint.
    db.exec(`CREATE TABLE IF NOT EXISTS squad_deaths (
      member_id TEXT PRIMARY KEY REFERENCES squad_authority_members(member_id),
      squad_id TEXT NOT NULL REFERENCES squad_authority(id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS squad_deaths_by_group ON squad_deaths(squad_id)`);
    db.exec(`CREATE TABLE IF NOT EXISTS squad_checkpoint_moves (
      squad_id TEXT NOT NULL REFERENCES squad_authority(id), revision INTEGER NOT NULL,
      source_world TEXT NOT NULL UNIQUE REFERENCES squad_workers(world),
      destination_world TEXT NOT NULL UNIQUE REFERENCES squad_workers(world),
      source_native TEXT NOT NULL, source_marshal TEXT NOT NULL, staged_native TEXT NOT NULL,
      staged_marshal TEXT NOT NULL, evidence TEXT NOT NULL,
      PRIMARY KEY (squad_id, revision)
    ) STRICT`);
    const casualties = db.prepare('SELECT member_id FROM squad_deaths WHERE squad_id = ? ORDER BY member_id');
    const retire = db.prepare('INSERT INTO squad_deaths(member_id, squad_id) VALUES (?, ?)');
    const advance = db.prepare(`UPDATE squad_authority SET revision = revision + 1
      WHERE id = ? AND revision = ? AND lease IS NULL`);
    const resolveWorker=db.prepare(`INSERT INTO squad_workers(directory,level,world) VALUES(?,?,?)
      ON CONFLICT(directory) DO NOTHING`);
    const workerRow=db.prepare('SELECT level,world FROM squad_workers WHERE directory=?');
    const add = db.prepare('INSERT INTO squad_authority (id, roster, owner_level, owner_world, revision) VALUES (?, ?, ?, ?, 1)');
    const lookup = db.prepare('SELECT * FROM squad_authority WHERE id = ?');
    const begin = db.prepare(`UPDATE squad_authority SET lease = ?, destination_level = ?, destination_world = ?,
      checkpoint = ?, revision = revision + 1 WHERE id = ? AND owner_level = ? AND owner_world = ?
      AND revision = ? AND lease IS NULL AND revision < 9007199254740991
      AND NOT EXISTS (SELECT 1 FROM squad_deaths WHERE squad_id = squad_authority.id)`);
    const commit = db.prepare(`UPDATE squad_authority SET owner_level = destination_level, owner_world = destination_world,
      lease = NULL, destination_level = NULL, destination_world = NULL, checkpoint = NULL
      WHERE id = ? AND lease = ?`);

    function inspect(id) {
      const row = lookup.get(id);
      if (row) return {
        squad: JSON.parse(row.roster), revision: row.revision,
        owner: { level: row.owner_level, world: row.owner_world },
        transfer: row.lease === null ? null : { lease: row.lease, checkpoint: row.checkpoint,
          destination: { level: row.destination_level, world: row.destination_world } },
      };
    }

    return {
      close: () => db.close(),
      worker(level, root) {
        if (!surfaceLevels.includes(level)) throw Error('Unrecognized worker level');
        const stat=lstatSync(root,{bigint:true});
        if(!stat.isDirectory() || stat.ino===0n || stat.birthtimeNs<=0n)
          throw Error('Squad tracking requires a stable local worker directory');
        // Stored outside the native save. Renaming the same directory preserves
        // its identity. Copying the save or its entire tree never copies the key.
        const directory=[stat.dev,stat.ino,stat.birthtimeNs].join(':');
        let row=workerRow.get(directory);
        if (!row) {
          resolveWorker.run(directory,level,randomUUID().replaceAll('-',''));
          row=workerRow.get(directory);
        }
        if(row?.level!==level)throw Error('Worker directory belongs to a different map');
        return checkedWorld(row);
      },
      register(squad, worker) {
        const roster = checkedSquad(squad);
        const { level, world } = checkedWorld(worker);
        add.run(roster.id, JSON.stringify(roster), level, world);
      },
      inspect,
      revision(id, worker) {
        const current = inspect(id);
        if (current && !current.transfer && sameWorld(worker, current.owner)) return current.revision;
      },
      observeRoster(id, worker, deaths) {
        const observed = inspect(id);
        if (!observed || observed.transfer || !sameWorld(worker, observed.owner) ||
            !Array.isArray(deaths) || deaths.length > observed.squad.members.length ||
            !deaths.every((member) => observed.squad.members.includes(member))) return;
        const dead = new Set(casualties.all(id).map((row) => row.member_id));
        const newlyDead = [...new Set(deaths)].filter((member) => !dead.has(member));
        if (newlyDead.length) {
          db.exec('BEGIN IMMEDIATE');
          try {
            if (!advance.run(id, observed.revision).changes) {
              db.exec('ROLLBACK');
              return;
            }
            for (const member of newlyDead) {
              retire.run(member, id);
              dead.add(member);
            }
            db.exec('COMMIT');
            observed.revision++;
          } catch (error) {
            if (db.isTransaction) db.exec('ROLLBACK');
            throw error;
          }
        } else if (lookup.get(id)?.revision !== observed.revision) return;
        return { ...observed, dead };
      },
      // Private server adapter only. The caller has stopped the owner, loaded
      // a fresh copy, verified the native outcome twice and closed that copy.
      // Independent worlds still cannot take a squad with recorded deaths.
      adoptCheckpoint(id, { source, destination, expectedRevision } = {}) {
        const from = checkedWorld(source?.worker), to = checkedWorld(destination?.worker);
        const valid = proof => proof?.squad?.id === id && Array.isArray(proof.dead) &&
          proof.dead.length > 0 && proof.dead.every(tag) && digest(proof.evidence) &&
          digest(proof.native) && digest(proof.marshal) && proof.native !== proof.marshal;
        if (!tag(id) || !valid(source) || !valid(destination) ||
            from.level === to.level || from.world === to.world ||
            !Number.isSafeInteger(expectedRevision) || expectedRevision < 2 ||
            source.state !== 'retired' || destination.state !== 'verified-cold' ||
            destination.originNative !== source.native || destination.originMarshal !== source.marshal ||
            source.evidence !== destination.evidence || source.native === destination.native ||
            !Number.isSafeInteger(destination.first) || destination.first < 1 ||
            !Number.isSafeInteger(destination.last) || destination.last <= destination.first) return false;
        const roster = JSON.stringify(checkedSquad(source.squad));
        if (roster !== JSON.stringify(checkedSquad(destination.squad))) return false;
        db.exec('BEGIN IMMEDIATE');
        try {
          const current = inspect(id);
          const dead = JSON.stringify(casualties.all(id).map(row => row.member_id));
          const known = db.prepare('SELECT 1 FROM squad_workers WHERE level=? AND world=?');
          if (!current || current.transfer || !sameWorld(from, current.owner) || current.revision !== expectedRevision ||
              current.revision >= Number.MAX_SAFE_INTEGER || JSON.stringify(current.squad) !== roster ||
              !known.get(from.level, from.world) || !known.get(to.level, to.world) ||
              dead !== JSON.stringify([...source.dead].sort()) || dead !== JSON.stringify([...destination.dead].sort()) ||
              db.prepare('SELECT 1 FROM squad_authority WHERE id <> ? AND (owner_world IN (?,?) OR destination_world IN (?,?))')
                .get(id, from.world, to.world, from.world, to.world) ||
              db.prepare('SELECT 1 FROM squad_checkpoint_moves WHERE source_world IN (?,?) OR destination_world=?')
                .get(from.world, to.world, to.world)) {
            db.exec('ROLLBACK');
            return false;
          }
          db.prepare('INSERT INTO squad_checkpoint_moves VALUES(?,?,?,?,?,?,?,?,?)')
            .run(id, expectedRevision + 1, from.world, to.world, source.native, source.marshal,
              destination.native, destination.marshal, source.evidence);
          const changed = db.prepare('UPDATE squad_authority SET owner_level=?, owner_world=?, revision=revision+1 WHERE id=? AND revision=? AND lease IS NULL')
            .run(to.level, to.world, id, expectedRevision);
          if (changed.changes !== 1) throw Error('Checkpoint ownership changed during commit');
          db.exec('COMMIT');
          return true;
        } catch (error) {
          if (db.isTransaction) db.exec('ROLLBACK');
          throw error;
        }
      },
      begin(id, { source, expectedRevision, destination, checkpoint }) {
        const from = checkedWorld(source), to = checkedWorld(destination);
        if (!tag(id) || !digest(checkpoint) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1 ||
            from.level === to.level || from.world === to.world) throw new TypeError('Invalid squad handoff');
        const lease = randomUUID();
        if (begin.run(lease, to.level, to.world, checkpoint, id, from.level, from.world, expectedRevision).changes === 1)
          return lease;
      },
      reconcile(id, lease, { source, destination } = {}) {
        const current = inspect(id);
        if (!current?.transfer || current.transfer.lease !== lease) return false;
        const { checkpoint, destination: target } = current.transfer;
        const roster = JSON.stringify(current.squad);
        const matches = (proof, worker, state) => proof?.state === state && proof.lease === lease &&
          proof.checkpoint === checkpoint && sameWorld(proof.worker, worker) &&
          JSON.stringify(checkedSquad(proof.squad)) === roster;
        if (!matches(source, current.owner, 'retired') || !matches(destination, target, 'staged')) return false;
        return commit.run(id, lease).changes === 1;
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
