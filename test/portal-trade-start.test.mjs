import assert from 'node:assert/strict';
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { parseTradeCheckpoint, parseTradeCreation, readTradeStartPlan, renderTradeStartMenu, stockMenuBoot } from '../harness/portal-trade-start.mjs';

const tag = 'c'.repeat(32);
const mainPath = '.local/unpacker/scripts/scripts/ui_main_menu.script';
const stock = { skip: !existsSync(mainPath) || !existsSync('.local/portal-batch/combined-coverage.json') };
const actorValues = '0 1000 10 7500 11 8400 12 8500';
const menuValues = 'stalker rookie_village st_diff_1 st_econ_1 1000 1000 0';
const stockStartMethod = /^function main_menu:StartGame\(\)\r?\n[\s\S]+?^end\r?$/m;

test('removes the worker bootstrap and requires immutable creation and checkpoint evidence', () => {
  const switched = stockMenuBoot(['-fsltx', 'zonem-fs.ltx', '-start', 'server(all/single/alife/new)', 'client(localhost)'],
    '[temp]\r\nrspec_default = true\r\n[character_creation]\r\nnew_game_loadout = device_pda_1,wpn_pm\r\n[other]\r\nvalue=0\r\n');
  assert.deepEqual(switched.args, ['-fsltx', 'zonem-fs.ltx']);
  assert.equal(switched.options, '[temp]\r\nrspec_default = true\r\n[other]\r\nvalue=0\r\n');
  assert.throws(() => stockMenuBoot(['-start', 'other'], '[character_creation]\n'), /Expected/);
  const initial = parseTradeCreation(`${tag} ${menuValues}\n`, `${tag} ${actorValues}\n`, tag);
  assert.equal(initial.points, 1000);
  const receipt = `${tag} zonem_l01_escape_${tag} 0 40 2500 1000 10 7500 11 8400 12 8500\n`;
  assert.equal(parseTradeCheckpoint(receipt, tag, initial).distance, 2500);
  for (const changed of [receipt.replace('2500', '3001'), receipt.replace('11 8400', '13 8400'), receipt.replace('7500', '7400'),
    receipt.replace('7500', '7550'), receipt.replace(' 0 40 ', ' 5 40 '), receipt.replace('1000', '1')]) {
    assert.throws(() => parseTradeCheckpoint(changed, tag, initial));
  }
});

test('plans only the verified default Cordon–Marsh round trip', stock, () => {
  const { plan, assets } = readTradeStartPlan();
  assert.deepEqual(plan.legs.map(row => [row.id, row.from, row.to]), [
    ['esc_space_restrictor_to_marsh_1', 'l01_escape', 'k00_marsh'],
    ['mar_space_restrictor_to_escape_1', 'k00_marsh', 'l01_escape'],
  ]);
  assert.deepEqual(assets.report.ordinary.selectedWeapons, ['wpn_svt40', 'wpn_bm16']);
  assert.equal(assets.report.ordinary.startingCash, 1000);
  assert.equal(assets.report.trader, 'esc_m_trader');
  assert.equal(assets.report.fare, 8000);
  assert.throws(() => renderTradeStartMenu(Buffer.from('different'), tag), /pinned stock/);
});

