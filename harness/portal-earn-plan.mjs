import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const pinned = {
  'config/configs/gameplay/dialogs.xml': 'aff63a6a07199a5e69ff354a63a8cea0ab939d39313c27cc78d9a5a22ed47a73',
  'config/configs/gameplay/character_desc_escape.xml': '3ee734324d8d492e9da2fd0d7ecd3eecba758a2d7902e0617d9ffd9666299924',
  'config/configs/gameplay/npc_profile.xml': '21ee51e0d4db4a01b7a252c5225c608df49b734231f8be75d16c84664e083fc5',
  'scripts/scripts/ui_inventory.script': '01eeb2b22bb128916342cf1ccfee06034f9ff459aac546a3ea47a001b7cc4288',
  'scripts/scripts/actor_menu_inventory.script': '18152cb171f09b6a474fb268a8709769869616f0eb56ea2f8dbb94b5e50f5258',
  'scripts/scripts/dialogs.script': 'd045c0a645f486f8c0967a15950c3d54cc6ab5fa66de813b38a0a04835c6fbc2',
  'scripts/scripts/dialogs_mlr.script': 'a5589ccd33bc23297f89f82ebf0077777c92861dc9b7d4b24864489a34762d4b',
  'scripts/scripts/itms_manager.script': 'fd985b275fa97b6b3357f89e19b09ae43e6c3d844bc99c0551d6e475bc8ad6e5',
  'scripts/scripts/trade_manager.script': '95725a0f20144edbc69f810c9e8a51f65057fa49b688689865f46c1638d38dcf',
  'scripts/scripts/utils_item.script': '8b93926120583228461759ed4e13d334dd80e9fd6f47bb1987f576c02d142885',
  'scripts/scripts/utils_ui.script': '0643e791527392caa7d08bf979d62c0e1d6833befdc2486a903843e145f8cc71',
  'scripts/scripts/ui_mm_faction_select.script': '58297ce73ac46e852f6a0588ce502750719cf394f1b4ae8e2a266a6dc7e8cf3e',
  'config/configs/items/settings/new_game_loadouts.ltx': 'a230b1ad6f27f6738fd2c2ee78154d7e2f692d7a9f02c5c17c07e295e702fca2',
  'config/configs/items/trade/trade_stalker_sidorovich.ltx': '902ba567c05debafa92b8aa9f7ceaccbcd7ec4977a3517487563540d64806404',
  'config/configs/items/trade/presets/trade_discounts.ltx': '7efedfae665e1c48a5acb9df122fe7f0ed938f001f83ad42523767f9b3256f81',
  'config/configs/items/trade/presets/trade_presets.ltx': 'd7ab4096c005ee8b538fbce5fabe12c555baa27dfacf18d532188457e3528bd7',
  'config/configs/plugins/difficulty.ltx': '5af7554a586324ffb2688378adcb94d81eab509b4ae08a0e8ea2bc36a632cc1a',
  'config/configs/items/weapons/w_pm.ltx': 'a560d6e9a9b7c0b47a77669f883287ef4c35cd96c53e14b7bc7d16a997215818',
  'config/configs/items/weapons/w_svt40.ltx': 'eb4c496345a9dd89302c73b971005541bdd7040adfccc88f035aa9c0099d4abb',
  'config/configs/items/weapons/w_bm16.ltx': '6d62336171c18a43a7a7874306e3c71c780b24b87cb5b33a7305b17388295acd',
  'config/configs/items/weapons/weapon_ammo.ltx': '8c5a3d40fd776b7bd804af7b265346ed75ab8be7f0e61293066a9c2280353562',
  'config/configs/items/items/items_devices.ltx': 'a0d35bfaa1e78b3d8ca509f4dcd0c8c88cf6df0786852e8ed43bdc602d2caffd',
  'config/configs/creatures/actor.ltx': '806214f6b115d501fcf7b7079e4941475d3f65aa42eafb5e62dea8fe2622742f',
  'config/configs/scripts/escape/esc_2_12_stalker_trader.ltx': '2430592e60ab1c01946232466e6a73a04a7a223db7f495d9658290addcdcc47a',
};
export const fare = 8000;
export const sidorovich = Object.freeze({ storyId: 'esc_m_trader', profile: 'esc_2_12_stalker_trader', section: 'm_trader' });
export const defaultItems = Object.freeze(['wpn_svt40', 'wpn_bm16', 'wpn_pm']);
const starterAmmo = ['ammo_7.62x54_7h1', 'ammo_12x70_buck', 'ammo_9x18_fmj'];
export const starterTradeItems = Object.freeze([...defaultItems, ...starterAmmo]);
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const dialogueFile = 'config/configs/gameplay/dialogs.xml';

