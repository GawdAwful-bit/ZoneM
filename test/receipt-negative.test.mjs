import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { parseWorkerResult } from '../src/corpses.mjs';
import { openReceiptJournal } from '../src/receipt-journal.mjs';

const worker = { level: 'l01_escape', epoch: '1'.padStart(29, '0') };
const target = 'body', token = 'i-10-1';
const binding = `${worker.epoch} ${target} ${token}`;
const reject = `7 rejected-v1 ${binding}\n`;
const attempt = `7 attempt-v1 ${binding}\n`;
const positive = '7 item bandage 1 1 0\n';

test('only a complete claim-scoped rejection or a matching attempted item parses', () => {
  assert.deepEqual(parseWorkerResult('claim', reject), { seq: 7, kind: 'rejected', epoch: worker.epoch, target, token });
  assert.deepEqual(parseWorkerResult('claim', attempt + positive), {
    seq: 7, kind: 'item', epoch: worker.epoch, target, token, item: { section: 'bandage', count: 1, condition: 1, ammo: 0 },
  });
  assert.equal(parseWorkerResult('claim', positive).kind, 'item');
  for (const text of [attempt, attempt + '7 none\n', attempt + '7 error\n', attempt + reject,
    attempt + positive.replace('7 item', '8 item'), reject.trimEnd(), reject + positive, reject.replace(token, '-')]) {
    assert.equal(parseWorkerResult('claim', text), undefined);
  }
  assert.equal(parseWorkerResult('inspect', reject), undefined);
  assert.equal(parseWorkerResult('hit', reject), undefined);
  assert.equal(parseWorkerResult('claim', '7 none\n').kind, 'none');
  assert.equal(parseWorkerResult('claim', '7 error\n').kind, 'none');
});

test('journal retires only the exact unconfirmed receipt and keeps idempotent rejection proof', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-definitive-negative-'));
  const path = join(root, 'journal.sqlite');
  const options = { worldId: 'a'.repeat(32) };
  let journal = openReceiptJournal(path, options);
  t.after(() => { journal.close(); rmSync(root, { recursive: true, force: true }); });
  const grant = { id: randomUUID(), section: 'bandage', count: 1, condition: 1, ammo: 0 };
  const reservation = { worker, sequence: 7, characterId: randomUUID(), target, token, grant };
  journal.reserve(reservation);
  assert.equal(journal.recordReply(worker, reject), undefined);
  assert.throws(() => journal.recordReply(worker, attempt.replace(target, 'other') + positive), /reserved command/);
  for (const text of [reject.replace('7 rejected', '6 rejected'), reject.replace(target, 'other'),
    reject.replace(token, 'i-10-2'), reject.replace(worker.epoch, '2'.padStart(29, '0')), '7 none\n', attempt + '7 error\n'])
    assert.equal(journal.recordRejection(worker, grant.id, text), false);
  assert.equal(journal.recordRejection({ ...worker, level: 'l02_garbage' }, grant.id, reject), false);
  assert.equal(journal.recordRejection(worker, randomUUID(), reject), false);
  assert.deepEqual(journal.list(), [{ ...reservation, confirmed: false }]);
  assert.equal(journal.recordRejection(worker, grant.id, reject), true);
  assert.deepEqual(journal.list(), []);
  assert.equal(journal.apply(grant.id, () => assert.fail('negative receipt credited')), undefined);
  journal.close();
  journal = openReceiptJournal(path, options);
  assert.equal(journal.recordRejection(worker, grant.id, reject), true);
  assert.equal(journal.recordReply(worker, attempt + positive), undefined);
  assert.equal(journal.lastSequence(worker), 7);
  assert.throws(() => journal.reserve(reservation), /already used/);

  const next = { ...reservation, sequence: 8, grant: { ...grant, id: randomUUID() } };
  journal.reserve(next);
  assert.equal(journal.recordReply(worker, (attempt + positive).replaceAll('7 ', '8 ')).confirmed, true);
  assert.equal(journal.recordRejection(worker, next.grant.id, reject.replace('7 rejected', '8 rejected')), false);
  assert.deepEqual(journal.list(), [{ ...next, confirmed: true }]);
});

