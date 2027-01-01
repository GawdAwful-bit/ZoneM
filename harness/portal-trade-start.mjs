import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { backgroundGame } from './background-client.mjs';
import { prepareGame } from '../launcher/controller.mjs';
import { readEarnStock, sha256 } from './portal-earn-plan.mjs';
import { readGatedPortalBatch } from './portal-gated-batch-plan.mjs';
import { runNative } from './portal-gated-drive.mjs';

const local = fileURLToPath(new URL('../.local/', import.meta.url));
const routes = ['esc_space_restrictor_to_marsh_1', 'mar_space_restrictor_to_escape_1'];
const sections = ['wpn_pm', 'wpn_svt40', 'wpn_bm16'];
const stamp = /^[a-f0-9]{32}$/;
const menuHash = 'af131155ad33466de67d57f3e3f98edd00f627ff1cbffb476bc3f6d578919eec';
const startsHash = '6d03e44fdd83231ca5c55ca951f3ee333fa1542201536766e13c3030a729582a';
const mailbox = (dir, kind) => join(dir, `portal-trade-start-${kind}.txt`);
const entry = path => lstatSync(path, { throwIfNoEntry: false });

function need(ok, message) { if (!ok) throw Error(message); }

function pinned(path, expected) {
  const stat = entry(path);
  need(stat?.isFile() && stat.size <= 1024 * 1024, 'Expected a bounded stock startup asset');
  const bytes = readFileSync(path);
  need(sha256(bytes) === expected, `Stock digest mismatch for ${path}`);
  return bytes;
}

export function renderTradeStartMenu(stock, tag) {
  need(stamp.test(tag) && sha256(stock) === menuHash, 'Expected tagged pinned stock main menu');
  const menu = stock.toString('latin1');
  const begin = menu.indexOf('function main_menu:StartGame()');
  const end = menu.indexOf('\nend', begin);
  need(begin >= 0 && end > begin, 'Expected stock new-game dispatcher');
  const start = menu.slice(begin, end + 1);
  const handoff = /(\texec_console_cmd\("start server\(all\/single\/alife\/new\) client\(localhost\)"\)\r?\n)\texec_console_cmd\("main_menu off"\)\r?\n$/;
  need(handoff.test(start), 'Expected stock start and immediate menu close');
  // The adapter runs inside CDialogHolder::OnFrame. Closing synchronously
  // clears the holder's lists mid-update. The queued KERNEL:start already
  // closes the menu when CApplication handles it outside that traversal.
  const safeMenu = menu.slice(0, begin) + start.replace(handoff, '$1') + menu.slice(end + 1);
  const source = readFileSync(new URL('./portal-trade-start-menu.script', import.meta.url), 'utf8');
  return Buffer.concat([Buffer.from(safeMenu, 'latin1'), Buffer.from('\n' + source.replace('__TRADE_START_TAG__', tag), 'utf8')]);
}

