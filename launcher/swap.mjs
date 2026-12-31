import { constants } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, mkdtemp, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const launcherFiles = new Set([
  'ZoneM.exe',
  'node.exe',
  'controller.mjs',
  'installer.mjs',
  'swap.mjs',
  'PLAYTEST.txt',
  'update-source.json',
  'ZoneM-directory.json',
]);
const launcherDirectories = new Set(['tools', 'licenses', 'payload']);
const localFiles = new Set(['update-source.json', 'ZoneM-directory.json']);
const gameScripts = new Map(
  ['zonem.script', 'zonem_render.script', 'zonem_loot.script', 'zonem_admin.script', 'zonem_ui.script', 'zonem_menu.script', 'zonem_loadout.script'].map((name) => [
    `payload/client/gamedata/scripts/${name}`,
    `Game/gamedata/scripts/${name}`,
  ]),
);
const copyExclusive = constants.COPYFILE_EXCL;

function validateFiles(files) {
  if (!Array.isArray(files)) throw new Error('Expected an array of launcher update paths.');
  const seen = new Map();
  for (const file of files) {
    if (typeof file !== 'string') throw new Error('Invalid launcher update path.');
    const parts = file.split('/');
    const unsafe = parts.some((part) =>
      !part ||
      /[^A-Za-z0-9_ .-]/.test(part) ||
      /^ |[. ]$/.test(part) ||
      /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])$/i.test(part.split('.')[0].trimEnd())
    );
    if (unsafe) throw new Error(`Unsafe launcher update path: ${file}`);
    const allowed = parts.length === 1 ? launcherFiles.has(file) : launcherDirectories.has(parts[0]);
    if (!allowed) throw new Error(`Unrelated launcher update path: ${file}`);

    let prefix = '';
    for (const part of parts) {
      prefix = prefix ? prefix + '/' + part : part;
      const key = prefix.toLowerCase();
      const previous = seen.get(key);
      const isFile = prefix === file;
      if (previous && (previous.path !== prefix || previous.isFile || isFile))
        throw new Error(`Conflicting launcher update path: ${file}`);
      seen.set(key, { path: prefix, isFile });
    }
  }
}

async function infoAt(location) {
  try {
    return await lstat(location);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function requireDirectory(directory) {
  const parent = path.dirname(directory);
  if (parent !== directory) await requireDirectory(parent);
  if (!(await infoAt(directory))?.isDirectory())
    throw new Error(`Expected a directory without links: ${directory}`);
}

// Passing created lets the apply phase create only the missing target parents.
async function regularFile(root, relative, created) {
  await requireDirectory(root);
  const parts = relative.split('/');
  const name = parts.pop();
  let parent = root;
  for (const part of parts) {
    parent = path.join(parent, part);
    const info = await infoAt(parent);
    if (!info) {
      if (!created) return false;
      await mkdir(parent);
      created.push(parent);
    } else if (!info.isDirectory()) {
      throw new Error(`Expected a directory without links: ${parent}`);
    }
  }
  const location = path.join(parent, name);
  const info = await infoAt(location);
  if (info && !info.isFile()) throw new Error(`Expected a regular file without links: ${location}`);
  return Boolean(info);
}

function contains(folder, location) {
  const relative = path.relative(folder, location);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

async function removeIfPresent(file) {
  try {
    await unlink(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

/**
 * Apply an already verified, unpacked update. Returns the retained backup path
 * and the relative paths updated or preserved. The caller handles process exit.
 */
export async function swap(root, stage, files, options = {}) {
  validateFiles(files);
  files = [...files];
  root = path.resolve(root);
  stage = path.resolve(stage);
  await requireDirectory(root);
  await requireDirectory(stage);
  root = await realpath(root);
  stage = await realpath(stage);
  const backups = path.join(root, 'Backups');
  if (contains(stage, root) || contains(backups, stage))
    throw new Error('The update staging directory overlaps the launcher or backups.');

  const plan = [];
  const preserved = [];
  for (const source of files) {
    if (!(await regularFile(stage, source))) throw new Error(`Update is missing ${source}.`);
    const existed = await regularFile(root, source);
    if (localFiles.has(source) && existed) {
      preserved.push(source);
      continue;
    }
    plan.push({ source, target: source, existed });
    const script = gameScripts.get(source);
    if (script && await regularFile(root, script)) plan.push({ source, target: script, existed: true });
  }
  for (const { target } of plan) {
    const destination = path.join(root, target);
    if (contains(destination, stage) || contains(stage, destination))
      throw new Error(`Update staging overlaps ${target}.`);
  }
  if (!plan.length) return { backup: null, updated: [], preserved };

  await requireDirectory(root);
  try {
    await mkdir(backups);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  await requireDirectory(backups);
  const lock = path.join(backups, '.swap-lock');
  try {
    await mkdir(lock);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Another launcher file swap holds the backup lock.');
    throw error;
  }

  let backup;
  const prepared = [];
  const applied = [];
  const created = [];
  const errors = [];
  let completed = false;
  try {
    backup = await mkdtemp(path.join(backups, 'swap-'));
    for (const [index, entry] of plan.entries()) {
      if (await regularFile(root, entry.target) !== entry.existed)
        throw new Error(`Launcher changed during update: ${entry.target}`);
      if (!(await regularFile(stage, entry.source))) throw new Error(`Update is missing ${entry.source}.`);
      const saved = entry.existed ? `original-${index}` : null;
      const pending = path.join(backup, `pending-${index}`);
      prepared.push({ ...entry, saved, pending });
      if (saved) await copyFile(path.join(root, entry.target), path.join(backup, saved), copyExclusive);
      await copyFile(path.join(stage, entry.source), pending, copyExclusive);
      // Windows cannot rename over a read-only installed file during rollback.
      if (process.platform === 'win32') await chmod(pending, 0o666);
    }
    const manifest = { schema: 1, files: prepared.map(({ target, saved }) => ({ target, backup: saved })) };
    await writeFile(path.join(backup, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });

    const replace = options.rename ?? rename;
    for (const entry of prepared) {
      if (await regularFile(root, entry.target, created) !== entry.existed)
        throw new Error(`Launcher changed during update: ${entry.target}`);
      await replace(entry.pending, path.join(root, entry.target));
      applied.push(entry);
    }
    await rmdir(lock);
    completed = true;
  } catch (error) {
    errors.push(error);
    for (const entry of applied.reverse()) {
      try {
        if (!(await regularFile(root, entry.target)))
          throw new Error(`Cannot roll back missing file: ${entry.target}`);
        const destination = path.join(root, entry.target);
        if (entry.saved) {
          await copyFile(path.join(backup, entry.saved), entry.pending, copyExclusive);
          await rename(entry.pending, destination);
        } else {
          await unlink(destination);
        }
      } catch (rollbackError) {
        errors.push(rollbackError);
      }
    }
    for (const directory of created.reverse()) {
      try {
        await rmdir(directory);
      } catch (rollbackError) {
        errors.push(rollbackError);
      }
    }
  } finally {
    if (!completed) {
      for (const entry of prepared) {
        try {
          await removeIfPresent(entry.pending);
        } catch (cleanupError) {
          errors.push(cleanupError);
        }
      }
      try {
        await rmdir(lock);
      } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') errors.push(cleanupError);
      }
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, `Launcher swap or recovery failed. Backups: ${backup ?? backups}`);
  return { backup, updated: applied.map(({ target }) => target), preserved };
}