test('Lua writes rejection before any release and retains the attempt fence after failure or reload', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.source = readFileSync(new URL('../dedicated/zonem_host.script', import.meta.url), 'utf8');
    lua.ctx.epoch = worker.epoch;
    lua.ctx.binding = binding;
    await lua.doString(String.raw`
      local file = 'zonem/results.txt'
      local files = { [file] = '1 list '..string.rep('x',300)..'\n', ['zonem/worker-epoch.txt'] = epoch..'\n' }
      local npc = { alive=function() return false end }
      local eligible, behavior, releases, fail_append, fail_read = false, nil, 0, false, false
      local item={token='i-10-1',section='bandage',count=1,condition=1,ammo=0}
      ini_sys={r_string_ex=function() return 'II_FOOD' end,r_bool_ex=function() return false end}
      function getFS() return {update_path=function(_, _, path) return path end} end
      io.open=function(path,mode)
          if mode=='rb' then
              if not files[path] then return nil,'missing',2 end
              return {read=function(_,n) return files[path]:sub(1,n) end,close=function() return true end}
          end
          assert(path==file and (mode=='wb' or mode=='ab'))
          if mode=='ab' and fail_append then return nil,'append failed',13 end
          if mode=='wb' then files[path]='' end
          return {write=function(_,s) files[path]=files[path]..s;return true end,close=function() return true end}
      end
      local function items(_, roll)
          if fail_read then error('pre-release enumeration error') end
          if eligible then assert(roll==false); return {item} end
          return {}
      end
      local function release(_, _)
          assert(files[file]:match('^%d+ (.+)\n$')=='attempt-v1 '..binding)
          releases=releases+1
          if behavior=='error' then error('late release error') end
          if behavior=='success' then return item end
      end
      local chunk=source..'\nreturn function(items,release,lookup) body_items=items; body_release=release; worker_lookup=lookup; return commands end'
      local function boot() return assert(loadstring(chunk))()(items,release,function() return npc end) end
      local commands=boot()
      local function dispatch(seq, capability)
          files['zonem/commands.txt']=seq..' claim body i-10-1'..(capability and ' receipt-v1 '..capability or '')..'\n'
          commands(1000)
      end
      dispatch(2)
      assert(files[file]=='2 none\n')
      dispatch(3, string.rep('0',29))
      assert(files[file]=='2 none\n')
      files[file]='2 list '..string.rep('x',300)..'\n'
      dispatch(3, epoch)
      assert(files[file]=='3 rejected-v1 '..binding..'\n' and releases==0)
      eligible=true
      dispatch(4,epoch)
      assert(files[file]=='4 attempt-v1 '..binding..'\n4 none\n' and releases==1)
      eligible=false
      commands=boot()
      dispatch(4,epoch)
      assert(files[file]=='4 attempt-v1 '..binding..'\n4 none\n' and releases==1)
      eligible,behavior=true,'error'
      dispatch(5,epoch)
      assert(files[file]=='5 attempt-v1 '..binding..'\n5 error\n' and releases==2)
      behavior,fail_append='success',true
      dispatch(6,epoch)
      assert(files[file]=='6 attempt-v1 '..binding..'\n' and releases==3)
      commands=boot()
      eligible=false
      dispatch(6,epoch)
      assert(files[file]=='6 attempt-v1 '..binding..'\n' and releases==3)
      eligible,fail_append=true,false
      dispatch(7,epoch)
      assert(files[file]=='7 attempt-v1 '..binding..'\n7 item bandage 1 1 0\n' and releases==4)
      wire=files[file]
      fail_read=true
      dispatch(8,epoch)
      assert(files[file]=='8 error\n' and releases==4)
    `);
    assert.equal(lua.ctx.wire, attempt + positive);
  } finally { lua.global.close(); }
});
