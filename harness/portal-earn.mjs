import { createHash, randomBytes } from 'node:crypto';
import { constants, copyFileSync, createReadStream, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { defaultItems, fare, readEarnStock, renderTradeDialogue, sidorovich } from './portal-earn-plan.mjs';

const local = fileURLToPath(new URL('../.local/', import.meta.url));
const scope = /^[a-f0-9]{32}$/;
const failureCode = /^[a-z0-9-]{1,128}$/;
const itemTypes = /^[a-z0-9_]+(?:\.[a-z0-9_]+)*/;
const saveStem = /^zonem_l01_escape_[a-f0-9]{32}$/;
const mailbox = (dir, name) => join(dir, `portal-earn-${name}.txt`);
const entry = path => lstatSync(path, { throwIfNoEntry: false });
const uint = (word, max = 4294967295) => /^\d{1,10}$/.test(word) && Number(word) <= max;

export function renderTradeDriver(tag, sell, items = defaultItems) {
  if (!scope.test(tag) || typeof sell !== 'boolean' || !items.length || items.length > 32 ||
      items.some(item => typeof item !== 'string' || item.length > 80 || item.match(itemTypes)?.[0] !== item) ||
      new Set(items).size !== items.length) throw Error('Invalid stock trade driver scope');
  const permitted = `{ ${items.map(item => `["${item}"] = true`).join(', ')} }`;
  return readFileSync(new URL('./portal-earn.script', import.meta.url), 'utf8').replace('__EARN_TAG__', tag)
    .replace('__EARN_SELL__', String(sell)).replace('__EARN_ITEMS__', permitted)
    .replace('__EARN_SELLER_PROFILE__', sidorovich.profile);
}

export function parseEarnReceipt(text, tag, commit, permitted = defaultItems) {
  const invalid = () => { throw Error('Invalid stock trade receipt'); };
  if (!scope.test(tag) || typeof text !== 'string' || text.length > 8192 || !text.endsWith('\n')) return invalid();
  const [head, ...rows] = text.slice(0, -1).split('\n');
  const [stamp, status, ...fields] = head.split(' ');
  const sellerProfile = fields.pop();
  const [actor, seller, before, quote, after, visited, count, sellerBefore, sellerAfter] = fields.map(Number);
  if (stamp !== tag || !['quote', 'shortfall', 'sold', 'funded'].includes(status) || fields.length !== 9 ||
      fields.some((word, index) => !uint(word, index < 2 ? 65534 : undefined)) || actor === seller ||
      sellerProfile !== sidorovich.profile || sellerAfter !== sellerBefore || visited > 1 || count > 64 || count !== rows.length ||
      (status === 'quote') === commit || (commit && visited !== 1)) return invalid();
  const ids = new Set();
  const items = rows.map(row => {
    const [raw, section, extra] = row.split(' ');
    const id = Number(raw);
    if (extra !== undefined || !/^\d{1,5}$/.test(raw) || id > 65534 || !permitted.includes(section) || ids.has(id)) return invalid();
    ids.add(id);
    return { id, section };
  });
  if (status === 'sold' ? (!count || !quote || quote > sellerBefore || after !== before + quote || after < fare) : after !== before)
    return invalid();
  if ((status === 'funded' && (before < fare || count || quote)) ||
      (status === 'shortfall' && before + quote >= fare) || (quote > 0 && !count)) return invalid();
  return { status, actor, seller, sellerProfile, before, quote, after, sellerBefore, sellerAfter, visited: visited === 1, items };
}

export function parseEarnFailure(text, tag) {
  if (!scope.test(tag) || typeof text !== 'string' || text.length > 256 || !text.endsWith('\n')) return;
  const [stamp, reason, stage, ...fields] = text.slice(0, -1).split(' ');
  if (stamp !== tag) return;
  const invalid = () => Error('Invalid stock trade failure evidence');
  if (!failureCode.test(reason ?? '')) return invalid();
  if (reason !== 'sale-balance-mismatch') return stage === undefined ? Error(reason) : invalid();
  if (!['callback', 'settle', 'close'].includes(stage) || fields.length !== 7 ||
      fields.some((word, index) => !uint(word, index < 2 ? 65534 : undefined))) return invalid();
  const [actor, seller, actorBefore, quote, actorAfter, sellerBefore, sellerAfter] = fields.map(Number);
  if (actor === seller || quote === 0 || (actorAfter === actorBefore + quote && sellerAfter === sellerBefore)) return invalid();
  return Object.assign(Error(reason), { saleBalance: { stage, actor, seller, quote, actorBefore, actorAfter,
    expectedActorAfter: actorBefore + quote, sellerBefore, sellerAfter, expectedSellerAfter: sellerBefore } });
}

export function requireEarnedSave(manifest, loadedStem) {
  const validFile = file => Number.isSafeInteger(file?.size) && file.size > 0 && file.size <= 128 * 1024 ** 2 &&
    typeof file.sha256 === 'string' && /^[0-9a-f]{64}$/.test(file.sha256);
  if (manifest?.version !== 1 || manifest.level !== 'l01_escape' || !saveStem.test(manifest.stem) ||
      manifest.stem === loadedStem || manifest.previous?.stem !== loadedStem || !validFile(manifest) || !validFile(manifest.companion))
    throw Error('Funded sale must commit a new Cordon save with stock script state');
}

function inside(root, path) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
}

