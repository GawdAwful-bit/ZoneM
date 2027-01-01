import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

const maxRevisions = 32;
const maxActions = 6;
const maxEvidenceAge = 650;
const maxFireWindow = 350;
const maxEvaluations = 8;
const maxDiagnosticGenerations = 8;
const maxNativeHistory = 8;
export const nativeHistoryBytes = 1536;
const tokenPattern = /^[a-f0-9]{32}$/;
const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647;
const paths = ['src/server.mjs', 'client/bridge.mjs', 'client/gamedata/scripts/zonem.script'];
const evaluationPaths = ['src/scene.mjs', 'src/simulation.mjs', 'src/zones.mjs'];
const trustedGeometry = new WeakMap();

export function shotRevisionEvidenceContext(evidence) {
  return trustedGeometry.get(evidence);
}

function replaceOne(source, before, after) {
  const at = source.indexOf(before);
  if (at < 0 || source.indexOf(before, at + before.length) >= 0) throw Error(`Revision probe anchor changed: ${before.split('\n')[0]}`);
  return source.slice(0, at) + after + source.slice(at + before.length);
}

export function buildShotRevisionOverlays({ server, bridge, lua, nativeHistory = false }) {
  const helper = readFileSync(new URL('./shot-revision-probe.script', import.meta.url), 'utf8');
  const edits = [
    ['  zones, rotation, adminItems, stashPlacement, training,', '  zones, rotation, adminItems, stashPlacement, training, shotRevisionProbe,'],
    ['          send(scenePacket(player,frame));', `          const packet = scenePacket(player,frame);
          send(shotRevisionProbe?.scene(player, packet, frame, m) ?? packet);`],
  ];
  const bridgeEdits = [
    ['export function startBridge(directory, config, { onEvent = () => {}, onError = console.error, stash } = {}) {',
      'export function startBridge(directory, config, { onEvent = () => {}, onError = console.error, stash, shotRevisionProbe } = {}) {'],
    ['      scene = msg;', '      scene = msg;\n      shotRevisionProbe?.received?.(msg, connection);'],
    ['    const text = writeScene(scene, connection, grants, pending, vitals, pm, kits,\n      activeStash ? stash.rows() : undefined);',
      `    const stockScene = writeScene(scene, connection, grants, pending, vitals, pm, kits,
      activeStash ? stash.rows() : undefined);
    const text = shotRevisionProbe?.decorate(stockScene, scene, connection) ?? stockScene;`],
    ["      renameSync(path + '.tmp', path);\n      lastScene = text;", `      const publishStartedAt = shotRevisionProbe?.stamp();
      renameSync(path + '.tmp', path);
      shotRevisionProbe?.published(scene, connection, publishStartedAt, text);
      lastScene = text;`],
    ["    let input;\n    try {\n      input = readFileSync(join(directory, 'native.txt'), 'utf8');", `    let input;
    const readStartedAt = shotRevisionProbe?.stamp();
    try {
      input = readFileSync(join(directory, 'native.txt'), 'utf8');`],
    ['    const message = readScene(input, connection);\n    if (!message || message.seq === nativeSeq) return;',
      `    const stockInput = shotRevisionProbe?.strip(input) ?? input;
    const message = readScene(stockInput, connection);
    if (message) shotRevisionProbe?.observe(input, message, connection, readStartedAt);
    if (!message || message.seq === nativeSeq) return;`],
    ['    if (activeStash) stash.attach(input, message, now, scene?.down === false);',
      '    if (activeStash) stash.attach(stockInput, message, now, scene?.down === false);'],
  ];
  const luaEdits = [
    ['local scene_key, scene_seq, scene_serial, scene_last, scene_actions, won, sound_seen',
      `${helper}\nlocal scene_key, scene_seq, scene_serial, scene_last, scene_actions, won, sound_seen`],
    ['    scene_key,scene_seq,scene_serial,scene_last,scene_actions,won,sound_seen=nil,0,0,nil,{},{},{}',
      `    revision_probe.reset()
    scene_key,scene_seq,scene_serial,scene_last,scene_actions,won,sound_seen=nil,0,0,nil,{},{},{}`],
    ['    zonem_render.accept_population(rows,now)\n',
      `    zonem_render.accept_population(rows,now)
    revision_probe.apply(data)\n`],
    ['        stash_view.append(lines)\n        f:write(table.concat(lines,',
      `        stash_view.append(lines)
        revision_probe.append(lines,scene_actions)
        f:write(table.concat(lines,`],
    ["                local seq=scene_action('shot',id,count)\n                if not seq then return end", `                local seq=scene_action('shot',id,count)
                if not seq then return end
                scene_actions[#scene_actions].revision_probe=revision_probe.shot(seq)`],
  ];
  if (nativeHistory) luaEdits.push([
    "        revision_probe.append(lines,scene_actions)\n        f:write(table.concat(lines,'\\n')..'\\nEND\\n'); f:close()",
    `        revision_probe.append(lines,scene_actions)
        revision_probe.history(lines)
        local written=f:write(table.concat(lines,'\\n')..'\\nEND\\n')
        local closed=f:close()
        if written and closed then revision_probe.committed(scene_seq,scene_actions) end`,
  ]);
  const apply = (source, list) => list.reduce((text, [before, after]) => replaceOne(text, before, after), source.replaceAll('\r\n', '\n'));
  return [apply(server, edits), apply(bridge, bridgeEdits), apply(lua, luaEdits)];
}

