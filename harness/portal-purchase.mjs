import { createHash } from 'node:crypto';
import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, parse, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { loadPortalInventory } from '../src/portal-inventory.mjs';
import { fare as price, sidorovich } from './portal-earn-plan.mjs';
import { readGatedPortalBatch } from './portal-gated-batch-plan.mjs';
import { runNative } from './portal-gated-drive.mjs';
import { readPortalPrerequisites } from './portal-prerequisite.mjs';

const local = fileURLToPath(new URL('../.local/', import.meta.url));
const paid = ['mar_space_restrictor_to_agroprom_1', 'agr_space_restrictor_to_marsh_1'];
const connectors = ['esc_space_restrictor_to_marsh_1', 'mar_space_restrictor_to_escape_1'];
const dialoguePath = 'config/configs/gameplay/dialogs.xml';
const dialogueHash = 'aff63a6a07199a5e69ff354a63a8cea0ab939d39313c27cc78d9a5a22ed47a73';
const loadoutHash = 'a230b1ad6f27f6738fd2c2ee78154d7e2f692d7a9f02c5c17c07e295e702fca2';
const tagPattern = /^[a-f0-9]{32}$/;
const saveStem = /^zonem_l01_escape_[0-9a-f]{32}$/;

function read(path, maximum, optional = false) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat && optional) return;
  if (!stat?.isFile() || stat.size > maximum) throw Error('Expected a bounded local purchase input');
  return readFileSync(path);
}

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export function renderPurchaseDialogue(bytes) {
  if (hash(bytes) !== dialogueHash) throw Error('Expected the pinned stock buy_route dialogue XML');
  const xml = bytes.toString('latin1');
  const start = xml.indexOf('<dialog id="buy_route">'), end = xml.indexOf('</dialog>', start);
  if (start < 0 || end <= start) throw Error('Missing stock buy_route section');
  const block = xml.slice(start, end);
  // Native sort order exposes topic and offer on key 1. The original branch,
  // predicates, speaker order, text and action remain in the same XML graph.
  const updated = block.replace('<dialog id="buy_route">', '<dialog id="buy_route" priority="2000000000">')
    .replace('<text>st_buy_route_0</text>', '<text>st_buy_route_0</text><script_text>zonem_portal_purchase.buy_caption</script_text>')
    .replace('<phrase id="29">', '<phrase id="29"><goodwill>2000000000</goodwill>');
  if (!updated.includes('buy_caption') || !updated.includes('<phrase id="29"><goodwill>')) throw Error('Stock buy_route layout changed');
  return Buffer.from(xml.slice(0, start) + updated + xml.slice(end), 'latin1');
}

export function parsePurchaseReceipt(text, tag) {
  if (!tagPattern.test(tag) || typeof text !== 'string' || text.length > 128) throw Error('Invalid purchase receipt');
  const match = new RegExp(`^${tag} (\\d+) (\\d+) (\\d+) (\\d+)\n$`).exec(text);
  if (!match) throw Error('Invalid scoped purchase receipt');
  const [actor, seller, before, after] = match.slice(1).map(Number);
  if (actor > 65534 || seller > 65534 || actor === seller || !Number.isSafeInteger(before) || !Number.isSafeInteger(after) ||
      before > 4294967295 || before - after !== price) throw Error('Purchase receipt does not prove exact stock payment');
  return { actor, seller, before, after, price, dialogue: 'buy_route', phrase: '29', stockRoutes: paid };
}

function stockLoadout(unpacker) {
  const data = read(join(unpacker, 'config/configs/items/settings/new_game_loadouts.ltx'), 1024 * 1024);
  if (hash(data) !== loadoutHash) throw Error('Stock starting funds hash mismatch');
  const funds = Object.fromEntries([...data.toString('latin1').matchAll(/^\[(\w+)_money\]\s*\r?\n\s*money\s*=\s*(\d+)/gm)]
    .map(([, faction, money]) => [faction, Number(money)]));
  if (funds.stalker !== 1000 || Object.values(funds).some(money => money >= price)) throw Error('Stock starting funds profile changed');
  return funds;
}