function onDataDisk(path) { return parse(path).root.toLowerCase() === 'e:\\'; }

async function stageOrdinarySave(save, worker) {
  if (extname(save).toLowerCase() !== '.scop') throw Error('Use a single archived ordinary Cordon .scop file');
  const folder = join(worker, 'appdata', 'zonem_saves');
  mkdirSync(folder, { recursive: true });
  const stem = 'zonem_l01_escape_' + randomBytes(16).toString('hex');
  async function copy(path, extension, optional = false) {
    const source = entry(path);
    if (!source && optional) return null;
    if (!source?.isFile() || source.size <= 0 || source.size > 128 * 1024 ** 2) throw Error('Invalid archived native save');
    const target = join(folder, stem + extension);
    copyFileSync(path, target, constants.COPYFILE_EXCL);
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of createReadStream(target)) { size += chunk.length; hash.update(chunk); }
    const after = entry(path);
    if (size !== source.size || after?.size !== size || after.mtimeMs !== source.mtimeMs || after.ino !== source.ino)
      throw Error('Archived save changed during staging');
    return { size, sha256: hash.digest('hex') };
  }
  const native = await copy(save, '.scop');
  const companion = await copy(save.slice(0, -extname(save).length) + '.scoc', '.scoc', true);
  writeFileSync(join(folder, 'zonem-l01_escape.json'), JSON.stringify({ version: 1, level: 'l01_escape', stem, ...native, companion }) + '\n',
    { flag: 'wx', mode: 0o600 });
  return { folder, stem };
}

function safeReceipt(path, limit) {
  try {
    const info = entry(path);
    if (!info) return;
    if (!info.isFile() || info.size > limit) throw Error('Unexpected trade evidence file');
    const text = readFileSync(path, 'ascii');
    return text.endsWith('\n') ? text : undefined;
  } catch (error) {
    if (!['ENOENT', 'EBUSY', 'EACCES', 'EPERM'].includes(error.code)) throw error;
  }
}

async function waitForTrade(host, tag, sell, items, signal, timeout) {
  const deadline = performance.now() + timeout;
  writeFileSync(mailbox(host.dir, 'arm'), tag + '\n', { flag: 'wx' });
  while (performance.now() < deadline) {
    signal.throwIfAborted();
    if (host.child.exitCode !== null || host.child.signalCode !== null) throw Error('Native worker exited before trade evidence');
    const error = safeReceipt(mailbox(host.dir, 'error'), 256);
    const failure = parseEarnFailure(error, tag);
    if (failure) throw failure;
    const result = safeReceipt(mailbox(host.dir, 'proof'), 8192);
    if (result) return parseEarnReceipt(result, tag, sell, items);
    await delay(150, undefined, { signal });
  }
  throw Error('Timed out waiting for the stock Sidorovich trade');
}

