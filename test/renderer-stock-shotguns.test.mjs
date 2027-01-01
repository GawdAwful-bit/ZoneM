import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createScene } from '../src/scene.mjs';
import { cordonSpawn } from '../src/world.mjs';
import { Lua } from 'wasmoon-lua5.1';
import { readSections, resolveSection } from '../harness/food-sections.mjs';
import { inspectModel } from '../harness/renderer-loadout-audit.mjs';

const source = readFileSync(new URL('../client/gamedata/scripts/zonem_loadout.script', import.meta.url), 'utf8');
const outfits = [
  ['stalker_drought_outfit', String.raw`actors\stalker_neutral\stalker_neutral2c_merc`],
  ['stalker_predator_outfit', String.raw`actors\stalker_neutral\stalker_neutral2apex`],
];
const weapons = [
  ['wpn_bm16_full', String.raw`dynamics\weapons\wpn_bm16\wpn_bm16_full`, 3, [-0.026, -0.096, 0.045], 30],
  ['wpn_mp133', String.raw`dynamics\weapons\wpn_mp133\wpn_mp133`, 9, [-0.024, -0.097, 0], -4],
  ['wpn_protecta_camo', String.raw`dynamics\weapons\wpn_protecta\wpn_protecta_sk1`, 10, [-0.024, -0.097, 0], -4],
];

test('the server sends exact outfits only while the peer reports one equipped', () => {
  const scene = createScene();
  const pose = { ...cordonSpawn(0), id: 'wearer' };
  const viewer = { ...cordonSpawn(1), id: 'viewer' };
  let now = 0;
  function observe(outfit, flags) {
    const inventory = { weapon: 'wpn_mp133', loaded: 4, reserve: 10, hp: 1, outfit };
    scene.update({ ...pose, flags }, { inventory, rows: [], actions: [] }, ++now);
    const frame = scene.update(viewer, { inventory, rows: [], actions: [] }, ++now);
    const peer = frame.peers.find(p => p.id === pose.id);
    assert.equal(peer.weapon, 'wpn_mp133');
    return peer.outfit;
  }
  for (const [outfit] of outfits) {
    assert.equal(observe(outfit, 2), outfit);
    assert.equal(observe(outfit, 0), undefined);
    assert.equal(observe(outfit + '_custom', 2), undefined);
  }
});

test('stock shotgun and outfit additions use only exact section and local mesh matches', async () => {
  const lua = await Lua.create();
  try {
    await lua.doString(`${source}\n${String.raw`
        local allowed, reads = nil, 0
        function getFS()
            return {exist=function(_, root, file)
                assert(root == '$game_meshes$')
                reads = reads + 1
                return file == allowed
            end}
        end
        function check(section, model, slot, x, y, z, pitch)
            local lookup = slot and weapon_spec or outfit_model
            assert(lookup(section) == nil)
            allowed = model .. '.ogf'
            local result = lookup(section)
            if slot then
                assert(result.model == model and result.slot == slot and result.pitch == pitch)
                assert(result.offset[1] == x and result.offset[2] == y and result.offset[3] == z)
                assert(result.optic == nil and weapon_mask(section, section, 7) == nil)
                result.offset[1] = 123
                assert(lookup(section).offset[1] == x)
            else
                assert(result == model)
            end
            local before = reads
            assert(lookup(model) == nil and lookup(section .. '_hud') == nil)
            assert(lookup(string.upper(section)) == nil and reads == before)
            allowed = nil
        end
    `}
    ${outfits.map(([section, model]) => `check('${section}', [[${model}]])`).join('\n')}
    ${weapons.map(([section, model, slot, offset, pitch]) =>
      `check('${section}', [[${model}]], ${[slot, ...offset, pitch].join(', ')})`).join('\n')}`);
  } finally {
    lua.global.close();
  }
});

