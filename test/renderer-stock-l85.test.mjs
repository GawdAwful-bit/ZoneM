import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { readSections, resolveSection } from '../harness/food-sections.mjs';
import { inspectModel } from '../harness/renderer-loadout-audit.mjs';

const luaSource = readFileSync(new URL('../client/gamedata/scripts/zonem_loadout.script', import.meta.url), 'utf8');
const l85 = String.raw`dynamics\weapons\wpn_l85\wpn_l85`;
const mp133 = String.raw`dynamics\weapons\wpn_mp133\wpn_mp133`;
const sections = [['wpn_l85', ''], ['wpn_l85_alt', '_sk3'], ['wpn_l85_custom', '_sk1'], ['wpn_l85_modern', '_sk2']];

test('L85A1 resolves audited meshes and masks only a suppressor reported for the held section', async () => {
  const lua = await Lua.create();
  try {
    await lua.doString(`${luaSource}\n${String.raw`
      local model, reads
      reads = 0
      function getFS()
          return {exist=function(_, root, file)
              assert(root == '$game_meshes$')
              reads = reads+1
              return model and file == model..'.ogf'
          end}
      end
      function check(section, path)
          model = nil
          assert(weapon_spec(section) == nil)
          model = path
          local spec = assert(weapon_spec(section))
          assert(spec.model == path and spec.slot == 2 and spec.pitch == 0)
          assert(spec.offset[1] == -0.026 and spec.offset[2] == -0.135 and spec.offset[3] == 0)
          assert(weapon_mask(section, section, 7) == 2)
          assert(weapon_mask(section, section, 5) == 0)
          assert(weapon_mask(section, section, 7.5) == 0)
          assert(weapon_mask(section, section..'_different', 2) == 0)
          local before = reads
          assert(weapon_spec('wpn_l85a2') == nil and weapon_mask('wpn_l85a2', 'wpn_l85a2', 2) == nil)
          assert(weapon_spec(path) == nil and weapon_spec(section..'_hud') == nil and reads == before)
      end
      local visible = {[0]=true,[3]=true,[4]=true,[5]=true}
      local ids = {wpn_launcher=3,wpn_scope=4,wpn_silencer=5}
      local gun = {
          bone_id=function(_, name) return ids[name] end,
          bone_visible=function(_, id) return visible[id] end,
          set_bone_visible=function(_, id, value, recursive)
              assert(id ~= 0 and recursive == true)
              visible[id] = value
          end,
      }
      local state = {section='wpn_l85_custom'}
      assert(sync_weapon_addons(gun, state, 'wpn_l85', 2))
      assert(visible[0] and not visible[3] and not visible[4] and not visible[5])
      assert(sync_weapon_addons(gun, state, 'wpn_l85_custom', 7))
      assert(visible[0] and not visible[3] and not visible[4] and visible[5])
      ids.wpn_silencer = 65535
      assert(not sync_weapon_addons(gun, state, 'wpn_l85_custom', 0))
    `}
    ${sections.map(([section, suffix]) => `check('${section}', [[${l85}${suffix}]])`).join('\n')}`);
  } finally {
    lua.global.close();
  }
});

const { ZONEM_L85_CONFIGS: configs, ZONEM_L85_MESHES: meshes, ZONEM_L85_MOTION_INDEX: motionIndex } = process.env;

