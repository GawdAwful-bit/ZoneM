import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const stockItems = 'items/items';
const foodFile = `${stockItems}/items_food.ltx`;
const itemFiles = [foodFile, ...['drink', 'drugs', 'medical'].map(name => `${stockItems}/items_${name}.ltx`)];

export const foodSections = Object.freeze([
  'bread', 'breadold', 'conserva', 'tushonka', 'protein', 'tomato', 'sausage',
  'corn', 'beans', 'chili', 'salmon', 'raisins', 'chocolate_p', 'nuts',
]);

// These fingerprints identify the reviewed stock hook bodies, their dispatch,
// callback data, and the include chain. See docs/food-sections.md for the audit.
const scriptPins = {
  _g: '3860b894096247eade386eb8e3597a0d97a2adc1ab3e6fd3c5669bd5606f9a3c',
  actor_effects: '0c10d6c8496ed767223e3a334c53f104a80632f38345a393942ba476a4c0bc05',
  actor_status_sleep: '61221993f9a2d8889c312b3892921d5b112870409886c007f756bbea0b004796',
  actor_status_thirst: '6e6f645a6371744d2c2cb94fe8ff370f06fdcb431b8396821b50f9f0ddf9b84d',
  arszi_psy: '7ed20abbb83417163dd69c7b2624ae2c76b86cd757cd72659e2f5dfc80a12cc3',
  bind_campfire: '6ad59f1f5f90ee74252b58b27b41a07a4a10d21c858c0c12200a8926212fdbe0',
  bind_stalker: '2909208c0883469766f98ca41f00696351b773fc19da82ed4a98b49141ab20cb',
  bind_stalker_ext: 'aab5468f0a593686982ab46ef20d52afc9eb3c70778bfe015d1866b6a2230154',
  class_registrator: '4e2cc0351d28621fd8daf885a76cbbfb795b4f6df2ed46cb60e46f25d052f41a',
  item_backpack: '218a7786af94556c82222802c15ab1b8a148a9a87172601f4c736ec42eec828b',
  item_cooking: '648a53e85180f4981322a996d754c74b8f3d5d2d8c9408958257b5f8bc5b5ab3',
  item_map_kit: '7fb8ab837486a32d4a613d02e8bd88d56ddb64332077f0a86323c73c2407130b',
  item_mine: 'c7c85b46cf8085946c3a2fdc87910e03701a9824124047ea13284b1a98007e82',
  item_money: 'd43b63990bdea94e80d52f9dda60490a1f8f0c923c451432738ee60d46ce74e2',
  item_repair: '906c725386db9956ec204d4d79b878cece86de9eca792b68ebc1eedb7872a3e1',
  item_tent: '25a7f385769e44888a31b996431852320eaadfe09da9c65e86e24b77fa914aac',
  item_weapon: '48ae79403391f2fdc4667ce546fe302dcdbabb7cd860426f8e428db427f599ac',
  itms_manager: '30f51860c33c1a4baf557a8dc3fe9b334b281552d5aba9a3000e853bb7d01cfd',
  ui_inventory: 'b0400c31ce9439c9d9617b2e90ef028521edffa8e775dc7da0864d8743ac4507',
};
const configPins = {
  'plugins/actor_effects.ltx': '6246332d9dfa22cb26a3e90a3e08483cb8f9c643e4846e9409afedbff9cd3c57',
  'items/settings/itms_manager.ltx': '1b9b635dc08ac98a8faf7ceca9cf06d0e0df791d64f9bc6152a59ad4b92f49e3',
  'items/weapons/weapon_addons.ltx': '72767683f4d038d949eea938f0100c82ece6f12eee85f1a3011e2fb790dc8f78',
  'system.ltx': '14f0e5dd33b8258c73cf9cef8d1bf2a282b25c64f5f434ecf7c6a5c78dda63cb',
  'items/item_base.ltx': '95a6d0d2696685407ba6078f25835e30a27b07f2261c5e74aa3000c610dc16df',
  [`${stockItems}/base.ltx`]: '7f6958adecd483f658d489fab18f15d2d4aa50902fb859a6c3a207b820c7ff68',
};

const permittedInfluences = ['eat_satiety', 'eat_sleepiness', 'eat_thirstiness'];
const requiredZeroInfluences = ['eat_health', 'eat_power', 'eat_radiation', 'wounds_heal_perc', 'boost_time'];
const zeroInfluences = new Set(`eat_health eat_power eat_max_power eat_radiation eat_alcohol wounds_heal_perc
  boost_time boost_max_weight boost_health_restore boost_power_restore boost_radiation_restore
  boost_bleeding_restore boost_radiation_protection boost_telepat_protection boost_chemburn_protection
  boost_burn_immunity boost_shock_immunity boost_radiation_immunity boost_telepat_immunity
  boost_chemburn_immunity boost_strike_immunity boost_wound_immunity boost_explosion_immunity
  boost_fire_wound_immunity`.split(/\s+/));
