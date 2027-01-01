import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

// Directory and file aliases in the unpacked configs whose names differ from game_levels.ltx.
const levelAliases = {
  agroprom_underground: 'l03u_agr_underground', bun: 'l10u_bunker',
  bunker: 'l10u_bunker', dead_city: 'l09_deadcity', katacomb: 'l11_hospital',
  katacomb_hospital: 'l11_hospital', labx16: 'l08u_brainlab', labx18: 'l04u_labx18',
  monolith_control: 'l12u_control_monolith', pole: 'y04_pole', stancia_1: 'l12_stancia',
  truck: 'k02_trucks_cemetery', underpass: 'jupiter_underground',
};

const utf8 = new TextDecoder('utf-8', { fatal: true });
const cp1251 = new TextDecoder('windows-1251');
const comments = xml => xml.replace(/<!--[\s\S]*?-->/g, '');
const slash = path => path.replaceAll('\\', '/');
const sorted = values => [...new Set(values)].sort();
const only = set => set.size === 1 ? set.values().next().value : '';

function read(file) {
  const bytes = readFileSync(file);
  try { return utf8.decode(bytes); } catch { return cp1251.decode(bytes); }
}

function files(dir, pattern, recursive = false) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = join(dir, entry.name);
    if (recursive && entry.isDirectory()) return files(file, pattern, true);
    return entry.isFile() && pattern.test(entry.name) ? [file] : [];
  }).sort();
}

function ltx(file) {
  const sections = new Map();
  let section;
  for (const raw of read(file).split(/\r?\n/)) {
    const line = raw.split(';', 1)[0].trim();
    const header = /^\[([^\]]+)\]\s*(?::\s*(.*))?$/.exec(line);
    if (header) {
      const [, name, parents = ''] = header;
      section = { values: new Map(), parents: parents.split(',').map(x => x.trim()).filter(Boolean) };
      sections.set(name.trim(), section);
      continue;
    }
    const field = /^([^=]+?)\s*=\s*(.+)$/.exec(line);
    if (section && field) section.values.set(field[1], field[2].trim());
  }
  return sections;
}

function tags(xml, tag) {
  return [...xml.matchAll(new RegExp(`<${tag}\\b[^>]*>([^<]+)</${tag}\\s*>`, 'gi'))]
    .map(match => match[1].trim()).filter(Boolean);
}

function blocks(xml, tag) {
  return xml.matchAll(new RegExp(`<${tag}\\b[^>]*\\bid\\s*=\\s*(["'])([^"']+)\\1[^>]*>([\\s\\S]*?)</${tag}\\s*>`, 'gi'));
}

function decode(value) {
  const entities = { amp: '&', apos: "'", gt: '>', lt: '<', quot: '"' };
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|apos|gt|lt|quot);/gi, (entity, key) => {
    if (key[0] !== '#') return entities[key] ?? entity;
    const code = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

function withIncludes(root, file, xml, visited = new Set([file])) {
  return xml.replace(/^[ \t]*#include\s+"([^"]+)"/gm, (_, include) => {
    const path = slash(include);
    const candidates = [resolve(root, path), resolve(dirname(file), path)];
    const target = candidates.find(candidate => {
      const fromRoot = slash(relative(root, candidate));
      return !fromRoot.startsWith('../') && fromRoot !== '..' && existsSync(candidate);
    });
    if (!target || visited.has(target)) return '';
    visited.add(target);
    return withIncludes(root, target, comments(read(target)), visited);
  });
}

function levelLookup(root) {
  const levels = new Set();
  const path = join(root, 'game_levels.ltx');
  if (existsSync(path)) {
    for (const { values } of ltx(path).values()) if (values.has('name')) levels.add(values.get('name'));
  }
  return label => {
    const alias = levelAliases[label] ?? label;
    if (levels.has(alias)) return alias;
    return [...levels].find(level => level.replace(/^[a-z]\d+u?_/, '') === alias) ?? '';
  };
}

function tagsForJob(sections, start) {
  const pending = [start];
  const visited = new Set();
  const fields = [];
  while (pending.length) {
    const name = pending.pop();
    if (visited.has(name)) continue;
    const section = sections.get(name);
    if (!section) continue;
    visited.add(name);
    pending.push(...section.parents);
    for (const [key, value] of section.values) {
      fields.push([key, value]);
      if (key === 'active' || /^on_/.test(key) || key === 'meet') {
        for (const next of value.match(/[\w@.-]+/g) ?? []) {
          if (sections.has(next) && !next.startsWith('logic@')) pending.push(next);
        }
      }
    }
  }
  return fields;
}

