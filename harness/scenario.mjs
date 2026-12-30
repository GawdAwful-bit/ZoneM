import { randomBytes } from 'node:crypto';
import { startServer } from '../src/server.mjs';
import { startBridge } from '../client/bridge.mjs';
import { connect } from '../client/session.mjs';

// Run the same network and file protocol under the Lua fixture and the game.
export async function scenario(
  directory,
  { timeout = 180000, screenshot = false, movement = true, signal, log = () => {} } = {},
) {
  const accounts = Object.fromEntries(
    ['actor', 'scout', 'ranger'].map((id) => [id, randomBytes(32).toString('hex')]),
  );
  const server = await startServer({ port: 0, accounts });
  const config = (id) => ({ id, token: accounts[id], port: server.port });
  let bridge, bot, timer, timeoutTimer, heartbeat;
  const { promise, resolve, reject } = Promise.withResolvers();
  const abort = () => reject(signal.reason);
  const report = { actorSamples: 0, remoteSeen: false, actorSeenByBot: false, ack: 0 };
  let probe,
    originX,
    actorX,
    step,
    restore,
    shot,
    quit,
    peerPhase = 'initial';
  function spawnPeer(id, actor) {
    return connect(
      config(id),
      { ...actor, x: actor.x + 3 },
      (frame) => {
        if (frame.type === 'error') return reject(Error(frame.code));
        const observed = frame.type === 'state' && frame.players.find((p) => p.id === 'actor');
        if (observed) {
          report.actorSeenByBot = true;
          // X-Ray can shift the requested destination to resolve collisions.
          // Require the remote view to match the actual pose reported by Lua.
          const displacement = observed.x - originX;
          const matches = Math.abs(observed.x - actorX) < 0.01;
          if (step && !restore && matches && displacement > 0.25 && displacement < 0.85) {
            report.stepSeenByBot = true;
            report.displacement = displacement;
          }
          if (restore && matches && Math.abs(displacement) < 0.2) report.restoreSeenByBot = true;
        }
      },
      reject,
    );
  }
  try {
    signal?.throwIfAborted();
    signal?.addEventListener('abort', abort, { once: true });
    timeoutTimer = setTimeout(() => reject(Error('Scenario timeout ' + JSON.stringify(report))), timeout);
    heartbeat = setInterval(() => {
      if (bot && peerPhase !== 'departing') bot.send({ type: 'ping' });
    }, 5000);
    function event(msg) {
      if (msg.type === 'state') {
        report.ack = msg.ack;
        return;
      }
      if (msg.type !== 'actor') return;
      actorX = msg.x;
      report.actorSamples++;
      if (report.actorSamples % 30 === 0 && peerPhase === 'initial') log('movement sample', msg);
      if (!bot) {
        report.level = msg.level;
        log('actor ready', msg);
        bot = spawnPeer('scout', msg);
        return;
      }
      if (msg.peers === 1) report.remoteSeen = true;
      if (report.remoteSeen && report.actorSeenByBot && report.ack > 0 && !probe) {
        probe = bridge.issue('probe');
        log('probe sent', probe);
      } else if (probe && msg.command === probe && !report.probed) {
        report.probed = true;
        log('probe acknowledged', msg);
        if (movement) {
          originX = msg.x;
          step = bridge.issue('step');
        } else peerPhase = 'leaving';
      } else if (step && msg.command === step && report.stepSeenByBot && !restore) {
        log('movement confirmed by observer', msg.x - originX);
        restore = bridge.issue('restore');
      } else if (restore && msg.command === restore && report.restoreSeenByBot && peerPhase === 'initial') {
        log('return confirmed by observer', msg.x - originX);
        peerPhase = 'leaving';
      } else if (peerPhase === 'leaving') {
        bot.close();
        peerPhase = 'departing';
      } else if (peerPhase === 'departing' && msg.peers === 0) {
        report.departureSeen = true;
        bot = spawnPeer('ranger', msg);
        peerPhase = 'arriving';
      } else if (peerPhase === 'arriving' && msg.peers === 1) {
        report.replacementSeen = true;
        log('peer turnover confirmed', msg);
        peerPhase = 'done';
        if (screenshot)
          timer = setTimeout(() => {
            shot = bridge.issue('screenshot');
          }, 5000);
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
    clearInterval(heartbeat);
    clearTimeout(timeoutTimer);
    signal?.removeEventListener('abort', abort);
    bot?.close();
    bridge?.stop();
    await server.close();
  }
}
