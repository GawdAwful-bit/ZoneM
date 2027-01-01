import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parsePortalInventory } from '../src/portal-inventory.mjs';
import { parsePairedRouteGates, parsePairedRouteSettings } from './paired-route-plan.mjs';
import { readGatedPortalBatch } from './portal-gated-batch-plan.mjs';
import { trackGatedPortalBatch } from './portal-gated-batch-trace.mjs';
import { parseRoutePairs, readPortalDialogues } from './portal-prerequisite-dialogue.mjs';
import { parsePortalLogic, readPortalPrerequisiteSpawn } from './portal-prerequisite-spawn.mjs';

const stock = {
  'spawns/all.spawn': '9c28aba407bdf31fb731f702623560ac8071276539ef99911d8b45df74de107b',
  'configs/sr_teleport_sections.ltx': '3866ea01486cce1498a9be57910a8eac36f45cebe2a5c8b673130f48ae813010',
  'scripts/scripts/txr_routes.script': '0c5a22ef4fb146e7281bc7e8f3def89411c6a88c9c6ae9b0ed63e21aadd8385f',
  'scripts/scripts/ui_sr_teleport.script': 'ebc6c5ac6b54cdc5e9de2f9b9566eb80318f984622ea2e17eb79e53129468dec',
  'scripts/scripts/xr_effects.script': '9a5526c308e690eddf32fc14e440ea88fdb6fd5e98ab19af944d42f1a292ee19',
  'scripts/scripts/bind_level_changer.script': 'be428367c94375569768e8c56be5c1578feac9fb0323034b206cf288c987e90d',
  'scripts/scripts/itms_manager.script': 'fd985b275fa97b6b3357f89e19b09ae43e6c3d844bc99c0551d6e475bc8ad6e5',
  'scripts/scripts/dialogs_lostzone.script': 'e210ad6254c6f0718961c0423c3aca248dca1609b51d14adf34df46c77596cc9',
  'config/configs/scripts/sr_teleport_logic.ltx': '86fd073613ad859ab18c36602ee30970db8d3435d4d4b6ac15413b2be68663e8',
  'config/configs/scripts/pripyat/pri_b306_ph_button.ltx': '5bae6e1be3483e7febf1182c1d2a851eb03d980a87912aae64cb9c742a6f8d8c',
  'config/configs/scripts/pripyat/pri_b306_sr_generator.ltx': '49d3ae937a5858f89b5f31781ac2e103b780bae7838c4efca080d81a0c379c21',
  'config/configs/scripts/labx8/lx8_lift_button.ltx': '282af6c0d116b4d9c2e9567185a6c466ed2137ba5def26c18e8809fc2b4d642a',
  'config/configs/gameplay/dialogs.xml': 'aff63a6a07199a5e69ff354a63a8cea0ab939d39313c27cc78d9a5a22ed47a73',
  'config/configs/gameplay/dialogs_lostzone_hb.xml': '862ed9f5f5feb17935b5228b9fe8bf9ead30b2cba7724008ef8dc7fe7275ad85',
  'config/configs/gameplay/character_desc_escape.xml': '3ee734324d8d492e9da2fd0d7ecd3eecba758a2d7902e0617d9ffd9666299924',
  'config/configs/gameplay/character_desc_bar.xml': 'f4a849d33d3a2c7ae816e36d890c17a5e0b2affb0fb2bea4f598c879ae0bfded',
  'config/configs/gameplay/character_desc_darkvalley.xml': '817efaf0d2e188b282277596f57065c76b777c203eed242d94f68eb520d636f9',
  'config/configs/gameplay/character_desc_jupiter.xml': '74e40a0f309579bb57dc91dd1e04d039a6dfb3382081afcd12d76000c3e7e299',
  'config/configs/gameplay/character_desc_zaton.xml': '46ddc11d627d5573faab15a2fbd7369af197fea894947979edeb066878e900a5',
  'config/configs/ui/game_tutorials.xml': '3761d6eda725690bc8dfd4919d34786f6c7ef5eb9c97c834dea21539a0fb59ee',
  'config/configs/plugins/mlr.ltx': 'cfc4f0a84b5ae053d5a03f2e28119fede86c61a55c1f593c75bab56e6b944be8',
};
const local = fileURLToPath(new URL('../.local/', import.meta.url));
const cordon = 'l01_escape';
const lab = 'labx8';
const srLogic = 'scripts\\sr_teleport_logic.ltx';
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

