import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { trace } from '../src/simulation.mjs';
import { stageShotObserver } from './shot-revision-live.mjs';
import { nativeHistoryBytes, shotRevisionEvidenceContext } from './shot-revision-probe.mjs';

const maxRoots = 112;
const maxActions = 5;
const maxSideband = 60000;
const maxNativeExport = 4608 + nativeHistoryBytes + maxSideband;
const positive = n => Number.isSafeInteger(n) && n > 0 && n <= 2147483647;
const timeValue = n => Number.isSafeInteger(n) && n >= 0 && n <= 4294967295;
const digits = /^\d{1,10}$/;
const tokenPattern = /^[a-f0-9]{32}$/;
const idPattern = /^[a-zA-Z0-9_-]{1,64}$/;
const coordinate = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/;
const samePair = (a, b) => a?.length === 2 && b?.length === 2 && a[0] === b[0] && a[1] === b[1];

function replaceOne(source, before, after) {
  const index = source.indexOf(before);
  if (index < 0 || source.indexOf(before, index + before.length) >= 0) throw Error('Private shot renderer overlay anchor changed');
  return source.slice(0, index) + after + source.slice(index + before.length);
}

export function buildShotRenderOverlay(lua) {
  const helper = readFileSync(new URL('./shot-render-observer.script', import.meta.url), 'utf8');
  const edits = [
    ['local scene_key, scene_seq, scene_serial, scene_last, scene_actions, won, sound_seen',
      helper + '\nlocal scene_key, scene_seq, scene_serial, scene_last, scene_actions, won, sound_seen'],
    ['    revision_probe.reset()', '    revision_probe.reset()\n    render_shot_probe.reset()'],
    ['    revision_probe.apply(data)', '    revision_probe.apply(data)\n    pcall(render_shot_probe.applied,data,rows,now)'],
    ['        revision_probe.append(lines,scene_actions)',
      '        revision_probe.append(lines,scene_actions)\n        render_shot_probe.append(lines,scene_actions)'],
    ['        if not ok then render_error = tostring(err) end\n    end',
      '        if ok then pcall(render_shot_probe.frame,now) else render_error = tostring(err) end\n    end'],
    ['                scene_actions.new_shot=true\n            end)',
      '                scene_actions.new_shot=true\n                local action=scene_actions[#scene_actions]\n                local observed,readback=pcall(render_shot_probe.capture,seq,action.revision_probe)\n                if observed then action.render_shot=readback end\n            end)'],
  ];
  return edits.reduce((source, [before, after]) => replaceOne(source, before, after), lua.replaceAll('\r\n', '\n'));
}

const stripRender = text => text.replace(/^zr[tp](?: [^\n]*)?\n/gm, '');

function parseHeader(fields) {
  const [seq, older, olderToken, newer, newerToken, olderAt, newerAt, callbackAt, callbackFrame,
    updateAt, updateFrame, repeats, count] = fields;
  if (fields.length !== 13 || ![seq, older, newer, olderAt, newerAt, callbackAt, callbackFrame,
    updateAt, updateFrame, repeats, count].every(n => digits.test(n))) return;
  const revisions = [+older, +newer], tokens = [olderToken, newerToken];
  if (!positive(+seq) || !revisions.every(positive) || revisions[0] >= revisions[1] || !tokens.every(n => tokenPattern.test(n)) ||
    tokens[0] === tokens[1] || ![olderAt, newerAt, callbackAt, callbackFrame, updateAt, updateFrame].every(n => timeValue(+n)) ||
    +newerAt < +olderAt || +callbackAt < +newerAt || +callbackAt - +newerAt > 350 || +callbackAt - +olderAt > 650 ||
    +callbackAt < +updateAt || +callbackFrame < +updateFrame || +callbackAt - +updateAt > 350 ||
    +repeats > 1000 || +count > maxRoots) return;
  return { seq: +seq, revisions, tokens, count: +count, publicTiming: {
    revisionsAppliedApartMs: +newerAt - +olderAt, latestApplyToCallbackMs: +callbackAt - +newerAt,
    rendererUpdateToCallbackMs: +callbackAt - +updateAt, framesSinceRendererUpdate: +callbackFrame - +updateFrame,
    callbackFrame: +callbackFrame, callbackGameTimeMs: +callbackAt, repeatedLatestApplications: +repeats,
  }, roots: new Map() };
}

