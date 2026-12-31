import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const addon = new URL('../client/gamedata/scripts/zonem_stash_projection.script', import.meta.url);
const probe = new URL('./stash-projection.script', import.meta.url);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const worldId = /^[a-f0-9]{32}$/;
const levelId = /^[a-z0-9_]{1,64}$/;
const checkpoint = /^[a-z0-9_-]{1,96}$/;
const runId = /^[a-f0-9]{32}$/;
const lifetime = 3;
const maxRows = 8;
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const revision = (value) => Number.isSafeInteger(value) && value >= 0;
const coordinate = (value) => Number.isFinite(value) && Math.abs(value) <= 100000;

function directory(path, create = false) {
  if (create && !entry(path)) mkdirSync(path);
  assert(entry(path)?.isDirectory() && realpathSync(path) === path, 'Expected a physical directory at ' + path);
  return path;
}

function bounded(path, cap) {
  const info = entry(path);
  if (!info) return;
  assert(info.isFile() && info.nlink === 1 && info.size <= cap, 'Invalid projection fixture file at ' + path);
  return readFileSync(path, 'utf8');
}

function unlinkOwned(path, bytes) {
  if (bytes !== undefined && bounded(path, 131072) === bytes) unlinkSync(path);
}

function stockLayout(root) {
  const aliases = new Map();
  const text = bounded(join(root, 'fsgame.ltx'), 32768);
  assert(text && entry(join(root, 'db'))?.isDirectory(), 'Expected a disposable Anomaly game root');
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(\$\w+\$)\s*=([^;]*)/i.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    assert(!aliases.has(key), 'Duplicate fsgame alias ' + key);
    aliases.set(key, match[2].split('|').map((field) => field.trim().toLowerCase()));
  }
  assert(!aliases.has('$fs_root$'), 'Unexpected override of the engine root');
  for (const [alias, parent, folder] of [
    ['$app_data_root$', '$fs_root$', 'appdata'],
    ['$arch_dir$', '$fs_root$', 'db'],
    ['$game_data$', '$fs_root$', 'gamedata'],
    ['$game_scripts$', '$game_data$', 'scripts'],
    ['$game_meshes$', '$game_data$', 'meshes'],
  ]) {
    const fields = aliases.get(alias);
    assert(fields?.[2] === parent && fields?.[3]?.replace(/[\\/]$/, '') === folder,
      'Expected the stock fsgame alias ' + alias);
  }
}

export function stageDisposableStashProjection(game, { disposable } = {}) {
  assert(disposable === true, 'Use an explicitly designated disposable game');
  const root = directory(resolve(game));
  stockLayout(root);
  const scripts = directory(join(directory(join(root, 'gamedata'), true), 'scripts'), true);
  const files = [
    [join(scripts, 'zonem_stash_projection.script'), readFileSync(addon, 'utf8')],
    [join(scripts, 'zonem_stash_projection_probe.script'), readFileSync(probe, 'utf8')],
  ];
  for (const [path] of files) assert(!entry(path), 'Refusing to overwrite ' + path);
  const owned = [];
  const close = () => {
    directory(scripts);
    for (const [path, text] of owned) unlinkOwned(path, text);
  };
  try {
    for (const [path, text] of files) {
      writeFileSync(path, text, { flag: 'wx' });
      owned.push([path, text]);
    }
  } catch (error) {
    close();
    throw error;
  }
  return close;
}

function checkScope(scope) {
  assert(matches(uuid, scope?.generation) && matches(worldId, scope.worldId) &&
    matches(uuid, scope.characterId) && matches(levelId, scope.level), 'Invalid authenticated projection scope');
}

function checkLive(root, scope, pinned = false) {
  assert(bounded(join(root, 'test.flag'), 1024) !== undefined &&
    bounded(join(root, 'replica.txt'), 8) === 'client' && bounded(join(root, 'link.txt'), 32) === 'online',
    'Projection requires a connected disposable replica');
  const frame = bounded(join(root, 'scene.txt'), 65536);
  const lines = frame?.split('\n');
  const key = /^(\S+) \d+ \d+ \d+ \d+$/.exec(lines?.[0])?.[1];
  const session = lines?.filter((row) => row.startsWith('stash-session '));
  assert(frame?.endsWith('\nEND\n') && key === scope.generation &&
    ((pinned && session?.length === 0) ||
     (session?.length === 1 && session[0] ===
       ['stash-session', scope.generation, scope.worldId, scope.characterId, scope.level].join(' '))),
  'The bridge scene does not match the approved scope');
}