async function runTrade({ source, save, work, sell, items, timeout, stock }) {
  source = realpathSync(source);
  const requested = resolve(work);
  work = join(realpathSync(dirname(requested)), relative(dirname(requested), requested));
  const input = resolve(save);
  if (!entry(input)?.isFile()) throw Error('Use an archived regular native save');
  save = realpathSync(input);
  if (![source, work, save].every(onDataDisk) || inside(source, work) || inside(work, source) || inside(source, save) || inside(work, save) ||
      entry(join(dirname(save), '..', '..', '.zonem-host.lock')))
    throw Error('Use a fresh E: work directory, a separate stock Game and an archived save outside the Game');
  mkdirSync(work);
  const tag = randomBytes(16).toString('hex');
  const report = { ok: false, mode: sell ? 'sell' : 'quote' };
  const control = new AbortController();
  const cancel = () => control.abort(Error('Native trade interrupted'));
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  let worker, staged, host;
  try {
    worker = provisionWorker(source, join(work, 'worker'));
    for (const file of stock.looseFiles) if (entry(join(worker, 'gamedata', file))) throw Error(`Use archived stock assets for ${file}`);
    const config = join(worker, 'gamedata', 'configs', 'gameplay'), scripts = join(worker, 'gamedata', 'scripts');
    mkdirSync(config, { recursive: true });
    mkdirSync(scripts, { recursive: true });
    writeFileSync(join(config, 'dialogs.xml'), renderTradeDialogue(stock.dialogue), { flag: 'wx' });
    writeFileSync(join(scripts, 'zonem_portal_earn.script'), renderTradeDriver(tag, sell, items), { flag: 'wx' });
    staged = await stageOrdinarySave(save, worker);
    control.signal.throwIfAborted();
    host = await startWorker(worker, { persist: true });
    report.trade = await waitForTrade(host, tag, sell, items, control.signal, timeout);
    report.ok = report.trade.status !== 'shortfall';
  } catch (error) {
    report.error = error.message;
    if (error.saleBalance) report.saleBalance = error.saleBalance;
  } finally {
    if (host) {
      if (!report.trade) {
        try { writeFileSync(mailbox(host.dir, 'stop'), tag + '\n', { flag: 'wx' }); }
        catch (error) { report.stopRequestError = error.message; }
      }
      try {
        await host.stop();
        report.stop = { code: host.child.exitCode, signal: host.child.signalCode, lockReleased: !entry(join(worker, '.zonem-host.lock')) };
        if (report.stop.code !== 0 || report.stop.signal || !report.stop.lockReleased) throw Error('Unclean native trade worker shutdown');
        if (report.ok && sell) {
          const manifest = safeReceipt(join(staged.folder, 'zonem-l01_escape.json'), 64 * 1024);
          requireEarnedSave(manifest && JSON.parse(manifest), staged.stem);
          report.purchaseCheckpoint = staged.folder;
        }
      } catch (error) {
        report.ok = false;
        report.stopError = error.message;
      }
    }
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    writeFileSync(join(work, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  }
  console.log(join(work, 'report.json'));
  return report;
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { live: { type: 'boolean' }, sell: { type: 'boolean' }, source: { type: 'string' },
      save: { type: 'string' }, work: { type: 'string' }, item: { type: 'string', multiple: true },
      unpacker: { type: 'string', default: join(local, 'unpacker') }, 'timeout-ms': { type: 'string', default: '90000' } } });
    const timeout = Number(values['timeout-ms']);
    if ((values.sell && !values.live) || (values.live && (process.platform !== 'win32' || !values.source || !values.save || !values.work ||
        !Number.isInteger(timeout) || timeout < 10000 || timeout > 180000)))
      throw Error('Use --live --source GAME --save ARCHIVED_CORDON.scop --work NEW_DIR, with --sell to commit');
    const stock = readEarnStock(values.unpacker);
    if (values.live) {
      const items = values.item ?? defaultItems;
      renderTradeDriver('0'.repeat(32), !!values.sell, items);
      const report = await runTrade({ source: values.source, save: values.save, work: values.work, sell: !!values.sell, items, timeout, stock });
      if (!report.ok) process.exitCode = 1;
    } else console.log(JSON.stringify(stock.report, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
