import { randomUUID } from 'node:crypto';
import {
  closeSync, constants, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync,
  readSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const pollMs = 250;
const maxAge = 30_000;
const requestLimit = 1024;
const banLimit = 1024 * 1024;
const receiptLimit = 32;
const auditLimit = 16 * 1024 * 1024;
const playerId = /^[A-Za-z0-9_-]{1,40}$/;
const itemSection = /^(?:[a-z0-9_]{1,64}|ammo_[0-9]{0,2}\.[0-9]{1,3}[a-z0-9_]{1,48})$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const moderation = new Set(['ban', 'unban']);
const lifecycle = new Set(['stop', 'restart']);
const playtest = new Set(['god', 'noclip', 'give']);
const roleActions = new Map([
  ['owner', new Set(['status', ...moderation, ...lifecycle, ...playtest])],
  ['moderator', new Set(['status', ...moderation])],
  ['observer', new Set(['status'])],
]);
const rolesDirectory = '.admin-roles';
const windows = process.platform === 'win32';
const noFollow = windows ? 0 : (constants.O_NOFOLLOW ?? 0);
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });

function privateDir(directory, create) {
  const root = realpathSync(directory);
  const parent = entry(root);
  if (!parent?.isDirectory() || (!windows && (parent.uid !== process.geteuid() || (parent.mode & 0o022) !== 0)))
    throw Error('The server folder must be owned by the operator and protected from other writers.');
  const path = join(root, '.admin');
  if (create && !entry(path)) {
    try {
      mkdirSync(path, { mode: 0o700 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const info = entry(path);
  if (!info?.isDirectory() || (!windows && (info.uid !== process.geteuid() || (info.mode & 0o077) !== 0)))
    throw Error('The server needs an owner-only .admin directory.');
  return path;
}

function checkRoleDirectory(path, server, forbiddenMode) {
  const info = entry(path);
  if (!info) return false;
  if (!info.isDirectory() || (server && !windows &&
      (info.uid !== process.geteuid() || (info.mode & forbiddenMode) !== 0)))
    throw Error('Delegated admin directory is not protected.');
  return true;
}

function roleChannel(directory, role, server = false) {
  const root = join(realpathSync(directory), rolesDirectory);
  const path = join(root, role);
  if (!checkRoleDirectory(root, server, 0o022) || !checkRoleDirectory(path, server, 0o027)) return null;
  const endpoint = join(path, 'endpoint.json');
  if (role === 'observer') return { role, endpoint };
  const inbox = join(path, 'inbox');
  if (!checkRoleDirectory(inbox, server, 0o007)) return null;
  return { role, endpoint, queue: join(inbox, 'request.json'), receiptsPath: join(path, 'receipts.json') };
}

function regular(info) {
  return info?.isFile() && info.nlink === 1;
}

class ReplacedFile extends Error {}
function checkedFile(path, flags, previous) {
  const fd = openSync(path, flags | noFollow, 0o600);
  try {
    const info = fstatSync(fd);
    if (!regular(info)) throw Error('Expected a regular file with one directory entry.');
    if (previous && (info.dev !== previous.dev || info.ino !== previous.ino))
      throw new ReplacedFile('The file was replaced before opening.');
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function readBounded(path, limit) {
  const info = entry(path);
  if (!info) return null;
  if (!regular(info) || info.size > limit) throw Error('Unexpected file or file size.');
  const fd = checkedFile(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0), info);
  try {
    if (fstatSync(fd).size > limit) throw Error('Unexpected file size.');
    const buffer = Buffer.allocUnsafe(Math.min(limit + 1, Math.max(1, info.size + 1)));
    let size = 0;
    while (size < buffer.length) {
      const amount = readSync(fd, buffer, size, buffer.length - size, null);
      if (!amount) return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, size));
      size += amount;
    }
    throw Error('File grew while reading.');
  } finally {
    closeSync(fd);
  }
}

function temporaryWrite(path, contents, publish, mode) {
  const temp = join(dirname(path), `.admin-${randomUUID()}.tmp`);
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, contents, 'utf8');
      if (!windows && mode !== undefined) fchmodSync(fd, mode);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    publish(temp);
  } finally {
    try {
      unlinkSync(temp);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

const json = (data) => JSON.stringify(data) + '\n';

function replace(path, data, mode) {
  const previous = entry(path);
  if (previous && !regular(previous)) throw Error('Expected a regular file with one directory entry.');
  temporaryWrite(path, json(data), (temp) => renameSync(temp, path), mode);
}

function appendAudit(dir, event, role) {
  const delegated = role === 'moderator';
  const path = join(dir, delegated ? 'moderation.ndjson' : 'audit.ndjson');
  const previous = entry(path);
  if (previous && !regular(previous)) throw Error('Expected a regular audit file.');
  const line = json({ at: new Date().toISOString(), ...(delegated && { role }), ...event });
  const reserve = event.outcome === 'accepted' ? 1024 : 0;
  if ((previous?.size ?? 0) + Buffer.byteLength(line) + reserve > auditLimit) throw Error('Admin audit is full.');
  const flags = constants.O_WRONLY | constants.O_APPEND | (previous ? 0 : constants.O_CREAT | constants.O_EXCL);
  const fd = checkedFile(path, flags, previous);
  try {
    writeFileSync(fd, line, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function canonical(path) {
  if (entry(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(canonical(parent), basename(path));
}

const pathKey = (path) => windows ? path.toLowerCase() : path;

function updateBan(path, action, id, protectedPaths, adminDir) {
  if (!path) return 'bans-disabled';
  path = resolve(path);
  const previous = entry(path);
  if (previous && !regular(previous)) return 'ban-file-unavailable';
  const key = pathKey(canonical(path));
  const controls = [adminDir, join(dirname(adminDir), rolesDirectory)].map(pathKey);
  if (controls.some((control) => key === control || key.startsWith(control + (windows ? '\\' : '/'))) ||
      protectedPaths.some((value) => pathKey(canonical(value)) === key)) return 'protected-path';

  const input = readBounded(path, banLimit);
  const bom = input?.startsWith('\uFEFF') ? '\uFEFF' : '';
  const text = input?.slice(bom.length) ?? '';
  const rows = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const content = rows.map((line) => line.trim());
  if (content.some((line) => line && !line.startsWith('#') && !playerId.test(line))) return 'invalid-ban-file';
  const listed = content.includes(id);
  if ((action === 'ban') === listed) return 'unchanged';

  const newline = text.match(/\r?\n/)?.[0] ?? '\n';
  const output = action === 'ban'
    ? bom + text + (text && !text.endsWith('\n') ? newline : '') + id + newline
    : bom + rows.filter((_, index) => content[index] !== id).join('');
  if (Buffer.byteLength(output) > banLimit) return 'ban-file-full';
  try {
    temporaryWrite(path, output, (temp) => {
      // Share the existing operator file with manual edits. Refuse a stale rewrite.
      const current = entry(path);
      if (Boolean(current) !== Boolean(previous) || current &&
          (current.dev !== previous.dev || current.ino !== previous.ino || readBounded(path, banLimit) !== input))
        throw Error('Ban file changed during update.');
      renameSync(temp, path);
    }, previous && previous.mode & 0o777);
  } catch {
    return 'ban-file-unavailable';
  }
  return 'changed';
}

function validCommand(action, id, value, count) {
  if (action === 'status' || lifecycle.has(action))
    return id === undefined && value === undefined && count === undefined;
  if (typeof id !== 'string' || !playerId.test(id)) return false;
  if (moderation.has(action)) return value === undefined && count === undefined;
  if (action === 'give')
    return typeof value === 'string' && itemSection.test(value) && Number.isInteger(count) && count >= 1 && count <= 10;
  return playtest.has(action) && (value === 'on' || value === 'off') && count === undefined;
}

function acceptedRequest(raw, epoch, now, role) {
  const request = JSON.parse(raw);
  if (!request || Object.getPrototypeOf(request) !== Object.prototype ||
      !Object.keys(request).every((key) => ['action', 'id', 'value', 'count', 'requestId', 'epoch', 'createdAt'].includes(key)) ||
      typeof request.requestId !== 'string' || !uuid.test(request.requestId) || request.epoch !== epoch ||
      !Number.isSafeInteger(request.createdAt) || request.createdAt > now + 1000 || now - request.createdAt > maxAge ||
      request.action === 'status' || !validCommand(request.action, request.id, request.value, request.count) ||
      !roleActions.get(role).has(request.action))
    throw Error('Invalid admin request.');
  return request;
}

function loadReceipts(path) {
  const previous = JSON.parse(readBounded(path, 16 * 1024));
  if (!Array.isArray(previous)) return [];
  return previous.slice(-receiptLimit).filter((item) =>
    typeof item?.epoch === 'string' && uuid.test(item.epoch) &&
    typeof item.requestId === 'string' && uuid.test(item.requestId) &&
    ['accepted', 'completed', 'failed'].includes(item.outcome) &&
    typeof item.code === 'string' && /^[a-z-]{1,32}$/.test(item.code)
  ).map(({ epoch, requestId, outcome, code }) => ({ epoch, requestId, outcome, code }));
}

export function startAdmin(directory, {
  bannedFile, protectedPaths = [], onLifecycle, onPlaytest, getPlayers, onError = () => {},
} = {}) {
  const dir = privateDir(directory, true);
  const root = dirname(dir);
  const owner = { role: 'owner', endpoint: join(dir, 'endpoint.json'), queue: join(dir, 'request.json'),
    receiptsPath: join(dir, 'receipts.json') };
  const playersPath = join(dir, 'players.json');
  const delegated = [];
  for (const role of ['observer', 'moderator']) {
    try {
      const channel = roleChannel(root, role, true);
      if (channel) delegated.push(channel);
    } catch {
      report('roles-unavailable');
    }
  }
  const moderator = delegated.find(({ role }) => role === 'moderator');
  const epoch = randomUUID();
  const seen = new Map();
  const protectedFiles = [resolve(directory, 'server.cfg'), ...protectedPaths.filter(Boolean)];
  const startedAt = new Date().toISOString();
  let closed = false;
  let working = false;
  let nextModeration = 0;
  const lastRejections = new Map();

  function status(state) {
    const data = { epoch, pid: process.pid, startedAt, state };
    replace(owner.endpoint, data);
    for (const channel of delegated) {
      try {
        if (roleChannel(root, channel.role, true)) replace(channel.endpoint, data, 0o644);
      }
      catch { report('roles-unavailable'); }
    }
  }
  function receipt(channel, requestId, outcome, code) {
    if (channel.role !== 'owner' && !roleChannel(root, channel.role, true))
      throw Error('Delegated admin directory is unavailable.');
    channel.receipts = [...channel.receipts.filter((item) => item.requestId !== requestId).slice(-(receiptLimit - 1)),
      { epoch, requestId, outcome, code }];
    replace(channel.receiptsPath, channel.receipts, channel.role === 'owner' ? undefined : 0o644);
  }
  function report(code) {
    try { onError(code); } catch { /* Diagnostics cannot stop the server. */ }
  }
  function publishPlayers() {
    try {
      const current = JSON.parse(readBounded(owner.endpoint, requestLimit));
      if (current?.epoch !== epoch) return;
      const players = getPlayers().map(({ id, name, god, noclip, supported, result }) => ({
        id, name, god, noclip, supported, result,
      }));
      replace(playersPath, { updatedAt: Date.now(), players });
    } catch {
      report('players-unavailable');
    }
  }
  function rejectRequest(now, role) {
    if (now - (lastRejections.get(role) ?? -Infinity) < 5000) return;
    lastRejections.set(role, now);
    try {
      appendAudit(dir, { action: 'invalid', outcome: 'rejected' }, role);
    } catch {
      report('audit-unavailable');
    }
  }

  async function poll() {
    if (closed || working) return false;
    let channel = owner;
    let pending = entry(owner.queue);
    const currentTime = Date.now();
    if (!pending && moderator && currentTime >= nextModeration && roleChannel(root, 'moderator', true)) {
      channel = moderator;
      pending = entry(moderator.queue);
      if (pending) nextModeration = currentTime + 500;
    }
    if (!pending) return false;
    const { queue, role } = channel;
    if (!pending.isFile()) {
      rejectRequest(Date.now(), role);
      // A directory in the request slot is never traversed or moved.
      if (!pending.isDirectory()) {
        try { unlinkSync(queue); } catch { report('control-unavailable'); }
      }
      return false;
    }
    working = true;
    // A moderator can replace an inbox entry. Read it in place and never move
    // a moderator-owned object into the operator's private control directory.
    const claim = role === 'owner' ? join(dir, `.claim-${randomUUID()}.json`) : queue;
    let consumed = false;
    function consume() {
      if (consumed) return;
      if (role === 'owner') unlinkSync(claim);
      else {
        const current = entry(claim);
        if (current && current.dev === pending.dev && current.ino === pending.ino && !current.isDirectory())
          unlinkSync(claim);
      }
      consumed = true;
    }
    try {
      if (role === 'owner') renameSync(queue, claim);
      const now = Date.now();
      let request;
      try {
        // The CLI publishes using a hard link, then removes the staging name.
        // Let that last step finish before refusing files with other links.
        if (pending.nlink === 2) await delay(20);
        if (closed) return false;
        const contents = readBounded(claim, requestLimit);
        if (role === 'moderator') consume();
        request = acceptedRequest(contents, epoch, now, role);
        for (const [id, expiry] of seen) if (expiry < now) seen.delete(id);
        if (seen.has(role + request.requestId)) return false;
      } catch {
        rejectRequest(now, role);
        return false;
      }
      const { action, id, value, count, requestId, createdAt } = request;
      seen.set(role + requestId, createdAt + maxAge);
      const event = { action, requestId, id, value, count };
      try {
        appendAudit(dir, { ...event, outcome: 'accepted' }, role);
      } catch {
        report('audit-unavailable');
        receipt(channel, requestId, 'failed', 'audit-unavailable');
        return false;
      }
      if (lifecycle.has(action)) {
        if (typeof onLifecycle !== 'function') {
          appendAudit(dir, { ...event, outcome: 'failed', code: 'lifecycle-disabled' });
          receipt(channel, requestId, 'failed', 'lifecycle-disabled');
          return false;
        }
        // Acknowledge before the existing shutdown closes this controller.
        // A concurrent request stays in the single pending slot while it drains.
        try {
          status(action === 'stop' ? 'stopping' : 'restarting');
          receipt(channel, requestId, 'accepted', action);
          await onLifecycle(action);
        } catch {
          try { appendAudit(dir, { ...event, outcome: 'failed', code: 'lifecycle-failed' }); }
          catch { report('audit-unavailable'); }
          if (!closed) {
            status('ready');
            receipt(channel, requestId, 'failed', 'lifecycle-failed');
          }
          report('lifecycle-failed');
          return false;
        }
        // A restart may already have published a new endpoint. The old instance
        // only appends its outcome and never rewrites that endpoint or its receipts.
        try { appendAudit(dir, { ...event, outcome: 'completed', code: action }); }
        finally { close(); }
        return true;
      }

      let code;
      if (playtest.has(action)) {
        try { code = onPlaytest?.({ action, id, value, count }) === true ? 'queued' : 'failed'; }
        catch { code = 'failed'; }
      } else {
        try { code = updateBan(bannedFile, action, id, protectedFiles, dir); }
        catch { code = 'ban-file-unavailable'; }
      }
      const outcome = ['changed', 'unchanged', 'queued'].includes(code) ? 'completed' : 'failed';
      try { appendAudit(dir, { ...event, outcome, code }, role); }
      catch { report('audit-unavailable'); }
      receipt(channel, requestId, outcome, code);
      return outcome === 'completed';
    } catch {
      report('control-unavailable');
      return false;
    } finally {
      try { consume(); } catch (error) { if (error.code !== 'ENOENT') report('control-unavailable'); }
      working = false;
    }
  }

  for (const channel of [owner, moderator].filter(Boolean)) {
    channel.receipts = [];
    try {
      channel.receipts = loadReceipts(channel.receiptsPath);
    } catch {
      report('control-unavailable');
    }
  }
  status('ready');
  const timer = setInterval(() => void poll().catch(() => report('control-unavailable')), pollMs);
  timer.unref();
  let playersTimer;
  if (typeof getPlayers === 'function') {
    publishPlayers();
    playersTimer = setInterval(publishPlayers, 1000);
    playersTimer.unref();
  }

  function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    clearInterval(playersTimer);
    try {
      const current = JSON.parse(readBounded(owner.endpoint, requestLimit));
      if (current?.epoch === epoch) {
        if (playersTimer) {
          try { unlinkSync(playersPath); }
          catch (error) { if (error.code !== 'ENOENT') report('players-unavailable'); }
        }
        status('stopped');
      }
    } catch {
      report('control-unavailable');
    }
  }

  return { poll, close };
}

function readEndpoint(path) {
  const result = JSON.parse(readBounded(path, requestLimit));
  if (typeof result?.epoch !== 'string' || !uuid.test(result.epoch) ||
      !Number.isInteger(result.pid) || result.pid < 1 ||
      typeof result.startedAt !== 'string' || !Number.isFinite(Date.parse(result.startedAt)) ||
      !['ready', 'stopping', 'restarting', 'stopped'].includes(result.state))
    throw Error('No admin endpoint has been published.');
  if (result.state !== 'stopped') {
    try { process.kill(result.pid, 0); }
    catch (error) { if (error.code !== 'EPERM') result.state = 'offline'; }
  }
  return result;
}

export async function adminCommand(directory, action, id, { role = 'owner', value, count } = {}) {
  if (!validCommand(action, id, value, count)) throw Error('Invalid admin command or player ID.');
  const actions = roleActions.get(role);
  if (!actions) throw Error('Unknown admin role.');
  if (!actions.has(action)) throw Error('This admin role cannot run the command.');
  let channel;
  if (role === 'owner') {
    const dir = privateDir(directory, false);
    channel = { endpoint: join(dir, 'endpoint.json'), queue: join(dir, 'request.json'), receiptsPath: join(dir, 'receipts.json') };
  } else {
    channel = roleChannel(directory, role);
    if (!channel) throw Error('This admin role has not been configured.');
  }
  const { epoch, state, startedAt } = readEndpoint(channel.endpoint);
  if (action === 'status') return { state, startedAt };
  if (state !== 'ready') throw Error('The admin endpoint is not ready.');
  const request = { epoch, requestId: randomUUID(), createdAt: Date.now(), action, id, value, count };
  const { queue, receiptsPath } = channel;
  try {
    temporaryWrite(queue, json(request), (temp) => linkSync(temp, queue), role === 'moderator' ? 0o640 : undefined);
  } catch (error) {
    if (error.code === 'EEXIST') throw Error('An admin request is already pending. Retry shortly.');
    throw error;
  }
  const deadline = Date.now() + maxAge;
  do {
    // An atomic receipt publication may change the file between lstat and open.
    // Revalidate it from scratch on the next poll. Never resubmit the action.
    let current;
    try { current = JSON.parse(readBounded(receiptsPath, 16 * 1024)); }
    catch (error) {
      if (!(error instanceof ReplacedFile)) throw error;
    }
    const answer = Array.isArray(current) && current.find((item) => item?.epoch === epoch && item.requestId === request.requestId);
    if (answer && ['accepted', 'completed', 'failed'].includes(answer.outcome) &&
        typeof answer.code === 'string' && /^[a-z-]{1,32}$/.test(answer.code))
      return { requestId: answer.requestId, outcome: answer.outcome, code: answer.code };
    await delay(100);
  } while (Date.now() < deadline);
  throw Error('No admin response was received. Check the audit log before retrying.');
}

async function main(args) {
  let directory = dirname(fileURLToPath(import.meta.url));
  let role = 'owner';
  const seen = new Set();
  while (args[0] === '--directory' || args[0] === '--role') {
    const [option, value] = args;
    if (!value || seen.has(option)) throw Error(`Invalid ${option} option.`);
    seen.add(option);
    if (option === '--directory') directory = value;
    else role = value;
    args = args.slice(2);
  }
  const [action, id, value, count] = args;
  if (args.length > (action === 'give' ? 4 : playtest.has(action) ? 3 : 2))
    throw Error('Unexpected admin command argument.');
  if (action === 'give' && !/^(?:[1-9]|10)$/.test(count ?? '')) throw Error('Give needs a count from 1 to 10.');
  const result = await adminCommand(directory, action, id, { role, value, count: count === undefined ? undefined : Number(count) });
  console.log(JSON.stringify(result));
  if (result.outcome === 'failed') process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