function readBounded(path, limit) {
  const info = lstatSync(path);
  if (!info.isFile() || !info.size || info.size > limit) throw Error(`Expected bounded local input ${path}`);
  const bytes = readFileSync(path);
  if (bytes.length !== info.size) throw Error(`Input changed during read ${path}`);
  return bytes;
}

function readStock(root, file, limit = 1024 * 1024) {
  const bytes = readBounded(join(root, file), limit);
  if (createHash('sha256').update(bytes).digest('hex') !== stock[file]) throw Error(`Stock hash mismatch for ${file}`);
  return bytes;
}

function readTour({ audit, portalDir, unpacker, nativeTrace }) {
  if (!nativeTrace) return new Map();
  const plan = readGatedPortalBatch({ audit, portalDir, unpacker });
  const trace = readBounded(nativeTrace, 2 * 1024 * 1024).toString('utf8');
  const rows = trace.trimEnd().split(/\r?\n/);
  const tag = /^portal-gated-v1 ([a-f0-9]{32}) /.exec(rows[0])?.[1];
  if (!tag) throw Error('Expected a tagged native default-discovery trace');
  const tracker = trackGatedPortalBatch(plan, tag);
  for (const row of rows) tracker.ingest(row);
  const proof = tracker.report();
  if (!proof.ok) throw Error(`Native tour did not verify: ${proof.error ?? 'incomplete trace'}`);
  return new Map(plan.legs.map(leg => [leg.id, leg.changer]));
}

function isStockGate(source, handoffs, legal) {
  return source?.config?.toLowerCase() === srLogic && handoffs.length === 1 && legal;
}

export function associatePortalPrerequisite({ id, source, target, rejectPath, handoffs, natives, production }) {
  if (production) {
    return { method: 'production', native: natives.find(row => row.routes.includes(id)) };
  }
  if (!source || !target || source.level === target || handoffs.length !== 1) return { method: 'unresolved' };
  const pair = natives.filter(row => row.source.level === source.level && row.target === target);
  const matches = pair.filter(row => distance(handoffs[0], row.source) <= 2.5);
  const linked = rejectPath ? matches.filter(row => row.rejectPath === rejectPath) : [];
  const candidates = linked.length ? linked : matches;
  if (candidates.length === 1) return { method: linked.length ? 'reject-path-and-position' : 'position-candidate', native: candidates[0] };
  return { method: 'unresolved', possible: pair.map(row => row.name) };
}

function classify({ id, binding, tour, gate, purchase, stories, itemUse, originReachable }) {
  if (tour.has(id) && tour.get(id) === binding.native?.name) return 'native-passed';
  if (!binding.native || !gate?.from || !gate.to) return 'needs-source-or-native-association';
  if (binding.method !== 'production') return 'check-stock-handoff-at-runtime';
  if (gate.groups.includes('general') && originReachable) return 'default-discovery-candidate';
  if (purchase && originReachable) return 'buy-route-candidate';
  if (gate.groups.length) return 'faction-start-or-stock-discovery';
  if (stories.length || itemUse) return 'stock-story-or-item';
  return purchase ? 'buy-route-after-reaching-map' : 'discovery-source-unresolved';
}