export function parseShotRenderReadback(text, message, connection) {
  if (typeof text !== 'string' || text.length > maxNativeExport || !text.endsWith('\nEND\n') ||
      !positive(message?.seq) || !Array.isArray(message.actions) || !/^[a-f0-9-]{32,36}$/.test(connection ?? '')) return;
  const [header, ...lines] = text.slice(0, -5).split('\n');
  const [key, seq] = header.split(' ');
  if (key !== connection || !digits.test(seq) || +seq !== message.seq) return;
  const shots = new Map(), actions = new Set();
  for (const action of message.actions) {
    if (action?.type !== 'shot') continue;
    if (!positive(action.seq) || actions.has(action.seq) || actions.size === maxActions) return;
    actions.add(action.seq);
  }
  let current;
  for (const line of lines) {
    if (!/^zr[tp](?: |$)/.test(line)) continue;
    const [tag, ...fields] = line.split(' ');
    if (tag === 'zrt') {
      if (current && current.roots.size !== current.count) return;
      current = parseHeader(fields);
      if (!current || !actions.has(current.seq) || shots.has(current.seq)) return;
      current.signature = line;
      shots.set(current.seq, current);
    } else {
      const [shot, id, ...xyz] = fields;
      if (!current || !digits.test(shot) || +shot !== current.seq || !idPattern.test(id ?? '') ||
          xyz.length !== 3 || !xyz.every(n => coordinate.test(n) && n.length <= 22 && Math.abs(Number(n)) <= 100000) ||
          current.roots.has(id) || current.roots.size === current.count) return;
      const [x, y, z] = xyz.map(Number);
      current.roots.set(id, { x, y, z });
      current.signature += '\n' + line;
    }
  }
  if (current && current.roots.size !== current.count) return;
  return shots;
}

const trim = (map, maximum) => {
  while (map.size > maximum) map.delete(map.keys().next().value);
};

export function observeShotRender(base) {
  const observations = new Map();
  let generation, prepared;
  const client = {
    ...base.client,
    strip(text) { return base.client.strip(stripRender(text)); },
    decorate(stock, scene, key) {
      const text = base.client.decorate(stock, scene, key);
      prepared = text !== stock ? { scene, key, text } : undefined;
      return text;
    },
    published(scene, key, at, text) {
      base.client.published(scene, key, at, text);
      const expected = prepared;
      prepared = undefined;
      if (!expected || expected.scene !== scene || expected.key !== key || expected.text !== text) return;
      const [rev, token] = scene?.shotReceipt ?? [];
      if (!positive(rev) || !tokenPattern.test(token ?? '') || !Number.isFinite(at) ||
          !text?.includes('\nzr ' + rev + ' ' + token + '\n')) return;
      if (generation?.key !== key) {
        const epoch = base.diagnostics().at(-1)?.epoch;
        if (!positive(epoch)) return;
        generation = { key, epoch, published: new Map(), lastNative: 0, lastShot: 0 };
      }
      const old = generation.published.get(rev);
      if (!old) generation.published.set(rev, token);
      trim(generation.published, 32);
    },
    observe(text, message, key, startedAt) {
      base.client.observe(stripRender(text), message, key, startedAt);
      if (generation?.key !== key || !positive(message?.seq) || message.seq <= generation.lastNative) return;
      generation.lastNative = message.seq;
      if (!Array.isArray(message.actions) || !message.actions.some(action => action?.type === 'shot')) return;
      const shots = parseShotRenderReadback(text, message, key);
      for (const action of message.actions.slice(0, 6)) {
        if (action?.type !== 'shot' || !positive(action.seq)) continue;
        const id = generation.epoch + ':' + action.seq;
        const old = observations.get(id);
        const sample = shots?.get(action.seq);
        if (old) {
          if (old.sample && sample?.signature !== old.sample.signature)
            observations.set(id, { reason: 'readback-changed-after-first-export' });
          continue;
        }
        if (action.seq <= generation.lastShot) continue;
        generation.lastShot = action.seq;
        const bound = sample?.revisions.every((rev, i) => generation.published.get(rev) === sample.tokens[i]);
        const reason = shots === undefined ? 'invalid-native-readback' : !sample ? 'missing-native-readback' :
          !bound ? 'readback-receipt-unbound' : undefined;
        observations.set(id, reason ? { reason } : { sample });
        trim(observations, 48);
      }
    },
  };
  return {
    client,
    compare(sampled) {
      return {
        model: 'native-attachment-root-at-weapon-callback',
        callbacks: Array.from(observations, ([key, observation]) => {
          const [epoch, seq] = key.split(':').map(Number);
          return { epoch, seq, ...(observation.sample ? { observedRoots: observation.sample.roots.size } : { reason: observation.reason }) };
        }),
        results: base.evaluationEvidence().map(evidence => compareReadback(evidence, observations, sampled.results)),
      };
    },
  };
}