function approvedRow(scope, id, result) {
  const { container, position, items } = result ?? {};
  assert(container?.worldId === scope.worldId && container.containerId === id &&
    container.level === scope.level && revision(container.revision) &&
    position?.level === scope.level && [position.x, position.y, position.z].every(coordinate) &&
    matches(checkpoint, result.checkpoint) && Array.isArray(items) && items.length === 0,
  'Projection requires an approved, checkpointed empty stash in this scope');
  return ['box', id, container.revision, position.x, position.y, position.z].join(' ');
}

export function parseStashProjectionReport(text, run) {
  assert(matches(runId, run), 'Invalid projection run');
  if (typeof text !== 'string' || !text.endsWith('\nEND\n')) return;
  assert(text.length <= 2048, 'Invalid projection report size');
  const [header, ...rows] = text.slice(0, -5).split('\n');
  const match = /^ZM_STASH_REPORT_1 ([a-f0-9]{32}) (\d{1,16}) (ok|clear|blocked|mesh-unavailable)$/.exec(header);
  if (match?.[1] !== run) return;
  const sequence = Number(match[2]), status = match[3];
  assert(revision(sequence) && rows.length <= maxRows && (status === 'ok' || rows.length === 0),
    'Invalid projection report');
  const seen = new Set();
  const boxes = rows.map((row) => {
    const [kind, id, rev, ...values] = row.split(' ');
    assert(kind === 'box' && matches(uuid, id) && !seen.has(id) && /^\d{1,16}$/.test(rev) &&
      revision(Number(rev)) && values.length === 3 && values.every((value) => /^-?\d+\.\d{6}$/.test(value)),
    'Invalid projection report row');
    const [x, y, z] = values.map(Number);
    assert([x, y, z].every(coordinate), 'Invalid projection report position');
    seen.add(id);
    return { id, revision: Number(rev), x, y, z };
  });
  return { sequence, status, boxes };
}

