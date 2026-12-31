import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const visualOnlyPin = '5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12';
export const visualOnlySources = Object.freeze([
  'src/xrGame/level_script.cpp',
  'src/xrGame/script_attachment_manager.cpp',
  'src/xrGame/script_attachment_manager.h',
]);

const patch = fileURLToPath(new URL('./visual-only.patch', import.meta.url));
const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));

function git(root, ...args) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[key];
  return execFileSync('git', ['--no-replace-objects', '-C', root, ...args], {
    env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function canonical(path) {
  const physical = realpathSync.native(path);
  return process.platform === 'win32' ? physical.toLowerCase() : physical;
}

function sourceFile(root, path) {
  let file = root;
  const parts = path.split('/');
  for (const [index, part] of parts.entries()) {
    file = join(file, part);
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || !(index === parts.length - 1 ? stat.isFile() : stat.isDirectory()))
      throw Error(`Unsafe visual-only source: ${path}`);
  }
  return file;
}

const normalize = (bytes) => bytes.toString('latin1').replaceAll('\r\n', '\n');

export function visualOnly(checkout, { apply = false } = {}) {
  const root = realpathSync.native(checkout);
  const pinned = git(root, 'rev-parse', 'HEAD').toString().trim();
  const top = git(root, 'rev-parse', '--show-toplevel').toString().trim();
  if (pinned !== visualOnlyPin || canonical(root) !== canonical(top))
    throw Error(`Expected a checkout root at Monolith ${visualOnlyPin}`);

  if (apply) {
    let protectedRoot;
    try { protectedRoot = canonical(reference); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (canonical(root) === protectedRoot) throw Error('The local Monolith reference is read-only. Use a private checkout.');
  }

  for (const path of visualOnlySources) {
    const source = readFileSync(sourceFile(root, path));
    const expected = git(root, 'show', `${visualOnlyPin}:${path}`);
    if (normalize(source) !== normalize(expected)) throw Error(`Visual-only source differs from the pin: ${path}`);
  }

  const included = visualOnlySources.map((path) => `--include=${path}`);
  git(root, 'apply', '--check', ...included, '--', patch);
  if (apply) git(root, 'apply', ...included, '--', patch);
  return { files: visualOnlySources, status: apply ? 'applied' : 'ready' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [checkout, flag, ...extra] = process.argv.slice(2);
    if (!checkout || checkout.startsWith('-') || (flag && flag !== '--apply') || extra.length)
      throw Error('Usage: node native/visual-only.mjs <Monolith checkout> [--apply]');
    const { files, status } = visualOnly(checkout, { apply: flag === '--apply' });
    console.log(`ZoneM visual-only patch ${status} (${files.length} source files).`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