function knownProfiles(root, mapFor) {
  const result = new Map();
  const english = new Map();
  for (const file of files(join(root, 'text', 'eng'), /\.xml$/i)) {
    for (const [, , id, body] of blocks(comments(read(file)), 'string')) {
      const [name] = tags(body, 'text');
      if (name) english.set(id, decode(name));
    }
  }
  for (const file of files(join(root, 'gameplay'), /^character_desc.*\.xml$/i)) {
    const map = mapFor(basename(file, '.xml').slice('character_desc_'.length));
    for (const [, , id, raw] of blocks(comments(read(file)), 'specific_character')) {
      const body = withIncludes(root, file, raw);
      const [label = id] = tags(body, 'name');
      const [community = ''] = tags(body, 'community');
      const person = result.get(id) ?? {
        id, name: english.get(label) ?? decode(label), community, dialogs: new Set(), jobs: new Set(),
        paths: new Set(), covers: new Set(), tradeProfiles: new Set(), tasks: new Set(), storyIds: new Set(),
        spawnSections: new Set(), sources: new Set(), services: new Set(), roles: new Set(),
        profileMaps: new Set(), placementMaps: new Set(), jobMaps: new Set(),
      };
      if (map) person.profileMaps.add(map);
      for (const dialog of [...tags(body, 'start_dialog'), ...tags(body, 'actor_dialog')]) person.dialogs.add(dialog);
      person.sources.add(slash(relative(root, file)));
      result.set(id, person);
    }
  }
  return result;
}

function addSpawns(root, profiles, mapFor) {
  const aliases = new Map([...profiles].map(([id, person]) => [id, person]));
  for (const file of files(join(root, 'creatures'), /^spawn_sections.*\.ltx$/i)) {
    const map = mapFor(basename(file, '.ltx').slice('spawn_sections_'.length));
    for (const [section, { values }] of ltx(file)) {
      const person = profiles.get(values.get('character_profile'));
      if (!person) continue;
      person.spawnSections.add(section);
      aliases.set(section, person);
      const story = values.get('story_id');
      if (story) {
        person.storyIds.add(story);
        aliases.set(story, person);
      }
      if (map) person.profileMaps.add(map);
    }
  }
  return aliases;
}

function addJobs(root, aliases, mapFor) {
  const all = new Map(files(join(root, 'scripts'), /\.ltx$/i, true).map(file => [slash(relative(root, file)), ltx(file)]));
  const exclusives = new Map();
  const smarts = new Map();
  for (const [file, sections] of all) {
    const map = mapFor(file.split('/')[1]);
    const smart = basename(file, '.ltx');
    if (map && sections.has('smart_terrain')) smarts.set(smart, map);
    for (const [job, path] of sections.get('exclusive')?.values ?? []) {
      const key = `scripts/${slash(path)}#logic@${job}`;
      if (!exclusives.has(key)) exclusives.set(key, new Set());
      exclusives.get(key).add(smart);
    }
  }
  for (const [file, sections] of all) {
    const map = mapFor(file.split('/')[1]);
    for (const [job, { values }] of sections) {
      if (job !== 'logic' && !job.startsWith('logic@')) continue;
      const id = `${file}#${job}`;
      const named = [...(values.get('suitable') ?? '').matchAll(/=check_npc_name\(([^)]+)\)/g)]
        .flatMap(match => match[1].split(':'));
      // Some standalone NPC scripts use an unqualified [logic] section and are named by spawn section.
      if (job === 'logic' && !values.has('suitable') && values.has('active')) named.push(basename(file, '.ltx'));
      const fields = tagsForJob(sections, job);
      for (const name of new Set(named)) {
        const person = aliases.get(name.trim());
        if (!person) continue;
        person.jobs.add(id);
        if (map) person.jobMaps.add(map);
        for (const [key, value] of fields) {
          if (/^(?:path_(?:walk|look|move|home|patrol|main|stand)\d*|center_point)$/.test(key) && /^[\w.-]+$/.test(value)) {
            person.paths.add(value);
            for (const smart of exclusives.get(id) ?? []) {
              if (!value.startsWith(`${smart}_`)) person.paths.add(`${smart}_${value}`);
            }
          }
          if (key === 'cover_name' && /^[\w.-]+$/.test(value)) person.covers.add(value);
          if (key === 'trade' && /\.ltx$/i.test(value)) person.tradeProfiles.add(slash(value));
        }
      }
    }
  }
  return smarts;
}

function addPlacement(root, aliases, mapFor, smarts) {
  for (const file of files(join(root, 'misc', 'squad_descr'), /\.ltx$/i)) {
    for (const { values } of ltx(file).values()) {
      const smart = values.get('target_smart') ?? '';
      const map = smarts.get(smart) ?? mapFor(basename(file, '.ltx').slice('squad_descr_'.length));
      const path = values.get('spawn_point');
      for (const member of (values.get('npc') ?? '').split(',')) {
        const person = aliases.get(member.trim());
        if (!person) continue;
        if (map) person.placementMaps.add(map);
        if (path && /^[\w.-]+$/.test(path)) person.paths.add(path);
      }
    }
  }
}