// Apply to the staged core server and matching private copies only.
export function buildShotRevisionEvaluationOverlays(sources) {
  const { server, scene, simulation, zones } = Object.fromEntries(
    Object.entries(sources).map(([key, code]) => [key, code.replaceAll('\r\n', '\n')]),
  );
  return [
    replaceOne(replaceOne(server,
      '{ visibilityRadius, maxVisible }) : undefined;',
      '{ visibilityRadius, maxVisible, observeShot: shotRevisionProbe?.capture }) : undefined;'),
    'shotRevisionProbe?.scene(player, packet, frame, m)',
    `shotRevisionProbe?.scene(player, packet, frame, m,
            () => (zones?.simulation ?? simulation)?.shotRevisionAuthority?.(player.pose, now, frame.rows))`),
    replaceOne(replaceOne(scene, '{ visibilityRadius = 150, maxVisible = 47 } = {}) {',
      '{ visibilityRadius = 150, maxVisible = 47, observeShot } = {}) {'),
    'const capture = simulation?.captureShot && ((p,a)=>simulation.captureShot(p,a,now,geometry));',
    `const capture = simulation?.captureShot && ((p,a) => {
        const contact = simulation.captureShot(p,a,now,geometry);
        observeShot?.(p,a,now,geometry,contact);
        return contact;
      });`),
    replaceOne(simulation, '    captureShot,', `    shotRevisionAuthority(pose,now,rows) {
      if (pose.level !== level || !population.ready(now)) return;
      const identities = new Map();
      for (const row of rows) {
        const live = population.get(row.id,now);
        if (live?.storyKey !== undefined && live.migrationRevision !== undefined)
          identities.set(row.id, [live.storyKey, live.migrationRevision]);
      }
      return { worker: source, identities };
    },
    captureShot,`),
    replaceOne(zones, '    captureShot(pose,...args) {', `    shotRevisionAuthority(pose,...args) {
      return at(pose?.level)?.shotRevisionAuthority?.(pose,...args);
    },
    captureShot(pose,...args) {`),
  ];
}

export function stageShotRevisionProbe(output, { evaluation = false } = {}) {
  const readSource = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
  const [server, bridge, lua] = paths.map(readSource);
  const files = buildShotRevisionOverlays({ server, bridge, lua });
  const names = paths.slice();
  if (evaluation) {
    const [scene, simulation, zones] = evaluationPaths.map(readSource);
    const [core, ...runtime] = buildShotRevisionEvaluationOverlays({ server: files[0], scene, simulation, zones });
    files[0] = core;
    files.push(...runtime);
    names.push(...evaluationPaths);
  }
  mkdirSync(output);
  for (const [index, name] of names.entries()) {
    const file = join(output, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, files[index], { flag: 'wx' });
  }
  return names;
}

