import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { parsePurchaseReceipt, readPurchasePlan, renderPurchaseDialogue } from '../harness/portal-purchase.mjs';
import { trackGatedPortalBatch } from '../harness/portal-gated-batch-trace.mjs';

const tag = 'e'.repeat(32);
const stockDialogue = '.local/unpacker/config/configs/gameplay/dialogs.xml';
const outward = 'mar_space_restrictor_to_agroprom_1';
const returning = 'agr_space_restrictor_to_marsh_1';

test('joins the two paid legs to the existing Cordon connectors and preserves all stock XML conditions',
  { skip: !existsSync(stockDialogue) }, () => {
    const plan = readPurchasePlan();
    assert.deepEqual(plan.legs.filter(row => row.target).map(row => row.id), [outward, returning]);
    assert.deepEqual(plan.legs.map(row => !!row.gate.paid), [false, true, true, false]);
    assert.equal(plan.purchase.startingFunds.stalker, 1000);
    assert.equal(plan.purchase.freshProfileAffordable, false);
    assert.equal(plan.purchase.seller, 'esc_m_trader');
    assert.equal(plan.purchase.sellerProfile, 'esc_2_12_stalker_trader');
    const stock = readFileSync(stockDialogue);
    const presentation = renderPurchaseDialogue(stock).toString('latin1');
    assert.equal(presentation.replace(' priority="2000000000"', '').replace('<goodwill>2000000000</goodwill>', '')
      .replace('<script_text>zonem_portal_purchase.buy_caption</script_text>', ''), stock.toString('latin1'));
    assert.throws(() => renderPurchaseDialogue(Buffer.concat([stock, Buffer.of(0)])), /pinned stock/);
  });

test('requires the matching actor, one exact stock debit and the paid gate rather than default discovery', () => {
  assert.equal(parsePurchaseReceipt(`${tag} 0 32 8100 100\n`, tag).price, 8000);
  for (const text of [`${tag} 0 32 8100 101\n`, `${tag} 0 0 8100 100\n`, `${tag} 0 32 8000 -1\n`])
    assert.throws(() => parsePurchaseReceipt(text, tag), /purchase/i);

  const leg = { id: outward, step: 1, target: true, from: 'k00_marsh', to: 'l03_agroprom',
    trigger: { x: 10, y: 0, z: 0 }, handoff: { x: 14, y: 0, z: 0 },
    arrival: { x: 30, y: 0, z: 0, gameVertexId: 3, levelVertexId: 44 }, angles: { y: 0 }, gate: { paid: true, groups: [] } };
  const plan = { legs: [leg], knownFactions: ['general'] };
  const gate = `paid-gate 700 ${leg.from} ${leg.id} 0 1`;
  const rows = [`actor 400 ${leg.from} 0 8 0 0`, `actor 650 ${leg.from} 0 9 0 0`,
    `prompt 700 ${leg.from} ${leg.id} confirm 0 stalker 10 0 0`, `prereq 700 ${leg.from} ${leg.id} 14 0 0 10 0 0`, gate,
    `confirm 710 ${leg.from} ${leg.id}`, `packet 3700 ${leg.from} ${leg.id} 3 44 14 0 0 30 0 0 0`,
    `actor 20 ${leg.to} 0 30 0 0`, `actor 320 ${leg.to} 0 30.05 0 0`, `actor 620 ${leg.to} 0 30 0 0`];
  const replay = (candidate, verifiedFor) => {
    const tracker = trackGatedPortalBatch(plan, tag, { verifiedFor });
    candidate.forEach(row => tracker.ingest(`portal-gated-v1 ${tag} ${row}`));
    return tracker.report();
  };
  const verify = (id, actor, scope) => id === outward && actor === 0 && scope === tag;
  assert.equal(replay(rows, verify).results[0].stockPurchase, true);
  assert.equal(replay(rows, verify).ok, true);
  assert.match(replay(rows, () => false).error, /purchase was not proven/);
  assert.match(replay(rows.map(row => row === gate ? `gate 700 ${leg.from} ${leg.id} 1` : row), verify).error, /purchase was not proven/);
});

