import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { people } from './people.mjs';

test('links character profiles to local names, services, tasks and assigned NPC jobs', () => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-people-'));
  function put(path, contents) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  }
  try {
    put('game_levels.ltx', '[one]\nname = l05_bar\n[two]\nname = l02_garbage\n');
    put('gameplay/character_desc_general.xml', String.raw`
      <specific_character id='keeper_profile'><name>keeper_name</name>
      #include "gameplay\character_dialogs.xml"
      <!-- <actor_dialog>dm_init_medic</actor_dialog> -->
      <actor_dialog>known_task_offer</actor_dialog><actor_dialog>undefined_dialog</actor_dialog>
      </specific_character>
      <specific_character id="wanderer"><name>Wanderer</name></specific_character>`);
    put('gameplay/character_dialogs.xml', '<actor_dialog>dm_init_batender</actor_dialog>');
    put('gameplay/dialogs.xml', `
      <dialog id="dm_init_batender"><action>dialogs.npc_is_trader</action></dialog>
      <dialog id="known_task_offer"><action>tasks.give_task_favor</action></dialog>`);
    put('text/eng/st_npc.xml', '<string id="keeper_name"><text>Ada &amp; Co.</text></string>');
    put('creatures/spawn_sections_bar.ltx', '[keeper_spawn]:stalker\ncharacter_profile = keeper_profile\nstory_id = keeper_story\n');
    put('misc/task/tm_bar.ltx', '[keeper_story_task_1]\ntitle = random\n[favor]\ntitle = favor\n');
    put('misc/squad_descr/squad_descr_bar.ltx', '[keeper_squad]\nnpc = keeper_spawn\ntarget_smart = bar_room\nspawn_point = keeper_spawn_path\n');
    put('scripts/bar/smart/bar_room.ltx', '[smart_terrain]\nsquad_id = 1\n[exclusive]\nbar_keeper = bar\\keepers.ltx\n');
    put('scripts/bar/keepers.ltx', String.raw`
      [logic@bar_keeper]
      suitable = {=check_npc_name(keeper_spawn)} true
      active = walker@start
      trade = items\trade\trade_keeper.ltx
      [walker@start]:walker@shared
      on_info = {+relocate} animpoint@bench
      [walker@shared]
      path_walk = counter_walk
      [animpoint@bench]
      cover_name = bench
      [walker@unrelated]
      path_walk = unrelated_walk`);

    const [keeper, wanderer] = people(root);
    assert.equal(keeper.name, 'Ada & Co.');
    assert.equal(keeper.map, 'l05_bar');
    assert.equal(keeper.role, 'bartender');
    assert.deepEqual(keeper.jobs, ['scripts/bar/keepers.ltx#logic@bar_keeper']);
    assert.deepEqual(keeper.paths, ['bar_room_counter_walk', 'counter_walk', 'keeper_spawn_path']);
    assert.deepEqual(keeper.covers, ['bench']);
    assert.deepEqual(keeper.services, ['bartending', 'tasks', 'trade']);
    assert.deepEqual(keeper.tasks, ['favor', 'keeper_story_task_1']);
    assert.deepEqual(keeper.storyIds, ['keeper_story']);
    assert.deepEqual(keeper.tradeProfiles, ['items/trade/trade_keeper.ltx']);
    assert.deepEqual(keeper.definedDialogs, ['dm_init_batender', 'known_task_offer']);
    assert(keeper.dialogs.includes('undefined_dialog'));
    assert.equal(wanderer.map, '');
    assert.equal(wanderer.role, 'other');

    put('scripts/garbage/visit.ltx', '[logic@visitor]\nsuitable = {=check_npc_name(keeper_spawn)} true\nactive = walker@visit\n');
    const [visitor] = people(root);
    assert.equal(visitor.map, '');
    assert.deepEqual(visitor.maps, ['l02_garbage', 'l05_bar']);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

const configRoot = process.env.ZONEM_SURVEY_CONFIG_ROOT;
test('finds named keepers and service providers in the unpacked game', { skip: !configRoot }, () => {
  const byId = new Map(people(configRoot).map(person => [person.id, person]));
  const barkeep = byId.get('bar_visitors_barman_stalker_trader');
  assert.equal(barkeep.name, 'Barkeep');
  assert.equal(barkeep.map, 'l05_bar');
  assert.equal(barkeep.role, 'bartender');
  assert(barkeep.paths.includes('bar_visitors_barman_hole_walk'));
  assert(barkeep.tradeProfiles.includes('items/trade/trade_generic_barman.ltx'));
  assert.equal(barkeep.tasks.filter(id => id.startsWith(`${barkeep.id}_task_`)).length, 5);
  assert.equal(byId.get('esc_2_12_stalker_trader').role, 'trader');
  assert.equal(byId.get('bar_visitors_stalker_mechanic').role, 'mechanic');
  assert.equal(byId.get('bar_dolg_medic').role, 'medic');
  assert.equal(byId.get('guid_bar_stalker_navigator').role, 'guide');
  assert.equal(byId.get('bar_informator_mlr').role, 'informant');
});