export function readPurchasePlan({ portalDir = join(local, 'mapdata8'), unpacker = join(local, 'unpacker'),
  audit = join(local, 'portal-batch', 'combined-coverage.json') } = {}) {
  const stock = readPortalPrerequisites({ portalDir, unpacker, audit });
  const inventory = loadPortalInventory({ spawnPath: join(portalDir, 'spawns', 'all.spawn'),
    sectionsPath: join(portalDir, 'configs', 'sr_teleport_sections.ltx') });
  const geometry = JSON.parse(read(audit, 2 * 1024 * 1024));
  const defaults = readGatedPortalBatch({ audit, portalDir, unpacker, requested: connectors });
  if (defaults.legs.length !== 2 || !defaults.legs.every((leg, index) => leg.id === connectors[index] && leg.gate.groups.includes('general')) ||
      !stock.sellers.l01_escape.includes(sidorovich.profile)) throw Error('Missing stock Cordon connector or seller profile');
  const purchases = paid.map((id) => {
    const route = stock.scripted.find(row => row.id === id);
    const native = inventory.native.find(row => row.name === route?.native && row.routes.includes(id));
    const authored = inventory.catalogue.routes.find(row => row.id === id);
    const evidence = geometry.scripted.find(row => row.id === id);
    if (!route || route.association !== 'production' || route.enableSetting !== 'true' || route.discovery.groups.length ||
        route.discovery.purchase?.price !== price || route.discovery.purchase.phrase !== '29' || !native?.silent || !native.serializedEnabled ||
        evidence?.geometryStatus !== 'passed' || evidence.lookup !== 'passed' || !isDeepStrictEqual(evidence.arrival, authored?.arrival) ||
        !isDeepStrictEqual(evidence.handoff, authored?.handoff) || !isDeepStrictEqual(evidence.trigger, authored?.trigger) ||
        geometry.native.filter(row => row.name === native.name && row.geometryStatus === 'passed' && row.routes.includes(id)).length !== 1) {
      throw Error(`Missing pinned paid-route prerequisites for ${id}`);
    }
    return { ...authored, angles: native.angles, path: route.path, gate: { paid: true, groups: [] } };
  });
  const legs = [defaults.legs[0], ...purchases, defaults.legs[1]].map((leg, index) => ({ ...leg, step: index + 1, target: paid.includes(leg.id) }));
  if (legs.some((leg, index) => leg.from !== (legs[index - 1]?.to ?? defaults.start)) || legs.at(-1).to !== defaults.start)
    throw Error('Expected the reciprocal stock Marsh–Agroprom itinerary');
  return { version: 1, start: defaults.start, knownFactions: defaults.knownFactions, targetCount: 2, legs,
    purchase: { price, faction: 'stalker', seller: sidorovich.storyId, sellerProfile: sidorovich.profile, dialogue: 'buy_route', phrase: '29',
      startingFunds: stockLoadout(unpacker), visitedEndpoint: ['k00_marsh', 'l03_agroprom'], freshProfileAffordable: false } };
}

function inside(root, path) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
}

function stageCheckpoint(source, worker) {
  const dir = realpathSync(source);
  if (parse(dir).root.toLowerCase() !== 'e:\\' || inside(worker, dir) || inside(dir, worker)) throw Error('Use a separate stopped E: checkpoint');
  if (basename(dir) === 'zonem_saves' && lstatSync(join(dir, '..', '..', '.zonem-host.lock'), { throwIfNoEntry: false }))
    throw Error('Copy a committed checkpoint from a stopped disposable worker first');
  const name = 'zonem-l01_escape.json';
  const { version, level, stem, size, sha256, companion } = JSON.parse(read(join(dir, name), 64 * 1024));
  if (version !== 1 || level !== 'l01_escape' || !saveStem.test(stem)) throw Error('Expected a committed Cordon worker checkpoint');
  const target = join(worker, 'appdata', 'zonem_saves');
  mkdirSync(target, { recursive: true });
  const save = (extension, expected) => {
    const path = join(dir, stem + extension);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info?.isFile() || info.size !== expected?.size || info.size <= 0 || info.size > 128 * 1024 ** 2 ||
        !/^[a-f0-9]{64}$/.test(expected.sha256)) throw Error('Unexpected committed purchase checkpoint file');
    copyFileSync(path, join(target, stem + extension), constants.COPYFILE_EXCL);
  };
  save('.scop', { size, sha256 });
  if (companion !== null) save('.scoc', companion);
  writeFileSync(join(target, name), JSON.stringify({ version, level, stem, size, sha256, companion }) + '\n', { flag: 'wx' });
  // startWorker verifies the copied digests before starting Monolith.
}

