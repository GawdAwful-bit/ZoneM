import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { connect } from './session.mjs';
import { validPosition, validYaw, PLAYTEST } from '../src/world.mjs';

export function parseActor(text) {
  if (text.length > 512 || !text.endsWith('\n')) return;
  const fields = text.slice(0, -1).split(' ');
  const enhanced = fields[0] === 'ZM2';
  if (fields.length !== (enhanced ? 9 : 8) || (!enhanced && fields[0] !== 'ZM1') || !fields.every(Boolean))
    return;
  const [, seq, level, x, y, z, command, peers, yaw] = fields;
  const pose = { seq: +seq, level, x: +x, y: +y, z: +z, command: +command, peers: +peers };
  if (enhanced) {
    if (!Number.isFinite(+yaw) || Math.abs(+yaw) > Math.PI + 1e-6) return;
    pose.yaw = +yaw;
  }
  if (
    ![pose.seq, pose.command, pose.peers].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    !pose.seq ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(level) ||
    !validPosition(pose)
  )
    return;
  return pose;
}

export function startBridge(directory, config, { onEvent = () => {}, onError = console.error } = {}) {
  mkdirSync(directory, { recursive: true });
  let session,
    actor,
    state,
    ready = false,
    command = 0,
    verb = 'idle';
  let lastUpdate = 0,
    retryAt = 0,
    failures = 0,
    correction,
    stopped = false;
  const controlled = config.build === PLAYTEST;
  let link;
  function publish(players) {
    if (controlled) {
      const nextLink = stopped
        ? 'offline'
        : ready
          ? 'online'
          : actor?.level !== 'l01_escape'
            ? 'outside'
            : failures
              ? 'retry'
              : 'connecting';
      if (nextLink !== link) {
        writeFileSync(join(directory, 'link.txt'), nextLink);
        link = nextLink;
      }
    }
    const enhanced = actor?.yaw !== undefined;
    const lines = [enhanced ? ['ZM2', command, verb, actor.seq].join(' ') : 'ZM1 ' + command + ' ' + verb];
    if (correction) lines[0] += ' ' + [correction.x, correction.y, correction.z, correction.yaw].join(' ');
    for (const p of players) {
      if (p.id === config.id) continue;
      if (!/^[a-zA-Z0-9_-]{1,40}$/.test(p.id) || !validPosition(p) || p.level !== actor.level)
        throw Error('Invalid remote pose');
      const row = [p.id, p.x, p.y, p.z];
      if (enhanced) {
        const yaw = p.yaw ?? 0;
        if (!Number.isFinite(yaw) || Math.abs(yaw) > Math.PI + 1e-6) throw Error('Invalid remote yaw');
        row.push(yaw);
        if (typeof p.name === 'string' && /^[A-Za-z0-9_-]{2,24}$/.test(p.name)) row.push(p.name);
      }
      lines.push(row.join(' '));
    }
    const file = join(directory, 'world.txt');
    writeFileSync(file + '.tmp', lines.join('\n') + '\nEND\n');
    renameSync(file + '.tmp', file);
  }
  function disconnect() {
    session?.close();
    session = state = undefined;
    ready = false;
    correction = undefined;
    verb = 'idle';
    publish([]);
  }
  function receive(msg) {
    if (msg.type === 'welcome' && controlled && msg.build !== PLAYTEST) throw Error('INCOMPATIBLE');
    if (msg.type === 'correction' || (controlled && msg.type === 'welcome')) {
      const p = msg.type === 'welcome' ? msg.spawn : msg.pose;
      if (
        !controlled ||
        actor.yaw === undefined ||
        !p ||
        p.level !== 'l01_escape' ||
        !validPosition(p) ||
        !Number.isFinite(p.yaw) ||
        !validYaw(p)
      )
        throw Error('Invalid server placement');
      if (!correction) {
        correction = p;
        verb = 'place';
        ++command;
      }
    }
    if (msg.type === 'welcome') {
      failures = 0;
      retryAt = 0;
      ready = true;
    }
    if (msg.type === 'state') state = msg;
    if (msg.type === 'error') throw Error(/^[A-Z_]{1,48}$/.test(msg.code) ? msg.code : 'SERVER_ERROR');
    onEvent(msg);
  }
  function poll() {
    if (session && performance.now() - lastUpdate > 5000) disconnect();
    const next = parseActor(readFileSync(join(directory, 'actor.txt'), 'utf8'));
    if (!next || (next.seq === actor?.seq && next.level === actor?.level)) return;
    if (next.level === 'fake_start') {
      if (session) disconnect();
      return;
    }
    lastUpdate = performance.now();
    if (actor && (next.level !== actor.level || next.seq < actor.seq)) disconnect();
    actor = next;
    command = Math.max(command, actor.command);
    onEvent({ type: 'actor', ...actor });
    if (!session) {
      if (controlled && actor.level !== 'l01_escape') {
        if (!retryAt) onEvent({ type: 'outside' });
        retryAt = performance.now();
      } else if (performance.now() >= retryAt) {
        session = connect(config, actor, receive, controlled ? reconnect : fail);
      }
    } else if (ready && correction) {
      // The acknowledgement sample precedes the engine placement. Send the next sample.
      if (actor.command === command) {
        correction = undefined;
        verb = 'idle';
      }
    } else if (ready) {
      const { seq, x, y, z, yaw } = actor;
      session.send({ type: 'move', seq, x, y, z, yaw });
    }
    publish(state?.players ?? []);
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    disconnect();
  }
  function reconnect(error) {
    if (stopped) return;
    if (
      [
        'AUTH',
        'PASSWORD',
        'INCOMPATIBLE',
        'FULL',
        'CORDON_ONLY',
        'PROTOCOL',
        'Invalid server placement',
      ].includes(error.message)
    )
      return fail(error);
    try {
      disconnect();
    } catch (e) {
      if (!['EPERM', 'EBUSY'].includes(e.code)) return fail(e);
    }
    const delay = Math.min(10000, 500 * 2 ** Math.min(failures++, 5));
    retryAt = performance.now() + delay;
    onEvent({ type: 'retry', delay });
  }
  function fail(error) {
    stop();
    onError(error);
  }
  const timer = setInterval(() => {
    try {
      poll();
    } catch (error) {
      if (!['ENOENT', 'EBUSY', 'EPERM'].includes(error.code)) fail(error);
    }
  }, 40);
  return {
    stop,
    issue(next) {
      if (
        !['probe', 'screenshot', 'quit', 'step', 'walk', 'restore', 'alpha', 'bravo', 'turn'].includes(next)
      )
        throw Error('Invalid test verb');
      verb = next;
      return ++command;
    },
    command(action, args = {}, request = randomUUID()) {
      if (!ready) throw Error('No active player');
      session.send({ type: 'command', action, args, request });
      return request;
    },
  };
}

if (import.meta.main) {
  const [dir, file = 'runtime/player-stalker.json'] = process.argv.slice(2);
  if (!dir) throw Error('Pass the game appdata/zonem directory and player config');
  const input = createInterface({ input: process.stdin });
  const bridge = startBridge(dir, JSON.parse(readFileSync(file, 'utf8')), {
    onEvent(msg) {
      if (['welcome', 'result'].includes(msg.type)) console.log(msg);
    },
    onError(error) {
      console.error(error.message);
      process.exitCode = 1;
      input.close();
    },
  });
  input.on('line', (line) => {
    try {
      const { action, args, request } = JSON.parse(line);
      console.log('Request', bridge.command(action, args, request));
    } catch (error) {
      console.error(error.message);
    }
  });
  process.once('SIGINT', () => {
    input.close();
    bridge.stop();
  });
}
