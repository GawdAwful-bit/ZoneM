import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { auditCatalogue, discoverStockCatalogue, readSpawnProof, verifyStockCatalogue } from '../harness/story-catalogue.mjs';
import { surfaceLevels } from '../src/maps.mjs';
import { stockCatalogue } from '../src/story-catalogue.mjs';

const cordon = 'l01_escape';
const garbage = 'l02_garbage';
const requested = [
  'army_south_mechan_mlr', 'esc_3_16_military_trader', 'esc_main_base_trader_mlr',
  'devushka', 'esc_2_12_stalker_fanat', 'esc_2_12_stalker_wolf', 'esc_smart_terrain_5_7_loner_mechanic_stalker',
];

test('the export uses the registry format and includes the seven audited Cordon actors', () => {
  assert.ok(Object.isFrozen(stockCatalogue));
  assert.equal(new Set(stockCatalogue.map(({ section }) => section)).size, stockCatalogue.length);
  assert.equal(new Set(stockCatalogue.map(({ scriptStoryId }) => scriptStoryId)).size, stockCatalogue.length);
  for (const entry of stockCatalogue) {
    assert.ok(Object.isFrozen(entry));
    assert.ok(surfaceLevels.includes(entry.home));
    assert.deepEqual(Object.keys(entry), ['home', 'section', 'scriptStoryId']);
    assert.match(entry.scriptStoryId, /^[a-zA-Z0-9_.-]{1,80}$/);
  }
  const sections = new Map(stockCatalogue.map(({ home, section }) => [section, home]));
  for (const section of requested) assert.equal(sections.get(section), cordon);
  assert.equal(sections.get('zat_b7_bandit_boss_sultan'), 'l04_darkvalley');
  assert.equal(sections.has('esc_2_12_stalker_nimble'), false);
});

function definition(fields, parents = []) {
  return [{ fields: new Map(Object.entries(fields)), parents }];
}

function fixture() {
  const actors = new Map([
    ['base_actor', definition({ class: 'AI_STL_S', custom_data: 'default_custom_data.ltx' })],
    ['named', definition({ story_id: 'authored_key' }, ['base_actor'])],
  ]);
  const squads = new Map([
    ['base_squad', definition({ class: 'ON_OFF_S' })],
    ['named_squad', definition({ npc: 'named', story_id: 'group_key', spawn_point: 'home_spawn' }, ['base_squad'])],
  ]);
  const simulation = new Map([['home_smart', definition({ named_squad: '' })]]);
  const proof = {
    smarts: new Map([
      ['home_smart', [{ level: cordon, cfg: 'home_cfg' }]],
      ['other_smart', [{ level: garbage, cfg: 'other_cfg' }]],
    ]),
    placements: new Set(),
    patrols: new Map([['home_spawn', [cordon]], ['other_spawn', [garbage]]]),
    levelForVertex: (vertex) => vertex === 42 ? cordon : undefined,
  };
  const smartConfig = (name) => name === 'home_cfg' ? new Map([['smart_terrain', definition({})]]) : undefined;
  return { actors, squads, simulation, proof, smartConfig };
}

const expected = { home: cordon, section: 'named', scriptStoryId: 'authored_key' };

test('audit requires a distinct actor identity, fixed membership, placement and graph proof', () => {
  const input = fixture();
  assert.deepEqual(auditCatalogue(input), {
    catalogue: [expected],
    evidence: [{ home: cordon, section: 'named', squad: 'named_squad', smart: 'home_smart' }],
  });
  const failures = [
    ({ actors }) => actors.set('clone', definition({ story_id: 'authored_key' }, ['base_actor'])),
    ({ actors }) => actors.set('clone', definition({}, ['named'])),
    ({ squads }) => squads.set('another_squad', definition({ story_id: 'authored_key' }, ['base_squad'])),
    ({ squads }) => squads.set('another_squad', definition({ npc: 'named' }, ['base_squad'])),
    ({ squads }) => squads.set('another_squad', definition({ npc_random: 'named' }, ['base_squad'])),
    ({ simulation }) => simulation.set('other_smart', definition({ named_squad: '1' })),
    ({ simulation }) => simulation.set('home_smart', definition({ named_squad: '2' })),
    ({ proof }) => proof.placements.add('named'),
    ({ proof }) => proof.patrols.set('home_spawn', [garbage]),
    ({ proof }) => proof.patrols.set('home_spawn', [cordon, cordon]),
    ({ proof }) => proof.smarts.set('home_smart', [{ level: cordon, cfg: 'home_cfg' }, { level: garbage, cfg: 'home_cfg' }]),
    ({ proof }) => proof.smarts.set('home_smart', [{ level: garbage, cfg: 'other_cfg' }]),
  ];
  for (const change of failures) {
    const uncertain = fixture();
    change(uncertain);
    assert.deepEqual(auditCatalogue(uncertain).catalogue, []);
  }
});

