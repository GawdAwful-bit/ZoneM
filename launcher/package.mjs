import { mkdirSync, readFileSync, copyFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { payloadFiles } from './controller.mjs';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = process.argv[3] ? resolve(process.argv[3]) : resolve(project, 'artifacts', 'launcher-browser');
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
for (const name of payloadFiles) put(join(project, name), 'payload/' + name);
writeFileSync(join(output, 'payload/version.txt'), version);
