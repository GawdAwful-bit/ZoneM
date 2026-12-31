import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { terrainReport } from '../harness/terrain/terrain.mjs';

test('terrain report limits output to graphics settings and error counters', t => {
  const root=mkdtempSync(join(tmpdir(),'zonem-terrain-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const app=join(root,'Game','appdata');
  mkdirSync(join(app,'logs'),{recursive:true});
  assert.match(terrainReport(root), /No readable engine log/);
  writeFileSync(join(app,'zonem-user.ltx'),'vid_mode 1920x1080\r\nr2_terrain_z_prepass on\r\ntexture_lod confidential\r\n');
  writeFileSync(join(app,'logs','xray_confidential.log'),[
    '* GPU [vendor:10de]-[device:2786]: NVIDIA GeForce RTX 4070',
    '* Loading HOM: D:/confidential/gamedata/levels/l02_garbage/level.hom',
    "! Can't find texture 'terrain/confidential'",
    '! Texture load HRESULT: 0x8007000E; GetDeviceRemovedReason: 0x00000000',
    'DX10: confidential/deffer_terrain_low_flat.ps is missing. Replace with stub_default.ps',
    'shader compilation failed confidential', 'token confidential'
  ].join('\r\n'));
  const report=terrainReport(root);
  for (const entry of ['RTX 4070','l02_garbage','Terrain or detail 1','0x8007000E','Shader errors 1','Terrain shader fallbacks 1','vid_mode 1920x1080','r2_terrain_z_prepass on'])
    assert.ok(report.includes(entry),entry);
  assert.doesNotMatch(report,/confidential|token|D:\//);
});
