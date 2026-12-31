import { createModule as createHousing } from './housing.mjs';
import { createModule as createBusinesses } from './businesses.mjs';
import { createModule as createMissions } from './missions.mjs';

export const MODULE_API_VERSION = 1;
export const MODULE_EVENT_VERSION = 1;
const MANIFEST_VERSION = 1;
const INITIAL_BALANCE = 1000;
const MAX_BALANCE = 1_000_000_000;
const MODULE_NAME = /^[a-z]+$/;
const ACTION_NAME = /^[a-z]+(?:\.[a-z]+)+$/;
const MIGRATION_STATEMENT = /^(?:CREATE\s+(?:TABLE|(?:UNIQUE\s+)?INDEX)|ALTER\s+TABLE|DROP\s+(?:TABLE|INDEX)|INSERT|UPDATE|DELETE)\b/i;
const CORE_ACTIONS = Object.freeze({ balance: 'query' });

const fail = (code) => {
  const error = new Error(code);
  error.code = code;
  throw error;
};
const identifier = (value) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(value)) fail('INVALID_ARGUMENT');
  return value;
};
const integer = (value, min, max) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail('INVALID_ARGUMENT');
  return value;
};

function prototype(name, actions, factory) {
  // The original factories declare their schema before constructing the handler.
  // Reuse those declarations as migration 1, then bind handlers without running DDL.
  const sql = [];
  factory({ db: { exec: (script) => sql.push(script) } });
  const migration = { version: 1, sql };
  return {
    name,
    apiVersion: MODULE_API_VERSION,
    schemaVersion: 1,
    dependencies: [],
    actions,
    migrations: [migration],
    create: (context) => factory({ ...context, db: { exec() {} } }),
  };
}

function validateDefinition(definition) {
  const { name, apiVersion, schemaVersion, dependencies, actions, migrations, create } = definition ?? {};
  if (typeof name !== 'string' || !MODULE_NAME.test(name)) throw new Error('Invalid module name');
  if (apiVersion !== MODULE_API_VERSION)
    throw new Error(`Module "${name}" has unsupported API version ${apiVersion} (expected ${MODULE_API_VERSION})`);

  if (
    !Array.isArray(dependencies) ||
    [...dependencies].some((dependency) => typeof dependency !== 'string' || !MODULE_NAME.test(dependency)) ||
    new Set(dependencies).size !== dependencies.length
  )
    throw new Error(`Module "${name}" has invalid dependencies`);

  if (!actions || Object.getPrototypeOf(actions) !== Object.prototype)
    throw new Error(`Module "${name}" has invalid actions`);
  for (const [action, kind] of Object.entries(actions)) {
    if (
      !action.startsWith(`${name}.`) ||
      action.length > 48 ||
      !ACTION_NAME.test(action) ||
      (kind !== 'query' && kind !== 'command')
    )
      throw new Error(`Module "${name}" has invalid action "${action}"`);
  }

  if (
    !Number.isSafeInteger(schemaVersion) ||
    schemaVersion < 0 ||
    !Array.isArray(migrations) ||
    migrations.length !== schemaVersion
  )
    throw new Error(`Module "${name}" has invalid schema version or migrations`);
  const steps = Array.from(migrations, (migration, index) => {
    if (
      migration?.version !== index + 1 ||
      !Array.isArray(migration.sql) ||
      migration.sql.length === 0 ||
      [...migration.sql].some((sql) => typeof sql !== 'string' || !sql.trim() || sql.includes('\0'))
    )
      throw new Error(`Module "${name}" has invalid migration ${index + 1}`);
    return { version: migration.version, sql: [...migration.sql] };
  });
  if (typeof create !== 'function') throw new Error(`Module "${name}" has no handler factory`);

  const { configVersion = 0, validateConfig, onEvent } = definition;
  if (!Number.isSafeInteger(configVersion) || configVersion < 0 ||
      (configVersion ? typeof validateConfig !== 'function' : validateConfig !== undefined))
    throw Error(`Module "${name}" has invalid configuration contract`);
  if (onEvent !== undefined && (typeof onEvent !== 'function' || onEvent.constructor.name === 'AsyncFunction'))
    throw Error(`Module "${name}" requires a synchronous event handler`);
  const metadata = Object.freeze({
    name,
    apiVersion,
    configVersion,
    schemaVersion,
    dependencies: Object.freeze([...dependencies]),
    actions: Object.freeze({ ...actions }),
  });
  return { metadata, migrations: steps, create, validateConfig, onEvent };
}

function immutableConfig(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value))
    return value;
  if (Array.isArray(value)) return Object.freeze(value.map(immutableConfig));
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
    throw Error('Expected JSON module settings');
  return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, v]) => [key, immutableConfig(v)])));
}