const rolesByDialog = {
  bar_arena_manager_game: ['arena manager', 'arena matches'],
  dm_init_batender: ['bartender', 'bartending', 'trade'],
  dm_init_trader: ['trader', 'trade'],
  dm_init_mechanic: ['mechanic', 'repair', 'upgrades'],
  dm_init_medic: ['medic', 'medical', 'trade'],
  dm_medic_general: ['medic', 'medical'],
  buy_information_from_trader: ['informant', 'information'],
  inf_trader_buy_transitions: ['informant', 'route information'],
};

const servicesByDialog = {
  buy_route: 'route information', debt_register: 'loans', dm_broker_dialog: 'brokerage',
  dm_important_documents: 'document sales', dm_ordered_task_dialog: 'tasks',
  dm_tech_repair: 'repair', drx_sl_change_faction_dialog: 'faction change',
};

function interactions(root, profiles, aliases) {
  const dialogs = new Map();
  const tasks = new Set();
  for (const file of files(join(root, 'gameplay'), /^dialogs.*\.xml$/i)) {
    for (const [, , id, body] of blocks(comments(read(file)), 'dialog')) {
      dialogs.set(id, new Set([...(dialogs.get(id) ?? []), ...tags(body, 'action')]));
    }
  }
  for (const file of files(join(root, 'misc', 'task'), /\.ltx$/i)) {
    for (const [id, { values }] of ltx(file)) {
      if (!values.has('title') && !values.has('title_functor') && !values.has('descr')) continue;
      tasks.add(id);
      const prefix = id.split('_task_')[0];
      const namedGiver = values.get('task_giver') ?? values.get('giver');
      const person = aliases.get(namedGiver ?? (prefix !== id ? prefix : undefined));
      if (person) person.tasks.add(id);
    }
  }
  const upgradeFiles = new Set(files(join(root, 'misc', 'upgrade_infos'), /_upgr\.ltx$/i)
    .map(file => basename(file, '_upgr.ltx')));
  for (const person of profiles.values()) {
    if (upgradeFiles.has(person.id)) {
      person.roles.add('mechanic');
      person.services.add('upgrades');
    }
    for (const dialog of person.dialogs) {
      if (!dialogs.has(dialog)) continue;
      const [role, ...services] = rolesByDialog[dialog] ?? [];
      if (role) person.roles.add(role);
      for (const service of services) person.services.add(service);
      if (servicesByDialog[dialog]) person.services.add(servicesByDialog[dialog]);
      const actions = dialogs.get(dialog);
      if (/^(?:travel_|guid_)|_guide(?:_|$)|_guid_go$/.test(dialog) &&
          [...actions].some(action => /(?:money_to_|teleport|travel|_guid(?:e)?$)/.test(action))) {
        person.roles.add('guide');
        person.services.add('guided travel');
      }
      for (const action of actions) {
        const task = /\.give_task_(\w+)$/.exec(action)?.[1];
        if (!task) continue;
        for (const candidate of [task, `task_${task}`, `${task}_give`]) {
          if (tasks.has(candidate)) person.tasks.add(candidate);
        }
      }
    }
    if (person.tradeProfiles.size) {
      person.roles.add('trader');
      person.services.add('trade');
    }
    if (person.tasks.size) person.services.add('tasks');
  }
  return dialogs;
}

/** Read an unpacked Anomaly configs directory. Rows describe config evidence, not live eligibility or placement. */
export function people(configRoot) {
  const root = resolve(configRoot);
  const mapFor = levelLookup(root);
  const profiles = knownProfiles(root, mapFor);
  const aliases = addSpawns(root, profiles, mapFor);
  const smarts = addJobs(root, aliases, mapFor);
  addPlacement(root, aliases, mapFor, smarts);
  const dialogs = interactions(root, profiles, aliases);
  const roleOrder = ['bartender', 'mechanic', 'medic', 'guide', 'informant', 'arena manager', 'trader'];
  return [...profiles.values()].map(person => {
    const maps = person.jobMaps.size ? person.jobMaps : person.placementMaps.size ? person.placementMaps : person.profileMaps;
    const role = roleOrder.find(key => person.roles.has(key)) ?? 'other';
    return {
      id: person.id, name: person.name, map: only(maps), role,
      community: person.community, maps: sorted(maps),
      dialogs: sorted(person.dialogs), definedDialogs: sorted([...person.dialogs].filter(id => dialogs.has(id))),
      jobs: sorted(person.jobs), services: sorted(person.services), tasks: sorted(person.tasks), paths: sorted(person.paths),
      covers: sorted(person.covers), tradeProfiles: sorted(person.tradeProfiles), storyIds: sorted(person.storyIds),
      spawnSections: sorted(person.spawnSections), sources: sorted(person.sources),
    };
  }).sort((a, b) => a.id.localeCompare(b.id));
}
