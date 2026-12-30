import { mkdirSync, readFileSync, copyFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { payloadFiles } from './controller.mjs';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(project, 'artifacts', 'launcher');
const license = process.argv[2];
if (!license || !existsSync(license)) throw Error('Pass the matching Node.js distribution LICENSE path');
if (process.platform !== 'win32' || !process.version.startsWith('v24.'))
  throw Error('Build using Windows Node 24');
const version = 'v' + JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')).version;
const put = (source, file) => {
  const dest = join(output, file);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(source, dest);
};
put(process.execPath, 'node.exe');
put(license, 'licenses/node.txt');
for (const name of ['7z.exe', '7z.dll', 'License.txt'])
  put(join(process.env.ProgramFiles, '7-Zip', name), 'tools/' + name);
for (const name of ['controller.mjs', 'installer.mjs', 'PLAYTEST.txt'])
  put(join(project, 'launcher', name), name);
const files = {};
for (const name of payloadFiles) {
  put(join(project, name), 'payload/' + name);
  files[name] = readFileSync(join(project, name), 'utf8');
}
writeFileSync(join(output, 'payload/version.txt'), version);
writeFileSync(
  join(project, 'artifacts', 'ZoneM-payload.json'),
  JSON.stringify({ schema: 1, version, files }),
);