test('stock L85A1 and MP-133 assets agree with the documented magazine, grip, and reload choices', {
  skip: !configs && !meshes && !motionIndex && 'Supply extracted L85A1 and MP-133 audit fixtures',
}, () => {
  assert(configs && meshes && motionIndex, 'Supply all three L85 audit fixture paths');
  const files = ['defines.ltx', ...['weapon_sounds', 'w_l85', 'w_mp133', 'upgrades/w_l85_up']
    .map((name) => `items/weapons/${name}.ltx`)];
  const keys = /^(?:visual|class|position|orientation|hand_dependence|animation_slot|tri_state_reload|ammo_mag_size|scope_status|silencer_status|grenade_launcher_status|section)\s*=/i;
  const ltx = readSections(files.map((name) => [name, readFileSync(join(configs, name), 'latin1')
    .split(/\r?\n/).map((line) => line.trim()).filter((line) => line.startsWith('[') || keys.test(line)).join('\n')]));
  const inspect = (asset, options) => inspectModel(readFileSync(join(meshes, ...`${asset}.ogf`.split('\\'))), options);
  const coords = (value) => value.split(',').map(Number);
  const clipList = JSON.parse(readFileSync(motionIndex, 'utf8')).motionIndex['actors/stalker_animation.omf'].clips;
  const clips = new Map(clipList.map((clip) => [clip.name, clip]));
  const stopAtEnd = 1 << 1; // Monolith's esmStopAtEnd.

  for (const [section, suffix] of sections) {
    const fields = resolveSection(ltx, section);
    assert.equal(fields.get('visual').toLowerCase(), `${l85}${suffix}.ogf`, section);
    assert.deepEqual(coords(fields.get('position')), [-0.026, -0.135, 0], section);
    assert.deepEqual(coords(fields.get('orientation')), [0, 0, 0], section);
    assert.deepEqual(['class', 'hand_dependence', 'animation_slot', 'ammo_mag_size', 'tri_state_reload']
      .map((field) => fields.get(field)), ['WP_AK74', '1', '2', '30', undefined], section);
    assert.deepEqual(['scope_status', 'silencer_status', 'grenade_launcher_status'].map((field) => fields.get(field)), ['0', '0', '0']);
    const mesh = inspect(l85 + suffix, { inspectSurfaces: true });
    assert.equal(mesh.type, 10);
    assert.deepEqual(mesh.motions, []);
    assert.deepEqual(mesh.bones.map(({ name }) => name), ['wpn_body', 'magazin', 'priklad', 'wpn_launcher', 'wpn_scope', 'wpn_silencer']);
    const surfaces = new Map(mesh.surfaces.map(({ texture, bones }) => [texture, bones]));
    assert.equal(mesh.surfaces.length, 3, section);
    assert.deepEqual(surfaces.get(`wpn_l85${suffix}`), ['wpn_body']);
    assert.deepEqual(surfaces.get(`wpn_addon_scope_susat${suffix}`), ['wpn_body']);
    assert.deepEqual(surfaces.get('wpn_addon_sil_nato'), ['wpn_silencer']);
  }
  const suppressorUpgrade = resolveSection(ltx, 'up_fiftha_l85').get('section');
  assert.equal(resolveSection(ltx, suppressorUpgrade).get('silencer_status'), '2');

  const pump = resolveSection(ltx, 'wpn_mp133');
  assert.equal(pump.get('visual'), `${mp133}.ogf`);
  assert.deepEqual(coords(pump.get('position')), [-0.024, -0.097, 0]);
  assert.deepEqual(coords(pump.get('orientation')), [0, -4, 0]);
  assert.deepEqual(['class', 'hand_dependence', 'animation_slot', 'ammo_mag_size', 'tri_state_reload']
    .map((field) => pump.get(field)), ['WP_ASHTG', '1', '9', '6', 'on']);
  const pumpWorld = inspect(mp133, { inspectSurfaces: true });
  assert.deepEqual(pumpWorld.bones.map(({ name }) => name), ['wpn_body']);
  assert.deepEqual(pumpWorld.surfaces, [{ texture: 'wpn_mp133', bones: ['wpn_body'] }]);

  for (const model of ['stalker_neutral2c_merc', 'stalker_neutral2apex']) {
    const body = inspect(['actors', 'stalker_neutral', model].join('\\'));
    const skeleton = new Map(body.bones.map(({ name, parent }) => [name, parent]));
    assert.equal(skeleton.get('bip01_r_finger1'), 'bip01_r_hand');
    assert.equal(skeleton.get('bip01_r_finger11'), 'bip01_r_finger1');
    assert(body.motions.includes(String.raw`actors\stalker_animation`));
  }

  for (const stance of ['norm', 'cr']) {
    for (const [slot, stages] of [[2, [0]], [9, [0, 1, 2]]]) {
      for (const stage of stages) {
        const name = `${stance}_torso_${slot}_reload_${stage}`;
        const clip = clips.get(name);
        assert(clip?.frames > 0, name);
        assert.equal(Boolean(clip.flags & stopAtEnd), stage !== 1, name);
      }
      for (const suffix of ['aim_0', 'aim_2', 'aim_3', 'attack_0']) {
        const name = `${stance}_torso_${slot}_${suffix}`;
        assert(clips.get(name)?.frames > 0, name);
      }
    }
  }
  for (const suffix of ['idle_0', 'walk_0', 'run_0']) assert(clips.get(`norm_torso_2_${suffix}`)?.frames > 0, suffix);
});