function dependencyOrder(registry) {
  const visiting = new Set();
  const visited = new Set();
  const ordered = [];
  function visit(name) {
    if (visiting.has(name)) throw new Error(`Module dependency cycle at "${name}"`);
    if (visited.has(name)) return;
    const definition = registry.get(name);
    visiting.add(name);
    for (const dependency of definition.metadata.dependencies) {
      if (!registry.has(dependency))
        throw new Error(`Module "${name}" requires unregistered module "${dependency}"`);
      visit(dependency);
    }
    visiting.delete(name);
    visited.add(name);
    ordered.push(definition);
  }
  for (const name of registry.keys()) visit(name);
  return ordered;
}

function runMigration(db, script) {
  let remaining = script.trim();
  while (remaining) {
    if (!MIGRATION_STATEMENT.test(remaining))
      throw new Error('Unsupported migration statement');
    const statement = db.prepare(remaining);
    const sql = statement.sourceSQL;
    if (/\bROLLBACK\b/i.test(sql)) throw new Error('Unsupported ROLLBACK in migration statement');
    statement.run();
    remaining = remaining.slice(sql.length).trimStart();
  }
}

function initialize(db, definitions) {
  if (definitions.length === 0) return new Map();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS balances (
        player_id TEXT PRIMARY KEY,
        balance INTEGER NOT NULL CHECK(balance >= 0)
      );
      CREATE TABLE IF NOT EXISTS module_schema_versions (
        module_name TEXT PRIMARY KEY,
        version INTEGER NOT NULL CHECK(version >= 0)
      );
    `);
    const readVersion = db.prepare('SELECT version FROM module_schema_versions WHERE module_name = ?');
    const saveVersion = db.prepare(`
      INSERT INTO module_schema_versions (module_name, version) VALUES (?, ?)
      ON CONFLICT(module_name) DO UPDATE SET version = excluded.version
    `);
    const pending = definitions.map(({ metadata, migrations }) => {
      const version = readVersion.get(metadata.name)?.version ?? 0;
      if (!Number.isSafeInteger(version) || version < 0 || version > metadata.schemaVersion)
        throw new Error(`Module "${metadata.name}" has unsupported installed schema version ${version}`);
      return { name: metadata.name, migrations: migrations.slice(version) };
    });
    for (const { name, migrations } of pending) {
      for (const migration of migrations) {
        try {
          for (const script of migration.sql) runMigration(db, script);
          saveVersion.run(name, migration.version);
        } catch (error) {
          throw new Error(`Module "${name}" migration ${migration.version} failed: ${error.message}`, {
            cause: error,
          });
        }
      }
    }
    const handlers = new Map();
    for (const { metadata, create, context } of definitions) {
      const handler = create(context);
      if (typeof handler !== 'function') throw new Error(`Module "${metadata.name}" returned an invalid handler`);
      handlers.set(metadata.name, handler);
    }
    db.exec('COMMIT');
    return handlers;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], error.message);
    }
    throw error;
  }
}

/** Build a registry from trusted server-side definitions. */
export function createModuleRegistry(definitions) {
  if (!Array.isArray(definitions)) throw new Error('Invalid module definitions');
  const registry = new Map();
  for (const definition of definitions) {
    const entry = validateDefinition(definition);
    const { name } = entry.metadata;
    if (registry.has(name)) throw new Error(`Duplicate module "${name}"`);
    registry.set(name, entry);
  }
  const ordered = dependencyOrder(registry);
  const manifest = Object.freeze({
    manifestVersion: MANIFEST_VERSION,
    eventVersion: MODULE_EVENT_VERSION,
    apiVersion: MODULE_API_VERSION,
    coreActions: CORE_ACTIONS,
    modules: Object.freeze(Object.fromEntries([...registry].map(([name, entry]) => [name, entry.metadata]))),
  });

  /** Call at startup. The caller owns the transaction surrounding execute() commands. */
  function createModules(db, enabled = [], settings = {}) {
    if (!Array.isArray(enabled) || [...enabled].some((name) => !registry.has(name)))
      throw new Error('Invalid enabled modules');
    const active = new Set(enabled);
    if (!settings || typeof settings !== 'object' || Object.getPrototypeOf(settings) !== Object.prototype ||
        Object.keys(settings).some((name) => !active.has(name)))
      throw Error('Settings require an enabled module');
    const selected = ordered.filter(({ metadata }) => active.has(metadata.name));
    const actions = new Map();
    if (selected.length) actions.set('balance', CORE_ACTIONS.balance);
    for (const { metadata } of selected) {
      for (const dependency of metadata.dependencies) {
        if (!active.has(dependency))
          throw new Error(`Module "${metadata.name}" requires enabled module "${dependency}"`);
      }
      for (const [action, kind] of Object.entries(metadata.actions)) actions.set(action, kind);
    }

    const run = (sql, ...params) => db.prepare(sql).run(...params);
    const get = (sql, ...params) => db.prepare(sql).get(...params);
    const all = (sql, ...params) => db.prepare(sql).all(...params).map((row) => ({ ...row }));
    const ensure = (id) =>
      run('INSERT OR IGNORE INTO balances (player_id, balance) VALUES (?, ?)', id, INITIAL_BALANCE);
    const debit = (id, amount) => {
      if (!run(
        'UPDATE balances SET balance = balance - ? WHERE player_id = ? AND balance >= ?', amount, id, amount,
      ).changes) fail('INSUFFICIENT_FUNDS');
    };
    const credit = (id, amount) => {
      if (!run(
        'UPDATE balances SET balance = balance + ? WHERE player_id = ? AND balance <= ?',
        amount, id, MAX_BALANCE - amount,
      ).changes) fail('BALANCE_LIMIT');
    };
    const instances = selected.map((entry) => {
      const { name, configVersion } = entry.metadata;
      let config;
      if (configVersion) {
        const input = Object.hasOwn(settings, name) && settings[name];
        if (!input || input.version !== configVersion || !input.values || typeof input.values !== 'object' ||
            Array.isArray(input.values) || Object.keys(input).some((key) => !['version', 'values'].includes(key)))
          throw Error(`Module "${name}" requires configuration version ${configVersion}`);
        config = immutableConfig(input.values);
        if (entry.validateConfig(config) !== true) throw Error(`Invalid settings for module "${name}"`);
      } else if (Object.hasOwn(settings, name)) {
        throw Error(`Module "${name}" takes no settings`);
      }
      const context = Object.freeze({ run, get, all, fail, identifier, integer, debit, credit, config });
      return { ...entry, context };
    });
    const handlers = initialize(db, instances);
    const observers = instances.filter(({ onEvent }) => onEvent);
    function notify(type, fields, report = () => {}) {
      if (!observers.length) return;
      const event = Object.freeze({ ...fields, type, version: MODULE_EVENT_VERSION });
      for (const { metadata, onEvent, context } of observers) {
        try {
          db.exec('BEGIN IMMEDIATE');
          const result = onEvent(context, event);
          if (result?.then) {
            Promise.resolve(result).catch(() => {});
            throw Error('Asynchronous event handler');
          }
          db.exec('COMMIT');
        } catch {
          if (db.isTransaction) db.exec('ROLLBACK');
          report(metadata.name);
        }
      }
    }

    function isQuery(action) {
      return actions.get(action) === 'query';
    }

    function execute(playerId, action, args = {}) {
      if (
        typeof playerId !== 'string' ||
        !/^[\x21-\x7e]{1,128}$/.test(playerId) ||
        typeof action !== 'string' ||
        !args ||
        typeof args !== 'object' ||
        Array.isArray(args)
      )
        fail('INVALID_ARGUMENT');

      if (action === 'balance') {
        if (!actions.has(action)) fail('MODULE_DISABLED');
        return {
          balance: get('SELECT balance FROM balances WHERE player_id = ?', playerId)?.balance ?? INITIAL_BALANCE,
        };
      }

      const handler = handlers.get(action.split('.')[0]);
      if (!handler) fail('MODULE_DISABLED');
      const kind = actions.get(action);
      if (!kind) fail('UNKNOWN_ACTION');
      if (kind === 'command') ensure(playerId);
      return handler(playerId, action, args);
    }

    return { execute, isQuery, manifest, notify };
  }

  return { createModules, manifest };
}

const builtins = [
  prototype('housing', {
    'housing.list': 'query',
    'housing.buy': 'command',
  }, createHousing),
  prototype('businesses', {
    'businesses.list': 'query',
    'businesses.goods': 'query',
    'businesses.buy': 'command',
    'businesses.stock': 'command',
    'businesses.price': 'command',
    'businesses.trade': 'command',
  }, createBusinesses),
  prototype('missions', {
    'missions.list': 'query',
    'missions.post': 'command',
    'missions.accept': 'command',
    'missions.confirm': 'command',
    'missions.cancel': 'command',
  }, createMissions),
];

export function createServerRegistry(extensions = []) {
  if (!Array.isArray(extensions)) throw Error('Expected an array of trusted server modules');
  return createModuleRegistry([...builtins, ...extensions]);
}

export const { createModules, manifest } = createServerRegistry();
