import net from 'node:net';
import tls from 'node:tls';
import { readFileSync } from 'node:fs';
import { authenticate } from '../src/identity.mjs';
import { decoder } from '../src/replication.mjs';

export function connect(
  { host = '127.0.0.1', port, id, token, ca, caPem, secure = false, build, run, liveWorld, identity, password },
  pose,
  onMessage,
  onError,
) {
  const encrypted = secure || Boolean(ca || caPem);
  if (!encrypted && !['127.0.0.1', '::1'].includes(host)) throw Error('Remote servers must use TLS');
  const socket = encrypted
    ? tls.connect({
        host,
        port,
        ca: caPem ?? (ca && readFileSync(ca)),
        servername: net.isIP(host) ? undefined : host,
      })
    : net.connect({ host, port });
  const decode = decoder(pose.level);
  let buffer = '',
    closed = false;
  const send = (msg) => socket.write(JSON.stringify(msg) + '\n');
  function close() {
    closed = true;
    socket.destroy();
  }
  function fail(error) {
    if (closed) return;
    close();
    onError(error);
  }
  socket.setEncoding('utf8');
  socket.setNoDelay(true);
  socket.setTimeout(10000, () => fail(Error('Server timeout')));
  socket.once('error', fail);
  socket.once('close', () => fail(Error('Server disconnected')));
  socket.once(encrypted ? 'secureConnect' : 'connect', () => {
    const { level, x, y, z, yaw } = pose;
    const request = { type: 'join', v: 1, delta: true, id, token, level, x, y, z, yaw, build, run, ...(liveWorld && {liveWorld:true,pm:true,controls:1,npcDelta:1}) };
    try {
      send(identity ? authenticate(socket, request, identity, password) : request);
    } catch (error) {
      fail(error);
    }
  });
  socket.on('data', (chunk) => {
    buffer += chunk;
    if (buffer.length > 1048576) return fail(Error('Frame overflow'));
    let end;
    while (!closed && (end = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      try {
        onMessage(decode(JSON.parse(line)));
      } catch (error) {
        return fail(error);
      }
    }
  });
  return { send, close };
}