const cordonGraph = '.local/geometry13/stock-surface/levels/l01_escape/level.ai';
test('the selected bunker placement is a stock graph neighbor within trader reach', { skip: !existsSync(cordonGraph) }, () => {
  const fd = openSync(cordonGraph, 'r');
  try {
    function bytes(size, position) {
      const result = Buffer.alloc(size);
      assert.equal(readSync(fd, result, 0, size, position), size);
      return result;
    }
    const header = bytes(56, 0);
    assert.equal(header.readUInt32LE(), 10);
    const cell = header.readFloatLE(8), bottom = header.readFloatLE(20), height = header.readFloatLE(12);
    const west = header.readFloatLE(16), south = header.readFloatLE(24);
    const row = 1 + Math.round((header.readFloatLE(36) - south) / cell);
    const anchor = bytes(23, 56 + 13978 * 23), neighbor = bytes(23, 56 + 14374 * 23);
    const directions = [0, 23, 46, 69];
    const links = directions.map(bit => (anchor.readUInt32LE(bit >>> 3) >>> (bit & 7)) & 0x7fffff);
    assert.ok(links.includes(14374));
    const packed = neighbor.readUIntLE(18, 3);
    const point = [west + Math.floor(packed / row) * cell, bottom + height * neighbor.readUInt16LE(21) / 65535,
      south + packed % row * cell];
    const trader = [-244.2955780029297, -24.867225646972656, -133.8621063232422];
    const distance = Math.hypot(...point.map((coordinate, i) => coordinate - trader[i]));
    assert.ok(distance > 1.25 && distance < 2.85);
  } finally { closeSync(fd); }
});

for (const mode of ['normal', 'wrong-price', 'extra-location']) {
  test(`stock menu adapter uses native selection callbacks with ${mode}`, stock, async () => {
    const original = readFileSync(mainPath);
    const overlay = renderTradeStartMenu(original, tag);
    const stockText = original.toString('latin1');
    const originalMethod = stockStartMethod.exec(stockText)[0];
    const stagedMethod = stockStartMethod.exec(overlay.toString('latin1'))[0];
    assert.equal(stagedMethod, originalMethod.replace(/^\texec_console_cmd\("main_menu off"\)\r?\n/m, ''));
    const patched = Buffer.from(stockText.replace(originalMethod, stagedMethod), 'latin1');
    assert.ok(overlay.subarray(0, patched.length).equals(patched));
    const lua = await Lua.create();
    try {
      lua.ctx.fullMenu = overlay.toString('latin1');
      lua.ctx.source = overlay.subarray(patched.length).toString('utf8');
      lua.ctx.stagedMethod = stagedMethod;
      lua.ctx.tag = tag;
      lua.ctx.mode = mode;
      await lua.doString(String.raw`
        assert(loadstring(fullMenu))
        local files = {arm=tag..'\n'}
        local updates, starts, choices = 0, 0, {}
        local in_update, pending_start, kernel_closes = false, false, 0
        function getFS() return {update_path=function(_,_,leaf) return leaf:match('portal%-trade%-start%-(.*)%.txt') end} end
        function io.open(name, access)
          if access == 'rb' and not files[name] then return end
          return {read=function() return files[name] end, write=function(_,data) files[name]=data; return true end, close=function() return true end}
        end
        function alife() return nil end
        function device() return {pause=function(_,value) assert(in_update and value==false) end} end
        function exec_console_cmd(command)
          if command=='main_menu off' then
            assert(not in_update, 'menu closed while the native dialog holder is updating')
            kernel_closes=kernel_closes+1
          else
            assert(in_update and command=='start server(all/single/alife/new) client(localhost)' and not pending_start)
            pending_start=true
          end
        end
        level={present=function() return false end}
        axr_main={config={}}
        USE_MARSHAL=true
        local function cell(section, price) return {section=section, flags={value=price}, IsShown=function() return true end,
            CountChilds=function() return 0 end} end
        local routes_open=true
        local menu={access=true,selected_faction='stalker',selected_difficulty='st_diff_1',selected_economy='st_econ_1',selected_money=1000,
          table_map={'random_location','rookie_village'},points_used=0,points_left=1000,ck_story={GetCheck=function() return true end},
          ck_routes={GetCheck=function() return routes_open end,SetCheck=function(_, yes) routes_open=yes end},
          ck_warfare={GetCheck=function() return false end},ck_survival={GetCheck=function() return false end},
          ck_hardcore={GetCheck=function() return false end},character_name={GetText=function() return 'Stalker' end},
          CC={inventory={cell={cell('wpn_pm',0),cell('bread',0)}},loadout={cell={cell('wpn_svt40',mode=='wrong-price' and 500 or 550),cell('wpn_bm16',450)}}},
          IsShown=function() return true end,OnFaction_stalker=function(self) assert(self==menu or self.selected_faction=='stalker') end}
        if mode=='extra-location' then menu.table_map[3]='train_hangar' end
        function menu:On_CC_Mouse1(bag,index)
          assert(bag=='loadout' and not routes_open)
          local item=self.CC.loadout.cell[index]
          self.points_used=self.points_used+item.flags.value; self.points_left=self.points_left-item.flags.value
          assert(self.points_left>=0); choices[#choices+1]=item.section
          table.insert(self.CC.inventory.cell,item); table.remove(self.CC.loadout.cell,index)
        end
        function menu:OnStartGame()
          assert(self.points_used==1000 and self.points_left==0)
          starts=starts+1
          main_menu:StartGame()
        end
        main_menu={Update=function() updates=updates+1 end,OnButton_new_game=function(self) self.new_game_dlg=menu end}
        assert(loadstring(stagedMethod))()
        assert(loadstring(source))()
        in_update=true
        main_menu:Update(); main_menu:Update()
        in_update=false
        if pending_start then exec_console_cmd('main_menu off') end -- CApplication::OnEvent(eStart)
        assert(updates==2)
        if mode=='normal' then
          assert(starts==1 and kernel_closes==1 and choices[1]=='wpn_svt40' and choices[2]=='wpn_bm16')
          assert(files.menu==tag..' stalker rookie_village st_diff_1 st_econ_1 1000 1000 0\n')
        else assert(starts==0 and kernel_closes==0 and files.error==tag..' stock-character-creation-refused\n') end
      `);
    } finally { lua.global.close(); }
  });
}

