import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { surfaceLevels } from '../src/maps.mjs';
import { stockCatalogue } from '../src/story-catalogue.mjs';

const spawnHash = '9c28aba407bdf31fb731f702623560ac8071276539ef99911d8b45df74de107b';
const id = /^[a-zA-Z0-9_.-]{1,80}$/;
const ambiguous = Symbol('ambiguous field');
const list = (value) => typeof value === 'string' ? value.split(',').map((part) => part.trim()).filter(Boolean) : [];
const roster = (value) => typeof value === 'string' ? value.match(/[a-zA-Z0-9_.\\-]+/g) ?? [] : [];
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const order = (a, b) => compare(a.home, b.home) || compare(a.section, b.section);

function need(condition, message) {
  if (!condition) throw Error(message);
}

function chunks(bytes) {
  const result = new Map();
  for (let at = 0; at < bytes.length;) {
    need(at + 8 <= bytes.length, 'Truncated stock spawn chunk header');
    const key = bytes.readUInt32LE(at), end = at + 8 + bytes.readUInt32LE(at + 4);
    need(end <= bytes.length && !result.has(key), 'Invalid stock spawn chunk');
    result.set(key, bytes.subarray(at + 8, end));
    at = end;
  }
  return result;
}

function stringZ(bytes, at) {
  const end = bytes.indexOf(0, at);
  need(at >= 0 && at < bytes.length && end !== -1, 'Unterminated stock spawn string');
  return [bytes.toString('latin1', at, end), end + 1];
}

function graphLevelReader(graph) {
  need(graph?.length >= 28 && graph[0] === 10, 'Expected the stock version 10 game graph');
  const names = new Map();
  let at = 28;
  for (let i = 0; i < graph[27]; i++) {
    const [name, next] = stringZ(graph, at);
    need(id.test(name) && next + 13 <= graph.length && !names.has(graph[next + 12]), 'Invalid stock level header');
    names.set(graph[next + 12], name);
    at = stringZ(graph, next + 13)[1] + 16;
  }
  const vertexCount = graph.readUInt16LE(1);
  need(at + vertexCount * 42 <= graph.length, 'Truncated stock game vertices');
  return (vertex) => Number.isInteger(vertex) && vertex >= 0 && vertex < vertexCount
    ? names.get(graph[at + vertex * 42 + 24]) : undefined;
}

function record(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

// The pinned spawn is read in place. Keep only identities, level associations and config paths.
export function readSpawnProof(bytes) {
  const root = chunks(bytes);
  const levelForVertex = graphLevelReader(root.get(4));
  const smarts = new Map(), placements = new Set(), patrols = new Map();
  const spawnGraph = chunks(root.get(1));
  const objects = chunks(spawnGraph.get(1));
  need(spawnGraph.get(0)?.readUInt32LE() === objects.size, 'Incorrect stock spawn vertex count');
  for (const object of objects.values()) {
    const packet = chunks(chunks(object).get(1)).get(0);
    need(packet?.length >= 6 && packet.readUInt16LE() === packet.length - 2 && packet.readUInt16LE(2) === 1,
      'Invalid stock spawn packet');
    const [section, replacedAt] = stringZ(packet, 4);
    placements.add(section);
    if (section !== 'smart_terrain') continue;
    const [name, header] = stringZ(packet, replacedAt);
    // Version 128 header ends after the variable client data, spawn ID and state size.
    need(header + 48 <= packet.length && packet.readUInt16LE(header + 36) === 128, 'Unsupported smart spawn packet');
    const state = header + 48 + packet.readUInt16LE(header + 42);
    need(state + 18 < packet.length, 'Truncated stock smart state');
    const level = levelForVertex(packet.readUInt16LE(state));
    const [custom] = stringZ(packet, state + 18);
    const cfg = unique(parseLtx(custom), 'smart_terrain')?.fields.get('cfg');
    if (level) record(smarts, name, { level, cfg });
  }

  const paths = chunks(root.get(3));
  const pathEntries = chunks(paths.get(1));
  need(paths.get(0)?.readUInt32LE() === pathEntries.size, 'Incorrect stock patrol count');
  for (const path of pathEntries.values()) {
    const entry = chunks(path);
    const [name] = stringZ(entry.get(0), 0);
    const first = chunks(chunks(entry.get(1)).get(1)).get(0);
    if (!first) continue;
    const vertex = chunks(first);
    need(vertex.get(0)?.readUInt32LE() === 0, 'Invalid stock patrol start vertex');
    const point = vertex.get(1);
    const at = stringZ(point, 0)[1];
    need(at + 22 === point.length, 'Invalid stock patrol point');
    record(patrols, name, levelForVertex(point.readUInt16LE(at + 20)));
  }
  return { smarts, placements, patrols, levelForVertex };
}

function parseLtx(text) {
  const sections = new Map();
  let current;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split(';', 1)[0].trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[')) {
      const match = /^\[([^\]]+)\]\s*(?::\s*(.*))?$/.exec(line);
      current = match && { parents: list(match[2]), fields: new Map() };
      if (current) record(sections, match[1].trim(), current);
      continue;
    }
    const match = /^([^=]+?)(?:\s*=\s*(.*))?$/.exec(line);
    if (!current || !match) continue;
    const key = match[1].trim();
    current.fields.set(key, current.fields.has(key) ? ambiguous : match[2]?.trim() ?? '');
  }
  return sections;
}

