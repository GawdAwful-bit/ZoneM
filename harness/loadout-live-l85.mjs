import { randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const protocol = 'ZM_LOADOUT_L85_1';
const flagName = 'loadout-l85.flag';
const sidecar = new URL('./loadout-live-l85.script', import.meta.url);
const peerId = /^[A-Za-z0-9_-]{1,40}$/;
const nonce = /^[a-f0-9]{32}$/;
const phases = new Set(['plain', 'attached', 'reloading', 'reloaded', 'bare']);
const transient = new Set(['ENOENT', 'EBUSY', 'EACCES', 'EPERM']);
const entry = (file) => lstatSync(file, { throwIfNoEntry: false });

function physical(path) {
  if (!entry(path)?.isDirectory() || realpathSync(path) !== path) throw Error('Expected a physical disposable directory');
  return path;
}

function bounded(file, limit) {
  const stat = entry(file);
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw Error('Invalid private L85 probe file');
  return readFileSync(file, 'utf8');
}

function checkAliases(root) {
  const aliases = new Map();
  for (const line of (bounded(join(root, 'fsgame.ltx'), 32768) ?? '').split(/\r?\n/)) {
    const match = /^\s*(\$\w+\$)\s*=([^;]*)/i.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    if (aliases.has(key) || key === '$fs_root$') throw Error('Unexpected disposable game alias override');
    aliases.set(key, match[2].split('|').map((part) => part.trim().toLowerCase()));
  }
  for (const [key, parent, name] of [['$app_data_root$', '$fs_root$', 'appdata'], ['$game_data$', '$fs_root$', 'gamedata'],
    ['$game_scripts$', '$game_data$', 'scripts']]) {
    const fields = aliases.get(key);
    if (fields?.[2] !== parent || fields?.[3]?.replace(/[\\/]$/, '') !== name) throw Error('Expected stock disposable game alias ' + key);
  }
}

export function stageL85Live(game, { disposable } = {}) {
  if (disposable !== true) throw Error('Stage the L85 probe only on a disposable game');
  const root = physical(resolve(game));
  checkAliases(root);
  const scripts = physical(join(physical(join(root, 'gamedata')), 'scripts'));
  const appdata = join(root, 'appdata');
  if (entry(appdata)) physical(appdata);
  const mailbox = join(appdata, 'zonem');
  if (entry(mailbox)) {
    physical(mailbox);
    if (['test.flag', 'replica.txt', flagName, 'loadout-live.flag'].some((name) => entry(join(mailbox, name))))
      throw Error('Stage the L85 sidecar before launching either disposable client');
  }
  if (entry(join(scripts, 'zonem_loadout_live.script'))) throw Error('Use one paired loadout probe per game');
  const target = join(scripts, 'zonem_loadout_l85_live.script');
  const bytes = readFileSync(sidecar, 'utf8');
  writeFileSync(target, bytes, { flag: 'wx' });
  return () => {
    physical(scripts);
    const current = bounded(target, 32768);
    if (current === bytes) unlinkSync(target);
    else if (current !== undefined) throw Error('L85 sidecar changed during the probe');
  };
}

function fixtureIds(fields, partial) {
  if (fields.length !== 3 || fields.some((field) => !(/^(?:0|[1-9]\d{0,4})$/.test(field) && +field < 65535 || partial && field === '-'))) return;
  const ids = fields.map((field) => field === '-' ? null : +field);
  const present = ids.filter((id) => id !== null);
  if (new Set(present).size === present.length) return ids;
}

export function parseL85LiveReport(text, { run, role, peer }) {
  if (typeof text !== 'string' || !text.endsWith('\nEND\n')) return;
  const [header, row, end, trailing, ...extra] = text.split('\n');
  const seq = Number(header.split(' ').at(-1));
  if (!nonce.test(run) || !['alpha', 'bravo'].includes(role) || header !== `${protocol} ${run} ${role} ${seq}`) return;
  if (!Number.isSafeInteger(seq) || seq < 1 || !row || end !== 'END' || trailing || extra.length) throw Error('Malformed L85 probe report');
  const [kind, ...fields] = row.split(' ');
  if (kind === 'error' && fields.length === 1 && /^[a-z0-9-]{1,40}$/.test(fields[0])) return { seq, kind, reason: fields[0] };
  if (role === 'alpha' && kind === 'clean') {
    const ids = fixtureIds(fields, true);
    if (ids) return { seq, kind, ids };
  }
  if (role === 'alpha' && kind === 'native' && fields.length === 8) {
    const [phase, ...rest] = fields;
    const ids = fixtureIds(rest.slice(0, 3));
    const counters = rest.slice(3);
    if (phases.has(phase) && ids && counters.every((field) => /^(?:0|[1-9]\d{0,2})$/.test(field))) {
      const [state, mask, loaded, reserve] = counters.map(Number);
      if (state <= 255 && (mask === 0 || mask === 2) && loaded <= 30 && reserve <= 15)
        return { seq, kind, phase, ids, state, mask, loaded, reserve };
    }
  }
  if (role === 'bravo' && kind === 'closed' && fields.length === 0) return { seq, kind };
  if (role === 'bravo' && kind === 'drawn' && fields.length === 11) {
    const [id, mask, clip, ...rest] = fields;
    const numbers = rest.slice(0, 7), count = rest[7];
    if (id === peer && peerId.test(id) && /^[02]$/.test(mask) && /^norm_torso_2_[a-z0-9_]{1,24}$/.test(clip) &&
        numbers.every((field) => /^-?\d{1,6}\.\d{6}$/.test(field)) && /^(?:0|[1-9]\d{0,4})$/.test(count)) {
      const [x, z, gx, gz, grip, alignment, peak] = numbers.map(Number);
      if (Math.max(Math.abs(x), Math.abs(z), Math.abs(gx), Math.abs(gz)) <= 100000 && grip >= 0 && grip <= 2 &&
          Math.abs(alignment) <= 1.001 && peak >= 0 && peak <= 4 && +count < 65535)
        return { seq, kind, peer: id, mask: +mask, clip, point: [x, z], gun: [gx, gz], grip, alignment, peak, samples: +count };
    }
  }
  throw Error('Malformed L85 probe report row');
}

function online(client) {
  const path = physical(resolve(client.dir));
  if (bounded(join(path, 'test.flag'), 1024) === undefined || bounded(join(path, 'replica.txt'), 8) !== 'client' ||
      bounded(join(path, 'link.txt'), 16) !== 'online' || entry(join(path, 'loadout-live.flag')))
    throw Error('Connect separate disposable replica clients before arming the L85 probe');
  return path;
}

function channel(dir, run, role, peer) {
  const flag = join(dir, flagName), base = join(dir, `loadout-l85-${run}`);
  const report = `${base}.report`;
  const verbs = role === 'alpha' ? ['attach', 'reload', 'detach', 'restore'] : ['restore'];
  const flagText = [protocol, run, role, ...(peer ? [peer] : [])].join(' ') + '\n';
  const commandText = run + '\n';
  const written = new Map();
  if ([flag, report, ...verbs.map((verb) => `${base}.${verb}`)].some(entry)) throw Error('L85 probe mailbox already exists');
  let armed = false;
  return {
    get armed() { return armed; },
    arm() {
      writeFileSync(flag, flagText, { flag: 'wx' });
      armed = true;
      written.set(flag, flagText);
    },
    command(verb) {
      physical(dir);
      if (!verbs.includes(verb) || !armed || bounded(flag, 160) !== flagText) throw Error('Lost private L85 command scope');
      const file = `${base}.${verb}`;
      writeFileSync(file, commandText, { flag: 'wx' });
      written.set(file, commandText);
    },
    read() {
      try { return parseL85LiveReport(bounded(report, 1024), { run, role, peer }); }
      catch (error) { if (!transient.has(error.code)) throw error; }
    },
    async close() {
      if (!armed) return;
      physical(dir);
      for (let tries = 0; ; tries++) {
        try {
          for (const [file, text] of written) if (bounded(file, 160) === text) unlinkSync(file);
          if (bounded(report, 1024) !== undefined) unlinkSync(report);
          return;
        } catch (error) {
          if (tries >= 5 || !transient.has(error.code)) throw error;
          await delay(40);
        }
      }
    },
  };
}

async function waitFor(label, read, timeoutMs, signal) {
  const end = performance.now() + timeoutMs;
  do {
    signal?.throwIfAborted();
    const value = read();
    if (value) return value;
    await delay(25, undefined, { signal });
  } while (performance.now() < end);
  throw Error('Timed out waiting for ' + label);
}

function observed(channel, who) {
  const row = channel.read();
  if (row?.kind === 'error') throw Error(`${who} L85 probe reported ${row.reason}`);
  return row;
}

const sameIds = (a, b) => a.every((id, index) => id === b[index]);
const draw = (row, mask) => row?.kind === 'drawn' && row.mask === mask && row.grip >= 0.108 && row.grip <= 0.166 && row.alignment >= 0.94;
const phase = (row, value, mask, loaded, reserve) => row?.kind === 'native' && row.phase === value && row.state === 0 &&
  row.mask === mask && row.loaded === loaded && row.reserve === reserve;
const distance = (a, b) => Math.hypot(a[0]-b[0], a[1]-b[1]);

function walkEvidence(before) {
  let locomotion, displacement, last = before.seq;
  return (row) => {
    if (row?.seq > last && draw(row, 2)) {
      last = row.seq;
      if (/^norm_torso_2_(?:walk_0|run_0|aim_[23])$/.test(row.clip)) locomotion = row;
      const bodyMeters = distance(before.point, row.point), gunMeters = distance(before.gun, row.gun);
      if (bodyMeters >= 0.12 && gunMeters >= 0.10) displacement = { sample: row, bodyMeters, gunMeters };
    }
    if (locomotion && displacement) return { locomotion, ...displacement };
  };
}

export async function exerciseL85Live({ alpha, bravo, disposable, moveAlpha, restoreAlpha, signal, timeoutMs = 12000 }) {
  if (disposable !== true || !peerId.test(alpha?.id ?? '') || !peerId.test(bravo?.id ?? '') || alpha.id === bravo.id ||
      typeof moveAlpha !== 'function' || typeof restoreAlpha !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000)
    throw Error('Use separate disposable peers and trusted movement callbacks for the L85 probe');
  signal?.throwIfAborted();
  const left = online(alpha), right = online(bravo);
  if (left === right) throw Error('Use separate disposable mailboxes');
  const run = randomBytes(16).toString('hex');
  const native = channel(left, run, 'alpha'), replica = channel(right, run, 'bravo', alpha.id);
  const result = {}, failures = [];
  const wait = (label, decide, activeSignal = signal) => waitFor(label, () => {
    const source = observed(native, 'Alpha'), peer = observed(replica, 'Bravo');
    if (source?.kind === 'native' && result.plain && !sameIds(source.ids, result.plain.source.ids))
      throw Error('Alpha changed L85 fixture identities');
    return source && peer && decide(source, peer);
  }, timeoutMs, activeSignal);
  let motion;
  const cancelMotion = new AbortController();
  try {
    replica.arm();
    native.arm();
    result.plain = await wait('the stock L85A1 Alt with baked SUSAT and suppressor off', (source, peer) =>
      phase(source, 'plain', 0, 25, 15) && draw(peer, 0) && { source, peer });
    native.command('attach');
    result.attached = await wait('native suppressor attachment and matching remote bone visibility', (source, peer) =>
      phase(source, 'attached', 2, 25, 15) && peer.seq > result.plain.peer.seq && draw(peer, 2) && { source, peer });

    const walker = walkEvidence(result.attached.peer);
    motion = Promise.resolve().then(moveAlpha);
    const motionSignal = signal ? AbortSignal.any([signal, cancelMotion.signal]) : cancelMotion.signal;
    [result.walk] = await Promise.all([wait('armed walk cycle and body and gun displacement', (source, peer) =>
      phase(source, 'attached', 2, 25, 15) && walker(peer), motionSignal), motion]);
    await restoreAlpha();
    motion = undefined;

    let localReload, remoteReload;
    native.command('reload');
    result.reload = await wait('the native five-round reload and the peer’s moving single reload cycle', (source, peer) => {
      if (source.phase === 'reloading' && source.state === 7) localReload = source;
      if (peer.seq > result.walk.sample.seq && draw(peer, 2) && peer.clip === 'norm_torso_2_reload_0' &&
          peer.samples >= 2 && peer.peak >= 0.01 && peer.peak >= (remoteReload?.peak ?? 0)) remoteReload = peer;
      if (phase(source, 'reloaded', 2, 30, 10) && localReload && remoteReload && peer.seq > remoteReload.seq &&
          draw(peer, 2) && !peer.clip.includes('_reload_')) return { source, localReload, remoteReload, settled: peer };
    });
    native.command('detach');
    result.detached = await wait('the native and replicated suppressor both switching off', (source, peer) =>
      phase(source, 'bare', 0, 30, 10) && peer.seq > result.reload.settled.seq && draw(peer, 0) && { source, peer });
  } catch (error) {
    failures.push(error);
  } finally {
    cancelMotion.abort();
    if (motion) {
      try { await motion.catch(() => {}); await restoreAlpha(); }
      catch (error) { failures.push(error); }
    }
    if (native.armed) {
      try {
        native.command('restore');
        result.cleanup = await waitFor('restoring the original slot and removing the owned L85 fixtures', () => {
          const row = native.read();
          if (row?.kind === 'error' && row.reason.startsWith('restore-')) throw Error(`Alpha L85 probe reported ${row.reason}`);
          return row?.kind === 'clean' && (!result.plain || sameIds(row.ids, result.plain.source.ids)) && row;
        }, 6000);
      } catch (error) { failures.push(error); }
    }
    if (replica.armed) {
      try {
        replica.command('restore');
        await waitFor('Bravo to stop observing the L85', () => replica.read()?.kind === 'closed', 2000);
      } catch (error) { failures.push(error); }
    }
    for (const side of [native, replica]) {
      try { await side.close(); }
      catch (error) { failures.push(error); }
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, failures.map(({ message }) => message).join(' / '));
  return result;
}
