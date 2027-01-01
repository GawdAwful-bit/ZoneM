import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareWorkerEmissionFollower } from '../dedicated/emission-follower.mjs';
import { openWorkerEmissionObserver, stageWorkerEmissionObserver } from '../dedicated/worker-emission-observer.mjs';
import { createEmissionCoordinator } from '../src/emission-coordinator.mjs';
import { decodeEmissionFollowerBasis, guardEmissionFollowerLink, inspectEmissionFollowerBasis } from './emission-follower-basis.mjs';
import { entry, requireEvidence as check } from './task-display-source.mjs';

const stockFollower = new URL('../dedicated/zonem_emission_follower.script', import.meta.url);
const deferred = new URL('./clock-alignment-follower.script', import.meta.url);
const basisProbe = new URL('./emission-follower-basis.script', import.meta.url);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const stockRate = 6;
const activeRate = 10;

function read(path, size, maxAge = Infinity) {
  try {
    const stat = entry(path);
    if (!stat?.isFile() || stat.nlink !== 1 || stat.size > size) return;
    const age = Date.now() - stat.mtimeMs;
    if (age < -250 || age > maxAge) return;
    const text = readFileSync(path, 'utf8');
    if (text.length <= size) return text;
  } catch (error) {
    if (!['ENOENT', 'EBUSY', 'EACCES', 'EPERM'].includes(error.code)) throw error;
  }
}

function removeOwned(path, bytes) {
  if (typeof bytes === 'string' && read(path, Buffer.byteLength(bytes)) === bytes) unlinkSync(path);
}

export function stageAlignedBasis(source, follower) {
  for (const slot of [source, follower]) {
    const dir = join(slot.root, 'gamedata', 'scripts');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'zonem_emission_follower_basis.script'), readFileSync(basisProbe), { flag: 'wx' });
  }
  return stageWorkerEmissionObserver(source.root, { disposable: true });
}

export function prepareAlignedFollower(follower, source) {
  const native = prepareWorkerEmissionFollower(follower.root,
    { enabled: true, disposable: true, level: follower.level, source });
  const target = join(follower.root, 'gamedata', 'scripts', 'zonem_emission_follower.script');
  const original = readFileSync(stockFollower, 'utf8');
  check(read(target, Buffer.byteLength(original)) === original, 'Unexpected staged stock follower');
  const stockUpdateRegistration = 'RegisterScriptCallback("actor_on_update",function()';
  check(original.split(stockUpdateRegistration).length === 2, 'Unexpected stock follower update registration');
  // Anomaly iterates actor_on_update with pairs. Install one callback at boot and
  // dispatch the original updates through it after activation.
  const overlay = readFileSync(deferred, 'utf8').replace('-- STOCK_FOLLOWER',
    () => original.replace(stockUpdateRegistration, 'hold_stock_step("actor_on_update",function()'));
  writeFileSync(target, overlay);
  const dir = join(follower.root, 'appdata', 'zonem');
  const activeFlag = join(dir, 'emission-follow.flag');
  const heldFlag = join(dir, 'clock-alignment-follow-held.flag');
  let flag, lease, epoch;

  return {
    authorize(descriptor) {
      if (flag || !native.authorizeBoot(descriptor)) return false;
      flag = read(activeFlag, 160);
      const m = /^EMISSIONFOLLOW1 (\d{29}) ([a-f0-9]{32}) ([a-z0-9_]+) (\d{29}) ([a-z0-9_]+)\n$/.exec(flag ?? '');
      check(m && m[1] === descriptor.epoch && m[3] === follower.level && m[4] === source.epoch && m[5] === source.level &&
        !entry(heldFlag), 'Could not park the boot-scoped follower lease');
      [, epoch, lease] = m;
      renameSync(activeFlag, heldFlag);
      return true;
    },
    activate({ sourceReceipt, followerReceipt }) {
      check(sourceReceipt?.state === 'handed-off' && sourceReceipt.epoch === source.epoch && sourceReceipt.rate === stockRate &&
        followerReceipt?.state === 'handed-off' && followerReceipt.epoch === epoch && followerReceipt.rate === stockRate &&
        flag && read(heldFlag, 160) === flag && !entry(activeFlag), 'Both workers must retire alignment before follower activation');
      const receipt = read(join(dir, 'clock-alignment-reply.txt'), 256);
      const expected = `CLOCKALIGN1 ${epoch} ${follower.lease} ${follower.level} ${followerReceipt.serial} handed-off - 6.000 0\nEND\n`;
      check(receipt === expected, 'Follower relinquish receipt changed before activation');
      renameSync(heldFlag, activeFlag);
      const channel = native.connect(follower.worker);
      return {
        channel,
        ready() {
          const reply = read(join(dir, 'clock-alignment-follower-ready.txt'), 160);
          check(reply !== `CLOCKFOLLOWREADY1 ${epoch} ${lease} error\n`, 'Stock follower did not activate after handoff');
          return reply === `CLOCKFOLLOWREADY1 ${epoch} ${lease} ready\n`;
        },
      };
    },
    close() {
      try { native.close(); }
      finally {
        removeOwned(heldFlag, flag);
        removeOwned(target, overlay);
      }
    },
  };
}