function requireEvidence(ok, message) {
  if (!ok) throw Error(message);
}

function stock(root, file) {
  const path = join(root, file), info = lstatSync(path);
  requireEvidence(info.isFile() && info.size <= 1024 * 1024, `Invalid stock input ${file}`);
  const bytes = readFileSync(path);
  requireEvidence(sha256(bytes) === pinned[file], `Stock digest mismatch for ${file}`);
  return bytes;
}

function fields(text, name) {
  const lines = text.split(/\r?\n/).map(line => line.split(';', 1)[0].trim());
  const start = lines.findIndex(line => line === `[${name}]` || line.startsWith(`[${name}]:`));
  requireEvidence(start >= 0, `Missing stock LTX section ${name}`);
  const result = Object.create(null);
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('[')) break;
    const field = /^([\w]+)\s*=\s*(\S.*)$/.exec(line);
    if (field) result[field[1]] = field[2];
  }
  return result;
}

export function renderTradeDialogue(bytes) {
  requireEvidence(sha256(bytes) === pinned[dialogueFile], 'Expected pinned stock dialogue XML');
  const text = bytes.toString('latin1');
  const start = text.indexOf('<dialog id="dm_init_trader">'), end = text.indexOf('</dialog>', start);
  requireEvidence(start >= 0 && end > start, 'Missing stock trader dialogue');
  const original = text.slice(start, end);
  const updated = original.replace('<dialog id="dm_init_trader">', '<dialog id="dm_init_trader" priority="2000000000">')
    .replace('<text>st_trader_dialog_init</text>', '<text>st_trader_dialog_init</text><script_text>zonem_portal_earn.trade_caption</script_text>');
  requireEvidence(updated.includes('zonem_portal_earn.trade_caption'), 'Missing stock trader caption');
  return Buffer.from(text.slice(0, start) + updated + text.slice(end), 'latin1');
}