function parseRecords(text, sequence, generation) {
  if (typeof text !== 'string' || text.length > 4608 || !text.endsWith('\nEND\n')) return;
  const [header, ...lines] = text.trimEnd().split('\n');
  const [key, seq] = header.split(' ');
  if (key !== generation || +seq !== sequence) return;
  const applied = [], shots = new Map();
  for (const line of lines) {
    if (line === 'zrx') return;
    if (line.startsWith('zra ')) {
      const match = /^zra (\d+) (\d+) ([a-f0-9]{32})$/.exec(line);
      if (!match || !positive(+match[1]) || !positive(+match[2]) || applied.length === 2) return;
      applied.push({ ordinal: +match[1], rev: +match[2], token: match[3] });
    }
    if (line.startsWith('zrs ')) {
      const match = /^zrs (\d+) (\d+) (\d+)$/.exec(line);
      if (!match || !match.slice(1).every((n) => positive(+n)) || shots.size === maxActions || shots.has(+match[1])) return;
      shots.set(+match[1], [+match[2], +match[3]]);
    }
  }
  if (applied.length === 1 && applied[0].ordinal !== 1) return;
  if (applied.length === 2 && (applied[1].ordinal !== applied[0].ordinal + 1 || applied[1].rev <= applied[0].rev)) return;
  return { applied, shots };
}

const stripHistory = text => text.replace(/^zrh(?: [^\n]*)?\n/gm, '');
const validNumber = n => /^\d{1,10}$/.test(n ?? '') && positive(Number(n));

function historyReceipt(text) {
  const [ordinal, rev, token, ...extra] = text.split(':');
  if (validNumber(ordinal) && validNumber(rev) && tokenPattern.test(token ?? '') && !extra.length)
    return { ordinal: +ordinal, rev: +rev, token };
}

function readNativeHistory(text, seq) {
  const exports = new Map();
  let previous = 0, size = 0;
  for (const line of text.split('\n')) {
    if (!/^zrh(?: |$)/.test(line)) continue;
    size += line.length + 1;
    const [, native, first, last, actions, ...extra] = line.split(' ');
    if (extra.length || !validNumber(native) || +native <= previous || +native >= seq ||
        exports.size === maxNativeHistory || size > nativeHistoryBytes || actions === undefined) return;
    const broken = first === 'x' && last === '-';
    const applied = [];
    if (!broken) {
      for (const field of [first, last]) {
        if (field === '-') continue;
        const row = historyReceipt(field);
        if (!row) return;
        applied.push(row);
      }
      if ((applied.length === 1 && (first !== '-' || applied[0].ordinal !== 1)) ||
          (applied.length === 2 && (applied[1].ordinal !== applied[0].ordinal + 1 || applied[1].rev <= applied[0].rev))) return;
    }
    const shots = actions === '-' ? [] : actions.split(',');
    if (shots.length > maxActions || !shots.every((n, i) => validNumber(n) && (i === 0 || +n > +shots[i - 1]))) return;
    previous = +native;
    exports.set(previous, { applied, broken, shots: shots.map(Number) });
  }
  return exports;
}

function wireShot(action) {
  if (action?.type !== 'shot' || !positive(action.seq) || typeof action.id !== 'string' || !Number.isSafeInteger(action.count) ||
      !Array.isArray(action.ray) || action.ray.length !== 6 || !action.ray.every(Number.isFinite)) return;
  return JSON.stringify([action.id, action.count, ...action.ray]);
}

function evaluationRows(rows, authority, lifetimes) {
  return Object.freeze(rows.map(({ id,x,y,z,yaw,hp,kind,section,model,target,impact,attack,held }) => {
    const identity = authority?.identities.get(id);
    let lifetime;
    if (identity && typeof identity[0] === 'string' && Number.isSafeInteger(identity[1])) {
      const [key, revision] = identity;
      let index = lifetimes.findIndex((entry) => entry.worker === authority.worker && entry.key === key && entry.revision === revision);
      if (index < 0) index = lifetimes.push({ worker: authority.worker, key, revision }) - 1;
      lifetime = index + 1;
    }
    return Object.freeze({ id,x,y,z,yaw,hp,kind,section,model,target:target || '-',impact,attack,held,lifetime });
  }));
}

