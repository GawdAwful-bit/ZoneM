import { createReadStream, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { surfaceLevels } from './maps.mjs';

const hex = (value, length) => typeof value === 'string' && value.length === length && !/[^0-9a-f]/.test(value);
const tag = (value) => hex(value, 32);
const digest = (value) => hex(value, 64);
const sameWorld = (a, b) => a?.level === b.level && a?.world === b.world;
const epoch = (value) => typeof value === 'string' && /^[0-9]{29}$/.test(value);
const revision = (value) => Number.isSafeInteger(value) && value >= 1;
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });
const maxSaveBytes = 512 * 1024 * 1024;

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

function directoryKey(root) {
  if (typeof root !== 'string' || !root) throw Error('Expected a squad worker directory');
  const stat = lstatSync(root, { bigint: true });
  if (!stat.isDirectory() || stat.ino === 0n || stat.birthtimeNs <= 0n)
    throw Error('Squad tracking requires a stable local worker directory');
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function checkedGeneration(generation, level) {
  const { stem, native, marshal } = generation ?? {};
  const prefix = `zonem_${level}_`;
  if (typeof stem !== 'string' || !stem.startsWith(prefix) || !tag(stem.slice(prefix.length)) ||
      !digest(native) || !digest(marshal) || native === marshal) return;
  return { stem, native, marshal };
}

function sameGeneration(a, b) {
  return !!a && !!b && a.stem === b.stem && a.native === b.native && a.marshal === b.marshal;
}

/** Write this exact text to an exclusively acquired worker lock after a verified stop. */
export function squadCheckpointSeal({ state, worker, epoch: boot, generation } = {}) {
  const { level, world } = checkedWorld(worker);
  const saved = checkedGeneration(generation, level);
  if (!['retired', 'verified-cold'].includes(state) || !epoch(boot) || !saved)
    throw new TypeError('Invalid squad checkpoint seal');
  return `ZoneM squad checkpoint ${state} ${level} ${world} ${boot} ${saved.stem} ${saved.native} ${saved.marshal}\n`;
}

function privateText(path, limit) {
  const stat = entry(path);
  if (!stat?.isFile() || stat.nlink !== 1 || stat.size > limit) return;
  const bytes = readFileSync(path);
  if (bytes.length === stat.size) return bytes.toString('utf8');
}

function fileVersion(path, size) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (stat?.isFile() && stat.nlink === 1n && (size === undefined || stat.size === BigInt(size)))
    return [stat.dev, stat.ino, stat.birthtimeNs, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

function sealedWorkerEvidence(root, proof) {
  const { worker, epoch: boot, generation } = proof;
  const app = join(root, 'appdata'), mail = join(app, 'zonem'), saves = join(app, 'zonem_saves');
  const lock = join(root, '.zonem-host.lock'), seal = squadCheckpointSeal(proof), lockVersion = fileVersion(lock);
  if (!entry(join(root, '.zonem-host'))?.isFile() || ![app, mail, saves].every((path) => entry(path)?.isDirectory()) ||
      !lockVersion || privateText(lock, 512) !== seal || privateText(join(mail, 'worker-level.txt'), 65) !== `${worker.level}\n` ||
      privateText(join(mail, 'worker-epoch.txt'), 30) !== `${boot}\n`) return;
  const manifest = privateText(join(saves, `zonem-${worker.level}.json`), 8192);
  if (!manifest) return;
  let saved;
  try { saved = JSON.parse(manifest); } catch { return; }
  if (saved?.version !== 1 || saved.level !== worker.level || saved.stem !== generation.stem ||
      saved.sha256 !== generation.native || saved.companion?.sha256 !== generation.marshal) return;
  const describe = (extension, size, sha256) => {
    if (!Number.isSafeInteger(size) || size < 1 || size > maxSaveBytes) return;
    const path = join(saves, generation.stem + extension);
    const version = fileVersion(path, size);
    if (version) return { path, size, sha256, version };
  };
  const native = describe('.scop', saved.size, generation.native);
  const marshal = describe('.scoc', saved.companion.size, generation.marshal);
  if (native && marshal && fileVersion(lock) === lockVersion && privateText(lock, 512) === seal)
    return { manifest, lockVersion, files: [native, marshal] };
}

async function verifyWorkerFiles({ files }) {
  for (const file of files) {
    if (fileVersion(file.path, file.size) !== file.version) return false;
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of createReadStream(file.path, { end: file.size })) {
      size += chunk.length;
      hash.update(chunk);
    }
    if (size !== file.size || hash.digest('hex') !== file.sha256 || fileVersion(file.path, file.size) !== file.version) return false;
  }
  return true;
}

function checkedEvidence(rows, source = false) {
  if (!Array.isArray(rows) || rows.length < 2) return;
  const result = new Map();
  for (const item of rows) {
    const { dead, evidence, revision: observedRevision } = item ?? {};
    let squad;
    try { squad = checkedSquad(item?.squad); } catch { return; }
    if (result.has(squad.id) || !Array.isArray(dead) || dead.length > squad.members.length ||
        !dead.every((id) => squad.members.includes(id)) || new Set(dead).size !== dead.length ||
        !digest(evidence) || (source && (!revision(observedRevision) || observedRevision === Number.MAX_SAFE_INTEGER))) return;
    result.set(squad.id, { roster: JSON.stringify(squad), dead: JSON.stringify([...dead].sort()), evidence, revision: observedRevision });
  }
  return result;
}

/** Server authority for tracked squads. Evidence must come from trusted worker adapters. */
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
    db.exec(`CREATE TABLE IF NOT EXISTS squad_world_checkpoint_targets (
      world TEXT PRIMARY KEY REFERENCES squad_workers(world), source_world TEXT NOT NULL REFERENCES squad_workers(world),
      stem TEXT NOT NULL, native TEXT NOT NULL, marshal TEXT NOT NULL, CHECK (world <> source_world)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS squad_world_checkpoint_moves (
      source_world TEXT PRIMARY KEY REFERENCES squad_workers(world),
      destination_world TEXT NOT NULL UNIQUE REFERENCES squad_world_checkpoint_targets(world),
      source_epoch TEXT NOT NULL, destination_epoch TEXT NOT NULL,
      source_stem TEXT NOT NULL, source_native TEXT NOT NULL, source_marshal TEXT NOT NULL,
      destination_stem TEXT NOT NULL, destination_native TEXT NOT NULL, destination_marshal TEXT NOT NULL,
      first_seq INTEGER NOT NULL, last_seq INTEGER NOT NULL, CHECK (last_seq > first_seq)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS squad_world_checkpoint_squads (
      source_world TEXT NOT NULL REFERENCES squad_world_checkpoint_moves(source_world),
      squad_id TEXT NOT NULL REFERENCES squad_authority(id), revision INTEGER NOT NULL,
      roster TEXT NOT NULL, dead TEXT NOT NULL, evidence TEXT NOT NULL,
      PRIMARY KEY (source_world, squad_id)
    ) STRICT;
    CREATE VIEW IF NOT EXISTS squad_world_checkpoint_blocked AS
      SELECT source_world AS world FROM squad_world_checkpoint_moves
      UNION ALL SELECT world FROM squad_world_checkpoint_targets AS target
       WHERE NOT EXISTS (SELECT 1 FROM squad_world_checkpoint_moves WHERE destination_world = target.world);`);
    const casualties = db.prepare('SELECT member_id FROM squad_deaths WHERE squad_id = ? ORDER BY member_id');
    const retire = db.prepare('INSERT INTO squad_deaths(member_id, squad_id) VALUES (?, ?)');
    const advance = db.prepare(`UPDATE squad_authority SET revision = revision + 1
      WHERE id = ? AND revision = ? AND lease IS NULL`);
    const resolveWorker=db.prepare(`INSERT INTO squad_workers(directory,level,world) VALUES(?,?,?)
      ON CONFLICT(directory) DO NOTHING`);
    const workerRow=db.prepare('SELECT level,world FROM squad_workers WHERE directory=?');
    const add = db.prepare(`INSERT INTO squad_authority (id, roster, owner_level, owner_world, revision)
      SELECT ?, ?, ?, ?, 1 WHERE NOT EXISTS (SELECT 1 FROM squad_world_checkpoint_blocked WHERE world = ?)`);
    const lookup = db.prepare('SELECT * FROM squad_authority WHERE id = ?');
    const begin = db.prepare(`UPDATE squad_authority SET lease = ?, destination_level = ?, destination_world = ?,
      checkpoint = ?, revision = revision + 1 WHERE id = ? AND owner_level = ? AND owner_world = ?
      AND revision = ? AND lease IS NULL AND revision < 9007199254740991
      AND NOT EXISTS (SELECT 1 FROM squad_world_checkpoint_blocked WHERE world IN (owner_world, ?))
      AND NOT EXISTS (SELECT 1 FROM squad_deaths WHERE squad_id = squad_authority.id)`);
    const commit = db.prepare(`UPDATE squad_authority SET owner_level = destination_level, owner_world = destination_world,
      lease = NULL, destination_level = NULL, destination_world = NULL, checkpoint = NULL
      WHERE id = ? AND lease = ? AND NOT EXISTS
        (SELECT 1 FROM squad_world_checkpoint_blocked WHERE world IN (owner_world, destination_world))`);
    const known = db.prepare('SELECT 1 FROM squad_workers WHERE level=? AND world=?');
    const blocked = db.prepare('SELECT 1 FROM squad_world_checkpoint_blocked WHERE world=?');
    const reserveTarget = db.prepare('INSERT INTO squad_world_checkpoint_targets VALUES (?,?,?,?,?)');
    const targetReservation = db.prepare(`SELECT source_world, stem, native, marshal FROM squad_world_checkpoint_targets AS target
      WHERE world=? AND NOT EXISTS (SELECT 1 FROM squad_world_checkpoint_moves WHERE destination_world=target.world)`);
    const sourceSquads = db.prepare('SELECT id, roster, owner_level, revision, lease FROM squad_authority WHERE owner_world=? ORDER BY id');
    const otherUse = db.prepare('SELECT 1 FROM squad_authority WHERE owner_world=? OR destination_world IN (?,?) LIMIT 1');
    const oldMove = db.prepare('SELECT 1 FROM squad_checkpoint_moves WHERE source_world IN (?,?) OR destination_world=?');
    const oldRetired = db.prepare('SELECT 1 FROM squad_checkpoint_moves WHERE source_world=?');
    const batchMove = db.prepare('INSERT INTO squad_world_checkpoint_moves VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
    const movedSquad = db.prepare('INSERT INTO squad_world_checkpoint_squads VALUES (?,?,?,?,?,?)');
    const changeOwner = db.prepare(`UPDATE squad_authority SET owner_level=?, owner_world=?, revision=revision+1
      WHERE id=? AND owner_level=? AND owner_world=? AND revision=? AND lease IS NULL`);

    function immediate(operation) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = operation();
        db.exec(result ? 'COMMIT' : 'ROLLBACK');
        return result;
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    }

    function identifies(root, worker) {
      if (typeof root !== 'string' || !root || !entry(root)?.isDirectory()) return false;
      const directory = workerRow.get(directoryKey(root));
      return sameWorld(directory, worker);
    }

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
        // Stored outside the native save. Renaming the same directory preserves
        // its identity. Copying the save or its entire tree never copies the key.
        const directory = directoryKey(root);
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
        if (!add.run(roster.id, JSON.stringify(roster), level, world, world).changes)
          throw Error('Checkpoint worker is reserved or retired');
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
      // Trusted controller calls this immediately after provisioning an unused
      // directory, before copying or loading any native state into it.
      reserveCheckpointDestination({ source, level, root } = {}) {
        const from = checkedWorld(source?.worker);
        const generation = checkedGeneration(source?.generation, from.level);
        if (!generation || !surfaceLevels.includes(level) || level === from.level) return;
        const directory = directoryKey(root);
        return immediate(() => {
          if (!known.get(from.level, from.world) || blocked.get(from.world) || oldRetired.get(from.world) ||
              workerRow.get(directory) || privateText(join(root, '.zonem-host'), 64) !== 'ZoneM host worker\n' ||
              ['appdata', '.zonem-host.lock', 'zonem-fs.ltx'].some((name) => entry(join(root, name)))) return;
          const world = randomUUID().replaceAll('-', '');
          if (!resolveWorker.run(directory, level, world).changes) return;
          reserveTarget.run(world, from.world, generation.stem, generation.native, generation.marshal);
          return { level, world };
        });
      },
      // Native frame evidence comes from the controller. Hash the fenced save
      // files outside the writer lock and recheck their identities at commit.
      async adoptWorldCheckpoint({ source, destination } = {}) {
        const from = checkedWorld(source?.worker), to = checkedWorld(destination?.worker);
        const original = checkedGeneration(source?.generation, from.level);
        const staged = checkedGeneration(destination?.generation, to.level);
        const origin = checkedGeneration(destination?.origin, from.level);
        const { first, last } = destination;
        if (!original || !staged || !sameGeneration(origin, original) || original.native === staged.native ||
            from.level === to.level || from.world === to.world || source.state !== 'retired' || destination.state !== 'verified-cold' ||
            !epoch(source.epoch) || !epoch(destination.epoch) || source.epoch === destination.epoch ||
            first?.epoch !== destination.epoch || last?.epoch !== destination.epoch || !revision(first.sequence) ||
            !revision(last.sequence) || last.sequence <= first.sequence) return false;
        const expected = checkedEvidence(source.squads, true);
        const initial = checkedEvidence(first.squads), final = checkedEvidence(last.squads);
        if (!expected || initial?.size !== expected.size || final?.size !== expected.size) return false;
        for (const [id, snapshot] of expected) {
          for (const frame of [initial, final]) {
            const item = frame.get(id);
            if (!item || item.roster !== snapshot.roster || item.dead !== snapshot.dead || item.evidence !== snapshot.evidence) return false;
          }
        }
        const fromProof = { root: source.root, worker: from, epoch: source.epoch, state: source.state, generation: original };
        const toProof = { root: destination.root, worker: to, epoch: destination.epoch, state: destination.state, generation: staged };
        const firstSequence = first.sequence, lastSequence = last.sequence;
        if (!identifies(fromProof.root, from) || !identifies(toProof.root, to)) return false;
        const retired = sealedWorkerEvidence(fromProof.root, fromProof);
        const verified = sealedWorkerEvidence(toProof.root, toProof);
        if (!retired || !verified || !(await verifyWorkerFiles(retired)) || !(await verifyWorkerFiles(verified))) return false;
        return immediate(() => {
          const reservation = targetReservation.get(to.world);
          if (!reservation || reservation.source_world !== from.world || !sameGeneration(reservation, original) ||
              blocked.get(from.world) || oldMove.get(from.world, to.world, to.world) ||
              otherUse.get(to.world, from.world, to.world) || !identifies(fromProof.root, from) || !identifies(toProof.root, to) ||
              JSON.stringify(sealedWorkerEvidence(fromProof.root, fromProof)) !== JSON.stringify(retired) ||
              JSON.stringify(sealedWorkerEvidence(toProof.root, toProof)) !== JSON.stringify(verified)) return false;
          const rows = sourceSquads.all(from.world);
          if (rows.length !== expected.size) return false;
          for (const row of rows) {
            const snapshot = expected.get(row.id);
            if (!snapshot || row.owner_level !== from.level || row.lease !== null || row.revision !== snapshot.revision ||
                row.roster !== snapshot.roster || JSON.stringify(casualties.all(row.id).map(({ member_id }) => member_id)) !== snapshot.dead) return false;
          }
          batchMove.run(from.world, to.world, fromProof.epoch, toProof.epoch, original.stem, original.native, original.marshal,
            staged.stem, staged.native, staged.marshal, firstSequence, lastSequence);
          for (const { id } of rows) {
            const snapshot = expected.get(id);
            if (changeOwner.run(to.level, to.world, id, from.level, from.world, snapshot.revision).changes !== 1)
              throw Error('Squad ownership changed during world checkpoint commit');
            movedSquad.run(from.world, id, snapshot.revision + 1, snapshot.roster, snapshot.dead, snapshot.evidence);
          }
          return true;
        });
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
          if (!current || current.transfer || !sameWorld(from, current.owner) || current.revision !== expectedRevision ||
              current.revision >= Number.MAX_SAFE_INTEGER || JSON.stringify(current.squad) !== roster ||
              !known.get(from.level, from.world) || !known.get(to.level, to.world) || blocked.get(from.world) || blocked.get(to.world) ||
              dead !== JSON.stringify([...source.dead].sort()) || dead !== JSON.stringify([...destination.dead].sort()) ||
              db.prepare('SELECT 1 FROM squad_authority WHERE id <> ? AND (owner_world IN (?,?) OR destination_world IN (?,?))')
                .get(id, from.world, to.world, from.world, to.world) ||
              oldMove.get(from.world, to.world, to.world)) {
            db.exec('ROLLBACK');
            return false;
          }
          db.prepare('INSERT INTO squad_checkpoint_moves VALUES(?,?,?,?,?,?,?,?,?)')
            .run(id, expectedRevision + 1, from.world, to.world, source.native, source.marshal,
              destination.native, destination.marshal, source.evidence);
          const changed = changeOwner.run(to.level, to.world, id, from.level, from.world, expectedRevision);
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
        if (begin.run(lease, to.level, to.world, checkpoint, id, from.level, from.world, expectedRevision, to.world).changes === 1)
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
