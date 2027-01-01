import { randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const protocol = 'ZM_LOADOUT_LIVE_1';
const shotgunProtocol = 'ZM_LOADOUT_SHOTGUN_1';
const flagName = 'loadout-live.flag';
const runPattern = /^[a-f0-9]{32}$/;
const idPattern = /^[A-Za-z0-9_-]{1,40}$/;
const movementCycle = /^norm_torso_2_(?:walk_0|run_0|aim_[23])$/;
const retryable = new Set(['ENOENT', 'EBUSY', 'EACCES', 'EPERM']);
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });

function directory(path) {
  if (!entry(path)?.isDirectory() || realpathSync(path) !== path) throw Error('Expected a physical directory at ' + path);
  return path;
}

function bounded(path, limit) {
  const stat = entry(path);
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw Error('Invalid private loadout file');
  return readFileSync(path, 'utf8');
}

function checkAliases(root) {
  const layout = bounded(join(root, 'fsgame.ltx'), 32768);
  const aliases = new Map();
  for (const line of layout?.split(/\r?\n/) ?? []) {
    const match = /^\s*(\$\w+\$)\s*=([^;]*)/i.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    if (aliases.has(key)) throw Error('Duplicate disposable game alias');
    aliases.set(key, match[2].split('|').map((part) => part.trim().toLowerCase()));
  }
  if (aliases.has('$fs_root$')) throw Error('Unexpected override of the disposable game root');
  for (const [name, parent, leaf] of [['$app_data_root$', '$fs_root$', 'appdata'],
    ['$game_data$', '$fs_root$', 'gamedata'], ['$game_scripts$', '$game_data$', 'scripts']]) {
    const fields = aliases.get(name);
    if (fields?.[2] !== parent || fields?.[3]?.replace(/[\\/]$/, '') !== leaf)
      throw Error('Expected stock disposable game alias ' + name);
  }
}

export function stageLoadoutLive(game, { disposable, shotgun = false } = {}) {
  if (disposable !== true) throw Error('Stage the live loadout probe only on a disposable game');
  const root = directory(resolve(game));
  checkAliases(root);
  const scripts = directory(join(directory(join(root, 'gamedata')), 'scripts'));
  const appdata = join(root, 'appdata');
  if (entry(appdata)) directory(appdata);
  const mailbox = join(appdata, 'zonem');
  if (entry(mailbox)) {
    directory(mailbox);
    if (entry(join(mailbox, 'replica.txt')) || entry(join(mailbox, 'test.flag')))
      throw Error('Stage the loadout overlay before launching the disposable clients');
  }
  const target = join(scripts, 'zonem_loadout_live.script');
  const script = new URL(shotgun ? './loadout-live-shotgun.script' : './loadout-live.script', import.meta.url);
  const bytes = readFileSync(script, 'utf8');
  writeFileSync(target, bytes, { flag: 'wx' });
  return () => {
    directory(scripts);
    const current = bounded(target, 32768);
    if (current !== undefined && current !== bytes) throw Error('Loadout overlay changed during playtest');
    if (current === bytes) unlinkSync(target);
  };
}

export function parseLoadoutLiveReport(text, { run, role, peer }) {
  if (typeof text !== 'string' || !text.endsWith('\nEND\n')) return;
  const [header, row, end, remainder, ...extra] = text.split('\n');
  const seq = Number(header.split(' ').at(-1));
  if (!runPattern.test(run) || !['alpha', 'bravo'].includes(role) ||
      header !== [protocol, run, role, seq].join(' ')) return;
  if (extra.length || end !== 'END' || remainder !== '' || !Number.isSafeInteger(seq) || seq < 1)
    throw Error('Malformed loadout report');
  const error = /^error ([a-z0-9-]{1,40})$/.exec(row);
  if (error) return { seq, kind: 'error', reason: error[1] };
  if (role === 'alpha') {
    const clean = /^clean (-|\d{1,5})$/.exec(row);
    if (clean && (clean[1] === '-' || +clean[1] < 65535))
      return { seq, kind: 'clean', item: clean[1] === '-' ? null : +clean[1] };
    const native = /^(ready|dirty) (\d{1,5}) (wpn_ak74) (\d{1,4}) ([0-7]) (\d{1,2})$/.exec(row);
    if (native && +native[2] < 65535) return { seq, kind: native[1], item: +native[2], section: native[3],
      count: +native[4], addons: +native[5], upgrades: +native[6] };
  } else {
    if (row === 'closed') return { seq, kind: 'closed' };
    const [kind, id, section, mask, clip, ...floats] = row.split(' ');
    if (kind === 'drawn' && id === peer && idPattern.test(id) && section === 'wpn_ak74' && /^[0-7]$/.test(mask) &&
        /^[a-z0-9_]{1,64}$/.test(clip) && floats.length === 11 && floats.every((x) => /^-?\d+\.\d{6}$/.test(x))) {
      const values = floats.map(Number);
      const root = values.slice(0, 3), hand = values.slice(3, 6), gun = values.slice(6, 9);
      const [grip, alignment] = values.slice(9);
      if (values.slice(0, 9).every((n) => Math.abs(n) <= 100000) && grip >= 0 && grip <= 2 && Math.abs(alignment) <= 1.001)
        return { seq, kind, peer: id, section, visibleAddons: +mask, clip, root, hand, gun, grip, alignment };
    }
  }
  throw Error('Malformed loadout report row');
}