export function buildPortalPrerequisites({ inventory, spawn, settings, gates, pairs, dialogue, tour = new Map(), labAccess, itemUnlock }) {
  const native = inventory.native.filter(row => row.status === 'cross-map');
  const players = new Set([cordon]);
  for (const route of inventory.catalogue.routes) if (tour.has(route.id)) { players.add(route.from); players.add(route.to); }
  const production = new Set(inventory.catalogue.routes.map(route => route.id));
  const scripts = [...settings].map(([id, config]) => {
    const records = spawn.portals.filter(row => row.section === 'space_restrictor' && (row.name === id || row.storyId === id));
    const [source] = records.length === 1 ? records : [];
    const gate = gates.routes.get(id);
    const handoff = config.get('path');
    const handoffs = spawn.paths.get(handoff) ?? [];
    const rejectPath = config.get('reject_path');
    const confirmedSource = isStockGate(source, handoffs, gate?.from === source?.level && !config.has('position'));
    const binding = confirmedSource ? associatePortalPrerequisite({ id, source, target: gate?.to, rejectPath, handoffs,
      natives: native, production: production.has(id) }) : { method: 'unresolved' };
    const pair = pairs.get(id);
    const purchase = dialogue.purchases.get(pair);
    const stories = dialogue.stories.get(pair) ?? [];
    const itemUse = pair === 'val/x18' ? itemUnlock : undefined;
    const lift = gate?.to === lab ? labAccess.enter : gate?.from === lab ? labAccess.exit : undefined;
    const originReachable = players.has(source?.level);
    return { id, from: source?.level ?? gate?.from ?? null, to: gate?.to ?? null, source: source?.name ?? null,
      config: source?.config ?? null, event: confirmedSource ? 'on_actor_inside' : null,
      enableSetting: config.get('enable'), path: handoff, handoffEvidence: handoffs,
      handoffOnSourceMap: handoffs.length === 1 && !!source?.level && source.level === handoffs[0].level, rejectPath,
      discovery: { groups: gate?.groups ?? [], savedRouteKey: `routes_${id}`, purchase, stories, itemUse },
      labAccess: lift, association: binding.method, native: binding.native?.name ?? null, possibleNative: binding.possible,
      originReachable, status: classify({ id, binding, tour, gate, purchase, stories, itemUse, originReachable }) };
  });
  const crossings = native.map(row => {
    const record = spawn.portals.find(object => object.objectId === row.objectId && object.name === row.name);
    if (!record) throw Error(`No pinned spawn record for ${row.name}`);
    const related = scripts.filter(route => route.native === row.name && route.from === row.source.level);
    const lift = row.target === lab ? labAccess.enter : row.source.level === lab ? labAccess.exit : undefined;
    return { name: row.name, spawnId: row.spawnId, objectId: row.objectId, from: row.source.level, to: row.target,
      shapeCount: row.shapes.spheres + row.shapes.boxes, serializedEnabled: row.serializedEnabled, silent: row.silent,
      rejectPath: row.rejectPath, stockConfig: record.config ?? null, storyId: record.storyId ?? null, labAccess: lift,
      routes: related.map(({ id }) => id), status: related.some(route => route.status === 'native-passed') ? 'native-passed'
        : related.length ? 'script-prerequisites-indexed' : lift ? 'stock-lift-or-story-playthrough' : 'native-approach-unresolved' };
  });
  return { version: 1, discoveryPolicy: { contactEffect: 'xr_effects.sr_teleport', defaultCheck: 'txr_routes.scan_route',
    persistedCheck: 'mlr_utils.load_var', openAllCounted: false, ltxEnableUsedByStockUi: false },
  native: crossings, scripted: scripts, sellers: dialogue.sellers };
}

export function readPortalPrerequisites({ portalDir = join(local, 'mapdata8'), unpacker = join(local, 'unpacker'),
  audit = join(local, 'portal-batch', 'combined-coverage.json'), nativeTrace } = {}) {
  const text = file => readStock(unpacker, file).toString('latin1');
  const script = name => text(`scripts/scripts/${name}.script`);
  const config = name => text(`config/configs/${name}`);
  const spawnBytes = readStock(portalDir, 'spawns/all.spawn', 128 * 1024 * 1024);
  const sections = readStock(portalDir, 'configs/sr_teleport_sections.ltx').toString('latin1');
  const settings = parsePairedRouteSettings(sections);
  const routeLua = script('txr_routes');
  const ui = script('ui_sr_teleport');
  const activeUi = ui.replace(/--\[\[[\s\S]*?\]\]--/g, '');
  const logic = parsePortalLogic(config(srLogic.replaceAll('\\', '/')));
  const effects = script('xr_effects');
  if (!logic.some(row => row.key === 'on_actor_inside' && row.value === 'sr_idle@run %=sr_teleport%') ||
      !activeUi.includes('txr_routes.scan_route(self.name)') || !activeUi.includes('mlr_utils.load_var("routes_"..self.name)') ||
      activeUi.includes('ini:r_string_ex(self.name,"enable")') ||
      !effects.includes('ui_sr_teleport.msg_box_ui(npc,p and p[1],p and p[2])') ||
      !script('bind_level_changer').includes('obj:set_level_changer_invitation(se_abstract.hint)')) throw Error('Stock portal path changed');
  const inventory = parsePortalInventory(spawnBytes, sections);
  const profiles = Object.fromEntries(Object.entries({ l01_escape: 'escape', l05_bar: 'bar', l04_darkvalley: 'darkvalley',
    jupiter: 'jupiter', zaton: 'zaton' }).map(([level, name]) => [level, config(`gameplay/character_desc_${name}.xml`)]));
  const dialogue = readPortalDialogues({ routes: routeLua, dialogue: config('gameplay/dialogs.xml'), prices: config('plugins/mlr.ltx'),
    story: script('dialogs_lostzone'), storyDialogue: config('gameplay/dialogs_lostzone_hb.xml'), profiles });
  const spawn = readPortalPrerequisiteSpawn(spawnBytes, new Set([...settings.values()].map(fields => fields.get('path')).filter(Boolean)));
  const evidence = (file, keys) => ({ file, bindings: spawn.portals.filter(row => row.config?.replaceAll('\\', '/') === file)
    .map(({ name, level }) => ({ name, level })), rules: parsePortalLogic(config(file)).filter(row => keys.includes(row.key)) });
  const tutorial = /<pri_b306_generator>[\s\S]*?<action id="(use)"[^>]*>(xr_effects\.pri_b306_generator_start)<\/action>/.exec(config('ui/game_tutorials.xml'));
  const generator = /function pri_b306_generator_start[^\n]*\n\s*if xr_conditions\.actor_in_zone\(actor, npc, \{"(\w+)"\}\) then\s*give_info\("(\w+)"\)/.exec(effects);
  if (!tutorial || !generator) throw Error('Stock Lab X-8 generator action changed');
  const labAccess = {
    enter: [{ file: 'ui/game_tutorials.xml', input: tutorial[1], action: tutorial[2], zone: generator[1], grantedInfo: generator[2] },
      evidence('scripts/pripyat/pri_b306_sr_generator.ltx', ['on_actor_inside', 'on_info', 'on_info2', 'on_game_timer']),
      { ...evidence('scripts/pripyat/pri_b306_ph_button.ltx', ['on_info', 'on_use', 'on_game_timer']),
        key: { item: 'zat_a23_labx8_key', serializedPlacement: spawn.placements.has('zat_a23_labx8_key') } }],
    exit: [evidence('scripts/labx8/lx8_lift_button.ltx', ['on_info', 'on_use', 'on_game_timer'])],
  };
  const itemUse = script('itms_manager');
  const itemUnlock = /if \(sec == "(mlr_strelok_item_01)"\) then\s+txr_routes\.open_route\("val","x18"\)/.exec(itemUse)?.[1];
  if (!itemUnlock || !itemUse.includes('RegisterScriptCallback("actor_on_item_use",actor_on_item_use)')) throw Error('Stock item route hook changed');
  return buildPortalPrerequisites({ inventory, settings, spawn, gates: parsePairedRouteGates(routeLua), pairs: parseRoutePairs(routeLua),
    dialogue, labAccess, itemUnlock: { item: itemUnlock, callback: 'itms_manager.actor_on_item_use',
      serializedPlacement: spawn.placements.has(itemUnlock) },
    tour: readTour({ audit, portalDir, unpacker, nativeTrace }) });
}

