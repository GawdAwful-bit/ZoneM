import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { stashOverlay } from './stash-probe.mjs';

const stockPath = new URL('../.local/unpacker/scripts/scripts/item_backpack.script', import.meta.url);
const hookPath = new URL('./stash-client.script', import.meta.url);
const replyAdapter = new URL('../client/gamedata/scripts/zonem_stash.script', import.meta.url);
const sceneScript = new URL('../client/gamedata/scripts/zonem.script', import.meta.url);
const runId = /^[0-9a-f]{32}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const nativeName = /^[A-Za-z0-9_.-]{1,96}$/;
const levelId = /^[a-z0-9_]{1,64}$/;
const nativeId = (value) => Number.isInteger(value) && value >= 0 && value <= 65534;
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });

export function stashClientOverlay(stock = readFileSync(stockPath)) {
  stashOverlay({ stock }); // Use the existing pinned Anomaly script verification.
  const source = Buffer.from(stock).toString('latin1');
  const accept = /^(function UICreateStash:OnAccept\(\))(\r?\n)(\tlocal se_obj = alife_create\("inv_backpack",)/m;
  if (!accept.test(source)) throw Error('Cannot locate the stock named stash accept handler');
  const overlay = source.replace(accept,
    '$1$2\tif zonem_stash_client and zonem_stash_client.intercept and zonem_stash_client.intercept(self) then return end$2$3');
  return new Map([
    ['item_backpack.script', Buffer.from(overlay, 'latin1')],
    ['zonem_stash_client.script', readFileSync(hookPath)],
  ]);
}

function splice(source, anchor, replacement) {
  if ([...source.matchAll(new RegExp(anchor.source, anchor.flags + 'g'))].length !== 1)
    throw Error('Cannot locate the unique stash transport integration point');
  return source.replace(anchor, replacement);
}

// Return overlay bytes for a separately staged disposable launcher/Game pair.
// The launcher verifies zonem.script against its payload, so stage both copies.
export function stashClientTransportOverlay({ stock = readFileSync(stockPath), scene = readFileSync(sceneScript) } = {}) {
  stashOverlay({ stock });
  let backpack = Buffer.from(stock).toString('latin1');
  backpack = splice(backpack,
    /^(\tkeep_items = utils_data\.collect_section\(ini_stash,"actor_backpack_keep_items",true\))(\r?\n)(end)$/m,
    '$1$2\tzonem_stash_client.start_transport()$2$3');
  backpack = splice(backpack, /^(function UICreateStash:OnAccept\(\))(\r?\n)/m,
    '$1$2\tif zonem_stash_client.transport_blocked() then self:Close(); return end$2');
  backpack = splice(backpack, /^(function actor_on_item_use\(obj\))(\r?\n)/m,
    '$1$2\tif zonem_stash_client.transport_blocked() and obj and obj:section() == "itm_actor_backpack" then return end$2');
  let client = Buffer.from(scene).toString('latin1');
  client = splice(client,
    /^(local function native_step\(lvl,now\))(\r?\n)(    if not supported_level\(lvl\) or not refreshed or read_file\('link\.txt',32\)~='online' then)(\r?\n)/m,
    "$1$2$3$4        if read_file('link.txt',32)~='online' then zonem_stash_client.transport_offline() end$4");
  client = splice(client, /^(    local f=io\.open\(path\('native\.txt'\),'wb'\))(\r?\n)/m,
    '    zonem_stash_client.transport_append(lines,data,lvl)$2$1$2');
  return new Map([
    ['item_backpack.script', Buffer.from(backpack, 'latin1')],
    ['zonem.script', Buffer.from(client, 'latin1')],
    ['zonem_stash.script', readFileSync(replyAdapter)],
    ['zonem_stash_client.script', readFileSync(hookPath)],
  ]);
}

function directory(path, create = false) {
  if (!entry(path) && create) mkdirSync(path);
  if (!entry(path)?.isDirectory()) throw Error('Expected a physical directory: ' + path);
  return path;
}

function scripts(game, disposable, create) {
  if (disposable !== true) throw Error('Use an explicitly designated disposable game');
  const root = realpathSync(directory(resolve(game)));
  if (!entry(join(root, 'fsgame.ltx'))?.isFile() || !entry(join(root, 'db'))?.isDirectory())
    throw Error('Expected a disposable Anomaly game root');
  return realpathSync(directory(join(directory(join(root, 'gamedata'), create), 'scripts'), create));
}

function removeOwned(path, bytes) {
  if (entry(path)?.isFile() && readFileSync(path).equals(bytes)) unlinkSync(path);
}

export function stageDisposableStashClient(game, { disposable, stock } = {}) {
  const overlay = stashClientOverlay(stock);
  const root = scripts(game, disposable, true);
  const candidates = [...overlay].map(([name, bytes]) => [join(root, name), bytes]);
  for (const [path] of candidates) if (entry(path)) throw Error('Refusing to overwrite ' + path);
  const staged = [];
  const cleanup = () => {
    if (realpathSync(root) !== root) throw Error('Stash overlay directory changed');
    for (const [path, bytes] of staged) removeOwned(path, bytes);
  };
  try {
    for (const [path, bytes] of candidates) {
      writeFileSync(path, bytes, { flag: 'wx' });
      staged.push([path, bytes]);
    }
    return cleanup;
  } catch (error) {
    cleanup();
    throw error;
  }
}

export function unstageDisposableStashClient(game, { disposable, stock } = {}) {
  const root = scripts(game, disposable, false);
  for (const [name, bytes] of stashClientOverlay(stock)) removeOwned(join(root, name), bytes);
}

export function parseStashClientReport(raw, run) {
  if (!matches(runId, run) || typeof raw !== 'string' || raw.length > 512)
    throw Error('Invalid stash client report');
  const [header, result, end, empty, ...extra] = raw.split('\n');
  if (header !== 'STASHCLIENT1 ' + run || end !== 'END' || empty !== '' || extra.length)
    throw Error('Invalid stash client report generation');
  if (/^DENIED (invalid-native-backpack|native-state-changed|native-readback-failed)$/.test(result))
    throw Error('Stash client denied: ' + result.slice(7));
  const [status, level, owner, bag, name, ...fields] = result.split(' ');
  if (status !== 'INTERCEPTED' || !matches(levelId, level) || !matches(nativeName, name) || fields.length ||
      !/^(0|[1-9][0-9]{0,4})$/.test(owner) || !nativeId(Number(owner)) ||
      !/^(0|[1-9][0-9]{0,4})$/.test(bag) || !nativeId(Number(bag)) || owner === bag)
    throw Error('Invalid stash client evidence');
  return { run, level, actorNativeId: Number(owner), bagNativeId: Number(bag), nativeName: name };
}

export function armStashClient(mailbox, { disposable, run = randomBytes(16).toString('hex') } = {}) {
  if (disposable !== true || !matches(runId, run)) throw Error('Use a disposable mailbox and a valid run');
  const root = realpathSync(directory(resolve(mailbox)));
  const request = join(root, 'stash-client.request');
  const report = join(root, `stash-client-${run}.txt`);
  const bytes = Buffer.from(`STASHCLIENT1 ${run}\n`);
  if (entry(report)) throw Error('Stash client report already exists');
  writeFileSync(request, bytes, { flag: 'wx' });

  function isArmed() {
    return entry(request)?.isFile() && readFileSync(request).equals(bytes);
  }

  async function wait({ signal, timeout = 120_000 } = {}) {
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 900_000) throw Error('Invalid stash client timeout');
    const deadline = performance.now() + timeout;
    while (performance.now() < deadline) {
      signal?.throwIfAborted();
      if (!isArmed()) throw Error('Stash client request was replaced or disarmed');
      try {
        const stat = entry(report);
        if (stat && (!stat.isFile() || stat.size > 512)) throw Error('Invalid stash client report file');
        if (stat) {
          const raw = readFileSync(report, 'utf8');
          if (raw.endsWith('END\n')) return parseStashClientReport(raw, run);
        }
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'EBUSY') throw error;
      }
      await sleep(80, undefined, { signal });
    }
    throw Error('Timed out waiting for the stock named stash dialog');
  }

  return { run, wait, close: () => removeOwned(request, bytes) };
}

