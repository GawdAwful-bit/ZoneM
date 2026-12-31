import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Lua } from 'wasmoon-lua5.1';

test('stock setup precedes restoration, a stuck PM cannot freeze the scene and a fresh join clears the notice', async () => {
  const source = readFileSync(new URL('../client/gamedata/scripts/zonem.script',import.meta.url),'utf8');
  const lua = await Lua.create();
  try {
    lua.ctx.stock = source.slice(source.indexOf('local stock_sync ='), source.indexOf('-- Poll more often'));
    await lua.doString(String.raw`
      local fixture = assert(loadstring(stock.."\nreturn sync_stock,stock_notice"))
      local ready,calls,saved,medical,why=false,0,nil,true,'pm-missing'
      function has_alife_info(key) assert(key=='start_equippment_handled'); return ready end
      function load_starting_stock() calls=calls+1;return not why,why end
      function load_medical() return medical,'pending' end
      function mark_receipt(file,status) assert(file=='sync-status.txt');saved=status end
      local input='start\npm 8 32 0.76\nEND\n'
      local step,notice=fixture()
      assert(not notice() and not step(input,10) and calls==0)
      assert(notice()=='Restoring equipment...')
      ready=true
      assert(not step(input,10009) and saved=='waiting-pistol-pm-missing')
      assert(step(input,10010) and saved=='limited-pistol-pm-missing')
      assert(notice()=='PM pistol missing. Rejoin to retry.')
      why=nil
      assert(step(input,11000) and calls==2 and saved=='limited-pistol-pm-missing')
      step,notice=fixture()
      assert(step(input,12000) and saved=='ready' and not notice())
      assert(step(input,13000) and calls==3)
      medical=false
      step,notice=fixture()
      assert(not step(input,14000))
      assert(step(input,24000) and notice():find('Medkit restore failed'))
    `);
    assert.match(source,/pm_ready and 1 or 0/);
    assert.match(source,/stock_sync\.kits and aid\.counts/);
  } finally { lua.global.close(); }
});
