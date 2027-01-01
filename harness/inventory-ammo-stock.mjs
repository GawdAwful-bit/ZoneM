import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { readSections, resolveSection, stockRoots } from './food-sections.mjs';

const retainedField = /^(?:class|box_size|inv_grid_x|quest_item)\s*=/;
const deliverySection = /^[A-Za-z0-9_.-]{1,96}$/;
const nativeBoxLimit = 100; // grant_native's MAX_BOX_ROUNDS.

function stockSources(root) {
  const sources = [];
  const visited = new Set();
  function visit(file) {
    const path = relative(root, file);
    if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep))
      throw Error('An LTX include points outside the stock configs');
    if (visited.has(file)) return;
    visited.add(file);

    const retained = [];
    for (const raw of readFileSync(file, 'latin1').split(/\r?\n/)) {
      const line = raw.trim();
      if (line.startsWith('#include')) {
        const include = /^#include\s+"([^"]+)"/.exec(line);
        if (!include) throw Error('Malformed LTX include in ' + path);
        const target = resolve(dirname(file), include[1].replaceAll('\\', '/'));
        const [prefix, suffix, ...extra] = basename(target).split('*');
        if (extra.length) throw Error('Unsupported LTX include pattern in ' + path);
        if (suffix === undefined) visit(target);
        else {
          for (const name of readdirSync(dirname(target)).sort()) {
            if (name.startsWith(prefix) && name.endsWith(suffix)) visit(join(dirname(target), name));
          }
        }
      } else if (/^[!@]*\[/.test(line) || retainedField.test(line)) {
        // Resolve only the fields involved in stock ammo delivery.
        retained.push(line);
      }
    }
    sources.push([path, retained.join('\n')]);
  }

  visit(join(root, 'system.ltx'));
  return sources;
}

export function deriveStockAmmoBoxCapacities(configs = stockRoots.configs) {
  const root = resolve(configs);
  const version = readFileSync(join(root, 'text', 'eng', '_game_version.xml'), 'latin1');
  if (!/Anomaly 1\.5\.3<\/text>/.test(version)) throw Error('Expected extracted Anomaly 1.5.3 configs');

  const sections = readSections(stockSources(root));
  const rows = [];
  for (const section of [...sections.keys()].sort()) {
    const fields = resolveSection(sections, section);
    if (fields.get('class') !== 'AMMO_S' || !deliverySection.test(section)) continue;
    const quest = fields.get('quest_item')?.toLowerCase();
    if (quest && !['false', 'off', 'no', '0'].includes(quest)) {
      if (['true', 'on', 'yes', '1'].includes(quest)) continue;
      throw Error('Unexpected quest_item for ' + section);
    }
    const grid = fields.get('inv_grid_x');
    const size = fields.get('box_size');
    if (grid === undefined || size === undefined) continue;
    if (!grid || !Number.isFinite(Number(grid)) || !/^\d+$/.test(size))
      throw Error('Invalid stock inventory grid or box size for ' + section);

    const capacity = Number(size);
    if (capacity >= 1 && capacity <= nativeBoxLimit) rows.push([section, capacity]);
  }
  if (!rows.length) throw Error('No stock AMMO_S boxes meet the native grant requirements');
  return Object.fromEntries(rows);
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { configs: { type: 'string' } } });
  const rows = deriveStockAmmoBoxCapacities(values.configs);
  console.log('export const stockAmmoBoxCapacities = Object.freeze({');
  console.log('  __proto__: null,');
  for (const [section, capacity] of Object.entries(rows)) {
    console.log('  ' + JSON.stringify(section) + ': ' + capacity + ',');
  }
  console.log('});');
}