export function nextPortalChecks({ scripted }) {
  const concise = ({ id, from, to, native, discovery, association }) => ({ id, from, to, native, association,
    ...(discovery.purchase && { purchase: discovery.purchase }) });
  const defaultCandidates = scripted.filter(row => row.status === 'default-discovery-candidate');
  const paid = scripted.filter(row => row.status === 'buy-route-candidate');
  return {
    defaultCandidates: defaultCandidates.map(concise),
    reciprocalPurchases: paid.filter(({ from, to }) => from < to && paid.some(other => other.from === to && other.to === from))
      .map(row => ({ outward: concise(row), returns: paid.filter(other => other.from === row.to && other.to === row.from).map(concise) })),
    defaultHandoffReview: scripted.filter(row => row.status === 'check-stock-handoff-at-runtime' && row.originReachable &&
      row.discovery.groups.includes('general')).map(concise),
  };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { 'portal-dir': { type: 'string' }, unpacker: { type: 'string' }, audit: { type: 'string' },
      'native-trace': { type: 'string' }, route: { type: 'string' }, summary: { type: 'boolean' }, next: { type: 'boolean' }, output: { type: 'string' } } });
    if ([values.route, values.summary, values.next].filter(Boolean).length > 1) throw Error('Choose --route, --summary or --next');
    const report = readPortalPrerequisites({ portalDir: values['portal-dir'], unpacker: values.unpacker, audit: values.audit,
      nativeTrace: values['native-trace'] });
    const counts = rows => rows.reduce((result, { status }) => ({ ...result, [status]: (result[status] ?? 0) + 1 }), {});
    const data = values.next ? nextPortalChecks(report) : values.summary ? { native: counts(report.native), scripted: counts(report.scripted) } : values.route ? {
      native: report.native.filter(row => row.name === values.route || row.routes.includes(values.route)),
      scripted: report.scripted.filter(row => row.id === values.route || row.native === values.route),
    } : report;
    if (values.route && !data.native.length && !data.scripted.length) throw Error(`Unknown stock portal ${values.route}`);
    const json = JSON.stringify(data, null, 2) + '\n';
    if (values.output) writeFileSync(values.output, json, { flag: 'wx' });
    else process.stdout.write(json);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
