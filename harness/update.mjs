// Run the signed full-ZIP handoff against a disposable copy of an older Windows launcher.
import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { available, stageUpdate } from '../launcher/updater.mjs';

const [arg, folder] = process.argv.slice(2);
const flags = process.argv.includes('--github') ? ['--github'] : [];
const source = flags.length ? undefined : resolve('artifacts');
if (arg === 'parent') {
  execFileSync(process.execPath, [fileURLToPath(import.meta.url), 'child', folder, ...flags], {
    windowsHide: true,
    stdio: 'inherit',
  });
} else if (arg === 'child') {
  const installed = join(folder, 'payload/launcher/updater.mjs');
  const upgrade = existsSync(installed) ? (await import(pathToFileURL(installed))).stageUpdate : stageUpdate;
  await upgrade(folder, source, join(folder, 'updated.png'));
} else {
  if (!arg || process.platform !== 'win32') throw Error('Pass a previous Windows launcher ZIP.');
  mkdirSync(resolve('.local'), { recursive: true });
  const root = mkdtempSync(resolve('.local/upgrade-'));
  execFileSync(join(process.env.ProgramFiles, '7-Zip/7z.exe'), ['x', '-o' + root, resolve(arg)], {
    windowsHide: true,
  });
  const existingScripts=['zonem.script','zonem_render.script','zonem_loot.script', 'zonem_admin.script', 'zonem_ui.script', 'zonem_menu.script', 'zonem_loadout.script'].filter(name=>
    existsSync(join(root,'payload/client/gamedata/scripts',name)));
  assert.ok(existingScripts.includes('zonem.script') && existingScripts.includes('zonem_render.script'));
  const doc = await available(root, source);
  assert.ok(doc);
  const sample = ['Game/appdata/savedgames/test.scop', 'Servers/example.json', 'Profile/keep.txt'];
  for (const name of [
    ...sample,
    ...existingScripts.map(name=>'Game/gamedata/scripts/'+name),
  ]) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), 'keep');
  }
  const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'parent', root, ...flags], {
    env: { ...process.env, LOCALAPPDATA: join(root, 'Local') },
    windowsHide: true,
    stdio: 'inherit',
  });
  assert.equal(result.status, 0);
  const preview = join(root, 'updated.png');
  for (let i = 0; i < 120 && !existsSync(preview); i++) await delay(250);
  console.log('Update test in ' + root);
  console.log(readFileSync(join(root, 'ZoneM-update.log'), 'utf8'));
  assert.ok(existsSync(preview), 'Updated WPF launcher failed to restart');
  assert.equal(readFileSync(join(root, 'payload/version.txt'), 'utf8').trim(), doc.version);
  for (const file of sample) assert.equal(readFileSync(join(root, file), 'utf8'), 'keep');
  // Older clients shipped only two scripts. Exercise the same migration
  // used on the first Join after updating the Windows launcher.
  const controller=await import(pathToFileURL(join(root,'controller.mjs')));
  if(controller.verifyGameScripts)controller.verifyGameScripts();
  for (const name of ['zonem.script', 'zonem_render.script', 'zonem_loot.script', 'zonem_admin.script', 'zonem_ui.script', 'zonem_menu.script', 'zonem_loadout.script'])
    assert.deepEqual(
      readFileSync(join(root, 'Game/gamedata/scripts', name)),
      readFileSync(join(root, 'payload/client/gamedata/scripts', name)),
    );
  assert.equal(await available(root, source), null);
  console.log('Full upgrade passed. All six scripts verified and saves, profile and invite preserved.');
}
