import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const source = readFileSync(new URL('../dedicated/admin-items.json', import.meta.url), 'utf8');
const catalogue = JSON.parse(source);
const configRoot = process.env.ZONEM_STOCK_CONFIGS ? resolve(process.env.ZONEM_STOCK_CONFIGS) :
  fileURLToPath(new URL('../.local/unpacker/config/configs', import.meta.url));
const stockAvailable = existsSync(join(configRoot, 'system.ltx'));
const sectionId = /^[a-z0-9_]{1,64}$/;
const dottedAmmoId = /^ammo_[0-9]{1,2}\.[0-9]{1,3}[a-z0-9_]{1,48}$/;
const validId = id => sectionId.test(id) || dottedAmmoId.test(id);

test('admin catalogue is a sorted flat map of concrete section IDs to display names', () => {
  assert.equal(Object.getPrototypeOf(catalogue), Object.prototype);
  const ids = Object.keys(catalogue);
  const written = [...source.matchAll(/^\s*"([^"\n]+)"\s*:/gm)].map(match => match[1]);
  assert.deepEqual(written, ids, 'each ID must occur exactly once');
  assert.deepEqual(ids, [...ids].sort());
  assert.ok(ids.length >= 100);
  for (const [id, name] of Object.entries(catalogue)) {
    assert.ok(validId(id), id);
    assert.match(name, /^[\x20-\x7e]{1,96}$/);
    assert.equal(name.trim(), name);
    assert.match(name, /[A-Za-z]/);
  }
  for (const id of ['wpn_pm', 'wpn_mp153', 'wpn_vintorez', 'ammo_9x18_fmj', 'ammo_12x70_buck', 'ammo_11.43x23_fmj',
    'ammo_5.45x39_fmj', 'ammo_5.56x45_fmj', 'ammo_7.62x39_fmj', 'ammo_7.62x51_fmj', 'ammo_7.62x54_7h1',
    'medkit', 'medkit_army', 'medkit_scientic', 'bandage', 'bread', 'mineral_water', 'stalker_outfit',
    'device_torch_dummy', 'device_flashlight', 'helm_ach7', 'gun_oil', 'sewing_kit_b']) assert.ok(Object.hasOwn(catalogue, id), id);
  for (const id of ['ammo_base', 'ammo_knife', 'ammo_12x76_zhekan_heli', 'ammo_5.45x39_fmj_bad', 'device_torch', 'headlamp', 'flashlight_broken',
    'medkit_script', 'outfit_base', 'main_story_1_quest_case', 'device_pda_1', 'bolt', 'grenade_f1', '__proto__'])
    assert.equal(Object.hasOwn(catalogue, id), false, id);
});

test('a period is allowed only inside an ammo calibre prefix', () => {
  for (const id of ['ammo_5.45x39_fmj', 'ammo_11.43x23_fmj', 'ammo_0.45_acp']) assert.ok(validId(id), id);
  for (const id of ['wpn_ak.74', 'ammo_.45_acp', 'ammo_5..45x39_fmj', '../ammo_5.45x39_fmj',
    'ammo_5.45/x39_fmj', 'ammo_5.45x39.fmj', 'ammo_500.45x39_fmj']) assert.equal(validId(id), false, id);
  assert.equal(Object.hasOwn(catalogue, 'ammo_0.45_acp'), false, 'safe format alone does not establish a stock ID');
});

function readSections(file, sections, visited) {
  if (visited.has(file)) return;
  visited.add(file);
  let current;
  for (const raw of readFileSync(file, 'latin1').split(/\r?\n/)) {
    const line = raw.split(';', 1)[0].trim();
    const include = /^#include\s+"([^"]+)"/.exec(line)?.[1];
    if (include) {
      const target = join(dirname(file), include.replaceAll('\\', '/'));
      const [prefix, suffix] = basename(target).split('*');
      if (suffix === undefined) readSections(target, sections, visited);
      else {
        const directory = dirname(target);
        for (const name of readdirSync(directory).sort()) {
          if (name.startsWith(prefix) && name.endsWith(suffix)) readSections(join(directory, name), sections, visited);
        }
      }
      continue;
    }
    const header = /^\[([^\]]+)\]\s*(?::\s*(.*))?$/.exec(line);
    if (header) {
      const parents = header[2]?.split(',').map(parent => parent.trim()) ?? [];
      current = { file, parents, fields: {} };
      sections.set(header[1], current);
      continue;
    }
    const field = /^([a-z_$][a-z0-9_$]*)\s*=\s*(.*)$/i.exec(line);
    if (current && field) current.fields[field[1]] = field[2].replace(/^"(.*)"$/, '$1');
  }
}

function resolveFields(id, sections, chain = []) {
  const current = sections.get(id);
  assert.ok(current, `Stock section missing: ${[...chain, id].join(' -> ')}`);
  assert.ok(!chain.includes(id), `Inheritance cycle at ${id}`);
  const parents = current.parents.map(parent => resolveFields(parent, sections, [...chain, id]));
  return Object.assign({}, ...parents, current.fields);
}

