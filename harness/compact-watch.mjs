import { channel } from 'node:diagnostics_channel';
import { sceneDecoder } from '../src/replication.mjs';

// Count only inbound scene frames on the two disposable controllers' loopback TLS
// connections. Never retain wire messages, credentials, character IDs or poses.
export function watchCompact(port, ids) {
  const sessions = [];
  const sockets = channel('net.client.socket');
  function observe({ socket }) {
    if (!socket.encrypted) return;
    socket.once('secureConnect', () => {
      if (!socket.authorized || socket.remotePort !== port || socket.remoteAddress !== '127.0.0.1') return;
      let buffer = '', stats;
      const decode = sceneDecoder();
      socket.on('data', chunk => {
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          try {
            const m = JSON.parse(line);
            if (m.type === 'welcome' && ids.includes(m.id)) {
              stats = { id:m.id, full:0, deltas:0, refs:0, poses:0, bytes:0, expanded:0, errors:0 };
              sessions.push(stats);
            }
            if (!stats) continue;
            const expanded = decode(m);
            if (m.type !== 'scene') continue;
            if (!m.npcRev || (!stats.full && m.npcRev !== 1)) stats.errors++;
            if (m.npcDelta) {
              stats.deltas++;
              for (const row of m.npcDelta) {
                if (Number.isInteger(row)) stats.refs++;
                if (Array.isArray(row)) stats.poses++;
              }
            } else stats.full++;
            stats.bytes += Buffer.byteLength(line) + 1;
            stats.expanded += Buffer.byteLength(JSON.stringify(expanded)) + 1;
          } catch {
            if (stats) stats.errors++;
          }
        }
      });
    });
  }
  sockets.subscribe(observe);
  return { sessions, close: () => sockets.unsubscribe(observe) };
}

export function verifiedCompact(sessions, clients) {
  return clients.every(({ id, welcomes }) => {
    const own = sessions.filter(s => s.id === id);
    return welcomes >= 3 && own.length === welcomes &&
      own.every(s => !s.errors && s.full && s.deltas) &&
      own.some(s => s.poses && s.refs && s.full > 1 && s.bytes < s.expanded);
  });
}
