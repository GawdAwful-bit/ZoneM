import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { checkNativeSeedRows, parseNativeSeedReceipt, planNativeSeed, renderNativeSeed } from '../harness/squad-seed-native.mjs';

const run = 'a'.repeat(32), epoch = '7'.repeat(29), section = 'sim_default_stalker_0';
const tag = letter => letter.repeat(32);
const makeGroup = (id, group, map, members, commander) => ({ id, tag: tag(group), name: `group${id}`,
  section: 'stalker_sim_squad_novice', map, commander, living: members.filter(row => row.alive).length, members });
const makeMember = (id, label, alive = true) => ({ id, tag: tag(label), name: `stock${id}`, section, alive });
const plan = { groups: [makeGroup(101, 'a', 'k01_darkscape', [makeMember(102, 'b', false), makeMember(103, 'c'), makeMember(104, 'd')], 103),
  makeGroup(201, 'e', 'l06_rostok', [makeMember(202, '0'), makeMember(203, '1'), makeMember(204, '2')], 202)] };
const lifetime = id => `e${id}_${epoch}${'0'.repeat(24)}`;

test('plans the verified cohort owner generation and its real native successor', { skip: !existsSync('.local/cohort330/report.json') }, () => {
  const report = JSON.parse(readFileSync('.local/cohort330/report.json'));
  const derived = planNativeSeed(report);
  assert.equal(derived.groups[0].map, 'k01_darkscape');
  assert.equal(derived.groups[0].living, 2);
  assert.equal(derived.groups[0].members.filter(row => !row.alive)[0].id, derived.deadId);
  assert.equal(derived.generation.stem, report.reconciliation.lineage.staged.stem);
  assert.equal(derived.groups[1].living, 3);
});

test('joins scoped native receipts to exact managed population lifetimes and casualty claims', () => {
  const roster = plan.groups.flatMap(group => group.members);
  const native = `${run} ${epoch} 3 k01_darkscape 0 0 0\n` + roster.map(row =>
    `m ${row.id} ${row.alive ? 1 : 0} ${row.id < 200 ? 1 : 0} 1 ${row.id < 200 ? lifetime(row.id) : '-'}\n`).join('') + 'END\n';
  const receipt = parseNativeSeedReceipt(native, plan, run, epoch);
  assert.ok(receipt);
  const { groups: [{ tag: group, members }] } = plan;
  const frame = `7 squad-v1 ${epoch}\n` + members.map((row, i) =>
    `n ${lifetime(row.id)} 0 0 0 0 ${row.alive ? 1 : 0} s ${section} actors/stock - squad=${group}:${row.tag}:${i ? `${tag('c')}:${tag('c')},${tag('d')}` : 'dead'}\n`).join('') + 'END\n';
  assert.equal(checkNativeSeedRows(frame, plan, receipt, epoch, true).evidence.length, 3);
  for (const invalid of [frame.replace(epoch, '8'.repeat(29)), frame.replace(lifetime(102), lifetime(103)),
    frame.replace(' 0 s ', ' 1 s '), frame.replace(':dead', ':absent'), frame.replace(`:${tag('c')},${tag('d')}`, `:${tag('d')}`)])
    assert.equal(checkNativeSeedRows(invalid, plan, receipt, epoch, true), undefined);
  assert.equal(parseNativeSeedReceipt(native.replace('m 102 0', 'm 102 1'), plan, run, epoch), undefined);
  assert.equal(parseNativeSeedReceipt(native.replace(epoch, '8'.repeat(29)), plan, run, epoch), undefined);
});