const ordinaryKeys = new Set(`GroupControlSection discovery_dependency $prefetch $spawn class cform visual
  description inv_name inv_name_short inv_weight inv_grid_width inv_grid_height inv_grid_x inv_grid_y cost
  kind attach_angle_offset attach_position_offset attach_bone_name auto_attach bone_name position_offset angle_offset
  empty_weight allow_repair dont_stack condition_bar immunities_sect slot default_to_ruck sprint_allowed
  control_inertion_factor zoom_rotate_time can_trade quest_item snd_on_take tier use_sound
  use_condition max_uses remove_after_use`.split(/\s+/));
const globalActions = {
  use5_functor: 'ui_itm_details.menu_details',
  use5_action_functor: 'ui_itm_details.func_details',
  use5_modes: 'inventory,loot,trade,repair',
  use5_containers: 'actor_bag,actor_equ,actor_belt,actor_trade,actor_trade_bag,npc_bag,npc_trade,npc_trade_bag',
  use6_functor: 'item_parts.menu_disassembly',
  use6_action_functor: 'item_parts.func_disassembly',
  use6_modes: 'inventory,loot',
  use6_containers: 'actor_bag,actor_equ,actor_belt,npc_bag',
  use7_functor: 'ui_debug_launcher.menu_cond_inc',
  use7_action_functor: 'ui_debug_launcher.func_cond_inc',
  use8_functor: 'ui_debug_launcher.menu_cond_dec',
  use8_action_functor: 'ui_debug_launcher.func_cond_dec',
  use9_functor: 'ui_debug_launcher.menu_release',
  use9_action_functor: 'ui_debug_launcher.func_release',
};

function uncomment(line) {
  return (line.match(/^(?:"[^"]*"|[^";/]|\/(?!\/))*/)?.[0] ?? '').trim();
}

// Plain stock sections only. Keep entry parsing local to sections that we resolve.
export function readSections(sources) {
  const sections = new Map();
  for (const [file, contents] of sources) {
    let body;
    for (const raw of contents.split(/\r?\n/)) {
      const line = uncomment(raw);
      if (!line) continue;
      if (/^#include\b|^[!@]\[/.test(line)) throw new Error(`${file}: unsupported include or override`);
      if (line.startsWith('[')) {
        const header = /^\[([^\]]+)\]\s*(?::\s*(.+))?$/.exec(line);
        if (!header) throw new Error(`${file}: malformed section ${line}`);
        const [, name, parentList] = header;
        const section = name.toLowerCase();
        if (sections.has(section)) throw new Error(`${file}: duplicate section [${section}]`);
        body = [];
        const parents = parentList === undefined ? [] : parentList.split(',').map(name => name.trim().toLowerCase());
        sections.set(section, { file, parents, body });
      } else if (body) {
        body.push(line);
      }
    }
  }
  return sections;
}

export function resolveSection(sections, name, chain = []) {
  if (chain.includes(name)) throw new Error(`cyclic inheritance ${[...chain, name].join(' -> ')}`);
  const section = sections.get(name);
  if (!section) throw new Error(`missing section [${name}]`);
  const values = new Map();
  for (const parent of section.parents) {
    for (const [key, value] of resolveSection(sections, parent, [...chain, name])) values.set(key, value);
  }
  const own = new Set();
  for (const line of section.body) {
    const entry = /^([\w$]+)\s*=\s*(.*)$/.exec(line);
    if (!entry) throw new Error(`[${name}]: unsupported entry ${line}`);
    const [, key, value] = entry;
    if (own.has(key)) throw new Error(`[${name}]: duplicate key ${key}`);
    own.add(key);
    values.set(key, value);
  }
  return values;
}

function numeric(value) {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value ?? '')) return NaN;
  return Number(value);
}

function foodFacts(values) {
  return {
    kind: values.get('kind'),
    class: values.get('class'),
    maxUses: values.has('max_uses') ? numeric(values.get('max_uses')) : 1,
    removeAfterUse: (values.get('remove_after_use') ?? 'true') === 'true',
    conditionUses: values.get('use_condition') !== 'false',
  };
}

