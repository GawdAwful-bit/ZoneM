import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openWorld } from '../src/persistence.mjs';
import { isReceiptCharacterId, openReceiptJournal } from '../src/receipt-journal.mjs';
import { createWorkerReceiptRecovery } from '../src/receipt-recovery.mjs';

const epochPattern = /^[0-9]{29}$/;
const fileInfo = (file) => lstatSync(file, { throwIfNoEntry: false });
const receiptFiles = (database) => [`${database}.native-receipts.sqlite`, `${database}.native-receipt-boots.sqlite`];

export function hasManagedReceiptState(database) {
  return receiptFiles(database).some((path) => ['', '-wal', '-shm'].some((suffix) => fileInfo(path + suffix)));
}

function readPrivate(path, limit) {
  const file = fileInfo(path);
  if (!file) return;
  if (!file.isFile() || file.nlink !== 1 || file.size > limit)
    throw Error('Invalid managed receipt checkpoint evidence');
  const data = readFileSync(path);
  if (data.length !== file.size) throw Error('Managed receipt checkpoint evidence changed');
  return data.toString('utf8');
}

function shutdownProof(dir, level, epoch, stem) {
  return typeof stem === 'string' &&
    readPrivate(join(dir, 'worker-epoch.txt'), 30) === `${epoch}\n` &&
    readPrivate(join(dir, 'worker-level.txt'), 65) === `${level}\n` &&
    readPrivate(join(dir, 'quit.txt'), 96) === `save ${stem}\n` &&
    readPrivate(join(dir, 'worker-saved.txt'), 96) === `${stem} marshal\n`;
}

function manifestText(root, level) {
  return readPrivate(join(root, 'appdata', 'zonem_saves', `zonem-${level}.json`), 8192);
}

const fingerprint = (manifest) => createHash('sha256').update(manifest).digest('hex');

