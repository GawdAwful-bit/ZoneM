import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {stageWeaponShader} from '../launcher/controller.mjs';

const localArchive=join('.local','Anomaly','db','shaders.db0');
function setup(t) {
  const root=mkdtempSync(join(tmpdir(),'zonem-shader-'));
  t.after(()=>rmSync(root,{force:true,recursive:true}));
  mkdirSync(join(root,'db'));
  return {root,archive:join(root,'db/shaders.db0'),shader:join(root,'gamedata/shaders/r3/models_lfo_light_dot_weapons.ps')};
}

test('absent or unrecognized shader archives never produce a loose overlay', t=>{
  const {root,archive,shader}=setup(t);
  stageWeaponShader(root)();
  assert.equal(existsSync(shader),false);
  writeFileSync(archive,Buffer.alloc(935729));
  const restore=stageWeaponShader(root);
  assert.equal(existsSync(shader),false);
  restore();
});

test('local pinned DX11 archive produces a temporary shader and preserves operator changes',
  {skip:!existsSync(localArchive)},t=>{
    const {root,archive,shader}=setup(t);
    copyFileSync(localArchive,archive);
    const restore=stageWeaponShader(root);
    const result=readFileSync(shader);
    assert.equal(createHash('sha256').update(result).digest('hex'),'ffe0b78fb777e89bc5aed606aa0471a8f9b1339eec50453a0f8ffbabbbb2a4ac');
    assert.ok(readFileSync(archive).equals(readFileSync(localArchive)));
    restore();
    assert.equal(existsSync(shader),false);
    const edited=stageWeaponShader(root);
    writeFileSync(shader,'operator customization');
    edited();
    stageWeaponShader(root)();
    assert.equal(readFileSync(shader,'utf8'),'operator customization');
  });
