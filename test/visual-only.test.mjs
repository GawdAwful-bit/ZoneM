import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { visualOnly, visualOnlyPin, visualOnlySources } from '../native/visual-only.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const cli = join(repo, 'native', 'visual-only.mjs');
const patch = join(repo, 'native', 'visual-only.patch');
const reference = process.env.ZONEM_MONOLITH_TEST_CHECKOUT || join(repo, '.local', 'engine9');

test('patch changes only the three allowed engine sources and keeps the old Lua entry point', () => {
  const source = readFileSync(patch, 'latin1');
  assert.deepEqual([...source.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((match) => match[1]), visualOnlySources);
  assert.match(source, /^ \s*def\("add_attachment", &AddAttachment\),$/m);
  assert.match(source, /^\+\s*def\("add_visual_attachment", &AddVisualAttachment\),$/m);
  assert.match(source, /^\+.*bool visual_only = false/m);
});

test('CLI refuses missing arguments and a non-Monolith checkout', () => {
  for (const args of [[], ['--apply'], [repo, '--other'], [repo, '--apply', 'extra']]) {
    const run = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /Usage:/);
  }
  assert.throws(() => visualOnly(repo), /Expected a checkout root at Monolith/);
});

test('Git checks the pinned patch and applies only to an explicit private worktree', {
  skip: !existsSync(reference) && 'local Monolith reference unavailable',
}, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-visual-only-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const git = (...args) => execFileSync('git', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', root);
  git('-C', root, 'config', 'core.autocrlf', 'true');
  const objects = git('-C', reference, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').toString().trim();
  writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), `${objects}\n`);
  git('-C', root, 'update-ref', '--no-deref', 'HEAD', visualOnlyPin);

  const originals = new Map();
  for (const path of visualOnlySources) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    const data = git('-C', root, 'show', `${visualOnlyPin}:${path}`).toString('latin1').replaceAll('\n', '\r\n');
    writeFileSync(file, data, 'latin1');
    originals.set(path, data);
  }
  assert.deepEqual(visualOnly(root), { files: visualOnlySources, status: 'ready' });
  for (const [path, original] of originals) assert.equal(readFileSync(join(root, path), 'latin1'), original);
  if (!process.env.ZONEM_MONOLITH_TEST_CHECKOUT) {
    assert.equal(visualOnly(reference).status, 'ready');
    assert.throws(() => visualOnly(reference, { apply: true }), /reference is read-only/);
  }

  const first = visualOnlySources[0], last = visualOnlySources.at(-1);
  writeFileSync(join(root, last), `${originals.get(last)}\r\n// drift`, 'latin1');
  assert.throws(() => visualOnly(root, { apply: true }), /differs from the pin/);
  assert.equal(readFileSync(join(root, first), 'latin1'), originals.get(first));
  writeFileSync(join(root, last), originals.get(last), 'latin1');

  const engine = dirname(join(root, last)), realEngine = `${engine}-real`;
  renameSync(engine, realEngine);
  symlinkSync(realEngine, engine, 'junction');
  assert.throws(() => visualOnly(root, { apply: true }), /Unsafe visual-only source/);
  rmSync(engine);
  renameSync(realEngine, engine);

  const apply = spawnSync(process.execPath, [cli, root, '--apply'], { encoding: 'utf8' });
  assert.equal(apply.status, 0, apply.stderr);
  assert.match(apply.stdout, /patch applied/);
  assert.equal(existsSync(join(root, '.git', 'index')), false);
  git('-C', root, 'apply', '--check', '--reverse', patch);
  const level = readFileSync(join(root, first), 'latin1');
  const manager = readFileSync(join(root, visualOnlySources[1]), 'latin1').replaceAll('\r\n', '\n');
  assert.match(level, /xr_new<script_attachment>\(name, model_name, true\)/);
  assert.match(manager, /if \(!m_visual_only\)\n\s*collidable\.model = xr_new<CCF_Attachment_Skeleton>/);
  assert.match(manager, /void script_attachment::CreatePhysicsShell\(\)\n\{\n\s*if \(m_visual_only\)\n\s*return;/);
  assert.match(manager, /xr_new<script_attachment>\(name, model_name, m_visual_only\)/);
  assert.match(manager, /if \(!att \|\| m_visual_only != att->m_visual_only\)/);
});
