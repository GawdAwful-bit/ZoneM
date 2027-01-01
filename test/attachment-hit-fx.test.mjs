import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { creatureMotionReader, rendererCreaturePlans } from '../harness/creature-clip-coverage.mjs';
import { attachmentHitFxSources, creatureHitFx, patchAttachmentHitFx } from '../native/attachment-hit-fx.mjs';
import { graphBlobs, patchGraph } from '../native/attachment-transforms.mjs';
import { visualOnly, visualOnlyPin, visualOnlySources } from '../native/visual-only.mjs';

const engine = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const git = (root, ...args) => execFileSync('git', ['--no-lazy-fetch', '--no-replace-objects', '-C', root, ...args], {
  env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
});

test('the pinned hit-FX transform is ordered, checked before writing and idempotent', {
  skip: !existsSync(join(engine, '.git')) && 'local pinned Monolith unavailable',
}, t => {
  const fixture = mkdtempSync(join(tmpdir(), 'zonem-attachment-fx-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  git(fixture, 'init', '--template=');
  const objects = git(engine, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').toString().trim();
  const alternates = join(fixture, '.git', 'objects', 'info', 'alternates');
  mkdirSync(dirname(alternates), { recursive: true });
  writeFileSync(alternates, objects + '\n');
  git(fixture, 'update-ref', '--no-deref', 'HEAD', visualOnlyPin);
  const graphSources = Object.keys(graphBlobs).map(name => 'src/Layers/xrRender/' + name);
  for (const path of new Set([...visualOnlySources, ...attachmentHitFxSources, ...graphSources])) {
    const dest = join(fixture, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, git(engine, 'show', `${visualOnlyPin}:${path}`));
  }
  assert.throws(() => patchAttachmentHitFx(fixture, true), /attachment-transforms.mjs first/);
  patchGraph(fixture, true);
  assert.throws(() => patchAttachmentHitFx(fixture, true), /visual-only patch first/);
  visualOnly(fixture, { apply: true });
  const files = attachmentHitFxSources.map(path => join(fixture, path));
  const original = files.map(path => readFileSync(path));
  assert.equal(patchAttachmentHitFx(fixture), 3);
  assert.deepEqual(files.map(path => readFileSync(path)), original);
  writeFileSync(files[2], 'drift');
  assert.throws(() => patchAttachmentHitFx(fixture, true), /Unexpected attachment source/);
  assert.deepEqual(files.slice(0, 2).map(path => readFileSync(path)), original.slice(0, 2));
  writeFileSync(files[2], original[2]);
  assert.equal(patchAttachmentHitFx(fixture, true), 3);
  assert.equal(patchAttachmentHitFx(fixture, true), 0);
  const [header, source, binding] = files.map(path => readFileSync(path, 'utf8'));
  assert.match(header, /bool PlayCreatureHitFX\(LPCSTR side\);/);
  assert.match(binding, /\.def\("play_creature_hit_fx", &script_attachment::PlayCreatureHitFX\)/);
  const method = source.slice(source.indexOf('bool script_attachment::PlayCreatureHitFX'),
    source.indexOf('u32 script_attachment::PlayMotion(LPCSTR'));
  assert.match(method, /if \(!m_visual_only \|\| !renderable\.visual/);
  assert.match(method, /PlayFX_Safe\(clip, 1\.f\) != nullptr/);
  assert.doesNotMatch(method, /PlayCycle|m_current_motion|m_anim_end/);
  assert.equal(Object.keys(creatureHitFx).length, 43);
  for (const path of Object.keys(creatureHitFx)) assert.ok(method.includes(JSON.stringify(path)), path);
});

const localMeshes = fileURLToPath(new URL('../.local/motions8-assets/ogf/meshes/monsters', import.meta.url));
const meshes = process.env.ZONEM_CREATURE_MESHES || localMeshes;
test('every admitted attachment has its four flagged stock effects', {
  skip: !process.env.ZONEM_CREATURE_MESHES && !existsSync(meshes) && 'private stock OGF and OMF files unavailable',
}, async () => {
  const read = creatureMotionReader(meshes);
  const allowed = new Set((await rendererCreaturePlans()).map(({ path }) => path));
  for (const [path, prefix] of Object.entries(creatureHitFx)) {
    assert.ok(allowed.has(path), path);
    const motion = read(path);
    for (const suffix of ['f', 'b', 'l', 'r']) assert.equal(motion.get(prefix + suffix)?.fx, true, path + ' ' + suffix);
  }
});

test('the documented Lua call is optional and requires valid direction evidence', async () => {
  const doc = readFileSync(new URL('../docs/attachment-hit-fx.md', import.meta.url), 'utf8');
  const snippet = /```lua\r?\n([\s\S]+?)\r?\n```/.exec(doc)?.[1];
  assert.ok(snippet);
  const lua = await Lua.create();
  try {
    await lua.doString(snippet + String.raw`
      local calls = 0
      local body = {}
      function body:play_creature_hit_fx(side)
          assert(self == body and side == 'left')
          calls = calls + 1
          return true
      end
      assert(not try_creature_hit_fx(nil,'left'))
      assert(not try_creature_hit_fx({},'left'))
      local legacy = setmetatable({}, {__index=function() error('unknown binding') end})
      assert(not try_creature_hit_fx(legacy,'left'))
      assert(not try_creature_hit_fx(body,nil) and not try_creature_hit_fx(body,'fx_stand_l') and calls == 0)
      assert(try_creature_hit_fx(body,'left') and calls == 1)
      assert(not try_creature_hit_fx({play_creature_hit_fx=function() return false end},'left'))
      assert(not try_creature_hit_fx({play_creature_hit_fx=function() error('missing visual') end},'left'))
    `);
  } finally { lua.global.close(); }
});
