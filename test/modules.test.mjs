import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createModules } from '../modules/index.mjs';

function setup(enabled = ['housing', 'businesses', 'missions']) {
  const db = new DatabaseSync(':memory:');
  const modules = createModules(db, enabled);
  const act = (player, action, args = {}) => {
    db.exec('BEGIN');
    try {
      const value = modules.execute(player, action, args);
      db.exec('COMMIT');
      return value;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  return { db, act };
}
const code = (name) => (error) => error.code === name;

test('housing is exclusive and modules are independently enabled', () => {
  const { db, act } = setup(['housing']);
  assert.equal(act('alice', 'housing.buy', { propertyId: 'cabin-1' }).cost, 100);
  assert.equal(act('alice', 'balance').balance, 900);
  assert.throws(() => act('bob', 'housing.buy', { propertyId: 'cabin-1' }), code('ALREADY_OWNED'));
  assert.throws(() => act('bob', 'missions.list'), code('MODULE_DISABLED'));
  assert.deepEqual(act('bob', 'housing.list').properties, [{ propertyId: 'cabin-1', ownerId: 'alice' }]);
  db.close();
});

test('stock, price, and trade transfer credits and enforce ownership', () => {
  const { db, act } = setup();
  act('alice', 'businesses.buy', { businessId: 'shop-1' });
  act('alice', 'businesses.stock', { businessId: 'shop-1', quantity: 4, unitCost: 0 });
  act('alice', 'businesses.price', { businessId: 'shop-1', price: 20 });
  assert.throws(() => act('bob', 'businesses.price', { businessId: 'shop-1', price: 1 }), code('FORBIDDEN'));
  assert.equal(act('bob', 'businesses.trade', { businessId: 'shop-1', quantity: 3 }).total, 60);
  assert.equal(act('alice', 'balance').balance, 840);
  assert.equal(act('bob', 'balance').balance, 940);
  assert.equal(act('bob', 'businesses.list').businesses[0].stock, 1);
  assert.throws(
    () => act('bob', 'businesses.trade', { businessId: 'shop-1', quantity: 2 }),
    code('INSUFFICIENT_STOCK'),
  );
  db.close();
});

test('mission escrow is paid once, only with poster confirmation', () => {
  const { db, act } = setup();
  const { missionId } = act('alice', 'missions.post', { description: 'Deliver supplies', reward: 300 });
  assert.equal(act('alice', 'balance').balance, 700);
  assert.throws(() => act('alice', 'missions.accept', { missionId }), code('FORBIDDEN'));
  act('bob', 'missions.accept', { missionId });
  assert.throws(() => act('bob', 'missions.confirm', { missionId }), code('FORBIDDEN'));
  act('alice', 'missions.confirm', { missionId });
  assert.equal(act('bob', 'balance').balance, 1300);
  assert.throws(() => act('alice', 'missions.confirm', { missionId }), code('INVALID_STATE'));
  assert.equal(act('bob', 'missions.list').missions[0].status, 'completed');
  db.close();
});

test('invalid commands and failed transactions leave balances intact', () => {
  const { db, act } = setup();
  assert.throws(
    () => act('a', 'missions.post', { description: 'x', reward: 1001 }),
    code('INSUFFICIENT_FUNDS'),
  );
  assert.equal(act('a', 'balance').balance, 1000);
  assert.throws(() => act('a', 'housing.buy', { propertyId: '../x' }), code('INVALID_ARGUMENT'));
  assert.throws(() => act('a', 'businesses.buy', { businessId: '' }), code('INVALID_ARGUMENT'));
  assert.throws(() => act('a', 'housing.nope'), code('UNKNOWN_ACTION'));
  db.close();
});

test('caller transaction rolls back all changes', () => {
  const db = new DatabaseSync(':memory:');
  const { execute } = createModules(db, ['housing']);
  db.exec('BEGIN');
  execute('alice', 'housing.buy', { propertyId: 'cabin' });
  db.exec('ROLLBACK');
  assert.equal(db.prepare('SELECT count(*) AS n FROM module_housing').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM balances').get().n, 0);
  db.close();
});

test('disabled modules do not create their tables', () => {
  const { db, act } = setup(['housing']);
  const names = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => row.name);
  assert.ok(names.includes('module_housing'));
  assert.ok(!names.includes('module_businesses'));
  assert.ok(!names.includes('module_goods'));
  assert.ok(!names.includes('module_missions'));
  assert.throws(() => act('alice', 'businesses.list'), code('MODULE_DISABLED'));
  db.close();
});

test('mission cancellation refunds only an open mission to its poster', () => {
  const { db, act } = setup();
  const { missionId } = act('alice', 'missions.post', { description: 'Deliver', reward: 200 });
  assert.throws(() => act('bob', 'missions.cancel', { missionId }), code('FORBIDDEN'));
  assert.equal(act('alice', 'missions.cancel', { missionId }).refund, 200);
  assert.equal(act('alice', 'balance').balance, 1000);
  assert.throws(() => act('alice', 'missions.cancel', { missionId }), code('INVALID_STATE'));
  assert.throws(() => act('bob', 'missions.accept', { missionId }), code('INVALID_STATE'));
  const second = act('alice', 'missions.post', { description: 'Deliver again', reward: 100 });
  act('bob', 'missions.accept', second);
  assert.throws(() => act('alice', 'missions.cancel', second), code('INVALID_STATE'));
  db.close();
});

test('successful trades persist buyer goods and failures leave them unchanged', () => {
  const { db, act } = setup(['businesses']);
  act('alice', 'businesses.buy', { businessId: 'shop' });
  act('alice', 'businesses.stock', { businessId: 'shop', quantity: 5 });
  act('bob', 'businesses.trade', { businessId: 'shop', quantity: 2 });
  act('bob', 'businesses.trade', { businessId: 'shop', quantity: 1 });
  assert.throws(
    () => act('bob', 'businesses.trade', { businessId: 'shop', quantity: 3 }),
    code('INSUFFICIENT_STOCK'),
  );
  assert.deepEqual(act('bob', 'businesses.goods').goods, [{ businessId: 'shop', quantity: 3 }]);
  assert.deepEqual(act('alice', 'businesses.goods').goods, []);
  const reopened = createModules(db, ['businesses']);
  assert.deepEqual(reopened.execute('bob', 'businesses.goods', {}).goods, [
    { businessId: 'shop', quantity: 3 },
  ]);
  db.close();
});
