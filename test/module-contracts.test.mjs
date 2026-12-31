import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { MODULE_API_VERSION, createModuleRegistry, createModules, manifest } from '../modules/index.mjs';

function database(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  return db;
}

function fixture(overrides = {}) {
  return {
    name: 'fixture',
    apiVersion: MODULE_API_VERSION,
    schemaVersion: 1,
    dependencies: [],
    actions: { 'fixture.read': 'query', 'fixture.list': 'command' },
    migrations: [{
      version: 1,
      sql: ['CREATE TABLE fixture_values (value TEXT PRIMARY KEY)'],
    }],
    create: ({ run, all }) => (_player, action, args) => {
      if (action === 'fixture.read') return all('SELECT value FROM fixture_values ORDER BY value');
      run('INSERT INTO fixture_values (value) VALUES (?)', args.value);
      return { value: args.value };
    },
    ...overrides,
  };
}

function dependent(overrides = {}) {
  return fixture({
    name: 'dependent',
    dependencies: ['fixture'],
    actions: {},
    migrations: [{
      version: 1,
      sql: ['CREATE TABLE dependent_values AS SELECT value FROM fixture_values'],
    }],
    ...overrides,
  });
}

function tables(db) {
  return db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
    .all().map(({ name }) => name);
}

function versions(db) {
  return db.prepare('SELECT module_name, version FROM module_schema_versions ORDER BY module_name')
    .all().map(({ module_name, version }) => [module_name, version]);
}

test('settings validate before migrations and observers isolate failed writes', (t) => {
  const db = database(t);
  const errors = [];
  const seen = [];
  const registry = createModuleRegistry([
    fixture({
      configVersion: 2,
      validateConfig: ({ values }) => values?.[0] === 'expected',
      onEvent({ config, run }) {
        seen.push(config.values[0], Object.isFrozen(config.values));
        run("INSERT INTO fixture_values VALUES ('partial')");
        throw Error('private diagnostic');
      },
    }),
    dependent({ onEvent({ run }) { run("INSERT INTO dependent_values VALUES ('ok')"); } }),
  ]);
  const enabled = ['fixture', 'dependent'];
  const values = ['expected'];
  const settings = { fixture: { version: 2, values: { values } } };
  for (const invalid of [{}, { fixture: { version: 1, values: { values } } },
    { fixture: { version: 2, values: {} } }, { ...settings, missing: {} }]) {
    assert.throws(() => registry.createModules(db, enabled, invalid));
    assert.deepEqual(tables(db), []);
  }
  const modules = registry.createModules(db, enabled, settings);
  values[0] = 'changed';
  modules.notify('server.start', {}, (name) => errors.push(name));
  assert.deepEqual(errors, ['fixture']);
  assert.deepEqual(seen, ['expected', true]);
  assert.deepEqual(db.prepare('SELECT * FROM fixture_values').all(), []);
  assert.equal(db.prepare('SELECT value FROM dependent_values').get().value, 'ok');
  assert.throws(() => createModuleRegistry([fixture({ onEvent: async () => {} })]), /synchronous/);
});

test('manifest describes declared contracts and modules are disabled by default', (t) => {
  const db = database(t);
  const modules = createModules(db);
  assert.equal(modules.manifest, manifest);
  assert.equal(manifest.manifestVersion, 1);
  assert.equal(manifest.apiVersion, MODULE_API_VERSION);
  assert.deepEqual(manifest.coreActions, { balance: 'query' });
  assert.deepEqual(Object.keys(manifest.modules), ['housing', 'businesses', 'missions']);
  assert.equal(manifest.modules.businesses.actions['businesses.goods'], 'query');
  assert.throws(() => { manifest.modules.businesses.actions['businesses.goods'] = 'command'; }, TypeError);
  assert.equal(modules.isQuery('balance'), false);
  assert.equal(modules.isQuery('housing.list'), false);
  assert.throws(() => modules.execute('fixture-player', 'balance'), { code: 'MODULE_DISABLED' });
  assert.deepEqual(tables(db), []);
});