// readApproved must be the trusted server-side read for the specific peer.
// A placement result alone carries no proof that the worker still reports empty.
export function openStashProjectionMailbox(mailbox, {
  disposable, readApproved, run = randomBytes(16).toString('hex'), pinnedAdmission,
} = {}) {
  assert(disposable === true && typeof readApproved === 'function' && matches(runId, run),
    'Use an explicitly disposable mailbox and a trusted approval reader');
  const root = directory(resolve(mailbox));
  assert(bounded(join(root, 'test.flag'), 1024) !== undefined, 'Expected the disposable game test marker');
  const flag = join(root, 'stash-projection.flag');
  const view = join(root, 'stash-projection.view');
  const report = join(root, 'stash-projection-' + run + '.report');
  const request = join(root, 'stash-projection-' + run + '.request');
  const audit = join(root, 'stash-projection-' + run + '.check');
  assert(![view, report, request, audit].some(entry), 'Projection view or report already exists');
  const pinned = pinnedAdmission && Object.freeze({ ...pinnedAdmission });
  if (pinned) {
    checkScope(pinned);
    checkLive(root, pinned, true);
  }
  const pinFields = pinned ? [pinned.generation, pinned.worldId, pinned.characterId, pinned.level] : [];
  const flagText = ['ZM_STASH_PROJECTION_1', run, ...pinFields].join(' ') + '\n';
  writeFileSync(flag, flagText, { flag: 'wx', mode: 0o600 });
  let viewText, requestText, sequence = 0, busy = false, closed = false;

  function withdraw() {
    if (entry(root)) {
      directory(root);
      unlinkOwned(view, viewText);
    }
    viewText = undefined;
  }

  return {
    run,
    report() {
      if (!entry(root)) return;
      directory(root);
      return parseStashProjectionReport(bounded(report, 2048), run);
    },
    checkUse(id) {
      assert(!closed && !requestText && matches(uuid, id), 'Invalid or repeated stash interaction check');
      directory(root);
      assert(bounded(flag, 220) === flagText, 'Projection fixture was changed before checking interaction');
      const text = ['ZM_STASH_CHECK_1', run, id].join(' ') + '\n';
      writeFileSync(request, text, { flag: 'wx', mode: 0o600 });
      requestText = text;
    },
    interaction(id) {
      if (!entry(root)) return;
      directory(root);
      const text = bounded(audit, 512);
      if (!text?.endsWith('\nEND\n')) return;
      const [head, record, end, blank, ...extra] = text.split('\n');
      if (head !== 'ZM_STASH_CHECK_1 ' + run + ' ' + id || end !== 'END' || blank !== '' || extra.length) return;
      const ok = /^PASS (\d{1,3}) (\d{1,4}) (\d)$/.exec(record);
      if (ok) {
        const [items, heldMs, keyPresses] = ok.slice(1).map(Number);
        assert(items <= 512 && heldMs >= 220 && heldMs <= 1600 && keyPresses === 1, 'Invalid native Use evidence');
        return { items, heldMs, keyPresses };
      }
      const failure = /^FAIL ([ -~]{1,220})$/.exec(record);
      if (failure) throw Error('Native stash interaction check failed: ' + failure[1]);
      throw Error('Invalid native stash interaction receipt');
    },
    async publish(admission, ids, { missingMesh = false } = {}) {
      assert(!closed && !busy, 'Projection writer is busy or closed');
      busy = true;
      try {
        directory(root);
        const scope = Object.freeze({ ...admission });
        checkScope(scope);
        if (pinned) assert(['generation', 'worldId', 'characterId', 'level'].every((key) => scope[key] === pinned[key]),
          'Projection admission changed');
        assert(Array.isArray(ids) && ids.length <= maxRows && new Set(ids).size === ids.length &&
          ids.every((id) => matches(uuid, id)), 'Invalid stash projection UUID list');
        assert(typeof missingMesh === 'boolean' && (!missingMesh || ids.length > 0), 'Invalid missing-mesh test view');
        checkLive(root, scope, !!pinned);
        const deadline = Math.floor(Date.now() / 1000) + lifetime;
        const rows = [];
        for (const id of ids) rows.push(approvedRow(scope, id, await readApproved(id, scope)));
        directory(root);
        checkLive(root, scope, !!pinned);
        assert(!closed && bounded(flag, 220) === flagText && bounded(view, 2048) === viewText,
          'Projection fixture was closed or changed during approval');
        assert(Math.floor(Date.now() / 1000) < deadline, 'Stash projection approval expired before publication');
        const next = sequence + 1;
        const head = ['ZM_STASH_VIEW_1', scope.generation, scope.worldId, scope.characterId, scope.level, run, next, deadline];
        if (missingMesh) head.push('missing');
        const text = [head.join(' '), ...rows, 'END', ''].join('\n');
        const temp = join(root, 'stash-projection-' + run + '.tmp');
        writeFileSync(temp, text, { flag: 'wx', mode: 0o600 });
        try { renameSync(temp, view); } finally { unlinkOwned(temp, text); }
        viewText = text;
        sequence = next;
        return sequence;
      } catch (error) {
        withdraw();
        throw error;
      } finally { busy = false; }
    },
    withdraw,
    close() {
      if (closed) return;
      closed = true;
      if (!entry(root)) return;
      directory(root);
      try { withdraw(); } finally {
        try { unlinkOwned(request, requestText); } finally { unlinkOwned(flag, flagText); }
      }
    },
  };
}

function admitPair(peers) {
  assert(Array.isArray(peers) && peers.length === 2, 'Provide two disposable stash clients');
  const clients = peers.map(({ mailbox, admission, readApproved }) => {
    const root = directory(resolve(mailbox));
    const first = bounded(join(root, 'scene.txt'), 65536)?.split('\n', 1)[0];
    const generation = /^(\S+) \d+ \d+ \d+ \d+$/.exec(first)?.[1];
    const scope = Object.freeze({ ...admission, generation: admission?.generation ?? generation });
    checkScope(scope);
    checkLive(root, scope, true);
    assert(typeof readApproved === 'function', 'Each stash client requires its own trusted authority read');
    return { root, scope, readApproved };
  });
  const [alpha, bravo] = clients;
  assert(alpha.root !== bravo.root && alpha.scope.characterId !== bravo.scope.characterId &&
    alpha.scope.worldId === bravo.scope.worldId && alpha.scope.level === bravo.scope.level,
  'Use two distinct admitted clients in the same world and level');
  return clients;
}

async function withAbort(value, signal) {
  signal.throwIfAborted();
  let cancel;
  const aborted = new Promise((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
  });
  try { return await Promise.race([value, aborted]); }
  finally { signal.removeEventListener('abort', cancel); }
}

