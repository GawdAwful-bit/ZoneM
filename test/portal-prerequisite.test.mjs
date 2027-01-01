import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { associatePortalPrerequisite, nextPortalChecks, readPortalPrerequisites } from '../harness/portal-prerequisite.mjs';
import { parseRoutePairs, readPortalDialogues } from '../harness/portal-prerequisite-dialogue.mjs';
import { parsePortalLogic } from '../harness/portal-prerequisite-spawn.mjs';

test('pairs only stock names and keeps an ambiguous native handoff unresolved', () => {
  assert.equal(parseRoutePairs(`routes = {
  ["one"] = {
    ["two"] = {"forward"},
  },
  ["two"] = {
    ["one"] = {"back"},
  },
}`).get('back'), 'one/two');
  const point = { level: 'source', x: 1, y: 2, z: 3 };
  const first = { name: 'first', source: point, target: 'destination', routes: [], rejectPath: 'right' };
  const second = { ...first, name: 'second', rejectPath: null };
  const input = { id: 'source_gate', source: point, target: 'destination', handoffs: [point], natives: [first, second] };
  assert.equal(associatePortalPrerequisite(input).method, 'unresolved');
  assert.deepEqual(associatePortalPrerequisite({ ...input, rejectPath: 'right' }), { method: 'reject-path-and-position', native: first });
  assert.equal(associatePortalPrerequisite({ ...input, handoffs: [point, point] }).method, 'unresolved');
});

test('keeps active quest predicates and excludes commented conditions and actions', () => {
  assert.deepEqual(parsePortalLogic('[open]\n;on_use = ignored\non_use = ready %+used%'), [
    { section: 'open', key: 'on_use', value: 'ready %+used%', line: 3 },
  ]);
  const result = readPortalDialogues({ profiles: {}, prices: 'money_1 = 8000', routes: `
function check_route_and_money_jup_red(first_speaker, second_speaker)
  return is_map_discovered("jup","red") and (not is_route_discovered("jup","red")) and have_money(money_1)
end
function open_route_and_money_jup_red(first_speaker, second_speaker)
  open_route("jup","red")
  take_money(first_speaker, second_speaker, money_1)
end`, dialogue: `<dialog id="buy_route"><precondition>txr_routes.check_all_routes</precondition><phrase_list>
  <phrase id="5"><precondition>txr_routes.check_route_and_money_jup_red</precondition>
  <action>txr_routes.open_route_and_money_jup_red</action></phrase>
  <phrase id="6"><!--<precondition>txr_routes.check_route_and_money_red_jup</precondition>--></phrase>
  </phrase_list></dialog>`, story: `
function unlock_routes_north(first_speaker, second_speaker)
  txr_routes.open_route("red","jup",true)
end`, storyDialogue: `<dialog id="story"><has_info>entry</has_info><phrase_list>
    <phrase id="0"><has_info>prerequisite</has_info><next>1</next></phrase>
    <phrase id="1"><action>dialogs_lostzone.unlock_routes_north</action><give_info>done</give_info></phrase>
    <phrase id="2"><!--<action>dialogs_lostzone.unlock_routes_north</action>--></phrase>
  </phrase_list></dialog>` });
  const [story] = result.stories.get('jup/red');
  assert.equal(result.stories.get('jup/red').length, 1);
  assert.deepEqual(story.entry.requiredInfo, ['entry']);
  assert.deepEqual(story.path.map(phrase => [phrase.id, phrase.requiredInfo, phrase.grants]), [
    ['0', ['prerequisite'], []], ['1', [], ['done']],
  ]);
  assert.equal(result.purchases.get('jup/red').price, 8000);
  assert.equal(result.purchases.size, 1);
});

test('catalogues the pinned stock directions, exact discovery actions and lift requirements',
  { skip: !existsSync('.local/mapdata8/spawns/all.spawn') || !existsSync('.local/unpacker/config/configs/gameplay/dialogs.xml') }, () => {
    const nativeTrace = process.env.ZONEM_PORTAL_PREREQUISITE_TRACE;
    const report = readPortalPrerequisites({ nativeTrace });
    assert.equal(report.native.length, 124);
    assert.equal(report.scripted.length, 101);
    assert.equal(report.scripted.filter(row => row.association === 'production').length, 82);
    assert.equal(report.discoveryPolicy.ltxEnableUsedByStockUi, false);
    const get = id => report.scripted.find(row => row.id === id);
    const val = get('val_space_restrictor_to_labx18');
    assert.equal(val.association, 'production');
    assert.equal(val.discovery.purchase.price, 8000);
    assert.equal(val.discovery.purchase.precondition, 'txr_routes.check_route_and_money_val_x18');
    assert.equal(val.discovery.purchase.action, 'txr_routes.open_route_and_money_val_x18');
    assert.equal(val.discovery.itemUse.item, 'mlr_strelok_item_01');
    assert.equal(val.discovery.itemUse.serializedPlacement, false);
    assert.ok(report.sellers.l05_bar.includes('bar_visitors_barman_stalker_trader'));
    const [story] = val.discovery.stories;
    assert.equal(story.dialogue, 'hb_hernandez_search_labs_dialog');
    assert.equal(story.phrase, '7');
    assert.deepEqual(story.entry, { preconditions: ['dialogs.actor_true_isg'], requiredInfo: ['lttz_hb_isg_breakthrough'],
      forbiddenInfo: ['hb_hernandez_search_labs_dialog_done'] });
    const lift = get('pri_space_restrictor_to_labx8');
    assert.equal(lift.association, 'production');
    assert.equal(lift.discovery.purchase.phrase, '48');
    assert.equal(lift.labAccess[0].zone, 'pri_b306_sr_generator');
    assert.ok(lift.labAccess[2].rules.some(({ value }) => value.includes('actor_has_item(zat_a23_labx8_key)')));
    assert.deepEqual(lift.labAccess[2].bindings, []);
    assert.equal(lift.labAccess[2].key.serializedPlacement, false);
    const exit = report.native.find(row => row.name === 'labx8_level_changer');
    assert.ok(exit.labAccess[0].bindings.some(({ level }) => level === 'labx8'));
    assert.ok(exit.labAccess.flatMap(step => step.rules).every(({ value }) => !value.includes('zat_a23_labx8_key')));
    const omitted = get('pol_space_restrictor_to_val_1');
    assert.equal(omitted.native, 'pol_level_changer_to_val');
    assert.equal(omitted.handoffOnSourceMap, false);
    assert.equal(omitted.status, 'check-stock-handoff-at-runtime');
    if (nativeTrace) {
      assert.equal(report.native.filter(row => row.status === 'native-passed').length, 30);
      const next = nextPortalChecks(report);
      assert.equal(next.defaultCandidates[0].id, 'val_space_restrictor_to_tc');
      assert.ok(next.reciprocalPurchases.some(({ outward }) => outward.id === 'mar_space_restrictor_to_agroprom_1'));
    }
  });