export function stockMenuBoot(boot, options) {
  const launch = boot.indexOf('-start');
  need(launch >= 0 && boot.length === launch + 3 && boot[launch + 1] === 'server(all/single/alife/new)' &&
    boot[launch + 2] === 'client(localhost)', 'Expected the ZoneM worker new-game boot');
  const defaults = /^\[character_creation\]\r?\n(?:[^\[\r\n][^\r\n]*\r?\n)*/m;
  need(defaults.test(options), 'Expected temporary ZoneM character-creation defaults');
  return { args: boot.slice(0, launch), options: options.replace(defaults, '') };
}

function fields(line, tag) {
  need(stamp.test(tag) && typeof line === 'string' && line.length <= 256 && line.startsWith(tag + ' ') && /^\S+(?: \S+)*\n$/.test(line),
    'Invalid scoped fresh-start receipt');
  return line.slice(tag.length + 1, -1).split(' ');
}

function uint(value, maximum) {
  need(/^\d+$/.test(value ?? '') && Number(value) <= maximum, 'Invalid integer in fresh-start receipt');
  return Number(value);
}

function parseGear(values) {
  need(values.length === 6, 'Expected the three stock weapons');
  const gear = sections.map((section, i) => ({ section, id: uint(values[i * 2], 65534), condition: uint(values[i * 2 + 1], 8500) }));
  need(gear.every(({ condition }) => condition >= 7500 && condition % 100 === 0) &&
    new Set(gear.map(({ id }) => id)).size === sections.length,
    'Expected distinct stock weapons with 75–85 percent starter condition rolls');
  return gear;
}

export function parseTradeCreation(menuLine, actorLine, tag) {
  const menu = fields(menuLine, tag).join(' ');
  need(menu === 'stalker rookie_village st_diff_1 st_econ_1 1000 1000 0', 'Unexpected stock menu selection');
  const [actor, cash, ...gear] = fields(actorLine, tag);
  need(cash === '1000', 'Stock Stalker did not receive the normal starting money');
  return { faction: 'stalker', map: 'l01_escape', points: 1000, cash: Number(cash), actor: uint(actor, 65534), gear: parseGear(gear) };
}

export function parseTradeCheckpoint(line, tag, initial) {
  const [stem, actor, seller, distance, cash, ...weapons] = fields(line, tag);
  const pose = { actor: uint(actor, 65534), seller: uint(seller, 65534), distance: uint(distance, 3000), cash: uint(cash, 1000) };
  const gear = parseGear(weapons);
  need(stem === `zonem_l01_escape_${tag}` && pose.actor === initial.actor && pose.actor !== pose.seller && pose.cash === initial.cash &&
    gear.every(({ id, condition }, i) => id === initial.gear[i].id && condition === initial.gear[i].condition), 'Checkpoint actor or stock gear differs');
  return { stem, ...pose, gear };
}

const safeRead = path => {
  try {
    const info = entry(path);
    if (!info) return;
    need(info.isFile() && info.size <= 256, 'Unexpected fresh-start mailbox');
    const text = readFileSync(path, 'ascii');
    return text.endsWith('\n') ? text : undefined;
  } catch (error) {
    if (!['ENOENT', 'EBUSY', 'EACCES', 'EPERM'].includes(error.code)) throw error;
  }
};

async function waitFor(host, tag, signal, timeout, label, read) {
  const until = performance.now() + timeout;
  while (performance.now() < until) {
    signal.throwIfAborted();
    const error = safeRead(mailbox(host.dir, 'error'));
    if (error?.startsWith(tag + ' ')) throw Error(error.slice(tag.length + 1).trim());
    const result = read();
    if (result) return result;
    if (host.error || host.child.exitCode !== null || host.child.signalCode !== null) throw Error(`Native game ended before ${label}`, { cause: host.error });
    await delay(150, undefined, { signal });
  }
  throw Error(`Timed out waiting for ${label}`);
}

async function fingerprint(path) {
  const before = entry(path);
  need(before?.isFile() && before.size > 0 && before.size <= 512 * 1024 ** 2, 'Invalid native checkpoint file');
  const hash = createHash('sha256');
  let size = 0;
  for await (const bytes of createReadStream(path)) { size += bytes.length; hash.update(bytes); }
  const after = entry(path);
  need(after?.size === size && before.size === size && before.mtimeMs === after.mtimeMs && before.ino === after.ino,
    'Native checkpoint changed while hashing');
  return { size, sha256: hash.digest('hex') };
}

function startStockMenu(worker, tag, cleanupMenu) {
  const lock = join(worker, '.zonem-host.lock');
  const dir = join(worker, 'appdata', 'zonem');
  mkdirSync(dir, { recursive: true });
  closeSync(openSync(lock, 'wx', 0o600));
  let boot;
  let child;
  const restore = () => {
    try { boot?.restore(); }
    finally {
      try { cleanupMenu(); } finally { unlinkSync(lock); }
    }
  };
  try {
    boot = prepareGame(worker);
    const options = join(worker, 'gamedata', 'configs', 'axr_options.ltx');
    const adjusted = stockMenuBoot(boot.args, readFileSync(options, 'utf8'));
    writeFileSync(options, adjusted.options);
    writeFileSync(mailbox(dir, 'arm'), tag + '\n', { flag: 'wx' });
    child = spawn(join(worker, 'bin', 'AnomalyDX11.exe'), adjusted.args, { cwd: worker, windowsHide: true, stdio: 'ignore' });
  } catch (error) {
    restore();
    throw error;
  }
  const host = { child, dir, worker };
  let closed = false;
  const completion = new Promise(resolve => {
    child.once('error', error => { host.error = error; });
    child.once('close', () => { closed = true; resolve(true); });
  });
  const waitClosed = async () => {
    const timer = new AbortController();
    try { return await Promise.race([completion, delay(7000, false, { signal: timer.signal })]); }
    finally { timer.abort(); }
  };
  host.stop = async () => {
    try {
      if (!closed) {
        try { writeFileSync(mailbox(dir, 'stop'), tag + '\n', { flag: 'wx' }); }
        catch (error) { if (error.code !== 'EEXIST') child.kill(); }
        if (!(await waitClosed())) child.kill();
        if (!closed && !(await waitClosed())) throw Error('Stock menu worker did not close');
      }
      if (host.error) throw host.error;
    } finally {
      if (closed) restore();
    }
  };
  return host;
}

function freshStarter({ unpacker, assets, timeout }) {
  let initial;
  let removeMenu;
  return {
    stage({ worker, tag }) {
      const main = pinned(join(unpacker, 'scripts/scripts/ui_main_menu.script'), menuHash);
      const scripts = join(worker, 'gamedata', 'scripts');
      mkdirSync(scripts, { recursive: true });
      for (const path of [...assets.looseFiles, 'scripts/ui_main_menu.script', 'configs/plugins/new_game_start_locations.ltx'])
        need(!entry(join(worker, 'gamedata', path)), `Use archived stock assets for ${path}`);
      const menu = join(scripts, 'ui_main_menu.script'), overlay = renderTradeStartMenu(main, tag);
      writeFileSync(menu, overlay, { flag: 'wx' });
      removeMenu = () => {
        need(entry(menu)?.isFile() && readFileSync(menu).equals(overlay), 'Disposable menu overlay changed during the run');
        unlinkSync(menu);
      };
      const actor = readFileSync(new URL('./portal-trade-start.script', import.meta.url), 'utf8');
      writeFileSync(join(scripts, 'zonem_portal_trade_start.script'), actor.replace('__TRADE_START_TAG__', tag), { flag: 'wx' });
    },
    start({ worker, tag, control }) {
      const helper = fileURLToPath(new URL('../dedicated/WorkerWindow.exe',import.meta.url));
      need(entry(helper)?.isFile(), 'Build the worker window helper before starting a fresh menu');
      const host = startStockMenu(worker, tag, removeMenu);
      // Stock Monolith can explicitly show the window after CreateProcess.
      // Return the host even on a helper failure so runNative owns its cleanup.
      try { backgroundGame(helper, worker, host.child, control); }
      catch (error) { control.abort(error); }
      return host;
    },
    async ready({ host, tag, signal }) {
      initial = await waitFor(host, tag, signal, timeout, 'stock character creation', () => {
        const menu = safeRead(mailbox(host.dir, 'menu')), actor = safeRead(mailbox(host.dir, 'actor'));
        if (menu && actor) return parseTradeCreation(menu, actor, tag);
      });
      return initial;
    },
    async finish({ host, tag, evidence, signal }) {
      need(evidence.ok && evidence.results.length === 2 && evidence.results.every((row, i) =>
        row.id === routes[i] && row.arrival?.actor === initial.actor && row.stockDiscovery === true), 'Stock round-trip evidence is incomplete');
      writeFileSync(mailbox(host.dir, 'finish'), tag + '\n', { flag: 'wx' });
      const receipt = await waitFor(host, tag, signal, timeout, 'verified merchant checkpoint', () => safeRead(mailbox(host.dir, 'saved')));
      const result = parseTradeCheckpoint(receipt, tag, initial);
      const folder = join(host.worker, 'appdata', 'zonem_saves');
      const save = join(folder, result.stem + '.scop');
      const native = await fingerprint(save);
      const companion = await fingerprint(join(folder, result.stem + '.scoc'));
      const manifest = join(folder, 'zonem-l01_escape.json');
      writeFileSync(manifest, JSON.stringify({ version: 1, level: 'l01_escape', stem: result.stem, ...native, companion }) + '\n',
        { flag: 'wx', mode: 0o600 });
      return { ...result, save, manifest };
    },
  };
}

export function readTradeStartPlan({ unpacker = join(local, 'unpacker'), portalDir = join(local, 'mapdata8'),
  audit = join(local, 'portal-batch', 'combined-coverage.json') } = {}) {
  const assets = readEarnStock(unpacker);
  pinned(join(unpacker, 'scripts/scripts/ui_main_menu.script'), menuHash);
  const starts = pinned(join(unpacker, 'config/configs/plugins/new_game_start_locations.ltx'), startsHash).toString('latin1');
  const stalker = /^\[stalker_start_locations\]([^\[]+)/m.exec(starts)?.[1];
  const story = stalker?.split(/\r?\n/).filter(line => /^\w+\s*=\s*\w+\s*,\s*(true|false)\s*$/.test(line));
  need(story?.length === 1 && /^rookie_village\s*=\s*l01_escape,true$/.test(story[0].trim()) &&
    assets.report.ordinary.startingCash === 1000 && assets.report.ordinary.selectedPoints === 1000 && assets.report.ordinary.pointBudget === 1000,
  'Pinned stock Stalker start no longer selects the expected map or budget');
  const plan = readGatedPortalBatch({ portalDir, audit, unpacker, requested: routes });
  need(plan.legs.length === 2 && plan.legs.every((row, i) => row.id === routes[i] && row.gate.groups.includes('general')),
    'Expected only the two verified default Cordon–Marsh crossings');
  return { plan, assets };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { live: { type: 'boolean' }, source: { type: 'string' }, work: { type: 'string' },
      'portal-dir': { type: 'string' }, audit: { type: 'string' }, unpacker: { type: 'string', default: join(local, 'unpacker') },
      'timeout-ms': { type: 'string', default: '120000' } } });
    const timeout = Number(values['timeout-ms']);
    if (values.live && (process.platform !== 'win32' || !values.source || !values.work || !Number.isInteger(timeout) || timeout < 10000 || timeout > 180000))
      throw Error('Live trade start requires Windows, --source STOCK_GAME, --work NEW_DIR and a bounded timeout');
    const { plan, assets } = readTradeStartPlan({ audit: values.audit, portalDir: values['portal-dir'], unpacker: values.unpacker });
    if (values.live) {
      const result = await runNative(values.source, values.work, plan, timeout, routes, undefined,
        freshStarter({ unpacker: values.unpacker, assets, timeout }));
      if (!result.ok) process.exitCode = 1;
    } else console.log(JSON.stringify({ start: assets.report.ordinary, legs: plan.legs }, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
