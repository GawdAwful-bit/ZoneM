import { randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const protocol = 'ZM_NPC_REACTION_1';
const flagName = 'npc-reaction-live.flag';
const script = new URL('./npc-reaction-live.script', import.meta.url);
const idPattern = /^[\w-]{1,64}$/;
const runPattern = /^[a-f0-9]{32}$/;
const generationPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const gait = new Set(['idle', 'walk', 'run']);
const phases = new Set(['plain', 'hit', 'dying', 'dead', ...gait]);
const maxTrace = 2 * 1024 * 1024;

const entry = path => lstatSync(path, { throwIfNoEntry: false });

function directory(path) {
  if (!entry(path)?.isDirectory() || realpathSync(path) !== path) throw Error('Expected a physical disposable directory');
  return path;
}

function bounded(path, limit = 32768) {
  const stat = entry(path);
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw Error('Invalid private probe file');
  return readFileSync(path, 'utf8');
}

function removeOwned(path, contents) {
  const current = bounded(path);
  if (current === undefined) return;
  if (current !== contents) throw Error('Probe file changed during playtest');
  unlinkSync(path);
}

export function stageNpcReactionLive(game, { disposable } = {}) {
  if (disposable !== true) throw Error('Stage only on a disposable game');
  const root = directory(resolve(game));
  const layout = bounded(join(root, 'fsgame.ltx')) ?? '';
  const aliases = new Map();
  for (const line of layout.split(/\r?\n/)) {
    const match = /^\s*(\$\w+\$)\s*=([^;]*)/i.exec(line.toLowerCase());
    if (!match) continue;
    if (aliases.has(match[1])) throw Error('Duplicate game alias');
    aliases.set(match[1], match[2].split('|').map(field => field.trim()));
  }
  if (aliases.has('$fs_root$')) throw Error('Unexpected game root alias');
  for (const [name, parent, leaf] of [['$app_data_root$', '$fs_root$', 'appdata'],
    ['$game_data$', '$fs_root$', 'gamedata'], ['$game_scripts$', '$game_data$', 'scripts']]) {
    const fields = aliases.get(name);
    if (fields?.[2] !== parent || fields?.[3]?.replace(/[\\/]$/, '') !== leaf) throw Error('Expected stock disposable game aliases');
  }
  const scripts = directory(join(directory(join(root, 'gamedata')), 'scripts'));
  const mailbox = join(root, 'appdata', 'zonem');
  if (entry(join(root, 'appdata'))) directory(join(root, 'appdata'));
  if (entry(mailbox)) {
    directory(mailbox);
    if (['test.flag', 'replica.txt'].some(name => entry(join(mailbox, name)))) throw Error('Stage before launching the clients');
  }
  const target = join(scripts, 'zonem_npc_reaction_live.script');
  const contents = readFileSync(script, 'utf8');
  writeFileSync(target, contents, { flag: 'wx' });
  return () => removeOwned(join(directory(scripts), 'zonem_npc_reaction_live.script'), contents);
}

const validIds = ids => Array.isArray(ids) && ids.length >= 1 && ids.length <= 4 &&
  ids.every(id => typeof id === 'string' && idPattern.test(id)) && new Set(ids).size === ids.length;

export function armNpcReactionLive(mailbox, { disposable, ids, waitForSession = false, previousGeneration } = {}) {
  if (disposable !== true || !validIds(ids)) throw Error('Expected a disposable mailbox and one to four distinct NPC IDs');
  const root = directory(resolve(mailbox));
  const generation = bounded(join(root, 'scene.txt'), 65536)?.split(/\s/, 1)[0];
  if (generation === previousGeneration || !generationPattern.test(generation) || bounded(join(root, 'test.flag'), 1024) === undefined ||
      bounded(join(root, 'replica.txt'), 16)?.trim() !== 'client' || bounded(join(root, 'link.txt'), 16)?.trim() !== 'online') {
    if (waitForSession) return;
    throw Error('Wait for the disposable replica client to connect');
  }
  const run = randomBytes(16).toString('hex');
  const scope = { run, generation, ids: [...ids] };
  const flag = join(root, flagName);
  const contents = [protocol, run, generation, ...ids].join(' ') + '\n';
  const trace = () => join(directory(root), `npc-reaction-live-${run}.txt`);
  writeFileSync(flag, contents, { flag: 'wx' });
  return {
    generation,
    read: () => ({ ...scope, ids: [...scope.ids], frames: parseNpcReactionTrace(bounded(trace(), maxTrace) ?? '', scope) }),
    close: () => removeOwned(join(directory(root), flagName), contents),
  };
}

function parseSample(line, ids) {
  const [id, kind, health, counter, clip, duration, phase, ...numbers] = line.split(' ');
  if (!ids.includes(id) || !['s', 'm'].includes(kind) || !phases.has(phase) || numbers.length !== 13 ||
      !/^\d\.\d{6}$/.test(health) || !/^\d{1,8}$/.test(duration) ||
      !(counter === '-' && clip === '-' && duration === '0' || /^\d{1,14}$/.test(counter) && /^[a-z0-9_]{1,64}$/.test(clip))) {
    throw Error('Invalid NPC reaction sample');
  }
  const numeric = values => {
    if (!values.every(value => /^-?\d{1,8}\.\d{6}$/.test(value))) throw Error('Invalid NPC pose');
    return values.map(Number);
  };
  const position = numeric(numbers.slice(0, 3));
  const [up] = numeric(numbers.slice(3, 4));
  const joints = [4, 7, 10].map(index => {
    const values = numbers.slice(index, index + 3);
    return values.every(value => value === '-') ? null : numeric(values);
  });
  const hp = Number(health);
  if (hp > 1 || Math.abs(up) > 1 || ((phase === 'dying' || phase === 'dead') !== (hp === 0))) throw Error('Invalid NPC reaction pose');
  return { id, kind, hp, serial: counter === '-' ? null : Number(counter), clip, duration: Number(duration), phase, position, up, joints };
}

export function parseNpcReactionTrace(text, { run, generation, ids }) {
  if (!runPattern.test(run) || !generationPattern.test(generation) || !validIds(ids) || text.length > maxTrace) throw Error('Invalid NPC reaction scope');
  const frames = [];
  const chunks = text.split('\nEND\n');
  chunks.pop(); // The game can be writing its last sample while Node is polling.
  for (const chunk of chunks) {
    const [header, ...lines] = chunk.split('\n');
    const fields = header.split(' ');
    const [version, nonce, epoch, sequence, clock] = fields;
    const now = Number(clock);
    if (fields.length !== 5 || version !== protocol || nonce !== run || epoch !== generation ||
        String(frames.length + 1) !== sequence || !/^\d{1,10}$/.test(clock) ||
        (frames.length && now <= frames.at(-1).now) || lines.length > ids.length || frames.length >= 1024) {
      throw Error('Invalid or stale NPC reaction frame');
    }
    const rows = lines.map(line => parseSample(line, ids));
    if (new Set(rows.map(row => row.id)).size !== rows.length) throw Error('Duplicate NPC reaction sample');
    frames.push({ now, rows });
  }
  return frames;
}

const distance = (a, b) => Math.hypot(...a.map((value, index) => value - b[index]));
const displacement = (a, b) => Math.max(0, ...a.joints.map((joint, index) =>
  joint && b.joints[index] ? distance(joint, b.joints[index]) : 0));

function clipMatches(event, sample) {
  if (event === 'death') return sample.clip === (sample.kind === 's' ? 'norm_death_0' : 'death_init');
  if (event === 'hit') return sample.kind === 's' ? sample.clip === 'norm_critical_hit_torso_0' : /^critical_hit_(?:head|torso)_0$/.test(sample.clip);
  return sample.kind === 's' ? /^norm_torso_[1-9]\d*_attack_0$/.test(sample.clip) : /^(?:stand|jump)_attack_0$/.test(sample.clip);
}

function observe(client, target, expected) {
  const track = client.frames.flatMap((frame, frameIndex) =>
    frame.rows.filter(row => row.id === target.id).map(row => ({ ...row, now: frame.now, frameIndex })));
  const matches = row => row.kind === target.kind && row.serial === expected.serial && row.duration > 0 && clipMatches(target.event, row);
  const death = target.event === 'death';
  const dyingImpact = row => death && target.kind === 'm' && row.kind === 'm' && row.phase === 'dying' &&
    row.serial === expected.serial && row.duration > 0 && /^critical_hit_(?:head|torso)_0$/.test(row.clip);
  const activeSample = row => dyingImpact(row) || (matches(row) && row.phase === (death ? 'dying' : 'hit'));
  const start = track.findIndex(activeSample);
  const baseline = track.slice(0, Math.max(0, start)).findLast(row =>
    row.kind === target.kind && row.hp > 0 && !matches(row) && track[start].now - row.now <= 650);
  if (!baseline || start < 0) return;
  const active = [];
  let index = start;
  while (index < track.length && activeSample(track[index])) active.push(track[index++]);
  const end = track[index];
  if (!end || !matches(end) || active.some(row => row.clip !== active[0].clip) ||
      (active[0].clip !== end.clip && !dyingImpact(active[0]))) return;
  const timed = active.filter(row => row.now - active[0].now < active[0].duration);
  const jointMeters = Math.max(...timed.map(row => displacement(baseline, row)));
  const activeJointMeters = Math.max(...timed.map(row => displacement(timed[0], row)));
  if (death) {
    if (dyingImpact(active[0]) && (timed.length < 2 || activeJointMeters < 0.012)) return;
    const settled = track.slice(index);
    if (active.some(row => row.hp !== 0) || Math.abs(baseline.up) < 0.7 || settled.length < 2 || settled.at(-1).now - end.now < 33 ||
        settled.length !== client.frames.length - end.frameIndex ||
        !settled.every(row => matches(row) && row.clip === end.clip && row.hp === 0 && row.phase === 'dead' && Math.abs(row.up) <= 0.25)) return;
  } else if (active.some(row => row.hp === 0) || end.hp === 0 || !gait.has(end.phase) || timed.length < 2 || activeJointMeters < 0.012) return;
  return { clip: end.clip, activeClip: active[0].clip, baselineUp: baseline.up, observedUp: end.up, activeSamples: timed.length,
    jointMeters, activeJointMeters, terminalPosition: end.position };
}

function hostEvent(hostFrames, target) {
  const counter = target.event === 'attack' ? 'attack' : 'impact';
  for (let index = 1; index < hostFrames.length; index++) {
    const before = hostFrames[index - 1].find(row => row.id === target.id && row.kind === target.kind);
    const after = hostFrames[index].find(row => row.id === target.id && row.kind === target.kind);
    if (!(before?.hp > 0) || !after) continue;
    const serial = after[counter] ?? 0;
    if (!Number.isSafeInteger(serial) || serial < 0) continue;
    const occurred = target.event === 'death' ? after.hp === 0 : after.hp > 0 && serial > (before[counter] ?? 0);
    if (occurred && (target.serial === undefined || serial === target.serial)) return { serial, index };
  }
}

// hostFrames are consecutive snapshots supplied by the trusted paired test
// harness, including the living baseline before any deliberate action.
export function verifyNpcReactionLive({ hostFrames, clients, expected, sameFrameDeaths = false }) {
  if (!Array.isArray(clients) || clients.length !== 2 || clients[0].run === clients[1].run || clients[0].generation === clients[1].generation ||
      !validIds(expected?.map(row => row.id)) || expected.some(row => !['m', 's'].includes(row.kind) || !['hit', 'attack', 'death'].includes(row.event))) {
    throw Error('Expected two independent captures and one event per NPC');
  }
  const events = expected.map(target => {
    const host = hostEvent(hostFrames, target);
    const observed = clients.map(client => host && observe(client, target, host));
    return { ...target, host, observed, pass: observed.every(Boolean) && observed[0].clip === observed[1].clip && observed[0].activeClip === observed[1].activeClip };
  });
  const deaths = events.filter(event => event.event === 'death');
  const simultaneous = deaths.length >= 2 && deaths.every(event => event.host && event.host.index === deaths[0].host.index);
  return { pass: events.every(event => event.pass) && (!sameFrameDeaths || simultaneous), sameHostFrameDeaths: simultaneous, events };
}