function englishNames(directory) {
  const names = new Map();
  for (const file of readdirSync(directory).filter(name => /^st_items_.*\.xml$/.test(name)).sort()) {
    const bytes = readFileSync(join(directory, file));
    const encoding = /encoding=['"]utf-8/i.test(bytes.toString('latin1', 0, 120)) ? 'utf-8' : 'windows-1251';
    const xml = new TextDecoder(encoding).decode(bytes);
    for (const [, id, value] of xml.matchAll(/<string\s+id\s*=\s*"([^"]+)"\s*>\s*<text>([^<]+)<\/text>\s*<\/string>/g)) {
      names.set(id, value.trim().replace(/\s+/g, ' ').replaceAll('&amp;', '&').replaceAll('&apos;', "'")
        .replaceAll('&quot;', '"').replaceAll('\u2019', "'"));
    }
  }
  return names;
}

test('every grant resolves to a stock Anomaly 1.5.3 inventory item and English name', {
  skip: !stockAvailable && !process.env.ZONEM_STOCK_CONFIGS && 'local stock configs unavailable',
}, () => {
  const english = join(configRoot, 'text', 'eng');
  assert.match(readFileSync(join(english, '_game_version.xml'), 'latin1'), /Anomaly 1\.5\.3<\/text>/);
  const definitions = new Map();
  readSections(join(configRoot, 'system.ltx'), definitions, new Set());
  const names = englishNames(english);
  const weapons = new Set(['WP_PM', 'WP_HPSA', 'WP_LR300', 'WP_AK74', 'WP_BM16', 'WP_ASHTG', 'WP_SVD', 'WP_VAL', 'WP_KNIFE']);
  const compatibleAmmo = new Set();
  for (const [id, name] of Object.entries(catalogue)) {
    const fields = resolveFields(id, definitions);
    const file = relative(configRoot, definitions.get(id).file).replaceAll('\\', '/');
    if (id.startsWith('wpn_')) {
      assert.match(file, /^items\/weapons\/(?:w_[a-z0-9_]+|m_knife)\.ltx$/, id);
      assert.ok(weapons.has(fields.class), `${id}: ${fields.class}`);
      assert.ok(fields.ammo_class, id);
      if (fields.class !== 'WP_KNIFE') {
        const stockAmmo = fields.ammo_class.split(',').map(section => section.trim());
        assert.ok(stockAmmo.some(section => Object.hasOwn(catalogue, section)), `${id}: no matching ammo in catalogue`);
        for (const section of stockAmmo) compatibleAmmo.add(section);
      }
    } else if (id.startsWith('ammo_')) {
      assert.equal(file, 'items/weapons/weapon_ammo.ltx', id);
      assert.ok(fields.class === 'AMMO_S' || fields.class === 'AMMO', id);
      assert.match(fields.box_size, /^[1-9][0-9]*$/, id);
      assert.doesNotMatch(id, /_(?:bad|verybad)$/, id);
    } else if (id === 'device_torch_dummy' || id === 'device_flashlight') {
      const headlamp = id === 'device_torch_dummy';
      assert.equal(file,'items/items/items_devices.ltx');
      assert.equal(fields.class,headlamp ? 'TORCH_S' : 'D_FLALIT');
      assert.equal(fields.slot,headlamp ? '9' : '8');
      assert.equal(fields.light_section,headlamp ? 'torch_definition' : 'flashlight_definition');
      assert.equal(fields.script_binding,'item_device.bind');
    } else if (id.startsWith('helm_') || /(?:^|_)outfit(?:_|$)/.test(id)) {
      assert.match(file, /^items\/outfits\/o_[a-z0-9_]+\.ltx$/, id);
      assert.equal(fields.class, id.startsWith('helm_') ? 'E_HLMET' : 'EQU_STLK', id);
    } else {
      assert.match(file, /^items\/items\/items_(medical|drugs|food|drink|repair|cooking|tools)\.ltx$/, id);
      assert.ok(fields.class === 'II_FOOD' || fields.class === 'II_ATTCH', id);
    }
    assert.ok(!fields.quest_item || fields.quest_item === 'false', `${id}: quest item`);
    assert.ok(!fields.story_id && !fields.spawn_story_id && !fields.spawn_id, `${id}: story/spawn ID`);
    assert.ok(!fields.can_trade || fields.can_trade === 'true', `${id}: trade restriction`);
    if (!['device_torch_dummy','device_flashlight'].includes(id))
      assert.ok(!fields.script_binding || fields.script_binding === 'bind_item.bind', `${id}: special binder`);
    assert.match(fields.inv_grid_width, /^[1-9][0-9]*$/, id);
    assert.match(fields.inv_grid_height, /^[1-9][0-9]*$/, id);
    assert.ok(Number(fields.cost) > 0 && fields.visual, `${id}: missing cost or model`);
    assert.equal(name, names.get(fields.inv_name), `${id}: English display name`);
  }
  for (const id of Object.keys(catalogue).filter(id => id.startsWith('ammo_')))
    assert.ok(compatibleAmmo.has(id), `${id}: no matching stock firearm in catalogue`);
});