function openFullDatabase(path) {
  const db = new DatabaseSync(path, { timeout: 250 });
  try {
    if (db.prepare('PRAGMA journal_mode = WAL').get().journal_mode !== 'wal') throw Error('Managed receipts require SQLite WAL');
    db.exec('PRAGMA synchronous = FULL');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function openManagedReceiptRuntime(database) {
  const [journalPath, bootsPath] = receiptFiles(database);
  const journalFile = fileInfo(journalPath), bootsFile = fileInfo(bootsPath);
  if (Boolean(journalFile) !== Boolean(bootsFile) ||
      (!journalFile && hasManagedReceiptState(database)) ||
      [journalFile, bootsFile].some((entry) => entry && (!entry.isFile() || entry.nlink !== 1)))
    throw Error('Managed receipt journal and boot state must be kept together');
  const db = openFullDatabase(database);
  let boots, journal;
  try {
    const world = openWorld(db);
    const character = db.prepare('SELECT character_id FROM characters WHERE player = ?');
    if (!journalFile && db.prepare('SELECT 1 FROM characters LIMIT 1').get())
      throw Error('Enable managed receipts on a new disposable character world');
    journal = openReceiptJournal(journalPath, { worldId: world.worldId });
    boots = openFullDatabase(bootsPath);
    boots.exec(`CREATE TABLE IF NOT EXISTS receipt_boot_world (
      slot INTEGER PRIMARY KEY CHECK(slot=1), world_id TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS receipt_worker_boots (
      level TEXT PRIMARY KEY, root TEXT UNIQUE NOT NULL, epoch TEXT NOT NULL, shutdown_hash TEXT
    ) STRICT;`);
    boots.prepare('INSERT OR IGNORE INTO receipt_boot_world VALUES (1, ?)').run(world.worldId);
    if (boots.prepare('SELECT world_id FROM receipt_boot_world WHERE slot = 1').get().world_id !== world.worldId)
      throw Error('Managed receipt boot state belongs to a different world');
    const previous = boots.prepare('SELECT root, epoch, shutdown_hash FROM receipt_worker_boots WHERE level = ?');
    const firstBoot = boots.prepare('INSERT INTO receipt_worker_boots VALUES (?, ?, ?, NULL)');
    const nextBoot = boots.prepare(`UPDATE receipt_worker_boots SET epoch = ?, shutdown_hash = NULL
      WHERE level = ? AND root = ? AND epoch = ? AND shutdown_hash = ?`);
    const seal = boots.prepare(`UPDATE receipt_worker_boots SET shutdown_hash = ?
      WHERE level = ? AND root = ? AND epoch = ? AND shutdown_hash IS NULL`);
    const recover = createWorkerReceiptRecovery({ journal, confirmLoot: world.confirmLoot });

    function forWorker(level, path) {
      const root = realpathSync(resolve(path));
      const mailbox = join(root, 'appdata', 'zonem');
      let reviewed, authorizedEpoch;
      return {
        workerOptions: {
          recoverReceipts(context) {
            const { dir, checkpoint } = context;
            if (context.level !== level || dir !== mailbox) throw Error('Managed receipt worker path changed');
            const prior = previous.get(level);
            if (prior && prior.root !== root)
              throw Error(`Managed receipts for ${level} require the original worker directory`);
            if (!prior && (checkpoint || readPrivate(join(dir, 'worker-epoch.txt'), 30) !== undefined))
              throw Error(`Managed receipts for ${level} require a fresh private worker on first boot`);
            if (prior) {
              const manifest = manifestText(root, level);
              if (!prior.shutdown_hash || !checkpoint?.marshaled || !manifest || fingerprint(manifest) !== prior.shutdown_hash ||
                  !shutdownProof(dir, level, prior.epoch, checkpoint.stem)) {
                // Retain a definitive reply if available, with no permission to apply a recovered positive.
                recover({ ...context, checkpoint: undefined });
                throw Error(`Managed receipts for ${level} require the last sealed shutdown checkpoint`);
              }
            }
            recover(context);
            reviewed = { prior };
            return true;
          },
          authorizeBoot({ level: authorizedLevel, epoch }) {
            if (!reviewed || authorizedLevel !== level || typeof epoch !== 'string' || epoch.length !== 29 ||
                !epochPattern.test(epoch) || authorizedEpoch) return false;
            const { prior } = reviewed;
            const started = prior ? nextBoot.run(epoch, level, root, prior.epoch, prior.shutdown_hash) : firstBoot.run(level, root, epoch);
            if (started.changes !== 1) return false;
            authorizedEpoch = epoch;
            return true;
          },
        },
        simulationOptions(worker) {
          if (!authorizedEpoch || worker.receiptEpoch !== authorizedEpoch || worker.dir !== mailbox)
            throw Error('Managed receipt worker did not start in its authorized epoch');
          return { receiptJournal: journal, workerEpoch: authorizedEpoch };
        },
        sealShutdown(worker) {
          if (!authorizedEpoch || worker.receiptEpoch !== authorizedEpoch || worker.dir !== mailbox ||
              worker.child.exitCode !== 0 || worker.child.signalCode !== null || fileInfo(join(root, '.zonem-host.lock')))
            throw Error(`Managed receipt worker ${level} did not stop cleanly`);
          const manifest = manifestText(root, level);
          const checkpoint = manifest && JSON.parse(manifest);
          if (!checkpoint?.companion || checkpoint.level !== level ||
              !shutdownProof(mailbox, level, authorizedEpoch, checkpoint.stem) ||
              seal.run(fingerprint(manifest), level, root, authorizedEpoch).changes !== 1)
            throw Error(`Could not seal the managed receipt shutdown checkpoint for ${level}`);
        },
      };
    }

    return {
      forWorker,
      bindSimulation(instance) {
        return { ...instance, loot(pose, action, now, geometry, recordLoot, inventory) {
          if (action.type !== 'claim' || typeof recordLoot !== 'function')
            return instance.loot(pose, action, now, geometry, recordLoot, inventory);
          // The core server supplies its authenticated pose here. Only use an
          // existing checkpointed character, never a claimed action field.
          const id = typeof pose?.id === 'string' ? character.get(pose.id)?.character_id : undefined;
          const record = isReceiptCharacterId(id) ? Object.assign((grant) => recordLoot(grant), { characterId: id }) : undefined;
          return instance.loot(pose, action, now, geometry, record, inventory);
        } };
      },
      close() {
        try { boots.close(); }
        finally { try { journal.close(); } finally { db.close(); } }
      },
    };
  } catch (error) {
    try { boots?.close(); }
    finally { try { journal?.close(); } finally { db.close(); } }
    throw error;
  }
}