test('query classification follows active declarations and queries require no writes', (t) => {
  const db = database(t);
  const { createModules: open } = createModuleRegistry([fixture(), dependent()]);
  const modules = open(db, ['fixture']);
  assert.equal(modules.isQuery('balance'), true);
  assert.equal(modules.isQuery('fixture.read'), true);
  assert.equal(modules.isQuery('fixture.list'), false);
  assert.equal(modules.isQuery('fixture.unknown'), false);
  assert.equal(modules.isQuery(null), false);
  db.exec('PRAGMA query_only = ON');
  assert.deepEqual(modules.execute('fixture-player', 'balance'), { balance: 1000 });
  assert.deepEqual(modules.execute('fixture-player', 'fixture.read'), []);
  assert.throws(() => modules.execute('fixture-player', 'fixture.unknown'), { code: 'UNKNOWN_ACTION' });
  assert.deepEqual(db.prepare('SELECT player_id FROM balances').all(), []);
  db.exec('PRAGMA query_only = OFF');

  db.exec('BEGIN IMMEDIATE');
  assert.deepEqual(modules.execute('fixture-player', 'fixture.list', { value: 'sample' }), { value: 'sample' });
  db.exec('COMMIT');
  assert.deepEqual(modules.execute('fixture-player', 'fixture.read'), [{ value: 'sample' }]);
  assert.equal(db.prepare('SELECT player_id FROM balances').get().player_id, 'fixture-player');
});

test('all current prototype queries work on a query-only connection after startup', (t) => {
  const db = database(t);
  const modules = createModules(db, Object.keys(manifest.modules));
  db.exec('PRAGMA query_only = ON');
  for (const [action, result] of [
    ['balance', { balance: 1000 }],
    ['housing.list', { properties: [] }],
    ['businesses.list', { businesses: [] }],
    ['businesses.goods', { goods: [] }],
    ['missions.list', { missions: [] }],
  ]) {
    assert.equal(modules.isQuery(action), true, action);
    assert.deepEqual(modules.execute('fixture-player', action), result);
  }
  assert.deepEqual(db.prepare('SELECT player_id FROM balances').all(), []);
});

test('invalid API versions, names, actions, dependencies and migration sequences fail validation', () => {
  assert.throws(() => createModuleRegistry([fixture({ apiVersion: MODULE_API_VERSION + 1 })]),
    /fixture.*unsupported API version/);
  assert.throws(() => createModuleRegistry([fixture(), fixture()]), /Duplicate module "fixture"/);
  assert.throws(() => createModuleRegistry([fixture({ name: 'bad.name' })]), /Invalid module name/);
  assert.throws(() => createModuleRegistry([fixture({ actions: { 'other.read': 'query' } })]), /invalid action/);
  assert.throws(() => createModuleRegistry([fixture({ actions: { 'fixture.read': 'read' } })]), /invalid action/);
  assert.throws(() => createModuleRegistry([dependent()]), /unregistered module "fixture"/);
  assert.throws(() => createModuleRegistry([dependent(), fixture({ dependencies: ['dependent'] })]),
    /dependency cycle/);
  assert.throws(() => createModuleRegistry([fixture({ migrations: [{ version: 2, sql: ['SELECT 1'] }] })]),
    /invalid migration 1/);
});

test('startup requires explicit dependencies and initializes them first', (t) => {
  const db = database(t);
  const { createModules: open } = createModuleRegistry([dependent(), fixture()]);
  assert.throws(() => open(db, ['missing']), /Invalid enabled modules/);
  assert.throws(() => open(db, ['dependent']), /dependent.*requires enabled module "fixture"/);
  assert.deepEqual(tables(db), []);
  open(db, ['dependent', 'fixture']);
  assert.deepEqual(versions(db), [['dependent', 1], ['fixture', 1]]);
});

