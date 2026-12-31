import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const stockHash = '218a7786af94556c82222802c15ab1b8a148a9a87172601f4c736ec42eec828b';
const stockPath = new URL('../.local/unpacker/scripts/scripts/item_backpack.script', import.meta.url);
const driverPath = new URL('./stash-probe.script', import.meta.url);
const runPattern = /^[A-Za-z0-9_-]{1,48}$/;
const reportLimit = 4096;

export function stashOverlay({ stock = readFileSync(stockPath) } = {}) {
  const script = Buffer.from(stock).toString('latin1');
  const normalized = script.replaceAll('\r\n', '\n');
  if (createHash('sha256').update(normalized, 'latin1').digest('hex') !== stockHash)
    throw Error('Stash probe requires the verified Anomaly 1.5.3 item_backpack.script');
  const patched = script.replace(
    /^(\t+)alife_release\(backpack\)(\r?\n)/m,
    '$1zonem_stash_probe.capture_placement("equipped", backpack, se_obj)$2$1alife_release(backpack)$2',
  ).replace(
    /^(\t+)alife_release_id\(self\.id\)(\r?\n)/m,
    '$1zonem_stash_probe.capture_placement("named", level.object_by_id(self.id), se_obj)$2$1alife_release_id(self.id)$2',
  );
  const hooks = patched.match(/zonem_stash_probe\.capture_placement/g) ?? [];
  if (hooks.length !== 2) throw Error('Could not locate the two stock backpack release hooks');
  return new Map([
    ['item_backpack.script', Buffer.from(patched, 'latin1')],
    ['zonem_stash_probe.script', readFileSync(driverPath)],
  ]);
}

function directory(path) {
  try {
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Expected a real directory at ' + path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    mkdirSync(path);
  }
  return path;
}

function stageScripts(root, overlay) {
  const scripts = directory(join(directory(join(root, 'gamedata')), 'scripts'));
  const candidates = [...overlay].map(([name, bytes]) => [join(scripts, name), bytes]);
  for (const [path] of candidates) {
    if (lstatSync(path, { throwIfNoEntry: false })) throw Error('Refusing to overwrite ' + path);
  }
  const staged = [];
  function remove() {
    for (const [path, bytes] of staged) {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat?.isFile() && readFileSync(path).equals(bytes)) unlinkSync(path);
    }
  }
  try {
    for (const [path, bytes] of candidates) {
      writeFileSync(path, bytes, { flag: 'wx' });
      staged.push([path, bytes]);
    }
    return remove;
  } catch (error) {
    remove();
    throw error;
  }
}

export function stageDisposableStashProbe(root, { disposable, stock } = {}) {
  const target = resolve(root);
  if (disposable !== true || !existsSync(join(target, 'fsgame.ltx')) || !existsSync(join(target, 'db')))
    throw Error('Provide an explicitly designated disposable game root');
  directory(target);
  return stageScripts(target, stashOverlay({ stock }));
}

function id(value, max = 65_534) {
  if (!/^(0|[1-9]\d*)$/.test(value) || Number(value) > max) throw Error('Invalid numeric stash evidence');
  return Number(value);
}