const horizontal = (a, b) => Math.hypot(a[0]-b[0], a[2]-b[2]);

function validDraw(row) {
  if (row?.kind !== 'drawn') return false;
  if (row.visibleAddons !== 0) throw Error(`Bravo drew the plain AK-74 with visible addon mask ${row.visibleAddons}`);
  return row.grip >= 0.145 && row.grip <= 0.205 && row.alignment >= 0.94 && /^norm_torso_2_/.test(row.clip);
}

export function loadoutMotion(baseline, samples) {
  if (!validDraw(baseline)) return;
  let locomotion, displacement;
  for (const sample of samples) {
    if (!validDraw(sample) || sample.seq <= baseline.seq || sample.peer !== baseline.peer) continue;
    const rootMeters = horizontal(baseline.root, sample.root);
    const gunMeters = horizontal(baseline.gun, sample.gun);
    if (movementCycle.test(sample.clip)) locomotion = sample;
    if (rootMeters >= 0.12 && gunMeters >= 0.10) displacement = { sample, rootMeters, gunMeters };
  }
  if (locomotion && displacement) return { locomotion, ...displacement };
}

function privateMailbox(client) {
  const dir = directory(resolve(client.dir));
  if (bounded(join(dir, 'test.flag'), 1024) === undefined || bounded(join(dir, 'replica.txt'), 8) !== 'client' ||
      bounded(join(dir, 'link.txt'), 16) !== 'online') throw Error('Connect both disposable replica clients before arming the probe');
  return dir;
}

function channel(dir, run, role, peer, shotgun = false) {
  const flag = join(dir, flagName);
  const report = join(dir, `loadout-live-${run}.report`);
  const restore = join(dir, `loadout-live-${run}.restore`);
  const format = shotgun ? shotgunProtocol : protocol;
  const flagText = [format, run, role, ...(peer ? [peer] : [])].join(' ') + '\n';
  const restoreText = run + '\n';
  const commandPaths = new Map((shotgun && role === 'alpha' ? ['reload', 'swap', 'reload-crouched', 'interrupt'] : [])
    .map((command) => [command, join(dir, `loadout-live-${run}.${command}`)]));
  const written = [];
  if ([flag, report, restore, ...commandPaths.values()].some(entry)) throw Error('Loadout probe mailbox already exists');
  let armed = false, restored = false;
  return {
    arm() {
      writeFileSync(flag, flagText, { flag: 'wx' });
      armed = true;
    },
    get armed() { return armed; },
    read() {
      const parse = shotgun ? parseShotgunLoadoutReport : parseLoadoutLiveReport;
      try { return parse(bounded(report, 1024), { run, role, peer }); }
      catch (error) { if (!retryable.has(error.code)) throw error; }
    },
    command(name) {
      const path = commandPaths.get(name);
      if (!path || !armed || bounded(flag, 160) !== flagText) throw Error('Loadout command lost its fixture scope');
      writeFileSync(path, restoreText, { flag: 'wx' });
      written.push(path);
    },
    restore() {
      if (!armed || bounded(flag, 160) !== flagText) throw Error('Loadout restore lost its fixture scope');
      writeFileSync(restore, restoreText, { flag: 'wx' });
      restored = true;
    },
    async close() {
      if (!armed) return;
      directory(dir);
      for (let attempt = 0; ; attempt++) {
        try {
          if (bounded(flag, 160) === flagText) unlinkSync(flag);
          if (restored && bounded(restore, 64) === restoreText) unlinkSync(restore);
          for (const path of written) if (bounded(path, 64) === restoreText) unlinkSync(path);
          if (bounded(report, 1024) !== undefined) unlinkSync(report);
          break;
        } catch (error) {
          if (attempt >= 5 || !retryable.has(error.code)) throw error;
          await delay(40);
        }
      }
      armed = false;
    },
  };
}