const { ZONEM_LOADOUT_CONFIGS: configs, ZONEM_LOADOUT_MESHES: meshes, ZONEM_LOADOUT_MOTION_INDEX: motionIndex } = process.env;

test('the private stock LTX, world OGF and actor motion index agree with the added mappings', {
  skip: !configs && !meshes && !motionIndex && 'Supply extracted stock loadout fixtures',
}, () => {
  assert(configs && meshes && motionIndex, 'Supply all three stock loadout fixture paths');
  const files = ['defines.ltx', 'items/outfits/base.ltx', 'items/outfits/o_sunrise.ltx',
    ...['weapon_sounds', 'w_bm16', 'w_mp133', 'w_protecta'].map((name) => `items/weapons/${name}.ltx`)];
  // Read only visual fields. The sound-layer includes contain unrelated audio definitions.
  const visualFields = /^(?:actor_visual|visual|position|orientation|hand_dependence|animation_slot|tri_state_reload|scope_status|silencer_status|grenade_launcher_status)\s*=/i;
  const sections = readSections(files.map((file) => [file, readFileSync(join(configs, file), 'latin1')
    .split(/\r?\n/).map((line) => line.trim()).filter((line) => line.startsWith('[') || visualFields.test(line)).join('\n')]));
  const clips = new Map(JSON.parse(readFileSync(motionIndex, 'utf8')).motionIndex['actors/stalker_animation.omf']
    .clips.map((clip) => [clip.name, clip]));
  const stopAtEnd = 1 << 1; // Monolith's esmStopAtEnd flag in xrEngine/motion.h.
  const modelFile = (model) => inspectModel(readFileSync(join(meshes, ...`${model}.ogf`.split('\\'))));
  const normalize = (name) => name.toLowerCase().replace(/\.ogf$/, '');
  const triple = (coords) => coords.split(',').map(Number);

  for (const [section, model] of outfits) {
    assert.equal(normalize(resolveSection(sections, section).get('actor_visual')), model, section);
    const { type, boneCount, bones, motions } = modelFile(model);
    assert.equal(type, 3);
    assert.equal(boneCount, 47);
    assert.deepEqual(bones.map(({ name }) => name), ['bip01_head', 'bip01_r_finger1', 'bip01_r_finger11']);
    assert(motions.includes(String.raw`actors\stalker_animation`), section);
  }

  for (const [section, model, slot, offset, pitch] of weapons) {
    const fields = resolveSection(sections, section);
    const staged = slot === 9 || slot === 10;
    assert.equal(normalize(fields.get('visual')), model, section);
    assert.equal(Number(fields.get('animation_slot')), slot, section);
    assert.equal(fields.get('hand_dependence'), '1', section);
    assert.deepEqual(triple(fields.get('position')), offset, section);
    assert.deepEqual(triple(fields.get('orientation')), [0, pitch, 0], section);
    assert.equal(fields.get('tri_state_reload'), staged ? 'on' : undefined, section);
    for (const key of ['scope_status', 'silencer_status', 'grenade_launcher_status']) assert.equal(fields.get(key), '0', section);
    const { type, bones, addonGeometry } = modelFile(model);
    assert.equal(type, 10);
    assert(bones.some(({ name }) => name === 'wpn_body'), section);
    assert.deepEqual(addonGeometry, []);
    const shared = ['aim_0', 'aim_2', 'aim_3', 'attack_0', 'reload_0'];
    if (staged) shared.push('reload_1', 'reload_2');
    for (const [posture, suffixes] of [['norm', [...shared, 'idle_0', 'walk_0', 'run_0']], ['cr', shared]]) {
      for (const suffix of suffixes) {
        const clip = `${posture}_torso_${slot}_${suffix}`;
        const motion = clips.get(clip);
        assert(motion?.frames > 0, clip);
        if (suffix.startsWith('reload_')) assert.equal(Boolean(motion.flags & stopAtEnd), suffix !== 'reload_1', clip);
      }
    }
  }
});
