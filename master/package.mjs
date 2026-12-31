import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = dirname(fileURLToPath(import.meta.url));
const [, , license, output] = process.argv;
if (
  process.platform !== 'win32' ||
  process.arch !== 'x64' ||
  Number(process.versions.node.split('.')[0]) !== 24
) {
  throw Error('Package with a Windows x64 Node.js 24 runtime.');
}
if (!license || !output) throw Error('Usage: node master/package.mjs NODE_LICENSE NEW_OUTPUT_DIRECTORY');
const licensePath = resolve(license);
const directory = resolve(output);
const licenseText = readFileSync(licensePath);
mkdirSync(directory);
for (const file of ['directory.mjs', 'start.bat', 'stop.bat'])
  copyFileSync(join(source, file), join(directory, file));
for (const file of ['certificate.mjs', 'allow-port.bat', 'allow-port.ps1']) {
  copyFileSync(join(source, '..', 'dedicated', file), join(directory, file));
}
writeFileSync(
  join(directory, 'master.mjs'),
  readFileSync(join(source, 'master.mjs'), 'utf8').replace(
    "'../dedicated/certificate.mjs'",
    "'./certificate.mjs'",
  ),
);
copyFileSync(process.execPath, join(directory, 'node.exe'));
writeFileSync(join(directory, 'NODE-LICENSE.txt'), licenseText);
console.log(`Packaged clean master directory at ${directory}.`);