async function waitFor(name, poll, timeoutMs, signal) {
  const until = performance.now() + timeoutMs;
  do {
    signal?.throwIfAborted();
    const result = poll();
    if (result) return result;
    await delay(25, undefined, { signal });
  } while (performance.now() < until);
  throw Error('Timed out waiting for ' + name);
}

function observed(channel, label) {
  const sample = channel.read();
  if (sample?.kind === 'error') throw Error(label + ' loadout probe reported ' + sample.reason);
  if (sample?.kind === 'dirty') throw Error(`${label} stock AK-74 reported addons ${sample.addons} and ${sample.upgrades} upgrades`);
  return sample;
}

export async function exerciseLoadoutLive({ alpha, bravo, moveAlpha, restoreAlpha, disposable, signal, timeoutMs = 12000 }) {
  if (disposable !== true || !idPattern.test(alpha?.id ?? '') || !idPattern.test(bravo?.id ?? '') ||
      alpha.id === bravo.id || typeof moveAlpha !== 'function' || typeof restoreAlpha !== 'function' ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000)
    throw Error('Use two disposable peers with trusted movement and restore callbacks');
  signal?.throwIfAborted();
  const left = privateMailbox(alpha), right = privateMailbox(bravo);
  if (left === right) throw Error('Use separate disposable game mailboxes');
  const run = randomBytes(16).toString('hex');
  const native = channel(left, run, 'alpha');
  const replica = channel(right, run, 'bravo', alpha.id);
  const result = {};
  const failures = [];
  let motion;
  const motionSamples = [];
  const cancelPoll = new AbortController();
  const movementSignal = signal ? AbortSignal.any([signal, cancelPoll.signal]) : cancelPoll.signal;
  try {
    replica.arm();
    native.arm();
    result.alpha = await waitFor('Alpha to draw one basic native AK-74', () => {
      const sample = observed(native, 'Alpha');
      return sample?.kind === 'ready' && sample.count === 1 && sample.addons === 0 && sample.upgrades === 0 && sample;
    }, timeoutMs, movementSignal);
    result.bravo = await waitFor('Bravo to draw the correctly masked AK-74 at the hand', () => {
      const sample = observed(replica, 'Bravo');
      return validDraw(sample) && sample;
    }, timeoutMs, movementSignal);

    motion = Promise.resolve().then(moveAlpha);
    const sampleMotion = waitFor('Bravo armed locomotion and gun movement', () => {
      const alphaSample = observed(native, 'Alpha');
      if (!alphaSample || alphaSample.kind !== 'ready' || alphaSample.item !== result.alpha.item) return;
      const sample = observed(replica, 'Bravo');
      if (sample?.seq > (motionSamples.at(-1)?.seq ?? result.bravo.seq)) motionSamples.push(sample);
      return loadoutMotion(result.bravo, motionSamples);
    }, timeoutMs, movementSignal);
    [result.movement] = await Promise.all([sampleMotion, motion]);
  } catch (error) {
    if (result.bravo && error.message?.includes('Bravo armed locomotion')) {
      const draws = motionSamples.filter((row) => row.kind === 'drawn');
      const valid = draws.filter(validDraw);
      const max = (part) => Math.max(0, ...valid.map((row) => horizontal(result.bravo[part], row[part]))).toFixed(3);
      const clips = [...new Set(draws.map((row) => row.clip))].slice(0, 8);
      error.message += ` (${valid.length}/${draws.length} valid draws, root ${max('root')}m, gun ${max('gun')}m, clips ${clips.join(',')})`;
    }
    failures.push(error);
  } finally {
    cancelPoll.abort();
    if (motion) {
      try { await motion.catch(() => {}); await restoreAlpha(); }
      catch (error) { failures.push(error); }
    }
    if (native.armed) {
      try {
        native.restore();
        result.cleanup = await waitFor('Alpha to release the fixture and restore its previous slot', () => {
          const sample = native.read();
          if (sample?.kind === 'error' && sample.reason.startsWith('restore-'))
            throw Error('Alpha loadout probe reported ' + sample.reason);
          return sample?.kind === 'clean' && (!result.alpha || sample.item === result.alpha.item) && sample;
        }, 6000);
      } catch (error) { failures.push(error); }
    }
    if (replica.armed) {
      try {
        replica.restore();
        await waitFor('Bravo to stop observing the AK-74', () => replica.read()?.kind === 'closed', 2000);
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

const drought = 'stalker_drought_outfit', predator = 'stalker_predator_outfit';
const nativePhases = new Set(['drought', 'first', 'first-done', 'changing', 'predator', 'second', 'stowing', 'stowed']);

export function parseShotgunLoadoutReport(text, { run, role, peer }) {
  if (typeof text !== 'string' || !text.endsWith('\nEND\n')) return;
  const [header, row, end, trailing, ...extra] = text.split('\n');
  const seq = Number(header.split(' ').at(-1));
  if (!runPattern.test(run) || !['alpha', 'bravo'].includes(role) ||
      header !== [shotgunProtocol, run, role, seq].join(' ')) return;
  if (extra.length || end !== 'END' || trailing !== '' || !Number.isSafeInteger(seq) || seq < 1)
    throw Error('Malformed shotgun loadout report');
  const [kind, ...fields] = row.split(' ');
  if (kind === 'error' && fields.length === 1 && /^[a-z0-9-]{1,40}$/.test(fields[0]))
    return { seq, kind, reason: fields[0] };
  if (role === 'alpha' && ['native', 'clean'].includes(kind)) {
    const [phase, ...rest] = kind === 'native' ? fields : [null, ...fields];
    const fixtureFields = rest.slice(0, 4), counters = rest.slice(4);
    if (fixtureFields.length === 4 && fixtureFields.every((id) => /^(?:0|[1-9]\d{0,4})$/.test(id) && +id < 65535 ||
        kind === 'clean' && id === '-')) {
      const fixtures = fixtureFields.map((id) => id === '-' ? null : +id);
      if (new Set(fixtures.filter((id) => id !== null)).size === fixtures.filter((id) => id !== null).length) {
        if (kind === 'clean' && counters.length === 0) return { seq, kind, fixtures };
        if (kind === 'native' && nativePhases.has(phase) && counters.length === 6 &&
            counters.every((part) => /^(?:0|[1-9]\d{0,2})$/.test(part))) {
          const [state, substate, loaded, reserve, crouched, seen] = counters.map(Number);
          if (state <= 255 && substate <= 255 && loaded <= 6 && reserve <= 10 && crouched <= 1 && seen <= 7) {
            return { seq, kind, phase, fixtures, state, substate, loaded, reserve, crouched: crouched === 1, seen };
          }
        }
      }
    }
  }
  if (role === 'bravo' && kind === 'closed' && fields.length === 0) return { seq, kind };
  if (role === 'bravo' && idPattern.test(peer ?? '') && fields[0] === peer) {
    if (kind === 'stowed' && fields.length === 1) return { seq, kind, peer };
    const [, outfit, clip, grip, alignment] = fields;
    if (kind === 'drawn' && fields.length === 5 && [drought, predator].includes(outfit) && /^[a-z0-9_]{1,64}$/.test(clip) &&
        [grip, alignment].every((value) => /^-?\d+\.\d{6}$/.test(value)) && +grip >= 0 && +grip <= 2 && Math.abs(+alignment) <= 1.001) {
      return { seq, kind, peer, outfit, clip, grip: +grip, alignment: +alignment };
    }
  }
  throw Error('Malformed shotgun loadout report row');
}

function shotgunDraw(row, outfit) {
  return row?.kind === 'drawn' && row.outfit === outfit && row.grip >= 0.075 && row.grip <= 0.125 && row.alignment >= 0.94;
}

function reloadCycles(outfit, stance, length, after) {
  const samples = [];
  return (row) => {
    if (row?.seq > (samples.at(-1)?.seq ?? after) && shotgunDraw(row, outfit) &&
        row.clip === `${stance}_torso_9_reload_${samples.length}` && samples.length < length) samples.push(row);
    if (samples.length === length) return samples;
  };
}

const sameFixtures = (a, b) => a?.length === 4 && a.every((id, index) => id === b?.[index]);

export async function exerciseShotgunLoadoutLive({ alpha, bravo, disposable, signal, timeoutMs = 12000 }) {
  if (disposable !== true || !idPattern.test(alpha?.id ?? '') || !idPattern.test(bravo?.id ?? '') ||
      alpha.id === bravo.id || !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000)
    throw Error('Use two separate disposable peers for the shotgun loadout probe');
  signal?.throwIfAborted();
  const left = privateMailbox(alpha), right = privateMailbox(bravo);
  if (left === right) throw Error('Use separate disposable game mailboxes');
  const run = randomBytes(16).toString('hex');
  const native = channel(left, run, 'alpha', null, true);
  const replica = channel(right, run, 'bravo', alpha.id, true);
  const result = {}, failures = [];
  const wait = (label, poll) => waitFor(label, () => {
    const source = observed(native, 'Alpha'), peer = observed(replica, 'Bravo');
    if (result.standing && source?.kind === 'native' && !sameFixtures(source.fixtures, result.standing.source.fixtures))
      throw Error('Alpha changed the shotgun or outfit fixture IDs');
    return source && peer && poll(source, peer);
  }, timeoutMs, signal);
  const drawn = (source, peer, phase, outfit, crouched, reserve) => source.kind === 'native' && source.phase === phase &&
    source.state === 0 && source.loaded === 0 && source.reserve === reserve && source.crouched === crouched &&
    shotgunDraw(peer, outfit) && !peer.clip.includes('_reload_') && { source, peer };
  try {
    replica.arm();
    native.arm();
    result.standing = await wait('native Drought outfit and standing MP-133 draw on Bravo',
      (source, peer) => drawn(source, peer, 'drought', drought, false, 10));
    const standingReload = reloadCycles(drought, 'norm', 3, result.standing.peer.seq);
    native.command('reload');
    result.reload = await wait('native six-shell reload and the three standing peer cycles', (source, peer) => {
      const cycles = standingReload(peer);
      if (source.kind === 'native' && source.phase === 'first-done' && source.state === 0 && source.seen === 7 &&
          source.loaded === 6 && source.reserve === 4 && cycles) return { source, cycles };
    });
    native.command('swap');
    result.crouched = await wait('stock Predator body swap with the same shotgun and native crouch',
      (source, peer) => drawn(source, peer, 'predator', predator, true, 4));
    const crouchedReload = reloadCycles(predator, 'cr', 2, result.crouched.peer.seq);
    native.command('reload-crouched');
    result.crouchedReload = await wait('live crouched reload with native and peer loading in progress', (source, peer) => {
      const cycles = crouchedReload(peer);
      if (source.kind === 'native' && source.phase === 'second' && source.crouched && source.state === 7 && source.substate === 1 && cycles)
        return { source, cycles };
    });
    native.command('interrupt');
    result.interrupted = await wait('native weapon stowed and the old peer gun removed', (source, peer) => {
      if (source.kind === 'native' && source.phase === 'stowed' && source.state !== 7 && peer.kind === 'stowed' &&
          source.seq > result.crouchedReload.source.seq && peer.seq > result.crouchedReload.cycles.at(-1).seq &&
          source.loaded < 4 && source.loaded + source.reserve === 4) return { source, peer };
    });
  } catch (error) {
    failures.push(error);
  } finally {
    if (native.armed) {
      try {
        native.restore();
        result.cleanup = await waitFor('Alpha to release its shotgun, ammunition and outfits and restore the original slots', () => {
          const row = native.read();
          if (row?.kind === 'error' && row.reason.startsWith('restore-')) throw Error('Alpha shotgun probe reported ' + row.reason);
          return row?.kind === 'clean' && (!result.standing || sameFixtures(row.fixtures, result.standing.source.fixtures)) && row;
        }, 6000);
      } catch (error) { failures.push(error); }
    }
    if (replica.armed) {
      try {
        replica.restore();
        await waitFor('Bravo to stop observing the shotgun', () => replica.read()?.kind === 'closed', 2000);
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
