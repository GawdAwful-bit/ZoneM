import { spawn } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { fare, starterTradeItems } from './portal-earn-plan.mjs';

const saveStem = /^zonem_l01_escape_[0-9a-f]{32}$/;
const saveFolder = dir => join(dir, 'worker', 'appdata', 'zonem_saves');

function matchesPath(reported, expected) {
  return typeof reported === 'string' && isAbsolute(reported) && relative(expected, reported) === '';
}

function stopped(report) {
  return report?.stop?.code === 0 && report.stop.signal === null && report.stop.lockReleased === true;
}

function workerExit(report) {
  const code = report?.stop?.code;
  if (!Number.isInteger(code) || code === 0 || code < -0x80000000 || code > 0xffffffff) return '';
  return ` (worker exit 0x${(code >>> 0).toString(16).toUpperCase()}, see start/report.json)`;
}

async function nativeStage(name, args, reportPath) {
  const script = fileURLToPath(new URL(`./portal-${name}.mjs`, import.meta.url));
  const code = await new Promise((done, fail) => {
    const child = spawn(process.execPath, [script, ...args], { stdio: 'inherit' });
    child.once('error', fail);
    child.once('close', done);
  });
  const stat = lstatSync(reportPath, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size < 1 || stat.size > 256 * 1024) throw Error(`${name} ended without a bounded report`);
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  if (code !== 0 && report.ok !== false) throw Error(`${name} exited unsuccessfully`);
  return report;
}

export async function runTradeChain({ source, work, timeoutMs = 120000, signal, runStage = nativeStage }) {
  async function run(name, dir, extra = []) {
    signal?.throwIfAborted();
    const report = await runStage(name, ['--live', '--source', source, '--work', dir, '--timeout-ms', String(timeoutMs), ...extra],
      join(dir, 'report.json'));
    signal?.throwIfAborted();
    return report;
  }

  const startDir = join(work, 'start');
  const start = await run('trade-start', startDir);
  const checkpoint = start?.checkpoint;
  const save = join(saveFolder(startDir), `${checkpoint?.stem}.scop`);
  if (start?.ok !== true || !stopped(start) || !saveStem.test(checkpoint?.stem) || !matchesPath(checkpoint.save, save) || checkpoint.cash !== 1000)
    throw Error('Fresh stock start did not produce a stopped 1,000 RU trade checkpoint' + workerExit(start));

  const earnDir = join(work, 'earn');
  const earn = await run('earn', earnDir, ['--save', save, '--sell', ...starterTradeItems.flatMap(item => ['--item', item])]);
  const trade = earn?.trade;
  if (earn?.error === 'sale-balance-mismatch') throw Error('Stock sale balance mismatch. See earn/report.json for the observed balances.');
  if (trade?.status === 'shortfall') {
    const deficit = fare - trade.before - trade.quote;
    throw Error(`Stock offer fell ${deficit} RU short of ${fare} RU (${trade.before} RU plus ${trade.quote} RU). No sale was made.`);
  }
  const funded = saveFolder(earnDir);
  if (earn?.ok !== true || earn.mode !== 'sell' || !stopped(earn) || trade?.status !== 'sold' || trade.visited !== true ||
      trade.before !== checkpoint.cash || !Number.isSafeInteger(trade.quote) || trade.quote <= 0 || trade.after !== trade.before + trade.quote ||
      trade.after < fare || !matchesPath(earn.purchaseCheckpoint, funded))
    throw Error('Trade did not produce a qualifying sale and committed funded checkpoint');

  const purchaseDir = join(work, 'purchase');
  const result = await run('purchase', purchaseDir, ['--checkpoint', funded]);
  if (result?.ok !== true || !stopped(result) || result.purchase?.before !== trade.after || result.purchase.after !== trade.after - fare)
    throw Error('Purchase did not prove the exact stock debit from the funded checkpoint and finish the route');
  return join(purchaseDir, 'report.json');
}

function inside(root, target) {
  const remainder = relative(root, target);
  return !isAbsolute(remainder) && remainder !== '..' && !remainder.startsWith(`..${sep}`);
}

if (import.meta.main) {
  const control = new AbortController();
  const cancel = () => control.abort(Error('Stock trade chain interrupted'));
  process.once('SIGINT', cancel);
  try {
    const { values } = parseArgs({ options: { live: { type: 'boolean' }, source: { type: 'string' }, work: { type: 'string' },
      'timeout-ms': { type: 'string', default: '120000' } } });
    const timeoutMs = Number(values['timeout-ms']);
    if (process.platform !== 'win32' || !values.live || !values.source || !values.work || !Number.isInteger(timeoutMs) ||
        timeoutMs < 10000 || timeoutMs > 180000) throw Error('Use Windows with --live --source STOCK_GAME --work NEW_DIR and a 10000–180000 ms phase timeout');
    const source = realpathSync(values.source);
    const requested = resolve(values.work);
    const work = join(realpathSync(dirname(requested)), relative(dirname(requested), requested));
    if ([source, work].some(path => parse(path).root.toLowerCase() !== 'e:\\') || inside(source, work) || inside(work, source))
      throw Error('Use a separate fresh work directory and archived stock Game on E:');
    mkdirSync(work);
    console.log(await runTradeChain({ source, work, timeoutMs, signal: control.signal }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', cancel);
  }
}
