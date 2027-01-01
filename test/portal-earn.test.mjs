import assert from 'node:assert/strict';
import { closeSync, existsSync, openSync, readSync } from 'node:fs';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { parseEarnFailure, parseEarnReceipt, renderTradeDriver, requireEarnedSave } from '../harness/portal-earn.mjs';
import { readEarnStock, renderTradeDialogue, sha256, sidorovich, starterTradeItems } from '../harness/portal-earn-plan.mjs';

const tag = 'd'.repeat(32);
const spawn = '.local/mapdata8/spawns/all.spawn';

test('the pinned stock trader spawn binds the placed story ID to the dialogue profile', { skip: !existsSync(spawn) }, () => {
  const fd = openSync(spawn, 'r');
  try {
    // ALife object 15335, M_SPAWN packet in nested chunks 1/1/15335/1/0.
    const packet = Buffer.alloc(285);
    assert.equal(readSync(fd, packet, 0, packet.length, 4010739), packet.length);
    assert.equal(sha256(packet), 'ff30d54ef290bf8c2cee07f1eabd33f5e212c7fc5cf78b34bf1015c3590f26ed');
    const text = packet.toString('latin1');
    assert.ok(text.slice(4).startsWith(`${sidorovich.section}\0${sidorovich.storyId}\0`));
    assert.ok(text.includes(`[story_object]\nstory_id = ${sidorovich.storyId}\n`));
    // STATE_Read places the profile before the community, rank and reputation fields.
    assert.equal(text.slice(246, 270), `${sidorovich.profile}\0`);
    assert.deepEqual([270, 274, 278].map(offset => packet.readInt32LE(offset)), [-1, -2147483647, -2147483647]);
  } finally { closeSync(fd); }
});

test('stock starter comparison includes condition loss and leaves the trader dialogue gates intact',
  { skip: !existsSync('.local/unpacker/config/configs/gameplay/dialogs.xml') }, () => {
    const stock = readEarnStock('.local/unpacker');
    assert.equal(stock.report.trader, 'esc_m_trader');
    assert.equal(stock.report.traderProfile, 'esc_2_12_stalker_trader');
    assert.equal(stock.report.traderInfiniteMoney, true);
    assert.equal(stock.report.worker.optimisticSpecifiedKitWithAmmo, 2572);
    assert.equal(stock.report.worker.reachesFare, false);
    assert.equal(stock.report.ordinary.selectedPoints, stock.report.ordinary.pointBudget);
    assert.deepEqual([stock.report.ordinary.weaponsAt75PercentPlusCash, stock.report.ordinary.weaponsAt85PercentPlusCash], [6690, 8286]);
    assert.deepEqual(stock.report.ordinary.looseAmmo, [
      { section: 'ammo_7.62x54_7h1', boxes: 2, rounds: 20, offerValue: 700 },
      { section: 'ammo_12x70_buck', boxes: 2, rounds: 20, offerValue: 375 },
      { section: 'ammo_9x18_fmj', boxes: 2, rounds: 32, offerValue: 280 },
    ]);
    assert.equal(stock.report.ordinary.looseAmmoOffer, 1355);
    assert.equal(stock.report.ordinary.savedWeaponsAndAmmoMinimum, 8030);
    assert.equal(renderTradeDialogue(stock.dialogue).toString('latin1').replace(' priority="2000000000"', '')
      .replace('<script_text>zonem_portal_earn.trade_caption</script_text>', ''), stock.dialogue.toString('latin1'));
    assert.throws(() => renderTradeDialogue(Buffer.from('<xml/>')), /pinned stock/);
  });

test('sale receipts require exact credit and infinite till balance, stock seller profile, and owned item IDs', () => {
  const sale = `${tag} sold 0 82 1000 7500 8500 1 2 10000 10000 ${sidorovich.profile}\n20 wpn_svt40\n21 wpn_pm\n`;
  const receipt = parseEarnReceipt(sale, tag, true);
  assert.deepEqual(receipt.items.map(row => row.id), [20, 21]);
  assert.deepEqual([receipt.sellerProfile, receipt.sellerBefore, receipt.sellerAfter], [sidorovich.profile, 10000, 10000]);
  assert.throws(() => parseEarnReceipt(sale, tag, false), /Invalid/);
  for (const bad of [sale.replace('8500', '8499'), sale.replace('8500 1', '8500 0'), sale.replace('21 wpn_pm', '20 wpn_pm'),
    sale.replace('wpn_pm', 'device_pda_1'), sale.replace(tag, 'c'.repeat(32)), sale.replace(sidorovich.profile, 'default'),
    sale.replace('10000 10000', '10000 2500'), sale.replace('10000 10000', '7400 7400')]) {
    assert.throws(() => parseEarnReceipt(bad, tag, true), /Invalid/);
  }
  assert.throws(() => renderTradeDriver(tag, true, ['wpn_pm', 'wpn_pm']), /scope/);
  const ammoSale = sale.replace('21 wpn_pm', '21 ammo_7.62x54_7h1');
  assert.throws(() => parseEarnReceipt(ammoSale, tag, true), /Invalid/);
  assert.equal(parseEarnReceipt(ammoSale, tag, true, starterTradeItems).items[1].section, 'ammo_7.62x54_7h1');
  for (const name of ['ammo..bad', '../wpn_pm', 'wpn_pm\n', 'wpn_pm"', 'a'.repeat(81)]) {
    assert.throws(() => renderTradeDriver(tag, true, [name]), /scope/);
  }
});

