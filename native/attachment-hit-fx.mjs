import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { patchGraph } from './attachment-transforms.mjs';

// The motion parameters identify these names as additive FX on every listed stock model.
const families = [
  ['borya', 'stand_fx_', 'borya'],
  ['fracture', 'stand_fx_', 'fracture'],
  ['poltergeist', 'fx_stand_', 'poltergeist poltergeist_build'],
  ['pseudodog', 'fx_stand_', 'pseudodog pseudodog_big pseudodog_grey pseudodog_grey_big pseudodog_grey_small pseudodog_small'],
  ['rotan', 'stand_fx_', 'rotan'],
  ['snork', 'stand_fx_', 'snork snork2 snork3 snork4 snork_no_mask'],
  ['tushkano', 'stand_fx_', 'tushkano tushkano2 tushkano3 tushkano4 tushkano_big tushkano_big2 tushkano_big3 tushkano_big4 tushkano_small tushkano_small2 tushkano_small3 tushkano_small4'],
  ['up_monsters', 'fx_stand_', 'pseudodog_noah'],
  ['zombi', 'fx_stand_', 'zombi_9 zombi_babka_1 zombi_babka_2 zombi_babka_3 zombi_ghol zombi_teta zombi_wich zombi_x3 zombi_x4'],
  ['zombie', 'fx_stand_', 'zombie_1 zombie_2 zombie_2_ghost zombie_3 zombie_blind'],
];
export const creatureHitFx = Object.freeze(Object.fromEntries(families.flatMap(([family, prefix, models]) =>
  models.split(' ').map(model => [`monsters\\${family}\\${model}`, prefix]))));

// Normalized SHA-256 of the post-visual-only inputs and of this exact transform's outputs.
const sources = {
  'script_attachment_manager.h': [
    'e198b9be7c3168ad9b9efce28912c57eae29e127d0327d6f23e7640893edc4ab',
    '60a2184072fb7a4eaa84358e7df7cc7b87eaf3eeb2f53b427b951998e6cda01a',
  ],
  'script_attachment_manager.cpp': [
    '3ffbeac8a9d73823eadb45ccfe8f903bb784d36aea579441cc95e0d763f0c4a7',
    'a63f63e26e9a76d53327e3a3619b98fdf2dbd361b8313e397d21ec3d029c0560',
  ],
  'script_attachment_script.cpp': [
    '2636712b319e6ba441ab41464e5030f9a1bd96866b952827579e117ef5d28b2d',
    '9013dc88970a91238b087e3ddff85e66993d00303ce426016af287a4d1b4c334',
  ],
};
export const attachmentHitFxSources = Object.freeze(Object.keys(sources).map(name => `src/xrGame/${name}`));

function insertBefore(text, anchor, body) {
  const start = text.indexOf(anchor);
  if (start < 0 || start !== text.lastIndexOf(anchor)) throw Error('Unexpected attachment source layout');
  return text.slice(0, start) + body + text.slice(start);
}

function attachmentHitFxSource(name, base) {
  if (name === 'script_attachment_manager.h')
    return insertBefore(base, '\tu32 PlayMotion(LPCSTR name, bool mixin = true, float speed = 1.f);',
      '\tbool PlayCreatureHitFX(LPCSTR side);\n');
  if (name === 'script_attachment_script.cpp')
    return insertBefore(base, '\t\t.def("play_motion", (u32 (script_attachment::*)(LPCSTR)) &script_attachment::PlayMotion)',
      '\t\t.def("play_creature_hit_fx", &script_attachment::PlayCreatureHitFX)\n');
  if (name !== 'script_attachment_manager.cpp') throw Error('Unknown attachment source');
  const models = Object.entries(creatureHitFx).map(([path, prefix]) =>
    `\t\t{ ${JSON.stringify(path)}, "${prefix}" },`).join('\n');
  return insertBefore(base, 'u32 script_attachment::PlayMotion(LPCSTR name, bool mixin, float speed)', `bool script_attachment::PlayCreatureHitFX(LPCSTR side)
{
	if (!m_visual_only || !renderable.visual || !m_model_name.size() || !side)
		return false;

	char direction;
	if (xr_strcmp(side, "front") == 0) direction = 'f';
	else if (xr_strcmp(side, "back") == 0) direction = 'b';
	else if (xr_strcmp(side, "left") == 0) direction = 'l';
	else if (xr_strcmp(side, "right") == 0) direction = 'r';
	else return false;

	static const struct { LPCSTR model; LPCSTR prefix; } stock[] =
	{
${models}
	};
	for (const auto& entry : stock)
	{
		if (xr_strcmp(*m_model_name, entry.model) != 0) continue;
		auto* animated = renderable.visual->dcast_PKinematicsAnimated();
		if (!animated) return false;
		string64 clip;
		xr_sprintf(clip, sizeof(clip), "%s%c", entry.prefix, direction);
		return animated->PlayFX_Safe(clip, 1.f) != nullptr;
	}
	return false;
}

`);
}

const fingerprint = text => createHash('sha256').update(text, 'latin1').digest('hex');

export function patchAttachmentHitFx(checkout, apply = false) {
  const root = realpathSync.native(checkout);
  // Also checks the checkout pin and protects the read-only engine reference.
  if (patchGraph(root) !== 0) throw Error('Apply attachment-transforms.mjs first');
  const changes = [];
  for (const [name, [before, after]] of Object.entries(sources)) {
    let file = root;
    for (const part of ['src', 'xrGame', name]) {
      file = join(file, part);
      const info = lstatSync(file);
      if (info.isSymbolicLink() || (part === name ? !info.isFile() || info.nlink !== 1 : !info.isDirectory()))
        throw Error(`Linked or invalid attachment source: ${name}`);
    }
    const raw = readFileSync(file, 'latin1');
    const base = raw.replaceAll('\r\n', '\n');
    const digest = fingerprint(base);
    if (digest === after) continue;
    if (digest !== before) throw Error(`Unexpected attachment source: ${name}. Use the pinned visual-only patch first.`);
    const next = attachmentHitFxSource(name, base);
    if (fingerprint(next) !== after) throw Error(`Unexpected transform output: ${name}`);
    changes.push([file, raw.includes('\r\n') ? next.replaceAll('\n', '\r\n') : next]);
  }
  if (apply) for (const [file, text] of changes) writeFileSync(file, text, 'latin1');
  return changes.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [checkout, flag, ...extra] = process.argv.slice(2);
    if (!checkout || (flag && flag !== '--apply') || extra.length)
      throw Error('Usage: node native/attachment-hit-fx.mjs <disposable Monolith checkout> [--apply]');
    console.log('Attachment hit-FX files requiring changes', patchAttachmentHitFx(checkout, flag === '--apply'));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