export function openAlignedBasis(slot, role) {
  const { worker, epoch, level } = slot;
  check(read(join(worker.dir, 'worker-epoch.txt'), 30) === epoch + '\n' &&
    read(join(worker.dir, 'worker-level.txt'), 80) === level + '\n', 'Clock basis worker identity changed');
  const lease = randomUUID().replaceAll('-', '');
  const flag = join(worker.dir, 'emission-basis.flag');
  const armed = `EMISSIONBASIS1 ${epoch} ${lease} ${level} ${role}\n`;
  writeFileSync(flag, armed, { flag: 'wx' });
  let sequence = 0;
  return {
    read() {
      if (worker.child.exitCode != null || worker.child.signalCode != null ||
          read(flag, 160) !== armed || read(join(worker.dir, 'worker-epoch.txt'), 30) !== epoch + '\n' ||
          read(join(worker.dir, 'worker-level.txt'), 80) !== level + '\n') return;
      const sample = decodeEmissionFollowerBasis(read(join(worker.dir, 'emission-basis.txt'), 384, 1250), { epoch, level, lease });
      if (!sample || sample.sequence < sequence) return;
      sequence = sample.sequence;
      return sample;
    },
    close: () => removeOwned(flag, armed),
  };
}

export async function proveAlignedEmissions({ observer, sourceBasis, followerBasis, followerLevel, channel, ready,
  requireActive, eventSeconds, report }, { checkWorkers, now = () => performance.now(), pause = delay,
  signal = new AbortController().signal }) {
  const sourceLevel = observer.level;
  const authority = createEmissionCoordinator({ enabled: true, sourceLevel, levels: [sourceLevel, followerLevel], now });
  let witness, sequence = 0;
  const detach = authority.attachSource({
    ...observer,
    poll() {
      const sample = observer.poll();
      if (sample?.status === 'detached') witness = undefined;
      if (sample?.sequence > sequence) {
        sequence = sample.sequence;
        witness = sample.status === 'ready' ? { sample, receivedAt: now() } : undefined;
      }
      return sample;
    },
  });
  const guarded = guardEmissionFollowerLink(channel, {
    disposable: true, allowActive: requireActive, now, authority: () => witness,
    readSource: sourceBasis.read, readFollower: followerBasis.read,
    observe: row => {
      report.publishedBasis = row;
      check(row.decision === 'aligned', 'Native clock basis changed before follower publication: ' + row.decision);
    },
  });

  async function wait(label, ms, inspect) {
    const until = now() + ms;
    do {
      signal.throwIfAborted();
      checkWorkers();
      const value = inspect();
      if (value) return value;
      await pause(50, undefined, { signal });
    } while (now() < until);
    throw Error('Timed out waiting for ' + label);
  }

  function candidate(wantActive) {
    authority.poll();
    const view = authority.view(followerLevel);
    if (view.status !== 'ready') return;
    const source = sourceBasis.read(), follower = followerBasis.read();
    const decision = inspectEmissionFollowerBasis(view, source, follower);
    const active = view.emission.active || view.psiStorm.active;
    report.lastBasis = { decision, active, source, follower };
    if (active) report.lastNaturalEvent = { ...view, decision };
    if (active !== wantActive || decision !== 'aligned') return;
    if (wantActive && (!witness || now() - witness.receivedAt > 1500)) return;
    return view;
  }

  async function publish(view) {
    const serial = guarded.publish(view);
    return wait('native follower acknowledgement ' + serial, 3500, () => guarded.report(serial));
  }

  try {
    await wait('deferred stock follower activation', 10000, ready);
    const idle = await wait('aligned stock idle basis', 20000, () => candidate(false));
    const ack = await publish(idle);
    check(ack.status === 'applied' && !ack.emission.active && !ack.psiStorm.active &&
      ack.starts.emission === 0 && ack.starts.psiStorm === 0 &&
      same(ack.emission.schedule, idle.emission.schedule) && same(ack.psiStorm.schedule, idle.psiStorm.schedule),
      'Follower did not read back both real idle countdowns without starting an event');
    report.idle = { authority: idle, basis: report.publishedBasis, follower: ack };
    if (!requireActive) return;

    const active = await wait('a naturally active stock event inside the existing basis gate',
      eventSeconds * 1000, () => candidate(true));
    const kind = active.emission.active ? 'emission' : 'psiStorm', other = kind === 'emission' ? 'psiStorm' : 'emission';
    const admitted = await publish(active);
    check(admitted.status === 'applied' && admitted[kind].active && !admitted[other].active &&
      admitted.starts[kind] === 1 && admitted.starts[other] === 0 &&
      same(admitted[kind].startedAt, active[kind].startedAt) &&
      same(admitted[kind].schedule, active[kind].schedule) && same(admitted[other].schedule, active[other].schedule),
      'Follower did not start exactly one matching stock event');
    report.active = { kind, authority: active, basis: report.publishedBasis, follower: admitted };
    const followerEpoch = report.publishedBasis.follower.epoch;
    report.running = await wait('native active follower rate and manager state', 3500, () => {
      const sample = followerBasis.read();
      if (sample?.status === 'ready' && sample.epoch === followerEpoch &&
          sample.factor === activeRate && sample.normalFactor === stockRate && sample[kind] && !sample[other])
        return sample;
    });
  } finally {
    detach();
  }
}

export async function runAlignedEmissionProof(source, follower, activate, options, services) {
  const observer = openWorkerEmissionObserver(source.worker, { disposable: true, level: source.level, maxFileAgeMs: 1500 });
  let sourceBasis, followerBasis;
  try {
    sourceBasis = openAlignedBasis(source, 'source');
    followerBasis = openAlignedBasis(follower, 'follower');
    await proveAlignedEmissions({ observer, sourceBasis, followerBasis, followerLevel: follower.level,
      ...options, ...activate() }, services);
  } finally {
    try { followerBasis?.close(); }
    finally { try { sourceBasis?.close(); } finally { observer.close(); } }
  }
}