function verifiedLifetime(id, frames, ingressRows) {
  if (id === null) return true;
  const rows = [frames[0].rows, frames[1].rows, ingressRows].map(rows => rows.find(row => row.id === id));
  const [first] = rows;
  return !!first && Number.isSafeInteger(first.lifetime) && rows.every(row => row && row.hp > 0 &&
    row.lifetime === first.lifetime && row.kind === first.kind && row.model === first.model && row.section === first.section);
}

function compareReadback(evidence, observations, sampled) {
  const context = shotRevisionEvidenceContext(evidence);
  if (!context) throw Error('Expected trusted in-process shot evaluation evidence');
  const { epoch, seq, frames, pose, ray, ingressRows, originalTarget } = evidence;
  const revisions = frames.map(frame => frame.revision);
  const report = { epoch, seq, revisions };
  const withheld = (reason, detail) => ({ ...report, comparison: 'withheld', reason, ...detail });
  const observation = observations.get(epoch + ':' + seq);
  if (!observation?.sample) return withheld(observation?.reason ?? 'missing-native-readback');
  const { roots, publicTiming, revisions: observedRevisions } = observation.sample;
  if (!samePair(revisions, observedRevisions)) return withheld('readback-revision-pair-mismatch');
  const latest = frames[1].rows.filter(row => row.hp > 0);
  const measurement = { observedRoots: roots.size, expectedRoots: latest.length, timing: publicTiming };
  if (latest.length !== roots.size || !latest.every(row => roots.has(row.id))) return withheld('incomplete-live-roots', measurement);
  const geometry = context.geometry;
  if (!geometry) return withheld('geometry-unavailable', measurement);
  const ingressTarget = trace(pose, ray, ingressRows, geometry)?.id ?? null;
  if (ingressTarget !== originalTarget) return withheld('ingress-trace-disagreement', measurement);
  const rows = latest.map(row => ({ ...row, ...roots.get(row.id) }));
  const unobstructed = trace(pose, ray, rows)?.id ?? null;
  const covered = trace(pose, ray, rows, geometry)?.id ?? null;
  if (![originalTarget, unobstructed, covered].every(id => verifiedLifetime(id, frames, ingressRows)))
    return withheld('unverified-target-lifetime', measurement);
  const offset = row => {
    const root = roots.get(row.id);
    return Math.hypot(root.x - row.x, root.y - row.y, root.z - row.z);
  };
  const original = latest.find(row => row.id === originalTarget);
  const replay = sampled.find(row => row.epoch === epoch && row.seq === seq && samePair(row.revisions, revisions));
  const replayReviewable = replay?.candidates?.length && replay.withheld.every(reason =>
    reason === 'ambiguous-samples' || reason === 'static-obstruction');
  return {
    ...report, ...measurement,
    comparison: covered === originalTarget ? 'agree' : 'disagree',
    matchedSampledCandidate: replayReviewable ? replay.candidates.some(({ target }) => target === covered) : null,
    sampleCandidateCount: replay?.candidates?.length ?? 0,
    staticObstructionChangedSelection: unobstructed !== covered,
    greatestOffsetFromLatestMeters: Math.max(0, ...latest.map(offset)),
    originalTargetOffsetFromLatestMeters: original ? offset(original) : null,
  };
}

function readPrivateScript(path) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile() || info.nlink !== 1 || info.size > 256 * 1024) throw Error('Expected a private regular client script');
  return readFileSync(path, 'utf8');
}

export function stageShotRenderObserver(options) {
  if (options?.disposable !== true || options.evaluation !== true) throw Error('Expected a disposable shot evaluation trial');
  const trial = stageShotObserver({ ...options, nativeHistory: true });
  const lua = 'gamedata/scripts/zonem.script';
  const payload = join(trial.out, 'payload/client', lua), installed = join(trial.out, 'Game', lua);
  const original = readPrivateScript(payload), gameScript = readPrivateScript(installed);
  if (!original || (gameScript !== undefined && gameScript !== original)) throw Error('Expected matching staged client overlays');
  const observed = buildShotRenderOverlay(original);
  writeFileSync(payload, observed);
  if (gameScript !== undefined) writeFileSync(installed, observed);
  const observation = observeShotRender(trial.observer);
  return {
    ...trial, observer: { ...trial.observer, client: observation.client },
    async evaluate() {
      const sampled = await trial.evaluate();
      return { ...sampled, renderReadback: observation.compare(sampled) };
    },
  };
}