const unique = (index, name) => index.get(name)?.length === 1 ? index.get(name)[0] : undefined;

function field(index, name, key, stack = new Set()) {
  if (stack.has(name) || (index.get(name)?.length ?? 0) > 1) return ambiguous;
  const section = unique(index, name);
  if (!section) return;
  if (section.fields.has(key)) return section.fields.get(key);
  const branch = new Set([...stack, name]);
  const inherited = new Set(section.parents.map((parent) => field(index, parent, key, branch)).filter((value) => value !== undefined));
  if (inherited.size > 1) return ambiguous;
  return inherited.values().next().value;
}

function loadIndex(files) {
  const index = new Map();
  for (const file of files) for (const [name, definitions] of parseLtx(readFileSync(file, 'latin1'))) {
    for (const definition of definitions) record(index, name, definition);
  }
  return index;
}

export function auditCatalogue({ actors, squads, simulation, proof, smartConfig, allowedLevels = surfaceLevels }) {
  const homes = new Map(), identities = new Map(), members = new Map(), squadStories = new Set();
  const respawns = new Map(), configs = new Map();
  for (const [smart, placements] of proof.smarts) for (const { cfg } of placements) {
    if (!configs.has(cfg)) configs.set(cfg, smartConfig(cfg));
    const config = configs.get(cfg);
    if (!config) continue;
    const respawnSection = field(config, 'smart_terrain', 'respawn_params');
    const rules = unique(config, respawnSection);
    if (!rules) continue;
    for (const rule of rules.fields.keys()) {
      const names = roster(field(config, rule, 'spawn_squads'));
      const count = field(config, rule, 'spawn_num');
      for (const squad of names) record(respawns, squad, { smart, names, count });
    }
  }
  for (const [smart, blocks] of simulation) for (const block of blocks) {
    for (const [squad, count] of block.fields) record(homes, squad, { smart, count });
  }
  for (const [section, definitions] of actors) {
    for (const definition of definitions) {
      const declared = definition.fields.get('story_id');
      if (typeof declared === 'string') record(identities, declared, section);
    }
    const effective = field(actors, section, 'story_id');
    if (typeof effective === 'string' && !definitions.some((def) => def.fields.get('story_id') === effective))
      record(identities, effective, section);
  }
  for (const [squad, definitions] of squads) {
    squadStories.add(field(squads, squad, 'story_id'));
    for (const { fields } of definitions) squadStories.add(fields.get('story_id'));
    for (const key of ['npc', 'npc_random']) {
      const names = definitions.length === 1 ? roster(field(squads, squad, key))
        : definitions.flatMap(({ fields }) => roster(fields.get(key)));
      for (const section of names) record(members, section, { squad, key });
    }
  }

  const allowed = new Set(allowedLevels);
  const catalogue = [], evidence = [];
  for (const [section, occurrences] of members) {
    if (occurrences.length !== 1 || !id.test(section) || proof.placements.has(section)) continue;
    const { squad, key } = occurrences[0];
    const random = field(squads, squad, 'npc_random');
    const fixed = field(squads, squad, 'npc');
    const count = list(field(squads, squad, 'npc_in_squad'));
    const fixedMember = key === 'npc' && [undefined, ''].includes(random);
    const singleChoice = key === 'npc_random' && [undefined, ''].includes(fixed) &&
      roster(random).length === 1 && (count.length === 1 || count.length === 2) && count.every((value) => value === '1');
    if (!fixedMember && !singleChoice) continue;
    const actor = unique(actors, section);
    const scriptStoryId = actor?.fields.get('story_id');
    if (typeof scriptStoryId !== 'string' || !id.test(scriptStoryId) || ['-', 'actor'].includes(scriptStoryId) ||
        identities.get(scriptStoryId)?.length !== 1 || field(actors, section, 'class') !== 'AI_STL_S' ||
        field(actors, section, 'custom_data') !== 'default_custom_data.ltx' ||
        field(squads, squad, 'class') !== 'ON_OFF_S' || squadStories.has(scriptStoryId) ||
        ![undefined, '', 'false', 'off', '0'].includes(field(squads, squad, 'common'))) continue;
    const assignments = homes.get(squad);
    if (assignments?.length !== 1 || !['', '1'].includes(assignments[0].count)) continue;
    const { smart } = assignments[0];
    const located = unique(proof.smarts, smart);
    if (!located || !allowed.has(located.level)) continue;
    const squadStory = field(squads, squad, 'story_id');
    if ((respawns.get(squad) ?? []).some((placement) => placement.smart !== smart || placement.names.length !== 1 ||
        typeof squadStory !== 'string' || typeof placement.count !== 'string' ||
        placement.count.replace(/\s/g, '') !== `{!squad_exist(${squadStory})}1,0`)) continue;
    const config = configs.get(located.cfg);
    if (!config || !unique(config, 'smart_terrain')) continue;
    const home = located.level;
    const spawnVid = field(squads, squad, 'spawn_vid') ?? field(config, squad, 'spawn_vid');
    const spawnPoint = field(squads, squad, 'spawn_point') ?? field(config, squad, 'spawn_point') ??
      field(config, 'smart_terrain', 'spawn_point');
    if (spawnVid !== undefined && spawnVid !== '') {
      const vertex = typeof spawnVid === 'string' && /^\d+:(\d+)$/.exec(spawnVid);
      if (!vertex || proof.levelForVertex(Number(vertex[1])) !== home) continue;
    } else if (spawnPoint !== undefined && spawnPoint !== '' && unique(proof.patrols, spawnPoint) !== home) {
      continue;
    }
    const target = field(squads, squad, 'target_smart');
    if (target === ambiguous || (target && id.test(target) && target !== 'nil' && unique(proof.smarts, target)?.level !== home)) continue;
    catalogue.push({ home, section, scriptStoryId });
    evidence.push({ home, section, squad, smart });
  }
  return { catalogue: catalogue.sort(order), evidence: evidence.sort(order) };
}