function createPurchase({ checkpoint, unpacker, timeoutMs }) {
  let proof, scope;
  return {
    stage({ worker, tag }) {
      scope = tag;
      for (const file of ['scripts/txr_routes.script', 'scripts/ui_sr_teleport.script', 'scripts/xr_effects.script',
        'configs/plugins/mlr.ltx', 'configs/sr_teleport_sections.ltx', 'configs/scripts/sr_teleport_logic.ltx',
        'configs/gameplay/character_desc_escape.xml', 'configs/gameplay/dialogs_escape.xml']) {
        if (lstatSync(join(worker, 'gamedata', file), { throwIfNoEntry: false })) throw Error(`Use archived stock assets for ${file}`);
      }
      const dialogue = renderPurchaseDialogue(read(join(unpacker, dialoguePath), 1024 * 1024));
      const configs = join(worker, 'gamedata', 'configs', 'gameplay');
      mkdirSync(configs, { recursive: true });
      writeFileSync(join(configs, 'dialogs.xml'), dialogue, { flag: 'wx' });
      const scripts = join(worker, 'gamedata', 'scripts');
      mkdirSync(scripts, { recursive: true });
      const lua = readFileSync(new URL('./portal-purchase.script', import.meta.url), 'utf8').replace('__PURCHASE_TAG__', tag);
      writeFileSync(join(scripts, 'zonem_portal_purchase.script'), lua, { flag: 'wx' });
      stageCheckpoint(checkpoint, worker);
    },
    async run({ host, tag, signal }) {
      const status = file => join(host.dir, `portal-purchase-${file}.txt`);
      const readStatus = file => {
        try { return read(status(file), 256, true)?.toString('ascii'); }
        catch (error) { if (!['ENOENT', 'EBUSY', 'EACCES', 'EPERM'].includes(error.code)) throw error; }
      };
      writeFileSync(status('arm'), `${tag} buy\n`, { flag: 'wx' });
      const deadline = performance.now() + timeoutMs;
      while (performance.now() < deadline) {
        signal.throwIfAborted();
        if (host.child.exitCode !== null || host.child.signalCode !== null) throw Error('Native worker exited before stock purchase');
        const issue = readStatus('error');
        if (issue?.startsWith(`${tag} `) && issue.endsWith('\n')) throw Error(`Stock purchase stopped: ${issue.slice(tag.length + 1).trim()}`);
        const result = readStatus('proof');
        if (result?.endsWith('\n')) {
          proof = parsePurchaseReceipt(result, tag);
          return proof;
        }
        await delay(125, undefined, { signal });
      }
      throw Error('Timed out before stock purchase receipt');
    },
    verifiedFor(route, actor, tag) { return scope === tag && proof?.actor === actor && paid.includes(route); },
  };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { live: { type: 'boolean' }, source: { type: 'string' }, work: { type: 'string' },
      checkpoint: { type: 'string' }, 'portal-dir': { type: 'string' }, unpacker: { type: 'string', default: join(local, 'unpacker') },
      audit: { type: 'string' }, 'timeout-ms': { type: 'string', default: '120000' } } });
    const timeoutMs = Number(values['timeout-ms']);
    if (values.live && (process.platform !== 'win32' || !values.source || !values.work || !values.checkpoint || !Number.isInteger(timeoutMs) ||
        timeoutMs < 10000 || timeoutMs > 180000)) throw Error('Live purchase needs Windows, --source GAME, --work NEW_DIR and --checkpoint E:/ARCHIVED_SAVES');
    const plan = readPurchasePlan({ audit: values.audit, portalDir: values['portal-dir'], unpacker: values.unpacker });
    if (values.live) {
      const result = await runNative(values.source, values.work, plan, timeoutMs, paid,
        createPurchase({ checkpoint: values.checkpoint, unpacker: values.unpacker, timeoutMs }));
      if (!result.ok) process.exitCode = 1;
    } else console.log(JSON.stringify(plan, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