for (const mode of ['ready', 'preknown-no-finish', 'quantized', 'different-roll', 'unexpected-wear', 'paid-open', 'paid-unknown',
  'wrong-cash', 'missing-dialogue-eligibility', 'missing-companion']) {
  test(`actor sidecar verifies the trader save with ${mode}`, async () => {
    const lua = await Lua.create();
    try {
      lua.ctx.source = readFileSync(new URL('../harness/portal-trade-start.script', import.meta.url), 'utf8').replace('__TRADE_START_TAG__', tag);
      lua.ctx.tag = tag;
      lua.ctx.mode = mode;
      await lua.doString(String.raw`
        local files, update, clock, placed, save = {},nil,0,0,nil
        function getFS() return {update_path=function(_,root,leaf)
          if root=='$game_saves$' then return leaf end
          return leaf:match('portal%-trade%-start%-(.*)%.txt')
        end} end
        function io.open(name, access)
          if access=='rb' and not files[name] then return end
          return {read=function() return files[name] end,write=function(_,data) files[name]=data; return true end,close=function() return true end}
        end
        local function v(x,y,z) return {x=x,y=y,z=z,distance_to=function(a,b) return math.sqrt((a.x-b.x)^2+(a.y-b.y)^2+(a.z-b.z)^2) end} end
        function vector() return {set=function(_,x,y,z) return v(x,y,z) end} end
        function RegisterScriptCallback(_,fn) update=fn end
        function time_global() return clock end
        function device() return {precache_frame=0} end
        function character_community() return 'actor_stalker' end
        function has_alife_info() return true end
        function game_graph() return {valid_vertex_id=function() return true end,vertex=function() return {level_id=function() return 1 end} end} end
        function alife() return {level_name=function() return 'l01_escape' end} end
        function get_story_se_object(name)
          if name=='esc_m_trader' then return {m_game_vertex_id=5,m_level_vertex_id=20328,position=v(10,0,0)} end
          assert(name=='sidor_door_zone_in_mlr')
          return {m_game_vertex_id=5,m_level_vertex_id=13978,position=v(13.2,0,0)}
        end
        local npc={id=function() return 40 end,alive=function() return true end,is_talking=function() return false end,
          is_talk_enabled=function() return true end,position=function() return v(10,0,0) end}
        function get_story_object(name) assert(name=='esc_m_trader'); return npc end
        function valid_saved_game(stem) return stem==save end
        function get_console() return {execute=function(_,command)
          save=assert(command:match('^save (zonem_l01_escape_%w+)$')); if mode~='missing-companion' then files[save..'.scoc']='save' end
        end} end
        mlr_utils={load_var=function() return 'stalker' end}
        alife_storage_manager={get_state=function() return {diff_game={type=1},diff_eco={type=1}} end}
        game={top_input_receiver=function() return false end}
        txr_routes={is_route_discovered=function(a,b)
          assert(a=='agr' and b=='mar')
          if mode=='paid-unknown' then return nil end
          return mode=='paid-open'
        end,is_map_discovered=function(a,b)
          assert(a=='agr' and b=='mar')
          return mode~='missing-dialogue-eligibility'
        end}
        level={name=function() return 'l01_escape' end,vertex_position=function(id) return id==13978 and v(13.2,0,0) or v(12.5,0,0) end,
          vertex_id=function(point) return point.x==13.2 and 13978 or 14374 end}
        local pos=v(50,0,0)
        local conditions={[10]=0.75,[11]=0.84,[12]=0.85}
        local function weapon(id,section)
          return {id=function() return id end,section=function() return section end,condition=function() return conditions[id] end}
        end
        local all={weapon(10,'wpn_pm'),weapon(11,'wpn_svt40'),weapon(12,'wpn_bm16')}
        local ruck={all[1]}
        local actor={id=function() return 0 end,alive=function() return true end,money=function() return mode=='wrong-cash' and 999 or 1000 end,
          get_current_holder=function() return nil end,is_talking=function() return false end,position=function() return pos end,
          set_actor_position=function(_,point,a,b) assert(a==false and b==false); placed=placed+1; pos=point end,
          iterate_inventory=function(self,fn) for _,item in ipairs(all) do fn(self,item) end end,
          iterate_ruck=function(self,fn) for _,item in ipairs(ruck) do fn(self,item) end end,
          move_to_ruck=function(self,item) table.insert(ruck,item) end}
        db={actor=actor}
        if mode=='quantized' then conditions[10]=191/255.0001 end -- Rehearsal PM at creation.
        if mode=='unexpected-wear' then conditions[10]=0.755 end
        assert(loadstring(source))(); on_game_start(); update()
        local failed = ({['paid-open']='fresh-stock-paid-route-not-locked',['paid-unknown']='fresh-stock-paid-route-not-locked',
          ['wrong-cash']='fresh-stock-cash-mismatch',['unexpected-wear']='stock-start-driver-callback-failed'})[mode]
        if failed then
          assert(not files.actor and files.error==tag..' '..failed..'\n' and placed==0 and not save)
          return
        end
        assert(files.actor == tag..' 0 1000 10 7500 11 8400 12 8500\n' and placed==0)
        if mode=='preknown-no-finish' then
          files.finish=string.rep('d',32)..'\n'
          for i=1,8 do clock=clock+200; update() end
          assert(placed==0 and not save and not files.saved and not files.error)
          return
        end
        if mode=='quantized' then
          conditions[10], conditions[11], conditions[12] = 0.75,214/255.0001,217/255.0001
        elseif mode=='different-roll' then
          conditions[10] = 194/255.0001
        end
        files.finish=tag..'\n'
        for i=1,20 do clock=clock+200; update() end
        if mode=='ready' or mode=='quantized' then
          assert(placed==1 and #ruck==3 and files.saved==tag..' zonem_l01_escape_'..tag..' 0 40 2500 1000 10 7500 11 8400 12 8500\n')
        elseif mode=='missing-dialogue-eligibility' then
          assert(placed==0 and not files.saved and files.error==tag..' round-trip-actor-or-discovery-mismatch\n')
        elseif mode=='different-roll' then
          assert(placed==0 and not files.saved and files.error==tag..' starting-gear-changed\n')
        else assert(placed==1 and save and not files.saved) end
      `);
    } finally { lua.global.close(); }
  });
}
