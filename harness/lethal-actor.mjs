import { randomBytes } from 'node:crypto';
import { constants, copyFileSync, cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync,
  unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { provisionWorker } from '../dedicated/worker.mjs';

const protocol = 'ZM_LETHAL_ACTOR_1';
const noncePattern = /^[0-9a-f]{32}$/;
const generationPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const helper = new URL('./lethal-actor.script', import.meta.url);
const mailboxFile = 'lethal-actor-live.txt';
const maxReceipt = 512;
const statuses = new Set(['queued', 'before-hit', 'hit', 'knockout', 'callback-blocked', 'protected',
  'spawn-grace', 'missing-bone', 'submit-error', 'scope-changed', 'no-knockout', 'no-native-hit']);

function replaceOne(text, anchor, replacement) {
  if (text.split(anchor).length !== 2) throw Error('Lethal actor overlay anchor changed: ' + anchor);
  return text.replace(anchor, () => replacement);
}

export function buildLethalActorOverlay(source, nonce) {
  if (!noncePattern.test(nonce ?? '')) throw Error('Expected a private lethal actor stage nonce');
  const runtime = readFileSync(helper, 'utf8').replace('__ZONE_M_LETHAL_NONCE__', nonce);
  let staged = replaceOne(source, 'local function before_death(_,flags)', `${runtime}\nlocal function before_death(_,flags)`);
  staged = replaceOne(staged, "elseif command == 'downplayer' then bind_stalker_ext.actor_on_before_death(nil,db.actor:id())",
    "elseif command == 'downplayer' then lethal_actor.fire(ack)");
  return replaceOne(staged, "RegisterScriptCallback('actor_on_before_death',before_death)", `RegisterScriptCallback('actor_on_before_hit',function(...) pcall(lethal_actor.before_hit,...) end)
            RegisterScriptCallback('actor_on_hit_callback',function(...) pcall(lethal_actor.on_hit,...) end)
            RegisterScriptCallback('actor_on_update',function() pcall(lethal_actor.poll) end)
            RegisterScriptCallback('actor_on_before_death',function(who,flags)
                local observed,serial=pcall(lethal_actor.before_death,who)
                before_death(who,flags)
                if observed and serial then pcall(lethal_actor.after_death,serial,flags) end
            end)`);
}

const entry = (path) => lstatSync(path, { throwIfNoEntry: false });
function physical(path) {
  if (!entry(path)?.isDirectory() || realpathSync(path) !== path) throw Error('Expected a physical disposable directory');
  return path;
}

function readBounded(path, limit) {
  const stat = entry(path);
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw Error('Invalid private lethal actor file');
  const text = readFileSync(path, 'utf8');
  if (Buffer.byteLength(text) <= limit) return text;
}

function integer(text, min, max = Number.MAX_SAFE_INTEGER) {
  return /^\d+$/.test(text ?? '') && Number.isSafeInteger(+text) && +text >= min && +text <= max;
}

function scalar(text, min, max) {
  return /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(text ?? '') && Number.isFinite(+text) && +text >= min && +text <= max;
}

export function parseLethalActorReceipt(raw, { nonce, generation } = {}) {
  if (typeof raw !== 'string' || !raw.endsWith('\nEND\n')) return;
  if (Buffer.byteLength(raw) > maxReceipt || !noncePattern.test(nonce ?? '') || !generationPattern.test(generation ?? ''))
    throw Error('Invalid lethal actor receipt');
  const [header, summary, ...events] = raw.slice(0, -5).split('\n');
  const [state, command, actor, queued, hp, extra] = summary?.split(' ') ?? [];
  if (header !== `${protocol} ${nonce} ${generation}` || extra !== undefined || !statuses.has(state) ||
      !integer(command, 1) || !integer(actor, 0, 65534) || !integer(queued, 0) || !scalar(hp, 0.000001, 1))
    throw Error('Invalid lethal actor receipt scope or submission');
  const result = { generation, state, command: +command, actor: +actor, submittedAt: +queued, initialHp: +hp, verified: false };
  const names = ['before-hit', 'hit', 'before-death', 'down'];
  for (const [index, line] of events.entries()) {
    const [kind, timestamp, value, sequence, extraField] = line.split(' ');
    if (kind !== names[index] || !integer(timestamp, +queued, +queued + 1500) ||
        (index > 0 && +timestamp !== result.beforeHitAt) || extraField !== undefined ||
        (kind === 'before-hit' && value !== undefined) || (kind !== 'down' && sequence !== undefined))
      throw Error('Invalid lethal actor callback sequence');
    if (kind === 'before-hit') result.beforeHitAt = +timestamp;
    else if (kind === 'hit' && scalar(value, 0.000001, 10)) result.hit = { at: +timestamp, power: +value };
    else if (kind === 'before-death' && scalar(value, -1000, 0)) result.beforeDeath = { at: +timestamp, hp: +value };
    else if (kind === 'down' && scalar(value, 0.049, 0.051) && integer(sequence, 1, 10000000))
      result.down = { at: +timestamp, hp: +value, seq: +sequence };
    else throw Error('Invalid lethal actor callback evidence');
  }
  const expected = { queued: 0, 'before-hit': 1, hit: 2, 'callback-blocked': 3, knockout: 4,
    protected: 0, 'spawn-grace': 0, 'missing-bone': 0, 'no-knockout': 2 }[state];
  if (expected !== undefined && events.length !== expected) throw Error('Incomplete lethal actor callback evidence');
  result.verified = state === 'knockout';
  return result;
}

// Clone only the launcher payload and cold Game. The clone is kept as a
// disposable report artifact. No account, profile, invite or appdata is copied.
export function stageLethalActor({ disposable, source, report } = {}) {
  if (disposable !== true) throw Error('Lethal actor staging requires an explicit disposable playtest');
  if (typeof source !== 'string' || !source || typeof report !== 'string' || !report)
    throw Error('Expected a stopped source and a private report directory');
  const base = physical(resolve(source));
  const game = physical(join(base, 'Game'));
  if (entry(join(game, 'appdata', 'zonem')) || entry(join(game, '.zonem-host.lock')))
    throw Error('Expected a stopped source without a ZoneM mailbox');
  const out = join(physical(resolve(report)), 'lethal-actor-client');
  const separation = relative(base, out);
  if (!separation || !(isAbsolute(separation) || separation.startsWith('..' + sep)))
    throw Error('Use a separate private report directory');
  const payload = physical(join(base, 'payload'));
  const scriptDir = physical(join(physical(join(game, 'gamedata')), 'scripts'));
  const payloadScripts = physical(join(physical(join(physical(join(payload, 'client')), 'gamedata')), 'scripts'));
  const scripts = readdirSync(payloadScripts).filter((name) => /^zonem\w*\.script$/.test(name) && entry(join(scriptDir, name)));
  if (!scripts.includes('zonem.script')) throw Error('Missing the stopped source ZoneM client script');
  for (const name of scripts) {
    if (readBounded(join(scriptDir, name), 512 * 1024) !== readBounded(join(payloadScripts, name), 512 * 1024))
      throw Error('The source Game and launcher payload disagree');
  }
  const nonce = randomBytes(16).toString('hex');
  const staged = buildLethalActorOverlay(readBounded(join(scriptDir, 'zonem.script'), 512 * 1024), nonce);
  mkdirSync(out);
  cpSync(payload, join(out, 'payload'), { recursive: true, force: false, errorOnExist: true, filter(path) {
    const stat = lstatSync(path);
    if (!stat.isDirectory() && !stat.isFile()) throw Error('Unexpected link or special payload file');
    return true;
  } });
  for (const file of ['controller.mjs', 'node.exe']) {
    const from = join(base, file);
    if (!entry(from)?.isFile()) throw Error('Expected a regular launcher file');
    copyFileSync(from, join(out, file), constants.COPYFILE_EXCL);
  }
  const copy = provisionWorker(game, join(out, 'Game'));
  const installed = join(copy, 'gamedata', 'scripts');
  mkdirSync(installed, { recursive: true });
  for (const name of scripts) {
    if (name !== 'zonem.script') copyFileSync(join(payloadScripts, name), join(installed, name), constants.COPYFILE_EXCL);
  }
  writeFileSync(join(installed, 'zonem.script'), staged, { flag: 'wx' });
  writeFileSync(join(out, 'payload/client/gamedata/scripts/zonem.script'), staged);

  let armed = false;
  return { out, arm() {
    if (armed) throw Error('The disposable lethal actor probe is single use');
    const mailbox = () => physical(join(physical(join(copy, 'appdata')), 'zonem'));
    const dir = mailbox();
    const scene = readBounded(join(dir, 'scene.txt'), 65536);
    const generation = scene?.split(' ', 1)[0];
    if (!scene?.endsWith('\nEND\n') || !generationPattern.test(generation ?? '') ||
        readBounded(join(dir, 'test.flag'), 1024) === undefined || readBounded(join(dir, 'replica.txt'), 16) !== 'client' ||
        readBounded(join(dir, 'link.txt'), 16) !== 'online' || entry(join(dir, mailboxFile)))
      throw Error('Wait for the copied disposable replica to be online');
    const name = 'lethal-actor-live.flag';
    const flag = `${protocol} ${nonce} ${generation}\n`;
    writeFileSync(join(dir, name), flag, { flag: 'wx' });
    armed = true;
    return { generation, read() {
      const file = join(mailbox(), mailboxFile);
      try {
        return parseLethalActorReceipt(readBounded(file, maxReceipt), { nonce, generation });
      } catch (error) {
        if (!['ENOENT', 'EBUSY', 'EPERM'].includes(error.code)) throw error;
      }
    }, close() {
      const file = join(mailbox(), name);
      const actual = readBounded(file, 128);
      if (actual === undefined) return;
      if (actual !== flag) throw Error('The lethal actor stage marker changed');
      unlinkSync(file);
    } };
  } };
}
