import {spawnSync} from 'node:child_process';
import { cpSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[3] ? resolve(process.argv[3]) : resolve(root, 'artifacts/server');
if (process.argv[3] && existsSync(out)) throw Error('Use an empty, new package directory.');
const license = process.argv[2] && resolve(process.argv[2]);
if (process.platform !== 'win32' || Number(process.versions.node.split('.')[0]) !== 24)
  throw Error('Package with an installed Windows Node.js 24 runtime.');
if (!license || !existsSync(license))
  throw Error('Supply the full Node.js 24 distribution LICENSE file as the first argument.');
mkdirSync(resolve(out, 'src'), { recursive: true });
const compiler=resolve(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
const built=spawnSync(compiler,['/nologo','/target:winexe','/optimize+','/out:'+resolve(out,'WorkerWindow.exe'),
  resolve(root,'dedicated/WorkerWindow.cs')],{stdio:'inherit',windowsHide:true});
if(built.status!==0)throw built.error??Error('Worker window helper failed to compile');

const overlay = spawnSync(process.execPath, [resolve(root, 'dedicated/build-overlay.mjs'), out], {
  stdio: 'inherit', windowsHide: true,
});
if (overlay.status !== 0) throw overlay.error ?? Error('Admin overlay build failed');

writeFileSync(
  resolve(out, 'server.mjs'),
  readFileSync(resolve(root, 'dedicated/server.mjs'), 'utf8')
    .replaceAll("'../src/", "'./src/")
    .replaceAll("'../launcher/", "'./")
    .replaceAll("'../modules/", "'./modules/")
    .replaceAll("'../master/", "'./master/"),
);
writeFileSync(resolve(out,'worker.mjs'),readFileSync(resolve(root,'dedicated/worker.mjs'),'utf8')
  .replaceAll("'../src/", "'./src/")
  .replace("'../launcher/controller.mjs'", "'./controller.mjs'"));
writeFileSync(resolve(out,'backup.mjs'),readFileSync(resolve(root,'dedicated/backup.mjs'),'utf8')
  .replaceAll("'../src/", "'./src/"));
writeFileSync(resolve(out,'receipt-runtime.mjs'),readFileSync(resolve(root,'dedicated/receipt-runtime.mjs'),'utf8')
  .replaceAll("'../src/", "'./src/"));
writeFileSync(resolve(out,'provision-zones.mjs'),readFileSync(resolve(root,'dedicated/provision-zones.mjs'),'utf8')
  .replaceAll("'../src/","'./src/"));
cpSync(resolve(root,'launcher/packs.mjs'),resolve(out,'packs.mjs'));
cpSync(resolve(root,'launcher/controller.mjs'),resolve(out,'controller.mjs'));
for (const file of [
  'zonem_host.script',
  'zonem_targets.script',
  'zonem_squad_publication.script',
  'start.bat',
  'supervisor.mjs',
  'setup.bat',
  'admin.mjs',
  'admin-items.json',
  'owner-ui.mjs',
  'backup.bat',
  'restore.bat',
  'provision.mjs',
  'certificate.mjs',
  'server.cfg.example',
  'allow-port.bat',
  'allow-port.ps1',
])
  cpSync(resolve(root, 'dedicated', file), resolve(out, file));
if (!existsSync(resolve(out, 'server.cfg')))
  cpSync(resolve(root, 'dedicated/server.cfg.example'), resolve(out, 'server.cfg'));
for (const file of [
  'server.mjs',
  'world.mjs',
  'replication.mjs',
  'store.mjs',
  'identity.mjs',
  'persistence.mjs',
  'maps.mjs',
  'rotation.mjs',
  'population.mjs',
  'loot.mjs',
  'inventory.mjs',
  'depletion.mjs',
  'ground.mjs',
  'loadout.mjs',
  'migration.mjs',
  'story-catalogue.mjs',
  'medical.mjs',
  'containers.mjs',
  'zones.mjs',
  'travel.mjs',
  'portals.mjs',
  'receipt-journal.mjs',
  'receipt-recovery.mjs',
  'simulation.mjs',
  'squad-publication.mjs',
  'squad-copy-fence.mjs',
  'squad-seed-store.mjs',
  'training.mjs',
  'training-boars.mjs',
  'food.mjs',
  'squad-authority.mjs',
  'scene.mjs',
  'shot-policy.mjs',
  'corpses.mjs',
  'geometry.mjs',
  'clearance.mjs',
  'movement-placement.mjs',
])
  cpSync(resolve(root, 'src', file), resolve(out, 'src', file));
mkdirSync(resolve(out, 'master'), { recursive: true });
cpSync(resolve(root, 'master/directory.mjs'), resolve(out, 'master/directory.mjs'));
cpSync(resolve(root, 'master/official.json'), resolve(out, 'master/official.json'));
mkdirSync(resolve(out, 'modules'), { recursive: true });
for (const name of ['index', 'housing', 'businesses', 'missions'])
  cpSync(resolve(root, 'modules', name + '.mjs'), resolve(out, 'modules', name + '.mjs'));
cpSync(license, resolve(out, 'NODE-LICENSE.txt'));
cpSync(process.execPath, resolve(out, 'node.exe'));
console.log(`Packaged server at ${out}. For a private playtest, run setup.bat before start.bat.`);
