import { readFileSync, writeFileSync } from 'node:fs';
import { createHash, sign } from 'node:crypto';
import { authenticate, statement } from './updater.mjs';

const [tag, key] = process.argv.slice(2);
const bytes = readFileSync('artifacts/ZoneM-launcher-win-x64.zip');
const doc = {
  version: 'v' + JSON.parse(readFileSync('package.json')).version,
  tag,
  size: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex'),
};
doc.signature = sign(null, statement(doc), readFileSync(key)).toString('base64');
authenticate(doc);
writeFileSync('artifacts/ZoneM-manifest.json', JSON.stringify(doc, null, 2) + '\n');