for (const mode of ['paid', 'fresh', 'already-open', 'wrong-debit', 'wrong-seller']) {
  test(`Lua purchase sidecar ${mode}`, async () => {
    const lua = await Lua.create();
    try {
      lua.ctx.source = readFileSync(new URL('../harness/portal-purchase.script', import.meta.url), 'utf8').replace('__PURCHASE_TAG__', tag);
      lua.ctx.tag = tag;
      lua.ctx.mode = mode;
      await lua.doString(String.raw`
        local files = {arm=tag..' buy\n'}
        local cash = mode=='fresh' and 1000 or 9000
        local out = 'mar_space_restrictor_to_agroprom_1'
        local back = 'agr_space_restrictor_to_marsh_1'
        local flags = {routes_faction='stalker', ['routes_'..out]=mode=='already-open'}
        local talking, keys, purchases, tick = false, 0, 0, nil
        local actor, seller
        function getFS() return {update_path=function(_,_,leaf) return leaf:match('portal%-purchase%-(.*)%.txt') end} end
        function io.open(name,mode)
          if mode=='rb' and not files[name] then return end
          return {read=function() return files[name] end, write=function(_,data) files[name]=data; return true end, close=function() return true end}
        end
        function device() return {precache_frame=0} end
        function character_community() return 'actor_stalker' end
        function time_global() return 100 end
        function RegisterScriptCallback(_,fn) tick=fn end
        alife_storage_manager={get_state=function() return {} end}
        mlr_utils={load_var=function(key) return flags[key] end}
        game={top_input_receiver=function() return talking end}
        DIK_keys={DIK_1=2,DIK_ESCAPE=1}
        seller={id=function() return 32 end,alive=function() return true end,is_talk_enabled=function() return true end,is_talking=function() return false end,
          section=function() return mode=='wrong-seller' and 'stalker' or 'm_trader' end}
        function get_story_object(id) assert(id=='esc_m_trader'); return seller end
        actor={id=function() return 0 end,alive=function() return true end,money=function() return cash end,
          is_talking=function() return talking end,get_talking_npc=function() if talking then return seller end end,
          position=function() return {distance_to=function() return 2 end} end,get_current_holder=function() return nil end,
          run_talk_dialog=function(_, npc) assert(npc==seller); talking=true; assert(buy_caption(npc,'buy_route','0')=='st_buy_route_0') end}
        seller.position=actor.position
        db={actor=actor}
        txr_routes={is_map_discovered=function() return true end,
          is_route_discovered=function() return flags['routes_'..out] or flags['routes_'..back] end,
          check_route_and_money_agr_mar=function() return cash>=8000 end,
          st_buy_route_agr_mar=function() return 'stock label' end,
          open_route_and_money_agr_mar=function()
            purchases=purchases+1; assert(keys==2 and talking); cash=cash-(mode=='wrong-debit' and 7900 or 8000)
            flags['routes_'..out]=true; flags['routes_'..back]=true
          end}
        level={name=function() return 'l01_escape' end, release_action=function() end,
          press_action=function(key)
            assert(talking)
            if key==1 then talking=false; return end
            assert(key==2); keys=keys+1
            if keys==1 then
              assert(txr_routes.check_route_and_money_agr_mar(actor,seller,'buy_route','1','29'))
              assert(txr_routes.st_buy_route_agr_mar(seller,'buy_route','29')=='stock label')
            else txr_routes.open_route_and_money_agr_mar(actor,seller,'buy_route','29') end
          end}
        assert(loadstring(source))(); on_game_start()
        assert(not authorized(tag,out,actor))
        for i=1,7 do tick() end
        if mode=='paid' then
          assert(files.proof==tag..' 0 32 9000 1000\n' and purchases==1 and not talking)
          assert(authorized(tag,out,actor) and authorized(tag,back,actor))
          flags['routes_'..back]=false; assert(not authorized(tag,back,actor))
        else
          assert(not files.proof and files.error)
          assert(purchases==(mode=='wrong-debit' and 1 or 0))
        end
      `);
    } finally { lua.global.close(); }
  });
}