test('upgrades run pending migrations once and disabled modules retain data', (t) => {
  const db = database(t);
  const first = fixture();
  const { createModules: openFirst } = createModuleRegistry([first]);
  openFirst(db, ['fixture']);
  db.exec("INSERT INTO fixture_values VALUES ('existing')");
  openFirst(db);
  assert.deepEqual(versions(db), [['fixture', 1]]);

  const second = fixture({
    schemaVersion: 2,
    migrations: [
      ...first.migrations,
      { version: 2, sql: ["ALTER TABLE fixture_values ADD COLUMN marker TEXT NOT NULL DEFAULT 'v2'"] },
    ],
  });
  const { createModules: openSecond } = createModuleRegistry([second]);
  openSecond(db, ['fixture']);
  const modules = openSecond(db, ['fixture']);
  assert.deepEqual(modules.execute('fixture-player', 'fixture.read'), [{ value: 'existing' }]);
  assert.equal(db.prepare('SELECT marker FROM fixture_values').get().marker, 'v2');
  assert.deepEqual(versions(db), [['fixture', 2]]);
  assert.throws(() => openFirst(db, ['fixture']), /fixture.*unsupported installed schema version 2/);
  assert.deepEqual(versions(db), [['fixture', 2]]);
});

test('a failing migration rolls back prior changes across all enabled modules and can be retried', (t) => {
  const db = database(t);
  const original = fixture();
  createModuleRegistry([original]).createModules(db, ['fixture']);
  db.exec("INSERT INTO fixture_values VALUES ('existing')");
  const upgraded = fixture({
    schemaVersion: 2,
    migrations: [...original.migrations, { version: 2, sql: ["INSERT INTO fixture_values VALUES ('new')"] }],
  });
  const broken = dependent({
    migrations: [{
      version: 1,
      sql: ['CREATE TABLE dependent_values (value TEXT); INSERT INTO missing_table VALUES (1)'],
    }],
  });

  const { createModules: openBroken } = createModuleRegistry([broken, upgraded]);
  assert.throws(() => openBroken(db, ['dependent', 'fixture']), /dependent.*migration 1 failed/);
  assert.ok(!tables(db).includes('dependent_values'));
  assert.deepEqual(versions(db), [['fixture', 1]]);
  assert.deepEqual(db.prepare('SELECT value FROM fixture_values').all().map(({ value }) => value), ['existing']);

  createModuleRegistry([dependent(), upgraded]).createModules(db, ['dependent', 'fixture']);
  assert.deepEqual(versions(db), [['dependent', 1], ['fixture', 2]]);
  assert.equal(db.prepare('SELECT count(*) AS total FROM dependent_values').get().total, 2);
});

test('migration scripts cannot commit or attach databases outside the startup transaction', (t) => {
  const db = database(t);
  for (const unsafe of ['COMMIT', "ATTACH ':memory:' AS other"]) {
    const invalid = fixture({
      migrations: [{ version: 1, sql: [`CREATE TABLE fixture_values (value TEXT); ${unsafe};`] }],
    });
    const { createModules: open } = createModuleRegistry([invalid]);
    assert.throws(() => open(db, ['fixture']), /fixture.*migration 1 failed.*Unsupported migration statement/);
    assert.deepEqual(tables(db), []);
  }
});

test('a failed handler factory rolls back first startup', (t) => {
  const db = database(t);
  const { createModules: open } = createModuleRegistry([fixture({ create: () => null })]);
  assert.throws(() => open(db, ['fixture']), /fixture.*invalid handler/);
  assert.deepEqual(tables(db), []);
});

test('first versioned startup adopts existing prototype tables and balances', (t) => {
  const db = database(t);
  db.exec(`
    CREATE TABLE balances (player_id TEXT PRIMARY KEY, balance INTEGER NOT NULL CHECK(balance >= 0));
    CREATE TABLE module_housing (property_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL);
    INSERT INTO balances VALUES ('original-player', 800);
    INSERT INTO module_housing VALUES ('existing-id', 'original-player');
  `);
  const modules = createModules(db, ['housing']);
  assert.deepEqual(modules.execute('original-player', 'balance'), { balance: 800 });
  assert.deepEqual(modules.execute('new-player', 'housing.list'), {
    properties: [{ propertyId: 'existing-id', ownerId: 'original-player' }],
  });
  assert.deepEqual(versions(db), [['housing', 1]]);
});