test('a singleton random roster is provable only when it always creates one member', () => {
  const input = fixture();
  const fields = input.squads.get('named_squad')[0].fields;
  fields.delete('npc');
  fields.set('npc_random', 'named');
  fields.set('npc_in_squad', '1, 1');
  assert.deepEqual(auditCatalogue(input).catalogue, [expected]);
  fields.set('npc_in_squad', '1, 2');
  assert.deepEqual(auditCatalogue(input).catalogue, []);
  fields.set('npc_in_squad', '1');
  fields.set('npc_random', 'another, named');
  assert.deepEqual(auditCatalogue(input).catalogue, []);
});

test('additional respawn placement must be guarded and at the same smart', () => {
  const input = fixture();
  const onlyHome = new Map([
    ['smart_terrain', definition({ respawn_params: 'rules' })],
    ['rules', definition({ named_respawn: '' })],
    ['named_respawn', definition({ spawn_squads: 'named_squad', spawn_num: '{!squad_exist(group_key)} 1, 0' })],
  ]);
  input.smartConfig = (name) => name === 'home_cfg' ? onlyHome : undefined;
  assert.deepEqual(auditCatalogue(input).catalogue, [expected]);
  input.smartConfig = () => onlyHome;
  assert.deepEqual(auditCatalogue(input).catalogue, []);
  input.smartConfig = (name) => name === 'home_cfg' ? onlyHome : undefined;
  onlyHome.get('named_respawn')[0].fields.set('spawn_num', '1');
  assert.deepEqual(auditCatalogue(input).catalogue, []);
});

test('verification detects a drifted home, missing evidence and duplicate entries', () => {
  verifyStockCatalogue([expected], [expected]);
  assert.throws(() => verifyStockCatalogue([{ ...expected, home: garbage }], [expected]), /differs/);
  assert.throws(() => verifyStockCatalogue([], [expected]), /Missing proof/);
  assert.throws(() => verifyStockCatalogue([expected, expected], [expected]), /Duplicate/);
  assert.throws(() => readSpawnProof(Buffer.from([0, 0, 0])), /Truncated/);
});

const configs = process.env.ZONEM_STOCK_CONFIGS ?? fileURLToPath(new URL('../.local/unpacker/config/configs', import.meta.url));
const spawn = process.env.ZONEM_STOCK_SPAWN ?? fileURLToPath(new URL('../.local/mapdata8/spawns/all.spawn', import.meta.url));
const explicit = process.env.ZONEM_STOCK_CONFIGS || process.env.ZONEM_STOCK_SPAWN;
test('local stock assets reproduce the shipped catalogue and its default home evidence', {
  skip: !explicit && (!existsSync(configs) || !existsSync(spawn)) && 'local stock extraction not available',
}, () => {
  const { catalogue, evidence } = discoverStockCatalogue(configs, spawn);
  verifyStockCatalogue(catalogue);
  const bySection = new Map(evidence.map((entry) => [entry.section, entry]));
  for (const [section, squad, smart] of [
    ['army_south_mechan_mlr', 'army_south_mechan_mlr_squad', 'esc_smart_terrain_3_16'],
    ['esc_3_16_military_trader', 'esc_3_16_military_trader_squad', 'esc_smart_terrain_3_16'],
    ['esc_main_base_trader_mlr', 'escape_main_base_trader_mlr', 'esc_smart_terrain_5_7'],
  ]) assert.deepEqual(bySection.get(section), { home: cordon, section, squad, smart });
});
