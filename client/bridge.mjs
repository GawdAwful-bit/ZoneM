import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { connect } from './session.mjs';
import { validPosition } from '../src/world.mjs';

export function parseActor(text) {
  if (text.length > 512 || !text.endsWith('\n')) return;
  const fields = text.slice(0, -1).split(' ');
  if (fields.length !== 8 || fields[0] !== 'ZM1' || !fields.every(Boolean)) return;
  const [, seq, level, x, y, z, command, peers] = fields;
  const pose = { seq: +seq, level, x: +x, y: +y, z: +z, command: +command, peers: +peers };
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
  let lastUpdate = 0;
  function publish(players) {
    const lines = ['ZM1 ' + command + ' ' + verb];
    for (const p of players) {
      if (p.id === config.id) continue;
      if (!/^[a-zA-Z0-9_-]{1,40}$/.test(p.id) || !validPosition(p) || p.level !== actor.level)
        throw Error('Invalid remote pose');
      lines.push([p.id, p.x, p.y, p.z].join(' '));
    }
    const file = join(directory, 'world.txt');
    writeFileSync(file + '.tmp', lines.join('\n') + '\nEND\n');
    renameSync(file + '.tmp', file);
  }
  function disconnect() {
    session?.close();
    session = state = undefined;
    ready = false;
    publish([]);
  }
  function receive(msg) {
    if (msg.type === 'welcome') ready = true;
    if (msg.type === 'state') state = msg;
    if (msg.type === 'error') throw Error(msg.code);
    onEvent(msg);
  }
  function poll() {
    if (session && performance.now() - lastUpdate > 5000) disconnect();
    const next = parseActor(readFileSync(join(directory, 'actor.txt'), 'utf8'));
    if (!next || next.seq === actor?.seq) return;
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
      session = connect(config, actor, receive, fail);
    } else if (ready) {
      const { seq, x, y, z } = actor;
      session.send({ type: 'move', seq, x, y, z });
    }
    publish(state?.players ?? []);
  }
  function stop() {
    clearInterval(timer);
    disconnect();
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
      if (!['probe', 'screenshot', 'quit', 'step', 'restore'].includes(next))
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
