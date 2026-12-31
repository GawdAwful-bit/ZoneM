import { statfsSync } from 'node:fs';
import { tmpdir } from 'node:os';

const GiB = 1024 ** 3;
const reserves = { system: 8 * GiB, temp: GiB, report: 2 * GiB };

// Watch actual free space, including space Windows commits to a growing pagefile.
// Never enumerate or terminate game processes. The playtest owns its cancellation.
export function watchSoakStorage(control, report, {
  system = process.env.SystemRoot, temp = tmpdir(), stat = statfsSync, interval = setInterval,
} = {}) {
  const paths = { system, temp, report };
  const evidence = { samples: 0, minimumBytes: {}, reserveBytes: { ...reserves } };
  function poll() {
    if (control.signal.aborted) return;
    for (const [name, dir] of Object.entries(paths)) {
      let bytes;
      try {
        if (!dir) throw Error();
        const { bsize, bavail } = stat(dir, { bigint: true });
        if (bsize <= 0n || bavail < 0n) throw Error();
        bytes = Number(bsize * bavail);
        if (!Number.isSafeInteger(bytes)) throw Error();
      } catch {
        evidence.stop = name + '-unavailable';
        control.abort(Error('Cannot verify ' + name + ' disk space for the mixed soak'));
        return;
      }
      evidence.minimumBytes[name] = Math.min(evidence.minimumBytes[name] ?? bytes, bytes);
      if (bytes < reserves[name]) {
        evidence.stop = name + '-reserve';
        control.abort(Error('Mixed soak stopped to preserve ' + name + ' disk space'));
        return;
      }
    }
    evidence.samples++;
  }
  poll();
  if (!control.signal.aborted) {
    const timer = interval(poll, 1000);
    timer.unref();
    control.signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  }
  return evidence;
}