test('scoped balance failures retain the quote and expected and observed account balances', () => {
  const failure = `${tag} sale-balance-mismatch callback 0 82 1000 7500 8499 10000 2500\n`;
  const error = parseEarnFailure(failure, tag);
  assert.equal(error.message, 'sale-balance-mismatch');
  assert.deepEqual(error.saleBalance, { stage: 'callback', actor: 0, seller: 82, quote: 7500, actorBefore: 1000, actorAfter: 8499,
    expectedActorAfter: 8500, sellerBefore: 10000, sellerAfter: 2500, expectedSellerAfter: 10000 });
  assert.equal(parseEarnFailure(failure, 'e'.repeat(32)), undefined);
  assert.equal(parseEarnFailure(failure.replace('8499', 'bogus'), tag).message, 'Invalid stock trade failure evidence');
  assert.equal(parseEarnFailure(`${tag} stock-trader-debt-blocks-trade\n`, tag).message, 'stock-trader-debt-blocks-trade');
});

test('only a new committed generation with script state can hand off a funded trade', () => {
  const loadedStem = 'zonem_l01_escape_' + 'a'.repeat(32);
  const file = { size: 1, sha256: 'f'.repeat(64) };
  const final = { version: 1, level: 'l01_escape', stem: 'zonem_l01_escape_' + 'b'.repeat(32), ...file,
    companion: file, previous: { stem: loadedStem } };
  assert.doesNotThrow(() => requireEarnedSave(final, loadedStem));
  for (const invalid of [{ stem: loadedStem }, { companion: null }, { companion: { ...file, size: 0 } },
    { previous: { stem: final.stem } }, { level: 'k00_marsh' }])
    assert.throws(() => requireEarnedSave({ ...final, ...invalid }, loadedStem), /stock script state/);
});