// Both adapters are instantiated by the same trusted local controller. Only
// the scene receipt crosses the network. Native readback stays process-local.
export function createShotRevisionProbe({ disposable, playerId, evaluation = false, nativeHistory = false, clock = () => performance.now() } = {}) {
  if (disposable !== true || !/^[a-zA-Z0-9_-]{1,40}$/.test(playerId ?? '')) throw Error('Use an explicit disposable revision-probe character');
  if (nativeHistory && !evaluation) throw Error('Native export history requires shot evaluation');
  let scope, local, epoch = 0, generationNumber = 0;
  const findings = [];
  const evaluations = [];
  const generations = [];
  function result(value) {
    findings.push(value);
    if (findings.length > 256) findings.shift();
  }
  function trim(map) {
    while (map.size > maxRevisions) map.delete(map.keys().next().value);
  }
  function verifiedReceipt(scene) {
    const [rev, token] = Array.isArray(scene?.shotReceipt) && scene.shotReceipt.length === 2 ? scene.shotReceipt : [];
    const issued = positive(rev) && tokenPattern.test(token ?? '') && scope?.issued.get(rev);
    return issued && token === issued.token ? issued : undefined;
  }
  function generation(key) {
    if (!/^[a-f0-9-]{32,36}$/.test(key ?? '')) return;
    if (!local || local.generation !== key) {
      const diagnostic = { generation: ++generationNumber, sceneReplies: 0, missingReceipts: 0, invalidReceipts: 0,
        verifiedReceipts: 0, publications: 0, applications: 0, nativeExports: 0, nativeShots: 0,
        serverAudits: 0, acceptedPairs: 0, productionCaptures: 0, matchedCaptures: 0, comparisons: 0 };
      generations.push(diagnostic);
      if (generations.length > maxDiagnosticGenerations) generations.shift();
      local = { generation: key, published: new Map(), applied: new Map(), pending: new Map(),
        native: 0, ordinal: 0, publishOrdinal: 0, lastNativeShot: 0, diagnostic };
    }
    return local;
  }
  function breakChain(ctx, reason, detail) {
    ctx.diagnostic.firstApplicationFailure ??= { reason, ...detail };
  }
  function verifyApplications(ctx, applied, at) {
    for (const row of applied) {
      if (ctx.diagnostic.firstApplicationFailure) break;
      const old = ctx.applied.get(row.ordinal);
      if (old) {
        if (old.rev !== row.rev || old.token !== row.token)
          breakChain(ctx, 'applied-receipt-changed', { ordinal: row.ordinal, revision: row.rev });
        continue;
      }
      const entry = ctx.published.get(row.rev);
      // The first real ordinal anchors the renderer; later applications require the next publication.
      const nextPublication = ctx.ordinal ? ctx.lastAppliedPublication + 1 : undefined;
      const failure = !entry ? 'unpublished-application' : entry.token !== row.token ? 'invalid-application-receipt' :
        row.ordinal !== ctx.ordinal + 1 ? 'application-ordinal-gap' : entry.publishedAt > at ? 'application-before-publication' :
        nextPublication !== undefined && entry.publication !== nextPublication ? 'published-revision-not-applied' : undefined;
      if (failure) {
        // An authenticated scene write can be replaced before Lua samples it.
        if (evaluation && failure === 'published-revision-not-applied' && entry.publication > nextPublication) {
          ctx.afterSkipped = row.ordinal;
          ctx.diagnostic.supersededPublications = (ctx.diagnostic.supersededPublications ?? 0) +
            entry.publication - nextPublication;
        } else {
          breakChain(ctx, failure, { ordinal: row.ordinal, revision: row.rev, expectedPublication: nextPublication });
          break;
        }
      }
      if (!ctx.ordinal) {
        ctx.diagnostic.anchor = { revision: row.rev, publication: entry.publication, skippedPublications: entry.publication - 1 };
      }
      ctx.applied.set(row.ordinal, { ...entry, seenAt: at });
      ctx.ordinal = row.ordinal;
      ctx.lastAppliedPublication = entry.publication;
      ctx.diagnostic.applications++;
      trim(ctx.applied);
    }
    if (ctx.ordinal && applied.at(-1)?.ordinal !== ctx.ordinal)
      breakChain(ctx, 'missing-latest-application', { expected: ctx.ordinal });
  }
  function recoverNativeGap(ctx, text, sequence, at) {
    const count = sequence - ctx.native - 1;
    if (!nativeHistory || ctx.diagnostic.firstApplicationFailure || !scope || ctx.scope !== scope ||
        count < 1 || count > maxNativeHistory || text.length > 4608 + nativeHistoryBytes) return false;
    const history = readNativeHistory(text, sequence);
    if (!history) return false;
    const needed = Array.from({ length: count }, (_, i) => history.get(ctx.native + i + 1));
    if (needed.some(row => !row)) return false;
    for (const row of needed) {
      if (row.broken) {
        breakChain(ctx, 'native-application-reset');
        return false;
      }
      verifyApplications(ctx, row.applied, at);
      if (ctx.diagnostic.firstApplicationFailure) return false;
      for (const shot of row.shots) {
        if (shot > ctx.lastNativeShot && shot > (ctx.missedShotThrough ?? 0)) ctx.missedShotThrough = shot;
      }
    }
    // Rebuilt rows prove continuity only. Both shot endpoints must be seen directly after the gap.
    ctx.afterRecovered = ctx.ordinal;
    ctx.diagnostic.recoveredNativeExports = (ctx.diagnostic.recoveredNativeExports ?? 0) + count;
    ctx.diagnostic.lastRecoveredExport = sequence - 1;
    return true;
  }
  function saveEvaluation(action, pending, at, rows, authority) {
    const capture = pending.capture;
    if (!capture || capture.at < pending.readUntil || capture.at > at) return;
    const lifetimes = [];
    const frames = pending.frames.map((frame) => Object.freeze({
      revision: frame.rev, applied: Object.freeze([frame.publishedAt, frame.seenAt]),
      rows: evaluationRows(frame.rows, frame.authority, lifetimes),
    }));
    const evidence = Object.freeze({ epoch: scope.epoch, seq: action.seq, serverReceivedAt: capture.at,
      pose: capture.pose, ray: capture.ray, originalTarget: capture.target,
      fireWindowMs: Object.freeze([pending.fireFrom, pending.readUntil]), frames: Object.freeze(frames),
      ingressRows: evaluationRows(rows, authority, lifetimes),
    });
    trustedGeometry.set(evidence, Object.freeze({ geometry: capture.geometry }));
    evaluations.push(evidence);
    local.diagnostic.comparisons++;
    if (evaluations.length > maxEvaluations) evaluations.shift();
  }
  function auditIngress(message, at, rows, authority) {
    for (const action of (Array.isArray(message?.actions) ? message.actions : []).slice(0, maxActions)) {
      const wire = wireShot(action);
      if (!wire || action.seq <= scope.lastShot) continue;
      scope.lastShot = action.seq;
      const ctx = local?.scope === scope ? local : undefined;
      if (ctx) ctx.diagnostic.serverAudits++;
      const pending = ctx?.pending.get(action.seq);
      const reason = !pending ? 'missing-controller-evidence' : pending.reason ?? (
        pending.wire !== wire || pending.nativeSequence !== message.seq ? 'changed-intent' :
          at < pending.readUntil || at - pending.issuedFrom > maxEvidenceAge ? 'stale-or-future-evidence' : undefined);
      result({ epoch: scope.epoch, seq: action.seq, ...(reason ? { accepted: false, reason } : {
        accepted: true, revisions: pending.revisions, applications: pending.applications,
        fireWindowMs: [pending.fireFrom, pending.readUntil], nativeExportWindowMs: pending.exportWindowMs, serverReceivedAt: at,
      }) });
      if (!reason) {
        ctx.diagnostic.acceptedPairs++;
        if (evaluation) saveEvaluation(action, pending, at, rows, authority);
      }
    }
  }
  const server = {
    capture(pose, action, at, geometry, contact) {
      if (!evaluation || !scope || local?.scope !== scope || pose.id !== playerId || pose.level !== scope.level) return;
      local.diagnostic.productionCaptures++;
      const pending = local.pending.get(action.seq);
      if (!pending || pending.reason || pending.capture || pending.wire !== wireShot(action) || !Number.isFinite(at) ||
          (contact !== null && typeof contact?.authority?.target !== 'string')) return;
      const { id, level, x, y, z, yaw } = pose;
      pending.capture = {
        pose: Object.freeze({ id, level, x, y, z, yaw }), ray: Object.freeze(action.ray.slice()),
        at, geometry, target: contact?.authority.target ?? null,
      };
      local.diagnostic.matchedCaptures++;
    },
    scene(player, packet, frame, message, readAuthority) {
      if (!(player?.pose?.id === playerId && player.characterId && player.controls && positive(packet?.npcRev))) return packet;
      const at = clock();
      if (!Number.isFinite(at)) return packet;
      if (!scope || scope.player !== player || scope.level !== player.pose.level || packet.npcRev <= scope.lastRev) {
        if (packet.npcRev !== 1) { scope = undefined; return packet; }
        scope = { player, epoch: ++epoch, level: player.pose.level, issued: new Map(), lastRev: 0, lastShot: 0 };
      }
      if (packet.npcRev !== scope.lastRev + 1 || !Array.isArray(frame?.rows) || frame.rows.length > 112) {
        scope = undefined;
        return packet;
      }
      let authority;
      if (evaluation) {
        try {
          const observed = readAuthority?.();
          if (typeof observed?.worker === 'symbol' && observed.identities instanceof Map && observed.identities.size <= 112)
            authority = observed;
        } catch {
          // A missing authority sample withholds lifetime verification.
        }
      }
      auditIngress(message, at, frame.rows, authority);
      const rev = packet.npcRev, token = randomBytes(16).toString('hex');
      scope.issued.set(rev, { rev, token, issuedAt: at, authority,
        rows: Object.freeze(frame.rows.map((row) => Object.freeze({ ...row }))) });
      scope.lastRev = rev;
      trim(scope.issued);
      return { ...packet, shotReceipt: [rev, token] };
    },
  };
  const client = {
    stamp: clock,
    strip: (text) => (nativeHistory ? stripHistory(text) : text).replace(/^(?:zra [^\n]*|zrs [^\n]*|zrx)\n/gm, ''),
    received(scene, key) {
      const ctx = generation(key);
      if (!ctx) return;
      ctx.diagnostic.sceneReplies++;
      if (scene.shotReceipt === undefined) ctx.diagnostic.missingReceipts++;
      else if (!verifiedReceipt(scene)) ctx.diagnostic.invalidReceipts++;
      else ctx.diagnostic.verifiedReceipts++;
    },
    decorate(text, scene, key) {
      const ctx = generation(key);
      const issue = verifiedReceipt(scene);
      if (!ctx || !issue || !text.endsWith('\nEND\n')) return text;
      if (ctx.scope && ctx.scope !== scope) { breakChain(ctx, 'bridge-scope-changed'); return text; }
      ctx.scope = scope;
      ctx.diagnostic.epoch = scope.epoch;
      const decorated = `${text.slice(0, -4)}zr ${issue.rev} ${issue.token}\nEND\n`;
      return Buffer.byteLength(decorated) <= 65536 ? decorated : text;
    },
    published(scene, key, at, text) {
      const ctx = generation(key);
      const issue = verifiedReceipt(scene);
      if (!ctx) return;
      if (ctx.scope !== scope || !issue || !text?.includes(`\nzr ${issue.rev} ${issue.token}\n`) ||
          !Number.isFinite(at) || at < issue.issuedAt) {
        // The scene-less bootstrap carries no NPC snapshot. A written scene
        // without a verified receipt could advance Lua without an ordinal.
        if (scene || ctx.scope) ctx.unverifiedPublication = true;
        if (ctx.scope) breakChain(ctx, 'unverified-scene-publication');
        return;
      }
      if (ctx.unverifiedPublication) breakChain(ctx, 'unverified-scene-publication');
      if (ctx.published.has(issue.rev)) return;
      if (issue.rev <= (ctx.lastPublished ?? 0)) { breakChain(ctx, 'regressed-publication', { revision: issue.rev }); return; }
      ctx.published.set(issue.rev, { ...issue, publishedAt: at, publication: ++ctx.publishOrdinal });
      ctx.lastPublished = issue.rev;
      ctx.diagnostic.publications++;
      trim(ctx.published);
    },
    observe(text, message, key, startedAt) {
      const ctx = generation(key);
      if (!ctx || !positive(message?.seq)) return;
      const at = clock();
      if (!Number.isFinite(startedAt) || !Number.isFinite(at) || at < startedAt || startedAt < (ctx.previousRead ?? -Infinity)) {
        breakChain(ctx, 'invalid-read-clock'); return;
      }
      const stockText = nativeHistory && typeof text === 'string' ? stripHistory(text) : text;
      const record = parseRecords(stockText, message.seq, key);
      const lastRead = ctx.previousRead;
      ctx.previousRead = startedAt;
      if (message.seq === ctx.native) return;
      if (message.seq !== ctx.native + 1 && (!record || !recoverNativeGap(ctx, text, message.seq, at)))
        breakChain(ctx, 'native-export-sequence-gap', { expected: ctx.native + 1, observed: message.seq });
      if (!record) {
        const reset = typeof text === 'string' && text.includes('\nzrx\n');
        breakChain(ctx, reset ? 'native-application-reset' : 'malformed-native-sideband', { nativeSequence: message.seq });
      }
      ctx.native = message.seq;
      ctx.diagnostic.nativeExports++;
      const actions = (Array.isArray(message.actions) ? message.actions : []).slice(0, maxActions).flatMap((action) => {
        const wire = wireShot(action);
        return wire ? [{ action, wire }] : [];
      });
      for (const { action } of actions) {
        if (action.seq <= ctx.lastNativeShot) continue;
        ctx.lastNativeShot = action.seq;
        ctx.diagnostic.nativeShots++;
        ctx.diagnostic.lastNativeShotSequence = action.seq;
      }
      if (!ctx.scope || ctx.scope !== scope) return;
      const previousReportOrdinal = ctx.ordinal;
      verifyApplications(ctx, record?.applied ?? [], at);
      for (const { action, wire } of actions) {
        if (ctx.pending.has(action.seq) || action.seq <= scope.lastShot) continue;
        const [previous, latest] = record?.shots.get(action.seq) ?? [];
        const first = ctx.applied.get(previous), last = ctx.applied.get(latest);
        // Do not evaluate the gap or use the first following application as
        // either endpoint. Wait for two further consecutive publications.
        const reason = ctx.diagnostic.firstApplicationFailure ? 'incomplete-application-chain' :
          action.seq <= (ctx.missedShotThrough ?? 0) ? 'shot-first-export-not-observed' :
          ctx.afterRecovered && previous <= ctx.afterRecovered ? 'recovered-native-export-window' :
          ctx.afterSkipped && previous <= ctx.afterSkipped ? 'superseded-publication-window' :
          !first || !last || latest !== previous + 1 ||
          latest > ctx.ordinal || latest < previousReportOrdinal ? 'missing-applied-pair' : at - last.publishedAt > maxFireWindow ||
          at - first.issuedAt > maxEvidenceAge ? 'unbounded-fire-window' : undefined;
        ctx.pending.set(action.seq, { wire, nativeSequence: message.seq, reason, ...(reason ? {} : {
          revisions: [first.rev, last.rev], applications: [[first.publishedAt, first.seenAt], [last.publishedAt, last.seenAt]],
          fireFrom: last.publishedAt, issuedFrom: first.issuedAt, readUntil: at, exportWindowMs: [lastRead ?? startedAt, at],
          ...(evaluation && { frames: [first, last] }),
        }) });
        trim(ctx.pending);
      }
    },
  };
  return { server, client, results: () => structuredClone(findings), diagnostics: () => structuredClone(generations),
    evaluationEvidence: () => evaluations.slice(), snapshot(rev, requestedEpoch) {
    return scope?.epoch === requestedEpoch ? scope.issued.get(rev)?.rows : undefined;
  } };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { stage: { type: 'string' }, evaluation: { type: 'boolean' } } });
    if (!values.stage) throw Error('Use --stage NEW_DISPOSABLE_OVERLAY_DIRECTORY [--evaluation]');
    console.log(JSON.stringify(stageShotRevisionProbe(values.stage, { evaluation: values.evaluation })));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
