// Only exercise the ZoneM changes in the pinned fork. No game, network or real saves.
import {Lua} from 'wasmoon-lua5.1';
import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
const lua = await Lua.create();
function source(id) {
  return readFileSync(new URL('../RayLink/gamedata/scripts/coop_srv_' + id + '.script',import.meta.url),'utf8');
}
try {
  await lua.doString(`
    dedicated, fresh = true, true
    modules = {}
    coop = { dedicated_new_world = function() return fresh end }
    coop_mode = { when_srv = function(fn) fn() end }
    function RegisterScriptCallback(name,fn) assert(name=="actor_on_first_update") first_update=fn end
    coop_util = {
      logger = function() return function() end end,
      module = function(k) return modules[k] end,
      call = function(f, ...) if f then return f(...) end end,
    }
    coop_srv_roles = { dedicated = function() return dedicated end }
    modules.coop_game_record = {new = function(values, meta)
      meta.id, meta.values = "test", values
      return meta
    end}
    modules.coop_game_settings = {
      stage_new = function(r) current = r return true end,
      active = function() return current end,
      game_of_save = function(stem) return "test", current end,
    }
    config = { new_game_story_mode = true }
    axr_main = { config = { w_value = function(_, section, key, value)
      assert(section == "character_creation")
      config[key] = value
    end } }
    local function script(body)
      local env = setmetatable({}, {__index = _G})
      setfenv(assert(loadstring(body)), env)()
      return env
    end
    srv = script([====[${source('dedicated')}]====])
    gates = script([====[${source('storyline')}]====])
    srv.on_game_start()
    assert(config.new_game_story_mode == nil and IsStoryMode() == false and config.new_game_faction == 'stalker')
    assert(not srv.load_allowed('unknown'))
    current = {world={story=true},values={}}
    first_update()
    assert(srv.load_allowed("unstaged") and current.world.story == false)
    for _,story in ipairs({true, false, "omitted"}) do
      local w = { faction = "dolg", routes = true, difficulty = 3, economy = 2 }
      if story ~= "omitted" then w.story = story end
      assert(srv.stage_new_world("stage", {world=w, values={["w|story"]="true"}}))
      assert(current.world.story == false and current.values["w|story"] == nil)
      config.new_game_story_mode = true
      srv.on_game_start()
      assert(config.new_game_story_mode == nil and config.new_game_opened_routes == true)
      assert(config.new_game_faction == "dolg" and config.new_game_difficulty == 3 and config.new_game_economy == 2)
      assert(srv.load_allowed("freeplay"))
    end
    current.world.story = true
    assert(not srv.load_allowed("campaign") and current.world.story == true)
    current.world.story = nil
    assert(not srv.load_allowed("unknown"))
    current.world.story = false
    current.values["c|coop_world_server"] = "0"
    assert(not srv.load_allowed("listen"))
    current.values["c|coop_world_server"] = "1"
    fresh = false
    config.new_game_story_mode, config.new_game_faction = true, "saved"
    srv.on_game_start()
    assert(config.new_game_story_mode == nil and config.new_game_faction == "saved")
    modules.coop_game_settings.game_of_save = function() error("unreadable") end
    assert(not srv.load_allowed("broken"))
    flags = { side_job=false, campaign=true, drx_sl_trader_cf_task_1=true, drx_sl_nonstory=false }
    task_manager = {task_ini = {
      section_exist = function(_, id) return flags[id] ~= nil end,
      r_bool_ex = function(_, id, key, fallback)
        assert(key == "storyline" and fallback == false)
        return flags[id]
      end
    }}
    assert(gates.may_take("side_job", 1) and gates.may_take("side_job", 2))
    assert(gates.may_take("drx_sl_nonstory", 1) and gates.may_take("drx_sl_trader_cf_task_1", 1))
    assert(not gates.may_take("campaign", 1) and not gates.may_take("lttz_ll_test", 1))
    dedicated = false
    config.new_game_story_mode = true
    IsStoryMode = function() return true end
    srv.on_game_start()
    assert(config.new_game_story_mode == true and IsStoryMode() and gates.may_take("campaign", 1))
    dedicated = true
  `);
  console.log('PASS ZoneM creation, stale options, reload policy, job admission and role isolation');
  if (process.argv[2]) await audit(process.argv[2]);
} finally { lua.global.close(); }

// Optional private comparison against actual unpacked Anomaly misc/task files.
async function audit(dir) {
  const sections = new Map();
  for (const file of readdirSync(dir).filter(f=>/^(tm_.*|task_manager)\.ltx$/i.test(f))) {
    let item;
    for (const line of readFileSync(join(dir,file),'latin1').split('\n')) {
      const text = line.split(';')[0].trim();
      const section = /^\[([\w.-]+)\](?::(.+))?/.exec(text);
      if (section) {
        item={parents:section[2]?.split(',').map(s=>s.trim())??[]};
        sections.set(section[1],item);
      } else {
        const pair = /^(repeat_timeout|storyline)\s*=\s*(\S+)/i.exec(text);
        if (item && pair) item[pair[1].toLowerCase()] = pair[2];
      }
    }
  }
  function resolve(id) {
    const item = sections.get(id);
    if (!item) throw Error('Unknown parent ' + id);
    return Object.assign({}, ...item.parents.map(resolve), item);
  }
  let jobs=0, campaign=0, faction=0;
  for (const id of sections.keys()) {
    const t = resolve(id);
    const story = t.storyline === 'true';
    if (!story && t.repeat_timeout == null) continue;
    const change = story && id.includes('_cf_task_');
    const ok = await lua.doString('flags["'+id+'"]='+story+'; return gates.may_take("'+id+'",1)');
    if (ok !== (!story || change)) throw Error('Unexpected ZoneM gate for ' + id);
    if (!story) jobs++; else if(change) faction++; else campaign++;
  }
  if (!jobs || !campaign) throw Error('Expected unpacked Anomaly task definitions');
  console.log({sections:sections.size, repeatableJobsAllowed:jobs, storyTasksBlocked:campaign, factionChangesAllowed:faction});
}