export function discoverStockCatalogue(configDir, spawnFile) {
  need(statSync(spawnFile).size === 97368972, 'Expected the pinned stock all.spawn size');
  const bytes = readFileSync(spawnFile);
  need(createHash('sha256').update(bytes).digest('hex') === spawnHash, 'Expected the pinned Anomaly 1.5.3 all.spawn');
  const root = (path) => join(configDir, ...path.split('/'));
  const spawnSections = readFileSync(root('creatures/spawn_sections.ltx'), 'latin1');
  const squadDir = root('misc/squad_descr');
  const actors = loadIndex([root('creatures/m_stalker.ltx'), ...[...spawnSections.matchAll(/^\s*#include\s+"(spawn_sections_\w+\.ltx)"/gm)]
    .map(([, file]) => root(`creatures/${file}`))]);
  const squads = loadIndex([root('misc/m_online_offline_group.ltx'), ...readdirSync(squadDir)
    .filter((file) => /^squad_descr_\w+\.ltx$/.test(file)).map((file) => join(squadDir, file))]);
  const simulation = loadIndex([root('misc/simulation.ltx')]);
  return auditCatalogue({
    actors, squads, simulation, proof: readSpawnProof(bytes),
    smartConfig(cfg) {
      if (typeof cfg !== 'string' || !/^scripts(?:[\\/][a-zA-Z0-9_-]+)+\.ltx$/.test(cfg)) return;
      try { return loadIndex([root(cfg.replaceAll('\\', '/'))]); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    },
  });
}

export function verifyStockCatalogue(actual, expected = stockCatalogue) {
  const annotate = (rows) => new Set(rows.map(({ home, section, scriptStoryId }) => `${home}/${section}/${scriptStoryId}`));
  const proved = annotate(actual), shipped = annotate(expected);
  need(proved.size === actual.length && shipped.size === expected.length, 'Duplicate stock catalogue entry');
  const missing = [...shipped].filter((key) => !proved.has(key));
  const added = [...proved].filter((key) => !shipped.has(key));
  if (missing.length || added.length)
    throw Error(`Stock story catalogue differs. Missing proof: ${missing.join(', ') || '(none)'}. New proof: ${added.join(', ') || '(none)'}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [configDir, spawnFile, option, ...extra] = process.argv.slice(2);
    if (!configDir || !spawnFile || (option && option !== '--discover') || extra.length)
      throw Error('Usage: node harness/story-catalogue.mjs <stock configs dir> <stock all.spawn> [--discover]');
    const { catalogue, evidence } = discoverStockCatalogue(configDir, spawnFile);
    if (option) console.log(JSON.stringify({ catalogue, evidence }, null, 2));
    else {
      verifyStockCatalogue(catalogue);
      console.log(`Verified ${catalogue.length} stock story actors on ${new Set(catalogue.map(({ home }) => home)).size} maps.`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
