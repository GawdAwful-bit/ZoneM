import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const fileKinds = new Set(['other-file', 'native-mailbox', 'native-save-file', 'soak-report']);
export const fileArtifacts = new Map(Object.entries({
  'population-frame': 'native-mailbox',
  'worker-epoch': 'native-mailbox',
  'worker-clock': 'native-mailbox',
  'worker-command': 'native-mailbox',
  'worker-result': 'native-mailbox',
  'worker-save-request': 'native-mailbox',
  'worker-save-receipt': 'native-mailbox',
  'target-revision': 'native-mailbox',
  'crowd-frame': 'native-mailbox',
  'native-save': 'native-save-file',
  'marshal-save': 'native-save-file',
  'save-manifest': 'native-save-file',
  'save-cleanup-journal': 'native-save-file',
  'admin-players': 'other-file',
  'admin-temporary': 'other-file',
}));
export const fileCallers = new Set(['admin-player-report', 'admin-audit', 'admin-file-publish', 'simulation-poll',
  'simulation-mailbox', 'simulation-target-revision', 'simulation-clock', 'worker-save', 'worker-lifecycle']);
export const fileErrors = new Set(['ENOENT', 'EBUSY', 'EPERM', 'EACCES', 'EEXIST', 'ENOSPC', 'EIO', 'error']);
const mailbox = /^(?:worker-(?:level|error)|squad-(?:epoch|enroll)|targets|attacks|target-status|duel-(?:watch|sample)|inventory|replicas|scene|state|actor|peer-bones)\.txt$/;
const directArtifacts = new Map(Object.entries({
  'population-out.txt': 'population-frame',
  'worker-epoch.txt': 'worker-epoch',
  'clock-sample.txt': 'worker-clock',
  'clock-target.txt': 'worker-clock',
  'clock-mode.txt': 'worker-clock',
  'commands.txt': 'worker-command',
  'results.txt': 'worker-result',
  'snapshot.txt': 'worker-save-request',
  'quit.txt': 'worker-save-request',
  'worker-saved.txt': 'worker-save-receipt',
  'worker-snapshot-saved.txt': 'worker-save-receipt',
  'targets-revision.txt': 'target-revision',
  'crowd-render.txt': 'crowd-frame',
}));

export function classifyStallFile(path) {
  if (path instanceof URL && path.protocol === 'file:') {
    try { path = fileURLToPath(path); } catch { return { detail: 'other-file' }; }
  }
  if (typeof path !== 'string') return { detail: 'other-file' };
  const name = basename(path).toLowerCase().replace(/\.tmp$/, '');
  const parent = basename(dirname(path)).toLowerCase();
  let artifact = directArtifacts.get(name);
  if (!artifact) {
    if (/\.scop$/.test(name)) artifact = 'native-save';
    else if (/\.scoc$/.test(name)) artifact = 'marshal-save';
    else if (/^zonem-l\d{2}_[a-z0-9_]+\.json$/.test(name)) artifact = 'save-manifest';
    else if (/^\.zonem-l\d{2}_[a-z0-9_]+-cleanup\.json$/.test(name)) artifact = 'save-cleanup-journal';
    else if (parent === '.admin' && name === 'players.json') artifact = 'admin-players';
    else if (/^\.admin-[a-f0-9-]{36}$/.test(name)) artifact = 'admin-temporary';
  }
  if (artifact) return { detail: fileArtifacts.get(artifact), artifact };
  if (/^\.?zonem-l\d{2}_.+\.json$/.test(name)) return { detail: 'native-save-file' };
  return { detail: mailbox.test(name) ? 'native-mailbox' : 'other-file' };
}

// The stack is inspected only for retained slow filesystem operations. It is
// never stored and unknown functions or files cannot become output labels.
export function stallFileCaller(stack) {
  if (typeof stack !== 'string') return;
  const frames = stack.replaceAll('\\', '/');
  if (/\bat (?:[\w.]+\.)?publishPlayers(?: \[as [\w$]+\])? \([^\n]*\/admin\.mjs:\d+:\d+\)/.test(frames))
    return 'admin-player-report';
  if (/\bat (?:[\w.]+\.)?appendAudit \([^\n]*\/admin\.mjs:\d+:\d+\)/.test(frames)) return 'admin-audit';
  if (/\/(?:dedicated|private-server)\/admin\.mjs:\d+:\d+/.test(frames)) return 'admin-file-publish';
  if (/\/src\/simulation\.mjs:\d+:\d+/.test(frames)) {
    if (/\bat nextTargetRevision /.test(frames)) return 'simulation-target-revision';
    if (/\bat (?:[\w.]+\.)?syncClock /.test(frames)) return 'simulation-clock';
    return /\bat tick \([^\n]*\/src\/simulation\.mjs:\d+:\d+\)/.test(frames) ? 'simulation-poll' : 'simulation-mailbox';
  }
  if (/\/(?:dedicated|private-server)\/worker\.mjs:\d+:\d+/.test(frames))
    return /\bat (?:[\w.]+\.)?(?:writeSaveJson|beginSave|publishSave|captureSnapshot) /.test(frames)
      ? 'worker-save' : 'worker-lifecycle';
}
