import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNativeMailboxReader } from '../client/bridge.mjs';

const connection = '00000000-0000-4000-8000-000000000001';
const pollMs = 40, durationMs = 6520;

export function busyNativeReport(key, sequence) {
  const actions = Array.from({length:4}, (_, i) =>
    'a ' + (4 * sequence + i) + ' shot wpn_pm 8 -220.2326 -18.4200 -168.1820 0.100000 0.000000 0.994987');
  const stock = ['ammo_9x18_fmj', 'bandage', 'medkit', 'medkit_army', 'medkit_scientic', 'wpn_pm',
    'wpn_ak74', 'ammo_5.45x39_fmj'].map(section => 'q ' + section + ' 1');
  return [key + ' ' + sequence + ' 0.9 wpn_pm 4 24 0.98 1 24 0 2 1 0', 'pm 4 0.98 1', ...actions,
    ...stock, 'h 5', 'l 00000000-0000-4000-8000-000000000002', 'END', ''].join('\n');
}

export function replayBridgeNativeIo() {
  const root = fs.mkdtempSync(join(tmpdir(), 'zonem-bridge-native-io-'));
  const file = join(root, 'native.txt');
  const { readFileSync, readSync } = fs;
  let io;
  try {
    fs.readFileSync = (source, ...args) => {
      const result = readFileSync(source, ...args);
      if (source === file || typeof source === 'number') {
        io.fullReads++;
        io.bytes += Buffer.byteLength(result);
      }
      return result;
    };
    fs.readSync = (...args) => {
      const size = readSync(...args);
      io.positionedReads++;
      io.bytes += size;
      return size;
    };
    syncBuiltinESMExports();

    function replay(prefixReads) {
      io = { fullReads: 0, positionedReads: 0, bytes: 0 };
      let poll = 0;
      const reader = createNativeMailboxReader(() => poll);
      const accepted = [];
      let written = 0, observed = 0, nextSampleAt = 5;
      let sourceAt, pollCount = 0;
      for (; poll <= durationMs; poll += pollMs) {
        if (poll >= nextSampleAt) {
          sourceAt = nextSampleAt;
          fs.writeFileSync(file, busyNativeReport(connection, ++written));
          nextSampleAt += written % 13 === 0 ? 55 : written % 5 === 0 ? 100 : 165;
        }
        if (!written) continue;
        pollCount++;
        const input = prefixReads ? reader.read(file, 'utf8') : fs.readFileSync(file, 'utf8');
        const sequence = Number(input.split(' ', 2)[1]);
        if (sequence && sequence !== observed && input.endsWith('END\n')) {
          accepted.push({ sequence, atMs: poll, sourceAt });
          observed = sequence;
          reader.consume(connection, sequence, input.length);
        }
      }
      return { ...io, pollCount, accepted };
    }

    const baseline = replay(false), optimized = replay(true);
    return { pollMs, durationMs, baseline, optimized };
  } finally {
    fs.readFileSync = readFileSync;
    fs.readSync = readSync;
    syncBuiltinESMExports();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { baseline, optimized, ...clock } = replayBridgeNativeIo();
  console.log(JSON.stringify({
    ...clock,
    baseline: { ...baseline, accepted: baseline.accepted.length },
    optimized: { ...optimized, accepted: optimized.accepted.length },
    sameAcceptanceTimes: JSON.stringify(baseline.accepted) === JSON.stringify(optimized.accepted),
  }));
}
