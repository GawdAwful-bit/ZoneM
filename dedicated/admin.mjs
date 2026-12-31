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
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const moderation = new Set(['ban', 'unban']);
const lifecycle = new Set(['stop', 'restart']);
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

function regular(info) {
  return info?.isFile() && info.nlink === 1;
}

function checkedFile(path, flags, previous) {
  const fd = openSync(path, flags | noFollow, 0o600);
  try {
    const info = fstatSync(fd);
    if (!regular(info) || (previous && (info.dev !== previous.dev || info.ino !== previous.ino)))
      throw Error('Expected a regular file with one directory entry.');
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

function replace(path, data) {
  const previous = entry(path);
  if (previous && !regular(previous)) throw Error('Expected a regular file with one directory entry.');
  temporaryWrite(path, json(data), (temp) => renameSync(temp, path));
}

function appendAudit(dir, event) {
  const path = join(dir, 'audit.ndjson');
  const previous = entry(path);
  if (previous && !regular(previous)) throw Error('Expected a regular audit file.');
  const line = json({ at: new Date().toISOString(), ...event });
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
  const control = pathKey(adminDir);
  if (key === control || key.startsWith(control + (windows ? '\\' : '/')) ||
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

function validCommand(action, id) {
  return moderation.has(action) ? typeof id === 'string' && playerId.test(id) : lifecycle.has(action) && id === undefined;
}

function acceptedRequest(raw, epoch, now) {
  const request = JSON.parse(raw);
  if (!request || Object.getPrototypeOf(request) !== Object.prototype ||
      !Object.keys(request).every((key) => ['action', 'id', 'requestId', 'epoch', 'createdAt'].includes(key)) ||
      typeof request.requestId !== 'string' || !uuid.test(request.requestId) || request.epoch !== epoch ||
      !Number.isSafeInteger(request.createdAt) || request.createdAt > now + 1000 || now - request.createdAt > maxAge ||
      !validCommand(request.action, request.id)) throw Error('Invalid admin request.');
  return request;
}

export function startAdmin(directory, { bannedFile, protectedPaths = [], onLifecycle, onError = () => {} } = {}) {
  const dir = privateDir(directory, true);
  const endpoint = join(dir, 'endpoint.json');
  const queue = join(dir, 'request.json');
  const receiptsPath = join(dir, 'receipts.json');
  const epoch = randomUUID();
  const seen = new Map();
  const protectedFiles = [resolve(directory, 'server.cfg'), ...protectedPaths.filter(Boolean)];
  const startedAt = new Date().toISOString();
  let receipts = [];
  let closed = false;
  let working = false;
  let lastRejection = -Infinity;

  function status(state) {
    replace(endpoint, { epoch, pid: process.pid, startedAt, state });
  }
  function receipt(requestId, outcome, code) {
    receipts = [...receipts.filter((item) => item.requestId !== requestId).slice(-(receiptLimit - 1)),
      { epoch, requestId, outcome, code }];
    replace(receiptsPath, receipts);
  }
  function report(code) {
    try { onError(code); } catch { /* Diagnostics cannot stop the server. */ }
  }
  function rejectRequest(now) {
    if (now - lastRejection < 5000) return;
    lastRejection = now;
    try {
      appendAudit(dir, { action: 'invalid', outcome: 'rejected' });
    } catch {
      report('audit-unavailable');
    }
  }

  async function poll() {
    if (closed || working) return false;
    const pending = entry(queue);
    if (!pending) return false;
    if (!pending.isFile()) {
      rejectRequest(Date.now());
      // A directory in the request slot is never traversed or moved.
      if (!pending.isDirectory()) {
        try { unlinkSync(queue); } catch { report('control-unavailable'); }
      }
      return false;
    }
    working = true;
    const claim = join(dir, `.claim-${randomUUID()}.json`);
    try {
      renameSync(queue, claim);
      const now = Date.now();
      let request;
      try {
        // The CLI publishes using a hard link, then removes the staging name.
        // Let that last step finish before refusing files with other links.
        if (pending.nlink === 2) await delay(20);
        if (closed) return false;
        request = acceptedRequest(readBounded(claim, requestLimit), epoch, now);
        for (const [id, expiry] of seen) if (expiry < now) seen.delete(id);
        if (seen.has(request.requestId)) return false;
      } catch {
        rejectRequest(now);
        return false;
      }
      const { action, id, requestId, createdAt } = request;
      seen.set(requestId, createdAt + maxAge);
      const event = { action, requestId, ...(id === undefined ? {} : { id }) };
      try {
        appendAudit(dir, { ...event, outcome: 'accepted' });
      } catch {
        report('audit-unavailable');
        receipt(requestId, 'failed', 'audit-unavailable');
        return false;
      }
      if (lifecycle.has(action)) {
        if (typeof onLifecycle !== 'function') {
          appendAudit(dir, { ...event, outcome: 'failed', code: 'lifecycle-disabled' });
          receipt(requestId, 'failed', 'lifecycle-disabled');
          return false;
        }
        // Acknowledge before the existing shutdown closes this controller.
        // A concurrent request stays in the single pending slot while it drains.
        try {
          status(action === 'stop' ? 'stopping' : 'restarting');
          receipt(requestId, 'accepted', action);
          await onLifecycle(action);
        } catch {
          try { appendAudit(dir, { ...event, outcome: 'failed', code: 'lifecycle-failed' }); }
          catch { report('audit-unavailable'); }
          if (!closed) {
            status('ready');
            receipt(requestId, 'failed', 'lifecycle-failed');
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
      try { code = updateBan(bannedFile, action, id, protectedFiles, dir); }
      catch { code = 'ban-file-unavailable'; }
      const outcome = ['changed', 'unchanged'].includes(code) ? 'completed' : 'failed';
      try { appendAudit(dir, { ...event, outcome, code }); }
      catch { report('audit-unavailable'); }
      receipt(requestId, outcome, code);
      return outcome === 'completed';
    } catch {
      report('control-unavailable');
      return false;
    } finally {
      try { unlinkSync(claim); } catch (error) { if (error.code !== 'ENOENT') report('control-unavailable'); }
      working = false;
    }
  }

  try {
    const previous = JSON.parse(readBounded(receiptsPath, 16 * 1024));
    if (Array.isArray(previous)) {
      receipts = previous.slice(-receiptLimit).filter((item) =>
        typeof item?.epoch === 'string' && uuid.test(item.epoch) &&
        typeof item.requestId === 'string' && uuid.test(item.requestId) &&
        ['accepted', 'completed', 'failed'].includes(item.outcome) &&
        typeof item.code === 'string' && /^[a-z-]{1,32}$/.test(item.code)
      ).map(({ epoch, requestId, outcome, code }) => ({ epoch, requestId, outcome, code }));
    }
  } catch {
    report('control-unavailable');
  }
  status('ready');
  const timer = setInterval(() => void poll().catch(() => report('control-unavailable')), pollMs);
  timer.unref();

  function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    try {
      const current = JSON.parse(readBounded(endpoint, requestLimit));
      if (current?.epoch === epoch) status('stopped');
    } catch {
      report('control-unavailable');
    }
  }

  return { poll, close };
}

function readEndpoint(dir) {
  const result = JSON.parse(readBounded(join(dir, 'endpoint.json'), requestLimit));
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

export async function adminCommand(directory, action, id) {
  if ((action !== 'status' || id !== undefined) && !validCommand(action, id)) throw Error('Invalid admin command or player ID.');
  const dir = privateDir(directory, false);
  const { epoch, state, startedAt } = readEndpoint(dir);
  if (action === 'status') return { state, startedAt };
  if (state !== 'ready') throw Error('The admin endpoint is not ready.');
  const request = { epoch, requestId: randomUUID(), createdAt: Date.now(), action, id };
  const queue = join(dir, 'request.json');
  try {
    temporaryWrite(queue, json(request), (temp) => linkSync(temp, queue));
  } catch (error) {
    if (error.code === 'EEXIST') throw Error('An admin request is already pending. Retry shortly.');
    throw error;
  }
  const deadline = Date.now() + maxAge;
  do {
    const current = JSON.parse(readBounded(join(dir, 'receipts.json'), 16 * 1024));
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
  if (args[0] === '--directory') {
    if (!args[1]) throw Error('The --directory option requires a server folder.');
    directory = args[1];
    args = args.slice(2);
  }
  const [action, id, extra] = args;
  if (extra !== undefined) throw Error('Unexpected admin command argument.');
  const result = await adminCommand(directory, action, id);
  console.log(JSON.stringify(result));
  if (result.outcome === 'failed') process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