export function validateFoodSection(name, values) {
  const fail = reason => { throw new Error(`[${name}]: ${reason}`); };
  if (!foodSections.includes(name)) fail('outside the reviewed food list');
  const facts = foodFacts(values);
  if (facts.kind !== 'i_food' || facts.class !== 'II_FOOD') fail('expected stock II_FOOD with kind i_food');
  if ((values.get('max_uses') ?? '1') !== '1' || !facts.removeAfterUse || facts.conditionUses) {
    fail('expected one native use, removal on depletion and no condition-based uses');
  }
  for (const key of requiredZeroInfluences) {
    if (!values.has(key)) fail(`missing required ${key}`);
  }

  for (const [key, value] of values) {
    if (zeroInfluences.has(key)) {
      if (numeric(value) !== 0) fail(`${key} must be zero`);
    } else if (Object.hasOwn(globalActions, key)) {
      if (value.replaceAll(/\s/g, '') !== globalActions[key]) fail(`changed stock menu action ${key}`);
    } else if (!ordinaryKeys.has(key) && !permittedInfluences.includes(key)) {
      fail(`unreviewed property ${key}`);
    }
  }
  if (values.get('quest_item') !== 'false' || values.get('allow_repair') !== 'false') {
    fail('expected an ordinary non-repairable inventory item');
  }
  const influences = Object.fromEntries(permittedInfluences.map(key => [key, numeric(values.get(key))]));
  if (Object.values(influences).some(value => !Number.isFinite(value)) || influences.eat_satiety <= 0) {
    fail('expected finite food influences and positive satiety');
  }
  return { section: name, ...facts, influences };
}

function exclusion(name, values) {
  if (name === 'chocolate') return 'stock use creates chocolate_p';
  const facts = foodFacts(values);
  const reasons = [];
  if (facts.kind !== 'i_food') reasons.push(`kind ${facts.kind ?? 'missing'}`);
  if (facts.maxUses !== 1) reasons.push(`max_uses ${facts.maxUses}`);
  if (!facts.removeAfterUse) reasons.push('kept on depletion');
  if (facts.conditionUses) reasons.push('condition-based uses');
  for (const key of ['script_binding', 'required_tool', 'eat_health', 'boost_time']) {
    const value = values.get(key);
    if (value && numeric(value) !== 0) reasons.push(`${key} ${value}`);
  }
  return reasons.join(', ') || 'outside the reviewed food list';
}

async function verifiedText(root, file, digest) {
  const bytes = await readFile(join(root, file), 'latin1');
  const source = bytes.replaceAll('\r\n', '\n');
  const actual = createHash('sha256').update(source, 'latin1').digest('hex');
  if (actual !== digest) throw new Error(`${file}: differs from the reviewed stock source`);
  return source;
}

function registrationFiles(sources) {
  return sources.filter(([, source]) => /RegisterScriptCallback\s*\(\s*["']actor_on_item_(?:before_use|use)["']/.test(source))
    .map(([file]) => file).sort();
}

export async function verifyStockFoods({ configs, scripts }) {
  const scriptNames = Object.entries(scriptPins).map(([name, digest]) => [`${name}.script`, digest]);
  const [sources, stockScripts] = await Promise.all([
    Promise.all(['defines.ltx', ...itemFiles].map(async file => [file, await readFile(join(configs, file), 'latin1')])),
    Promise.all(scriptNames.map(async ([file, digest]) => [file, await verifiedText(scripts, file, digest)])),
    ...Object.entries(configPins).map(([file, digest]) => verifiedText(configs, file, digest)),
  ]);
  // The stock loader discovers scripts at the top level. Read one at a time to bound memory.
  const reviewed = new Set(stockScripts.map(([file]) => file));
  for (const file of await readdir(scripts)) {
    if (!file.endsWith('.script') || reviewed.has(file)) continue;
    const source = await readFile(join(scripts, file), 'latin1');
    if (registrationFiles([[file, source]]).length) throw new Error(`${file}: unreviewed item-use listener`);
  }

  const sections = readSections(sources);
  const approved = foodSections.map(name => {
    if (sections.get(name)?.file !== foodFile) throw new Error(`[${name}]: missing from ${foodFile}`);
    return validateFoodSection(name, resolveSection(sections, name));
  });
  const excluded = [];
  for (const [name, section] of sections) {
    if (!itemFiles.includes(section.file) || foodSections.includes(name)) continue;
    const values = resolveSection(sections, name);
    excluded.push({ section: name, ...foodFacts(values), reason: exclusion(name, values) });
  }
  return { approved, excluded, callbackFiles: registrationFiles(stockScripts) };
}

export const stockRoots = Object.freeze({
  configs: fileURLToPath(new URL('../.local/unpacker/config/configs', import.meta.url)),
  scripts: fileURLToPath(new URL('../.local/unpacker/scripts/scripts', import.meta.url)),
});

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({
      options: { configs: { type: 'string' }, scripts: { type: 'string' } },
    });
    const report = await verifyStockFoods({ ...stockRoots, ...values });
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(`Stock food validation failed: ${error.message}`);
    process.exitCode = 1;
  }
}