export function readEarnStock(unpacker) {
  const files = Object.fromEntries(Object.keys(pinned).map(file => [file, stock(unpacker, file)]));
  const profiles = files['config/configs/gameplay/character_desc_escape.xml'].toString('latin1');
  const profile = profiles.slice(profiles.indexOf(`<specific_character id="${sidorovich.profile}"`)).split('</specific_character>', 1)[0];
  requireEvidence(profile.startsWith(`<specific_character id="${sidorovich.profile}"`) &&
    profile.includes('<actor_dialog>dm_init_trader</actor_dialog>') && profile.includes('<actor_dialog>buy_route</actor_dialog>'),
    'Stock Sidorovich profile is missing trade or route dialogue');
  const mappings = files['config/configs/gameplay/npc_profile.xml'].toString('latin1');
  const mapping = mappings.slice(mappings.indexOf(`<character id="${sidorovich.profile}">`)).split('</character>', 1)[0];
  requireEvidence(mapping.startsWith(`<character id="${sidorovich.profile}">`) &&
    mapping.includes(`<specific_character>${sidorovich.profile}</specific_character>`) &&
    /<money\b[^>]*\binfinitive="1"[^>]*\/>/.test(profile), 'Expected the pinned infinite-money Sidorovich profile');
  const script = name => files[`scripts/scripts/${name}.script`].toString('latin1');
  const ltx = (file, section) => fields(files[`config/configs/${file}.ltx`].toString('latin1'), section);
  const controller = readFileSync(new URL('../launcher/controller.mjs', import.meta.url), 'utf8');
  const bootstrap = controller.slice(controller.indexOf("'[character_creation]'"), controller.indexOf("].join('\\r\\n')", controller.indexOf("'[character_creation]'")));
  const lookup = key => new RegExp(`'new_game_${key} = ([^']+)'`).exec(bootstrap)?.[1];
  const kit = lookup('loadout')?.split(',');
  requireEvidence(kit?.join(',') === 'device_pda_1,wpn_pm' && lookup('faction') === 'stalker' && !lookup('money'), 'Worker bootstrap changed');
  requireEvidence(script('ui_mm_faction_select').includes('local money = config:r_value("character_creation","new_game_money",2)') &&
    script('ui_mm_faction_select').includes('count = (box_size < 30) and (2 * box_size) or box_size') &&
    script('itms_manager').includes('while (num > num_in_box) do') &&
    script('itms_manager').includes('itm:set_condition(math.random(75,85)/100)') &&
    script('ui_inventory').includes('self:AddCallback("sell", ui_events.BUTTON_CLICKED, self.TMode_Sell, self)') &&
    script('utils_item').includes('math.pow((cond * 0.9 + 0.1), exponent > 0 and exponent or 0.75)'), 'Stock starting kit or trade path changed');

  const trader = ltx('items/trade/trade_stalker_sidorovich', 'trader');
  const weaponConfigs = Object.fromEntries(defaultItems.map(section =>
    [section, ltx(`items/weapons/${section.replace(/^wpn_/, 'w_')}`, section)]));
  const pm = weaponConfigs.wpn_pm;
  const ammo = ltx('items/weapons/weapon_ammo', pm.ammo_class.split(',')[0]);
  const multiplier = Number(ltx('items/trade/presets/trade_discounts', trader.discounts).buy) *
    Number(ltx('plugins/difficulty', `econ_${lookup('economy')}`).buy);
  const pda = Number(ltx('items/items/items_devices', 'device_pda_1').cost);
  const actorCash = Number(ltx('creatures/actor', 'actor').money);
  const stalker = ltx('items/settings/new_game_loadouts', 'stalker_loadout');
  const shared = ltx('items/settings/new_game_loadouts', 'shared');
  const stockCash = Number(ltx('items/settings/new_game_loadouts', 'stalker_money').money);
  const points = Number(stalker.wpn_svt40.split(',')[2]) + Number(shared.wpn_bm16.split(',')[2]);
  const budget = Number(ltx('items/settings/new_game_loadouts', 'points').total_points_eco_1);
  const weapons = Object.values(weaponConfigs).reduce((total, weapon) => total + Number(weapon.cost), 0);
  const pmAmmoBox = Number(ammo.box_size), pmAmmoCost = Number(ammo.cost), pmMagazine = Number(pm.ammo_mag_size);
  const pmAmmoCount = pmAmmoBox < 30 ? pmAmmoBox * 2 : pmAmmoBox;
  const ammoOverrides = ltx('items/settings/new_game_loadouts', 'ammo_type_per_wpn');
  const ammoCounts = ltx('items/settings/new_game_loadouts', 'ammo_count');
  const looseAmmo = defaultItems.map((weapon, index) => {
    const section = ammoOverrides[weapon] ?? weaponConfigs[weapon].ammo_class.split(',')[0].trim();
    requireEvidence(section === starterAmmo[index], 'Stock starter ammo section changed');
    const { box_size, cost } = ltx('items/weapons/weapon_ammo', section);
    const boxSize = Number(box_size);
    const rounds = Number(ammoCounts[section] ?? (boxSize < 30 ? 2 * boxSize : boxSize));
    const boxes = rounds / boxSize;
    requireEvidence(Number.isInteger(boxes) && boxes > 0 && Number(cost) > 0, 'Expected full stock starter ammo boxes');
    return { section, boxes, rounds, offerValue: boxes * Number(cost) * multiplier };
  });
  const looseAmmoOffer = looseAmmo.reduce((total, box) => total + box.offerValue, 0);
  const estimate = condition => stockCash + Math.floor(weapons * multiplier * (0.9 * condition + 0.1) ** Number(trader.buy_item_exponent));
  // Match the stock start verifier's lower of nominal and decoded minimum condition.
  const lowestSavedCondition = Math.min(0.75, Math.round(0.75 * 255) / 255.0001);
  const savedWeaponsAndAmmoMinimum = estimate(lowestSavedCondition) + Math.floor(looseAmmoOffer);
  const upper = actorCash + Math.floor((Number(pm.cost) + pda + pmAmmoCost * ((pmAmmoCount + pmMagazine) / pmAmmoBox)) * multiplier);
  requireEvidence([upper, estimate(0.75), estimate(0.85), points, budget].every(Number.isFinite) && points <= budget,
    'Could not determine the pinned starting kit comparison');
  return {
    report: { fare, trader: sidorovich.storyId, traderProfile: sidorovich.profile, traderInfiniteMoney: true,
      stockBuyFactor: multiplier, minimumCondition: Number(trader.buy_item_condition_factor),
      worker: { faction: lookup('faction'), economy: Number(lookup('economy')), kit, actorConfigMoney: actorCash,
        hasConfiguredStartingMoney: false, optimisticSpecifiedKitWithAmmo: upper, reachesFare: upper >= fare },
      ordinary: { faction: 'stalker', economy: 1, startingCash: stockCash, selectedWeapons: ['wpn_svt40', 'wpn_bm16'],
        selectedPoints: points, pointBudget: budget, weaponsAt75PercentPlusCash: estimate(0.75), weaponsAt85PercentPlusCash: estimate(0.85),
        guaranteedByThisEstimate: estimate(0.75) >= fare, looseAmmo, looseAmmoOffer, savedWeaponsAndAmmoMinimum } },
    dialogue: files[dialogueFile],
    looseFiles: Object.keys(pinned).map(file => file.replace(/^config\//, '').replace(/^scripts\//, '')),
  };
}
