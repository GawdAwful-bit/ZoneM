import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { runTradeChain } from '../harness/portal-earn-chain.mjs';

const work = resolve('.local/portal-earn-chain-fixture');
const source = resolve('.local/portal-earn-chain-stock-fixture');
const stem = `zonem_l01_escape_${'a'.repeat(32)}`;
const save = join(work, 'start', 'worker', 'appdata', 'zonem_saves', `${stem}.scop`);
const funded = join(work, 'earn', 'worker', 'appdata', 'zonem_saves');

function fixture() {
  const stop = { code: 0, signal: null, lockReleased: true };
  const reports = {
    'trade-start': { ok: true, stop, checkpoint: { cash: 1000, stem, save } },
    earn: { ok: true, stop, mode: 'sell', purchaseCheckpoint: funded,
      trade: { status: 'sold', before: 1000, quote: 7000, after: 8000, visited: true } },
    purchase: { ok: true, stop, purchase: { before: 8000, after: 0 } },
  };
  const calls = [];
  const runStage = async (name, args, report) => {
    calls.push({ name, args, report });
    return reports[name];
  };
  return { reports, calls, options: { source, work, timeoutMs: 30000, runStage } };
}

test('chains only the fresh stock save and newly funded checkpoint', async () => {
  const { calls, options } = fixture();
  assert.equal(await runTradeChain(options), join(work, 'purchase', 'report.json'));
  assert.deepEqual(calls.map(row => row.name), ['trade-start', 'earn', 'purchase']);
  assert.deepEqual(calls[1].args.slice(7), ['--save', save, '--sell', '--item', 'wpn_svt40', '--item', 'wpn_bm16',
    '--item', 'wpn_pm', '--item', 'ammo_7.62x54_7h1', '--item', 'ammo_12x70_buck', '--item', 'ammo_9x18_fmj']);
  assert.deepEqual(calls[2].args.slice(-2), ['--checkpoint', funded]);
  for (const [call, dir] of calls.map((call, i) => [call, ['start', 'earn', 'purchase'][i]])) {
    assert.equal(call.report, join(work, dir, 'report.json'));
    assert.deepEqual(call.args.slice(0, 7), ['--live', '--source', source, '--work', join(work, dir), '--timeout-ms', '30000']);
  }
});

for (const [name, change, message, phases] of [
  ['failed creation', r => { r['trade-start'].ok = false; }, /Fresh stock start/, 1],
  ['native creation access violation', r => {
    r['trade-start'] = { ok: false, stop: { code: 0xC0000005, signal: null, lockReleased: true } };
  }, /worker exit 0xC0000005, see start\/report\.json/, 1],
  ['unrelated starting save', r => { r['trade-start'].checkpoint.save = join(work, 'other.scop'); }, /Fresh stock start/, 1],
  ['shortfall', r => { r.earn.trade = { status: 'shortfall', before: 1000, quote: 6431, after: 1000 }; },
    /fell 569 RU short of 8000 RU \(1000 RU plus 6431 RU\). No sale was made/, 2],
  ['balance mismatch', r => { r.earn = { ok: false, error: 'sale-balance-mismatch' }; }, /observed balances/, 2],
  ['quote only', r => { r.earn.trade.status = 'quote'; }, /qualifying sale/, 2],
  ['already funded without a sale', r => { r.earn.trade.status = 'funded'; }, /qualifying sale/, 2],
  ['underfunded sale', r => { r.earn.trade.after = 7999; r.earn.trade.quote = 6999; }, /qualifying sale/, 2],
  ['missing committed save', r => { delete r.earn.purchaseCheckpoint; }, /qualifying sale/, 2],
  ['unclean trade shutdown', r => { r.earn.stop = { ...r.earn.stop, lockReleased: false }; }, /qualifying sale/, 2],
  ['different purchase cash', r => { r.purchase.purchase.before = 8001; }, /exact stock debit/, 3],
]) {
  test(`chain stops on ${name}`, async () => {
    const { reports, calls, options } = fixture();
    change(reports);
    await assert.rejects(runTradeChain(options), message);
    assert.equal(calls.length, phases);
  });
}

test('an interrupt between phases prevents setup of the next worker', async () => {
  const { calls, options } = fixture();
  const control = new AbortController();
  const runStage = async (...args) => {
    const report = await options.runStage(...args);
    control.abort();
    return report;
  };
  await assert.rejects(runTradeChain({ ...options, runStage, signal: control.signal }), { name: 'AbortError' });
  assert.equal(calls.length, 1);
});
