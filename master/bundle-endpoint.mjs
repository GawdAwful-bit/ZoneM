// Keep server credentials out of packages even if extra fields were supplied.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { directory } from './directory.mjs';
const [, , input, output] = process.argv;
const descriptor = directory(JSON.parse(readFileSync(input, 'utf8')));
writeFileSync(join(output, 'ZoneM-directory.json'), JSON.stringify(descriptor), { flag: 'wx' });