for (const mode of ['quote', 'sold', 'starter-ammo', 'shortfall', 'no-visit', 'debt', 'blocked-item', 'wrong-owner', 'wrong-seller',
  'wrong-profile', 'wrong-credit', 'changed-till', 'late-balance']) {
  test(`uses the scoped stock trade menu with ${mode}`, async () => {
    const lua = await Lua.create();
    try {
      lua.ctx.source = renderTradeDriver(tag, mode !== 'quote', mode === 'starter-ammo' ? starterTradeItems : undefined);
      lua.ctx.tag = tag;
      lua.ctx.mode = mode;
      await lua.doString(String.raw`
        local files, tick = {arm=tag..'\n'}, nil
        local cash, trader_cash, talking, shown, sale_calls, button_checks = 1000, 10000, false, false, 0, 0
        local actor, npc, gui
        function getFS() return {update_path=function(_,_,leaf) return leaf:match('portal%-earn%-(.*)%.txt') end} end
        function io.open(name, access)
          if access=='rb' and not files[name] then return end
          return {read=function() return files[name] end, write=function(_,data) files[name]=data; return true end, close=function() return true end}
        end
        function device() return {precache_frame=0} end
        function time_global() return 100 end
        function RegisterScriptCallback(_, callback) tick=callback end
        function character_community() return 'actor_stalker' end
        function has_alife_info(info) return info=='start_equippment_handled' end
        function get_story_object(id) assert(id=='esc_m_trader'); return npc end
        mlr_utils={load_var=function() return 'stalker' end}
        alife_storage_manager={get_state=function() return {} end}
        txr_routes={is_map_discovered=function() return mode~='no-visit' end,is_route_discovered=function() return false end}
        game={top_input_receiver=function() return talking or shown end}
        DIK_keys={DIK_1=2,DIK_ESCAPE=1}
        actor={id=function() return 0 end,alive=function() return true end,money=function() return cash end,
          position=function() return {distance_to=function() return 2 end} end,get_current_holder=function() return nil end,
          get_talking_npc=function() if talking then return npc end end,is_talking=function() return talking end,
          run_talk_dialog=function(_,who) assert(who==npc); talking=true; assert(trade_caption(nil,'dm_init_trader','0')=='st_trader_dialog_init') end}
        npc={id=function() return 82 end,alive=function() return true end,money=function() return trader_cash end,
          section=function() return mode=='wrong-seller' and 'stalker' or 'm_trader' end,
          profile_name=function() return mode=='wrong-profile' and 'default' or 'esc_2_12_stalker_trader' end,
          position=actor.position,is_talk_enabled=function() return true end,is_talking=function() return false end}
        db={actor=actor}
        local function item(id,name,cost)
          return {id=function() return id end,section=function() return name end,cost=cost,owner=actor}
        end
        local weapon_cost=mode=='shortfall' and 3000 or (mode=='starter-ammo' and 4931 or 6000)
        local objects={[20]=item(20,'wpn_svt40',weapon_cost),[21]=item(21,'wpn_pm',1500),
          [22]=item(22,'device_pda_1',10000)}
        utils_item={in_actor_inv=function(obj) return obj.owner==actor end,
          in_npc_inv=function(who,obj) return obj.owner==who end,get_item_cost=function(obj) return obj.cost end}
        local bag={indx_id={[20]=1,[21]=2,[22]=3},trade_profile={},IsTradable=function() return true end}
        if mode=='starter-ammo' then
          for id=23,24 do objects[id]=item(id,'ammo_7.62x54_7h1',350); bag.indx_id[id]=4 end
        end
        local offer={indx_id={},cell={},GetCellCost=function(_,cell)
          local total=0; for _,obj in ipairs(cell) do total=total+obj.cost end; return total
        end}
        local stock={On_Item_Exchange=function(_,from,to,obj)
          assert(from==actor and to==npc and obj.owner==actor); if mode~='wrong-owner' then obj.owner=to end
        end}
        ui_inventory={UIInventory=stock,is_enabled=function() return true end}
        gui=setmetatable({mode='trade', CC={actor_trade_bag=bag,actor_trade=offer},IsShown=function() return shown end,
          GetPartner=function() return npc end,Close=function()
            if shown and mode=='late-balance' then trader_cash=trader_cash+1 end
            shown=false
          end,
          player_trade_sell={IsEnabled=function() button_checks=button_checks+1; return button_checks>1 end},
          Cond_Move=function(_,obj,from,_,to) assert(from=='actor_trade_bag' and to=='actor_trade'); return mode~='blocked-item' end,
          Action_Move=function(_,obj,from)
            assert(from=='actor_trade_bag' and obj.owner==actor)
            local id=obj:id(); local cell=bag.indx_id[id]
            bag.indx_id[id]=nil; offer.indx_id[id]=cell
            offer.cell[cell]=offer.cell[cell] or {}; table.insert(offer.cell[cell],obj)
          end,
          TMode_Sell=function(self)
            assert(shown); sale_calls=sale_calls+1
            local total=0
            for id in pairs(offer.indx_id) do
              local obj=objects[id]; assert(id~=22); self:On_Item_Exchange(actor,npc,obj)
              total=total+obj.cost
            end
            cash=cash+total-(mode=='wrong-credit' and 1 or 0)
            if mode=='changed-till' then trader_cash=trader_cash-total end
          end},{__index=stock})
        ui_inventory.GUI=gui
        dialogs_mlr={check_no_debt=function() return mode~='debt' end}
        dialogs={npc_is_trader=function(first,second)
          assert(first==npc and second==actor and talking); talking=false; shown=true
        end}
        level={name=function() return 'l01_escape' end,object_by_id=function(id) return objects[id] end,
          release_action=function() end,press_action=function(key)
            assert(talking and key==2)
            if dialogs_mlr.check_no_debt(npc,actor,'dm_init_trader','0','1') then dialogs.npc_is_trader(npc,actor,'dm_init_trader','1') end
          end}
        assert(loadstring(source))(); on_game_start()
        for i=1,10 do tick() end
        if mode=='sold' then
          assert(sale_calls==1 and cash==8500 and trader_cash==10000 and not shown)
          assert(files.proof:find(' sold 0 82 1000 7500 8500 1 2 10000 10000 esc_2_12_stalker_trader\n',1,true))
        elseif mode=='starter-ammo' then
          assert(sale_calls==1 and cash==8131 and not shown)
          assert(files.proof:find(' sold 0 82 1000 7131 8131 1 4 10000 10000 esc_2_12_stalker_trader\n',1,true))
          assert(files.proof:find('23 ammo_7.62x54_7h1\n24 ammo_7.62x54_7h1\n',1,true))
        elseif mode=='quote' or mode=='shortfall' then
          assert(sale_calls==0 and cash==1000 and not shown and files.proof:find(' '..mode..' ',1,true))
        elseif mode=='wrong-owner' then
          assert(sale_calls==1 and not files.proof)
        elseif mode=='wrong-credit' or mode=='changed-till' or mode=='late-balance' then
          local stage=mode=='late-balance' and 'close' or 'callback'
          local suffix=string.format(' sale-balance-mismatch %s 0 82 1000 7500 %d 10000 %d\n',stage,cash,trader_cash)
          assert(sale_calls==1 and not files.proof and files.error==tag..suffix)
        else
          assert(sale_calls==0 and cash==1000 and not files.proof and files.error)
        end
      `);
    } finally { lua.global.close(); }
  });
}