for (const mode of ['restored', 'read-only', 'wrong-casualty', 'conflicting-tag', 'bridge']) {
  test(`native sidecar preserves stock identities with ${mode}`, async () => {
    const lua = await Lua.create();
    try {
      lua.ctx.source = renderNativeSeed(plan, { run, mode: mode === 'bridge' ? 'bridge' : 'observe',
        restore: !['read-only', 'bridge'].includes(mode) });
      lua.ctx.exporter = readFileSync(new URL('../dedicated/zonem_squad_publication.script', import.meta.url), 'utf8');
      lua.ctx.mode = mode;
      lua.ctx.scope = `${run} ${epoch}`;
      lua.ctx.epoch = epoch;
      await lua.doString(String.raw`
        local time, callback, moves, writes = 0,nil,0,0
        local active = mode=='bridge' and 'l02_garbage' or 'k01_darkscape'
        local files = { ['worker-epoch']=epoch..'\n', ['worker-level']=active..'\n', arm=scope..'\n' }
        local function slot(leaf)
          return leaf:match('squad%-seed%-native%-([%w-]+)%.txt$') or leaf:match('([%w-]+)%.txt$')
        end
        function getFS() return {update_path=function(_,_,leaf) return slot(leaf) end} end
        function io.open(name, access)
          if access=='rb' and not files[name] then return end
          return {read=function() return files[name] end, write=function(_,data) files[name]=data; return true end, close=function() return true end}
        end
        function RegisterScriptCallback(_, fn) callback=fn end
        function time_global() time=time+500; return time end
        function device() return {precache_frame=0} end
        function get_object_story_id() return nil end
        function IsStalker() return true end
        function vector() return {set=function(self) return self end} end
        USE_MARSHAL=true
        clsid={online_offline_group_s=1}
        local records, objects = {}, {}
        local links = {[101]={103,104},[201]={202,203,204}}
        function se_load_var(id,_,key) return records[id..key] end
        function se_save_var(id,_,key,value) writes=writes+1; records[id..key]=value end
        local function cse(id, group, class, character_tag, map, alive)
          local name = (class and 'group' or 'stock')..id
          local sec = class and 'stalker_sim_squad_novice' or 'sim_default_stalker_0'
          objects[id]={id=id,name=function() return name end,section_name=function() return sec end,
            clsid=function() return class end,alive=function() return alive end,group_id=group,m_story_id=65535,
            online=map==active,m_game_vertex_id=map=='k01_darkscape' and 20 or 25,m_level_vertex_id=99,position={},
            npc_count=function() return #links[id] end,commander_id=function() return links[id][1] end,
            squad_members=function() local n=0; return function() n=n+1; local member=links[id][n];
              if member then return {id=member,object=objects[member]} end end end}
          if class then records[id..'zonem_squad_inventory_probe']={tag=character_tag,name=name,section=sec} end
        end
        cse(101,nil,1,string.rep('a',32),'k01_darkscape',true)
        cse(102,65535,nil,nil,'k01_darkscape',mode=='wrong-casualty')
        cse(103,101,nil,nil,'k01_darkscape',true); cse(104,101,nil,nil,'k01_darkscape',true)
        cse(201,nil,1,string.rep('e',32),'l06_rostok',true)
        for i=202,204 do cse(i,201,nil,nil,'l06_rostok',true) end
        if mode=='conflicting-tag' then records['103zonem_squad_roster_live_member']={tag='wrong'} end
        local sim={object=function(_,id) return objects[id] end, level_name=function(_,id) return id==20 and 'k01_darkscape' or 'l06_rostok' end}
        function alife() return sim end
        function game_graph() return {valid_vertex_id=function() return true end,vertex=function(_,id) return {level_id=function()return id end} end} end
        function change_level_now(position,lvid,gvid)
          assert(position==objects[103].position and lvid==99 and gvid==20); moves=moves+1
        end
        db={actor={id=function() return 0 end,alive=function() return true end}}
        game={top_input_receiver=function() return nil end}
        level={name=function() return active end,object_by_id=function(id)
          local o=objects[id]; if not o or not o.online then return end
          return {id=function()return id end,name=o.name,section=o.section_name,alive=o.alive,death_time=function()return 123 end}
        end}
        assert(loadstring(source))(); on_game_start()
        if mode=='bridge' then
          callback(); assert(files.out and moves==0); files.command=scope..' hop\n'; callback(); callback()
          assert(moves==1 and writes==0 and files.hop==scope..'\n')
        else
          files.command=scope..' restore\n'; callback(); assert(writes==0); callback(); callback()
          if mode=='restored' then
            assert(writes==8 and files.restore==scope..'\n' and not files.error)
            assert(loadstring(exporter))()
            assert(evidence(sim,102,'sim_default_stalker_0') == ' squad='..string.rep('a',32)..':'..string.rep('b',32)..':dead')
            assert(evidence(sim,103,'sim_default_stalker_0'):find(string.rep('c',32)..','..string.rep('d',32),1,true))
          else
            assert(writes==0 and not files.restore and not files.error)
            if mode=='read-only' then assert(files.out) else assert(not files.out) end
          end
        end
      `);
    } finally { lua.global.close(); }
  });
}
