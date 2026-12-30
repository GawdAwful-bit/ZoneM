import { randomBytes } from 'node:crypto';
import { startServer } from '../src/server.mjs';
import { startBridge } from '../client/bridge.mjs';
import { connect } from '../client/session.mjs';

// Run the same network and file protocol under the Lua fixture and the game.
export async function scenario(
  directory,
  { timeout = 180000, screenshot = false, signal, log = () => {} } = {},
) {
  const accounts = { actor: randomBytes(32).toString('hex'), scout: randomBytes(32).toString('hex') };
  const server = await startServer({ port: 0, accounts });
  const config = (id) => ({ id, token: accounts[id], port: server.port });
  let bridge, bot, timer, timeoutTimer;
  const { promise, resolve, reject } = Promise.withResolvers();
  const abort = () => reject(signal.reason);
  const report = { actorSamples: 0, remoteSeen: false, actorSeenByBot: false, ack: 0 };
  let probe, shot, quit;
  try {
    signal?.throwIfAborted();
    signal?.addEventListener('abort', abort, { once: true });
    timeoutTimer = setTimeout(() => reject(Error('Scenario timeout ' + JSON.stringify(report))), timeout);
    function event(msg) {
      if (msg.type === 'state') {
        report.ack = msg.ack;
        return;
      }
      if (msg.type !== 'actor') return;
      report.actorSamples++;
      if (!bot) {
        report.level = msg.level;
        log('actor ready', msg);
        bot = connect(
          config('scout'),
          { ...msg, x: msg.x + 3 },
          (frame) => {
            if (frame.type === 'error') return reject(Error(frame.code));
            if (frame.type === 'state' && frame.players.some((p) => p.id === 'actor'))
              report.actorSeenByBot = true;
          },
          reject,
        );
        return;
      }
      if (msg.peers === 1) report.remoteSeen = true;
      if (report.remoteSeen && report.actorSeenByBot && report.ack > 0 && !probe) {
        probe = bridge.issue('probe');
        log('probe sent', probe);
      } else if (probe && msg.command === probe && !report.probed) {
        report.probed = true;
        log('probe acknowledged', msg);
        if (screenshot) shot = bridge.issue('screenshot');
        else quit = bridge.issue('quit');
      } else if (shot && msg.command === shot && !report.shotAcknowledged) {
        report.shotAcknowledged = true;
        log('screenshot acknowledged', msg);
        timer = setTimeout(() => {
          quit = bridge.issue('quit');
        }, 1500);
      } else if (quit && msg.command === quit) {
        report.quitAcknowledged = true;
        resolve({ ...report, server: server.stats() });
      }
    }
    bridge = startBridge(directory, config('actor'), { onEvent: event, onError: reject });
    return await promise;
  } finally {
    clearTimeout(timer);
    clearTimeout(timeoutTimer);
    signal?.removeEventListener('abort', abort);
    bot?.close();
    bridge?.stop();
    await server.close();
  }
}
