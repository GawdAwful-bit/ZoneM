import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { openWorld } from '../src/persistence.mjs';

export function openRecoveryWorld(path) {
  const db = new DatabaseSync(path, { timeout: 0 });
  try {
    db.exec('PRAGMA journal_mode = WAL');
    return { db, world: openWorld(db) };
  } catch (error) {
    db.close();
    throw error;
  }
}

export function takeGround(world, characterId, id) {
  const ammunition = world.ammunition(characterId);
  return world.ground.take(id, (row) => ammunition.take(row, performance.now()));
}

function observeStock(world, characterId, section, before, after) {
  const inventory = world.liveInventory(characterId, randomUUID());
  inventory.acknowledge(inventory.next().map(({ id }) => id));
  const tracked = inventory.track();
  inventory.observe({ [section]: before });
  inventory.observe({ [section]: after });
  return tracked;
}

function write({ path, committed, operation, args }) {
  const { db, world } = openRecoveryWorld(path);
  try {
    if (!committed) db.exec('BEGIN IMMEDIATE');
    let result;
    switch (operation) {
      case 'ground-take':
        result = takeGround(world, ...args);
        break;
      case 'inventory-pickup':
        result = world.inventory.pickup(...args);
        break;
      case 'inventory-transfer':
        result = world.inventory.transfer(...args);
        break;
      case 'confirm-loot':
        result = world.confirmLoot(...args);
        break;
      case 'consume':
        result = world.inventory.depletion.consume(...args);
        break;
      case 'observe-stock':
        result = observeStock(world, ...args);
        break;
      default:
        throw Error('Unknown recovery operation');
    }
    // IPC is a test barrier, separate from any gameplay response. Keep the
    // connection and, in the pre-commit case, its writer lock open until killed.
    process.send({ state: db.isTransaction ? 'uncommitted' : 'committed', result });
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function crashWriter(input, { signal, inspect = () => {} } = {}) {
  signal?.throwIfAborted();
  const child = fork(fileURLToPath(import.meta.url), [], {
    execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true,
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
  const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
  let evidence;
  try {
    const message = once(child, 'message', { signal }).then(([data]) => data);
    child.send(input);
    evidence = await Promise.race([message, closed.then(({ code, signal }) => {
      throw Error(`Recovery writer exited before its barrier (${signal ?? code}). ${stderr}`);
    })]);
    assert.equal(evidence.state, input.committed ? 'committed' : 'uncommitted');
    await inspect(evidence.result);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    const status = await closed;
    if (evidence) assert.equal(status.signal, 'SIGKILL', 'Expected external termination of the dedicated fixture writer');
  }
  return evidence.result;
}

if (import.meta.main) {
  if (!process.send) throw Error('Run this fixture through test/transfer-recovery.test.mjs');
  // Keep the IPC channel referenced while the writer is suspended.
  let started = false;
  process.on('message', (input) => {
    if (started) throw Error('Recovery writer accepts exactly one operation');
    started = true;
    write(input);
  });
}