// The caller stages both loose fixtures before game startup and supplies
// authenticated welcome identities and per-peer worker/ledger reads.
export async function runPairedStashProjection({
  peers, stashId, disposable, signal, timeout = 16000,
} = {}) {
  assert(disposable === true && matches(uuid, stashId) && Number.isSafeInteger(timeout) &&
    timeout >= 5000 && timeout <= 120000, 'Invalid disposable paired stash projection request');
  const deadline = AbortSignal.timeout(timeout);
  const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const clients = admitPair(peers);
  const opened = [];
  let expected, failure;
  const closeErrors = [];

  function same(box, anchor) {
    return box && box.id === anchor.id && box.revision === anchor.revision &&
      ['x', 'y', 'z'].every((key) => Math.abs(box[key] - anchor[key]) < 0.025);
  }

  async function publish(ids, options) {
    active.throwIfAborted();
    const settled = await Promise.allSettled(clients.map((client) => client.writer.publish(client.scope, ids, options)));
    const errors = settled.filter(({ status }) => status === 'rejected').map(({ reason }) => reason);
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, 'Both stash projection writes failed');
    return settled.map(({ value }) => value);
  }

  async function wait(label, read) {
    for (;;) {
      try { active.throwIfAborted(); }
      catch (error) {
        if (signal?.aborted) throw error;
        throw Error('Timed out waiting for ' + label, { cause: error });
      }
      const data = await read();
      if (data) return data;
      try { await delay(35, undefined, { signal: active }); }
      catch (error) {
        if (signal?.aborted) throw error;
        throw Error('Timed out waiting for ' + label, { cause: error });
      }
    }
  }

  function readViews(sequences, status, count) {
    const views = clients.map(({ writer }, index) => {
      const view = writer.report();
      if (view?.sequence !== sequences[index]) return;
      assert.equal(view.status, status, 'Unexpected stash projection state on client ' + (index + 1));
      assert.equal(view.boxes.length, count, 'Unexpected number of stash visuals on client ' + (index + 1));
      if (count) assert(same(view.boxes[0], expected), 'Native stash visual differs from the approved anchor');
      return view;
    });
    if (views.every(Boolean)) return views;
  }

  try {
    active.throwIfAborted();
    for (const client of clients) {
      client.writer = openStashProjectionMailbox(client.root, {
        disposable, pinnedAdmission: client.scope,
        async readApproved(id, scope) {
          active.throwIfAborted();
          const record = await withAbort(client.readApproved(id, scope, { signal: active }), active);
          approvedRow(scope, id, record);
          const { x, y, z } = record.position;
          const anchor = { id, revision: record.container.revision, x, y, z };
          expected ??= anchor;
          assert.deepEqual(anchor, expected, 'The authoritative empty stash changed during the paired run');
          return record;
        },
      });
      opened.push(client.writer);
    }

    const shownSequence = await publish([stashId]);
    const visible = await wait('both native stash displays', () => readViews(shownSequence, 'ok', 1));
    for (const { writer } of clients) writer.checkUse(stashId);
    let refresh = performance.now() + 650;
    let useSequences = shownSequence;
    const use = await wait('both clients to finish native Use and pickup checks', async () => {
      for (const { writer } of clients) {
        const report = writer.report();
        assert(!report || (report.status === 'ok' && report.boxes.length === 1), 'The stash visual failed during native input');
      }
      const evidence = clients.map(({ writer }) => writer.interaction(stashId));
      if (evidence.every(Boolean)) return evidence;
      if (performance.now() >= refresh) {
        useSequences = await publish([stashId]);
        refresh = performance.now() + 650;
      }
    });
    await wait('both clients to observe their final approved view', () => readViews(useSequences, 'ok', 1));

    const withdrawnSequence = await publish([]);
    const withdrawn = await wait('both stash visuals to disappear', () => readViews(withdrawnSequence, 'ok', 0));
    const missingSequence = await publish([stashId], { missingMesh: true });
    const missingMesh = await wait('both mesh availability checks', () => readViews(missingSequence, 'mesh-unavailable', 0));
    return {
      stashId, worldId: clients[0].scope.worldId, level: clients[0].scope.level, anchor: expected,
      peers: clients.map(({ scope, writer }, index) => ({
        characterId: scope.characterId, generation: scope.generation, run: writer.run,
        visible: visible[index], use: use[index], withdrawn: withdrawn[index], missingMesh: missingMesh[index],
      })),
    };
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    for (const writer of opened) {
      try { writer.close(); } catch (error) { closeErrors.push(error); }
    }
    if (closeErrors.length) throw new AggregateError(failure ? [failure, ...closeErrors] : closeErrors,
      'Paired stash projection fixture cleanup failed');
  }
}
