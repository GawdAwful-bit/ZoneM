import { spawnSync } from 'node:child_process';
import { constants, copyFileSync, existsSync, lstatSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [directory, ...extra] = process.argv.slice(2);
if (process.platform !== 'win32' || !directory || extra.length)
  throw Error('Usage on Windows: node dedicated/build-overlay.mjs <existing output directory>');
const out = resolve(directory);
if (!lstatSync(out, { throwIfNoEntry: false })?.isDirectory()) throw Error('Use an existing output directory.');
const executable = join(out, 'AdminOverlay.exe');
const config = join(out, 'AdminOverlay.cfg');
if (lstatSync(executable, { throwIfNoEntry: false })) throw Error('AdminOverlay.exe already exists. Build in a new staging folder.');

const compiler = resolve(process.env.SystemRoot ?? 'C:/Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
if (!existsSync(compiler)) throw Error('Windows Framework64 C# compiler is missing.');
const scratch = mkdtempSync(join(out, 'admin-overlay-build-'));
try {
  const temporary = join(scratch, 'AdminOverlay.exe');
  const source = fileURLToPath(new URL('./AdminOverlay.cs', import.meta.url));
  const built = spawnSync(compiler, [
    '/nologo', '/target:winexe', '/optimize+', '/warnaserror', '/out:' + temporary,
    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll', source,
  ], { stdio: 'inherit', windowsHide: true });
  if (built.status !== 0) throw built.error ?? Error('Admin overlay compilation failed.');
  try {
    copyFileSync(new URL('./AdminOverlay.cfg', import.meta.url), config, constants.COPYFILE_EXCL);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  copyFileSync(temporary, executable, constants.COPYFILE_EXCL);
  console.log(executable);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
