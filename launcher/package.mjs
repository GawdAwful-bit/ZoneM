import { mkdirSync, readFileSync, copyFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { payloadFiles } from './controller.mjs';
import { stashViewPayloadFiles } from './stash-view.mjs';
import { bundledEngineFile, pinClientEngine, readEngineBuildInput } from './client-engine.mjs';
import { upstreamClientEngine } from './content.mjs';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { positionals: [license, outputPath, ...extra], values } = parseArgs({ allowPositionals: true, options: {
  'client-engine': { type: 'string' }, 'client-engine-sha256': { type: 'string' }, 'client-engine-license': { type: 'string' },
} });
if (extra.length) throw Error('Unexpected launcher package arguments.');
const output = outputPath ? resolve(outputPath) : resolve(project, 'artifacts', 'launcher-browser');
if (!license || !existsSync(license)) throw Error('Pass the matching Node.js distribution LICENSE path');
if (process.platform !== 'win32' || !process.version.startsWith('v24.'))
  throw Error('Build using Windows Node 24');
let custom;
if (Object.keys(values).length) {
  if (!values['client-engine'] || !values['client-engine-sha256'] || !values['client-engine-license'] ||
      !outputPath || existsSync(output))
    throw Error('Pass the custom EXE, SHA-256 and matching license together and use a new explicit output folder.');
  custom = await readEngineBuildInput(values['client-engine'], values['client-engine-license'], values['client-engine-sha256']);
  if (custom.pin.sha256 === upstreamClientEngine.sha256) throw Error('Supply a custom engine distinct from upstream Monolith.');
}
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
if (custom) {
  for (const name of stashViewPayloadFiles) put(join(project,name),'payload/' + name);
  const content = join(output, 'payload/launcher/content.mjs');
  writeFileSync(content, pinClientEngine(readFileSync(content, 'utf8'), custom.pin));
  put(join(project, 'launcher/client-engine.mjs'), 'payload/launcher/client-engine.mjs');
  writeFileSync(join(output, bundledEngineFile), custom.bytes, { flag: 'wx' });
  writeFileSync(join(output, 'licenses/client-engine-license.txt'), custom.license, { flag: 'wx' });
  put(join(project, 'launcher/monolith-original-notice.txt'), 'licenses/monolith-original-notice.txt');
}
writeFileSync(join(output, 'payload/version.txt'), version);
