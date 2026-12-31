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
  if (
    (enhanced ? ![9, 10].includes(fields.length) : fields.length !== 8) ||
    (!enhanced && fields[0] !== 'ZM1') ||
    !fields.every(Boolean)
  )
    return;
  const [, seq, level, x, y, z, command, peers, yaw] = fields;
  const pose = { seq: +seq, level, x: +x, y: +y, z: +z, command: +command, peers: +peers };
  if (enhanced) {
    if (!Number.isFinite(+yaw) || Math.abs(+yaw) > Math.PI + 1e-6) return;
    pose.yaw = +yaw;
    if (fields.length === 10) {
      if (!/^[0-7]$/.test(fields[9])) return;
      pose.flags = +fields[9];
    }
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
  let clock;
  let link,
    supply,
    lastInput,
    lastSupply,
    feedback = '',
    feedbackUntil = 0;
  function publishSupply() {
    if (!controlled) return;
    const text =
      ready && supply
        ? [
            supply.revision,
            supply.owner === null ? 'ground' : supply.owner === config.id ? 'mine' : 'held',
            supply.x,
            supply.y,
            supply.z,
            performance.now() < feedbackUntil ? feedback : 'NONE',
            clock?.minute ?? -1,
            clock?.weather ?? 'off',
          ].join(' ')
        : 'offline';
    if (text === lastSupply) return;
    const file = join(directory, 'supply.txt');
    writeFileSync(file + '.tmp', text + '\n');
    renameSync(file + '.tmp', file);
    lastSupply = text;
  }
  function interact() {
    if (!controlled || !supply) return;
    let input;
    try {
      input = readFileSync(join(directory, 'action.txt'), 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return;
      throw e;
    }
    if (input === lastInput || input.length > 96) return;
    const fields = /^(\d+) (\d+) (take|drop|give) ([a-zA-Z0-9_-]{1,40})\n$/.exec(input);
    if (!fields) return;
    lastInput = input;
    session.send({ type: 'interact', revision: Number(fields[2]), action: fields[3], target: fields[4] });
  }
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
    publishSupply();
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
        if (Number.isInteger(p.flags) && p.flags >= 0 && p.flags <= 7) row.push('@' + p.flags);
      }
      lines.push(row.join(' '));
    }
    const file = join(directory, 'world.txt');
    writeFileSync(file + '.tmp', lines.join('\n') + '\nEND\n');
    renameSync(file + '.tmp', file);
  }
  function disconnect() {
    session?.close();
    session = state = supply = clock = undefined;
    feedbackUntil = 0;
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
    if (
      controlled &&
      msg.type === 'clock' &&
      Number.isInteger(msg.minute) &&
      msg.minute >= 0 &&
      msg.minute < 1440 &&
      ['w_clear1', 'w_partly1', 'w_cloudy1', 'w_clear2'].includes(msg.weather)
    )
      clock = msg;
    if (controlled && msg.type === 'supply') {
      if (
        !Number.isSafeInteger(msg.revision) ||
        msg.revision < 1 ||
        !validPosition(msg) ||
        !(msg.owner === null || (typeof msg.owner === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(msg.owner)))
      )
        throw Error('Invalid supply');
      supply = msg;
    }
    if (
      controlled &&
      msg.type === 'interaction' &&
      ['TAKEN', 'GIVEN', 'DROPPED', 'STALE_ITEM', 'TOO_FAR', 'NOT_OWNER', 'OCCUPIED'].includes(msg.code)
    ) {
      feedback = msg.code;
      feedbackUntil = performance.now() + 1800;
    }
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
      session.send({ type: 'move', seq, x, y, z, yaw, flags: actor.flags });
      interact();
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
        'BANNED',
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
        ![
          'probe',
          'screenshot',
          'quit',
          'step',
          'walk',
          'restore',
          'alpha',
          'bravo',
          'turn',
          'usecase',
          'givecase',
          'crouch',
          'stand',
          'lookdown',
        ].includes(next)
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