export function parseStashReport(raw, run) {
  if (typeof run !== 'string' || !runPattern.test(run) || Buffer.byteLength(raw) > reportLimit)
    throw Error('Invalid stash probe report');
  const lines = raw.split('\n');
  if (lines.pop() !== '' || lines.pop() !== 'END') throw Error('Incomplete stash probe report');
  const header = lines.shift()?.split(' ');
  if (header?.length !== 4 || header[0] !== 'STASH1' || header[1] !== run || !/^[a-z0-9_]+$/.test(header[3]))
    throw Error('Unexpected stash probe generation or map');
  const actorNativeId = id(header[2]);
  const level = header[3];
  const result = lines.pop()?.split(' ');
  if (result?.length !== 2 || result[0] !== 'RESULT') throw Error('Invalid stash probe result');
  if (result[1] !== 'passed') throw Error('Stash probe ' + result[1] + '\n' + raw);

  function row(key, fields) {
    const fieldsRead = lines.shift()?.split(' ');
    if (fieldsRead?.length !== fields + 1 || fieldsRead.shift() !== key) throw Error('Expected stash evidence ' + key);
    return fieldsRead;
  }

  const [fixture, section] = row('FIXTURE', 2);
  const itemNativeId = id(fixture);
  if (section !== 'bandage' || itemNativeId === actorNativeId) throw Error('Unexpected stash probe fixture');

  function placement(path) {
    const [kind, box, bag, map, gameVertex, levelVertex] = row('PLACED', 6);
    if (kind !== path || map !== level) throw Error('Stash placement path or level changed');
    const nativeId = id(box);
    const bagNativeId = id(bag);
    if (new Set([nativeId, bagNativeId, actorNativeId, itemNativeId]).size !== 4)
      throw Error('Conflicting native placement IDs');
    return { nativeId, bagNativeId, level, gameVertex: id(gameVertex), levelVertex: id(levelVertex, 4_294_967_294) };
  }

  function move(direction, boxId) {
    const [verb, box, item, itemSection] = row('MOVED', 4);
    if (verb !== direction || id(box) !== boxId || id(item) !== itemNativeId || itemSection !== section)
      throw Error('Mismatched stock inventory move');
    return { direction, boxNativeId: boxId, itemNativeId, section };
  }

  function contents(path, boxId) {
    const [kind, box, item, itemSection, count] = row('CONTENTS', 5);
    if (kind !== path || id(box) !== boxId || id(item) !== itemNativeId || itemSection !== section || id(count, 512) < 1)
      throw Error('Mismatched stock stash contents');
    return { itemNativeId, section, onlineEntries: id(count, 512) };
  }

  const named = placement('named');
  const [menu, menuBox] = row('MENU', 2);
  if (menu !== 'lua_stock' || id(menuBox) !== named.nativeId) throw Error('Wrong stock menu target');
  const deposit = move('deposit', named.nativeId);
  named.contents = contents('named', named.nativeId);
  const withdrawal = move('withdraw', named.nativeId);
  const [absentBox, absentItem, finalOwner] = row('ABSENT', 3);
  if (id(absentBox) !== named.nativeId || id(absentItem) !== itemNativeId || id(finalOwner) !== actorNativeId)
    throw Error('Missing post-withdrawal ownership evidence');
  const [trigger, triggerBag] = row('TRIGGER', 2).map((value) => id(value));
  const equipped = placement('equipped');
  if (equipped.nativeId === named.nativeId || triggerBag !== equipped.bagNativeId
      || [actorNativeId, itemNativeId, triggerBag, named.nativeId, equipped.nativeId].includes(trigger))
    throw Error('Conflicting equipped backpack evidence');
  equipped.contents = contents('equipped', equipped.nativeId);
  equipped.triggerNativeId = trigger;
  if (lines.length !== 0) throw Error('Unexpected stash evidence');
  return { run, actorNativeId, level, itemNativeId, section, menu, named, equipped, deposit, withdrawal };
}

export async function runStashProbe(directoryPath, { signal, timeout = 70_000, run = randomUUID() } = {}) {
  if (typeof run !== 'string' || !runPattern.test(run)) throw Error('Invalid stash probe generation');
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120_000) throw Error('Invalid stash probe timeout');
  signal?.throwIfAborted();
  if (!existsSync(join(directoryPath, 'test.flag'))) throw Error('The disposable client requires test.flag');

  const request = join(directoryPath, 'stash-probe.request');
  const report = join(directoryPath, 'stash-probe-' + run + '.txt');
  const command = 'STASH1 ' + run + '\n';
  if (lstatSync(report, { throwIfNoEntry: false })) throw Error('Stash probe report already exists');
  writeFileSync(request, command, { flag: 'wx' });
  const deadline = Date.now() + timeout;
  try {
    while (Date.now() < deadline) {
      if (!existsSync(join(directoryPath, 'test.flag'))) throw Error('The client removed test.flag');
      try {
        const text=readFileSync(report,'utf8');
        if(text.endsWith('END\n'))return parseStashReport(text, run);
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'EBUSY') throw error;
      }
      await sleep(100, undefined, { signal });
    }
    throw Error('Timed out waiting for stash probe ' + run);
  } finally {
    try {
      if (readFileSync(request, 'utf8') === command) unlinkSync(request);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { output: { type: 'string' }, mailbox: { type: 'string' }, stock: { type: 'string' } },
  });
  if (positionals[0] === 'overlay' && positionals.length === 1 && values.output) {
    const overlay = stashOverlay({ stock: values.stock && readFileSync(values.stock) });
    const output = resolve(values.output);
    mkdirSync(output);
    stageScripts(output, overlay);
    console.log(output);
  } else if (positionals[0] === 'run' && positionals.length === 1 && values.mailbox) {
    console.log(JSON.stringify(await runStashProbe(resolve(values.mailbox)), null, 2));
  } else {
    throw Error('Use overlay --output NEW_DIRECTORY or run --mailbox DISPOSABLE_CLIENT_MAILBOX');
  }
}
