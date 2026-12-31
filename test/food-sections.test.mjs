import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import test from 'node:test';
import { singleUseFood } from '../src/food.mjs';
import {
  foodSections, readSections, resolveSection, stockRoots, validateFoodSection, verifyStockFoods,
} from '../harness/food-sections.mjs';

const base = `
[base]
kind = i_food
class = II_FOOD
quest_item = false
allow_repair = false
use_condition = false
remove_after_use = true
eat_satiety = 0
eat_sleepiness = .0019
eat_thirstiness = .16
eat_health = 0
eat_power = 0
eat_radiation = 0
wounds_heal_perc = 0
boost_time = 0
$spawn = "example;stock" ; comment
`;

function resolveFixture(item, inherited = base) {
  return resolveSection(readSections([['base.ltx', inherited], ['food.ltx', item]]), 'bread');
}

test('resolves the stock inheritance pattern and uses the native one-use default', () => {
  const values = resolveFixture(`
[presentation]
tier = 2
eat_satiety = .1
[bread]:base,presentation
eat_satiety = .217 // local field takes precedence
`);
  assert.equal(values.get('$spawn'), '"example;stock"');
  assert.deepEqual(validateFoodSection('bread', values), {
    section: 'bread', kind: 'i_food', class: 'II_FOOD', maxUses: 1, removeAfterUse: true,
    conditionUses: false, influences: { eat_satiety: 0.217, eat_sleepiness: 0.0019, eat_thirstiness: 0.16 },
  });
});

test('rejects unsafe resolved food fields, including inherited behavior', () => {
  const item = '[bread]:base\neat_satiety = .217\n';
  for (const [property, expected] of [
    ['max_uses = 2', /expected one native use/],
    ['max_uses = 257', /expected one native use/],
    ['required_tool = box_matches', /required_tool/],
    ['script_binding = bind_item.bind', /script_binding/],
    ['use1_action_functor = test.use', /use1_action_functor/],
    ['use5_action_functor = test.use', /changed stock menu action/],
    ['empty_container = can_empty', /empty_container/],
    ['boost_radiation_restore = 0.001', /boost_radiation_restore/],
    ['boost_new_effect = 0', /boost_new_effect/],
  ]) {
    assert.throws(() => validateFoodSection('bread', resolveFixture(item, base + property)), expected);
  }
  for (const [before, after, expected] of [
    ['remove_after_use = true', 'remove_after_use = false', /expected one native use/],
    ['use_condition = false', 'use_condition = true', /expected one native use/],
    ['class = II_FOOD', 'class = S_FOOD', /expected stock II_FOOD/],
    ['kind = i_food', 'kind = i_drink', /expected stock II_FOOD/],
    ['eat_health = 0', 'eat_health = -0.012', /eat_health must be zero/],
    ['boost_time = 0', 'boost_time = 1', /boost_time must be zero/],
    ['eat_sleepiness = .0019', 'eat_sleepiness = NaN', /finite food influences/],
  ]) {
    assert.throws(() => validateFoodSection('bread', resolveFixture(item, base.replace(before, after))), expected);
  }
  for (const section of ['chocolate', 'kolbasa', 'water_drink', 'unknown_food']) {
    assert.throws(() => validateFoodSection(section, resolveFixture(item)), /outside the reviewed food list/);
  }
  assert.throws(() => validateFoodSection('bread', resolveFixture(item, base.replace('eat_health = 0', ''))),
    /missing required eat_health/);
});

test('rejects unresolved or ambiguous inheritance', () => {
  assert.throws(() => resolveFixture('[bread]:missing'), /missing section/);
  assert.throws(() => resolveFixture('[bread]:base', '[base]:bread'), /cyclic inheritance/);
  assert.throws(() => resolveFixture('[bread]:base\n[BREAD]:base'), /duplicate section/);
  assert.throws(() => resolveFixture('[bread]:base\nmax_uses=1\nmax_uses=2'), /duplicate key/);
  assert.throws(() => resolveFixture('[bread]:base\n![bread]\nmax_uses=2'), /unsupported include or override/);
});

test('the production food list stays within the reviewed stock list', () => {
  for (const section of singleUseFood) assert.ok(foodSections.includes(section), section);
});

test('checks the reviewed stock extraction when available', async t => {
  try {
    await access(stockRoots.configs);
    await access(stockRoots.scripts);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    t.skip('stock extraction is local and is not distributed with this repo');
    return;
  }

  const report = await verifyStockFoods(stockRoots);
  assert.deepEqual(report.approved.map(({ section }) => section), foodSections);
  assert.equal(report.approved.length, 14);
  assert.ok(report.approved.every(item => item.maxUses === 1 && item.removeAfterUse && !item.conditionUses));
  assert.ok(report.callbackFiles.includes('itms_manager.script'));
  assert.ok(report.callbackFiles.includes('actor_effects.script'));
  assert.equal(report.callbackFiles.length, 15);
  const exclusions = new Map(report.excluded.map(item => [item.section, item.reason]));
  assert.match(exclusions.get('chocolate'), /stock use creates chocolate_p/);
  assert.match(exclusions.get('kolbasa'), /eat_health -0\.012/);
  assert.match(exclusions.get('mint'), /max_uses 3.*boost_time 14/);
  assert.match(exclusions.get('ration_ru'), /max_uses 7/);
  assert.match(exclusions.get('water_drink'), /kind i_drink.*boost_time 32/);
  assert.match(exclusions.get('cigar'), /required_tool box_matches/);
  assert.match(exclusions.get('bandage'), /kind i_medical/);
});