export function armStashClientTransport(mailbox, { disposable, run = randomBytes(16).toString('hex') } = {}) {
  if (disposable !== true || !matches(runId, run)) throw Error('Use a disposable transport mailbox and a valid run');
  const path = join(realpathSync(directory(resolve(mailbox))), 'stash-client-transport.flag');
  const bytes = Buffer.from('STASHBRIDGE1 ' + run + '\n');
  writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
  return { run, close: () => removeOwned(path, bytes) };
}

// Evidence supplies local identity only. The caller supplies exclusive custody
// of an existing lot as determined by trusted reconciliation, never by Lua.
export function stashSceneIntent(evidence, custody) {
  if (!evidence || !matches(runId, evidence.run) || !matches(levelId, evidence.level) ||
      !nativeId(evidence.actorNativeId) || !nativeId(evidence.bagNativeId) ||
      evidence.actorNativeId === evidence.bagNativeId || !matches(nativeName, evidence.nativeName) ||
      custody?.exclusive !== true || !matches(uuid, custody.backpackId) ||
      !Number.isSafeInteger(custody.revision) || custody.revision < 0 ||
      !['run', 'level', 'actorNativeId', 'bagNativeId', 'nativeName'].every((key) => custody[key] === evidence[key]))
    throw Error('Stash interception does not establish custody of a tracked backpack');
  return { request: evidence.run, backpackId: custody.backpackId, revision: custody.revision };
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    game: { type: 'string' }, mailbox: { type: 'string' }, disposable: { type: 'boolean' }, stock: { type: 'string' },
  } });
  const [command] = positionals;
  if (positionals.length !== 1 || !values.disposable) throw Error('Use stage/unstage --game or run --mailbox with --disposable');
  if (['stage', 'unstage'].includes(command) && values.game) {
    const operation = command === 'stage' ? stageDisposableStashClient : unstageDisposableStashClient;
    operation(values.game, { disposable: true, stock: values.stock && readFileSync(values.stock) });
  } else if (command === 'run' && values.mailbox) {
    const probe = armStashClient(values.mailbox, { disposable: true });
    const control = new AbortController();
    const stop = () => control.abort();
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    console.log('Armed. Accept the stock Create Stash dialog on one owned backpack.');
    try { console.log(JSON.stringify(await probe.wait({ signal: control.signal }), null, 2)); }
    finally {
      probe.close();
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  } else throw Error('Use stage/unstage --game or run --mailbox with --disposable');
}
