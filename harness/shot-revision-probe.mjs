import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

const maxRevisions = 32;
const maxActions = 6;
const maxEvidenceAge = 650;
const maxFireWindow = 350;
const tokenPattern = /^[a-f0-9]{32}$/;
const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647;
const paths = ['src/server.mjs', 'client/bridge.mjs', 'client/gamedata/scripts/zonem.script'];

function replaceOne(source, before, after) {
  const at = source.indexOf(before);
  if (at < 0 || source.indexOf(before, at + before.length) >= 0) throw Error(`Revision probe anchor changed: ${before.split('\n')[0]}`);
  return source.slice(0, at) + after + source.slice(at + before.length);
}

export function buildShotRevisionOverlays({ server, bridge, lua }) {
  const helper = readFileSync(new URL('./shot-revision-probe.script', import.meta.url), 'utf8');
  const edits = [
    ['  zones, rotation, adminItems, stashPlacement, training,', '  zones, rotation, adminItems, stashPlacement, training, shotRevisionProbe,'],
    ['          send(scenePacket(player,frame));', `          const packet = scenePacket(player,frame);
          send(shotRevisionProbe?.scene(player, packet, frame, m) ?? packet);`],
  ];
  const bridgeEdits = [
    ['export function startBridge(directory, config, { onEvent = () => {}, onError = console.error, stash } = {}) {',
      'export function startBridge(directory, config, { onEvent = () => {}, onError = console.error, stash, shotRevisionProbe } = {}) {'],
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
    ['    zonem_render.accept_population(rows,now)\n    replica_probe()',
      `    zonem_render.accept_population(rows,now)
    revision_probe.apply(data)
    replica_probe()`],
    ['        stash_view.append(lines)\n        f:write(table.concat(lines,',
      `        stash_view.append(lines)
        revision_probe.append(lines,scene_actions)
        f:write(table.concat(lines,`],
    ["                local seq=scene_action('shot',id,count)\n                if not seq then return end", `                local seq=scene_action('shot',id,count)
                if not seq then return end
                scene_actions[#scene_actions].revision_probe=revision_probe.shot(seq)`],
  ];
  const apply = (source, list) => list.reduce((text, [before, after]) => replaceOne(text, before, after), source.replaceAll('\r\n', '\n'));
  return [apply(server, edits), apply(bridge, bridgeEdits), apply(lua, luaEdits)];
}

export function stageShotRevisionProbe(output) {
  const [server, bridge, lua] = paths.map((name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'));
  const files = buildShotRevisionOverlays({ server, bridge, lua });
  mkdirSync(output);
  for (const [index, name] of paths.entries()) {
    const file = join(output, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, files[index], { flag: 'wx' });
  }
  return paths.slice();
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

function wireShot(action) {
  if (action?.type !== 'shot' || !positive(action.seq) || typeof action.id !== 'string' || !Number.isSafeInteger(action.count) ||
      !Array.isArray(action.ray) || action.ray.length !== 6 || !action.ray.every(Number.isFinite)) return;
  return JSON.stringify([action.id, action.count, ...action.ray]);
}

// Both adapters are instantiated by the same trusted local controller. Only
// the scene receipt crosses the network. Native readback stays process-local.
export function createShotRevisionProbe({ disposable, playerId, clock = () => performance.now() } = {}) {
  if (disposable !== true || !/^[a-zA-Z0-9_-]{1,40}$/.test(playerId ?? '')) throw Error('Use an explicit disposable revision-probe character');
  let scope, local, epoch = 0;
  const findings = [];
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
      local = { generation: key, published: new Map(), applied: new Map(), pending: new Map(),
        native: 0, ordinal: 0, publishOrdinal: 0, broken: false };
    }
    return local;
  }
  function publishedEntry(ctx, record) {
    const published = ctx.published.get(record.rev);
    return published && published.token === record.token ? published : undefined;
  }
  function auditIngress(message, at) {
    for (const action of (Array.isArray(message?.actions) ? message.actions : []).slice(0, maxActions)) {
      const wire = wireShot(action);
      if (!wire || action.seq <= scope.lastShot) continue;
      scope.lastShot = action.seq;
      const pending = local?.scope === scope && local.pending.get(action.seq);
      const reason = !pending ? 'missing-controller-evidence' : pending.reason ?? (
        pending.wire !== wire || pending.nativeSequence !== message.seq ? 'changed-intent' :
          at < pending.readUntil || at - pending.issuedFrom > maxEvidenceAge ? 'stale-or-future-evidence' : undefined);
      result({ epoch: scope.epoch, seq: action.seq, ...(reason ? { accepted: false, reason } : {
        accepted: true, revisions: pending.revisions, applications: pending.applications,
        fireWindowMs: [pending.fireFrom, pending.readUntil], nativeExportWindowMs: pending.exportWindowMs, serverReceivedAt: at,
      }) });
    }
  }
  const server = {
    scene(player, packet, frame, message) {
      if (!(player?.pose?.id === playerId && player.characterId && player.controls && positive(packet?.npcRev))) return packet;
      const at = clock();
      if (!Number.isFinite(at)) return packet;
      if (!scope || scope.player !== player || scope.level !== player.pose.level || packet.npcRev <= scope.lastRev) {
        if (packet.npcRev !== 1) { scope = undefined; return packet; }
        scope = { player, epoch: ++epoch, level: player.pose.level, issued: new Map(), lastRev: 0, lastShot: 0 };
      }
      auditIngress(message, at);
      if (packet.npcRev !== scope.lastRev + 1 || !Array.isArray(frame?.rows) || frame.rows.length > 112) {
        scope = undefined;
        return packet;
      }
      const rev = packet.npcRev, token = randomBytes(16).toString('hex');
      scope.issued.set(rev, { rev, token, issuedAt: at,
        rows: Object.freeze(frame.rows.map((row) => Object.freeze({ ...row }))) });
      scope.lastRev = rev;
      trim(scope.issued);
      return { ...packet, shotReceipt: [rev, token] };
    },
  };
  const client = {
    stamp: clock,
    strip: (text) => text.replace(/^(?:zra [^\n]*|zrs [^\n]*|zrx)\n/gm, ''),
    decorate(text, scene, key) {
      const ctx = generation(key);
      const issue = verifiedReceipt(scene);
      if (!ctx || !issue || !text.endsWith('\nEND\n')) return text;
      if (ctx.scope && ctx.scope !== scope) { ctx.broken = true; return text; }
      ctx.scope = scope;
      const decorated = `${text.slice(0, -4)}zr ${issue.rev} ${issue.token}\nEND\n`;
      return Buffer.byteLength(decorated) <= 65536 ? decorated : text;
    },
    published(scene, key, at, text) {
      const ctx = generation(key);
      const issue = verifiedReceipt(scene);
      if (!ctx || ctx.scope !== scope || !issue || !text?.includes(`\nzr ${issue.rev} ${issue.token}\n`) ||
          !Number.isFinite(at) || at < issue.issuedAt) return;
      if (ctx.published.has(issue.rev)) return;
      if (issue.rev <= (ctx.lastPublished ?? 0)) { ctx.broken = true; return; }
      ctx.published.set(issue.rev, { ...issue, publishedAt: at, publication: ++ctx.publishOrdinal });
      ctx.lastPublished = issue.rev;
      trim(ctx.published);
    },
    observe(text, message, key, startedAt) {
      const ctx = generation(key);
      if (!ctx || !positive(message?.seq)) return;
      const at = clock();
      if (!Number.isFinite(startedAt) || !Number.isFinite(at) || at < startedAt || startedAt < (ctx.previousRead ?? -Infinity)) {
        ctx.broken = true; return;
      }
      const record = parseRecords(text, message.seq, key);
      const lastRead = ctx.previousRead;
      ctx.previousRead = startedAt;
      if (message.seq === ctx.native) return;
      if (message.seq !== ctx.native + 1 || !record) ctx.broken = true;
      ctx.native = message.seq;
      if (!ctx.scope || ctx.scope !== scope) return;
      const previousReportOrdinal = ctx.ordinal;
      for (const row of record?.applied ?? []) {
        const old = ctx.applied.get(row.ordinal);
        if (old) {
          if (old.rev !== row.rev || old.token !== row.token) ctx.broken = true;
          continue;
        }
        const entry = publishedEntry(ctx, row);
        if (!entry || row.ordinal !== ctx.ordinal + 1 || entry.publishedAt > at ||
            entry.publication !== (ctx.lastAppliedPublication ?? 0) + 1) { ctx.broken = true; continue; }
        ctx.applied.set(row.ordinal, { ...entry, seenAt: at });
        ctx.ordinal = row.ordinal;
        ctx.lastAppliedPublication = entry.publication;
        trim(ctx.applied);
      }
      if (ctx.ordinal && record?.applied.at(-1)?.ordinal !== ctx.ordinal) ctx.broken = true;
      for (const action of (Array.isArray(message.actions) ? message.actions : []).slice(0, maxActions)) {
        const wire = wireShot(action);
        if (!wire || ctx.pending.has(action.seq) || action.seq <= scope.lastShot) continue;
        const [previous, latest] = record?.shots.get(action.seq) ?? [];
        const first = ctx.applied.get(previous), last = ctx.applied.get(latest);
        const reason = ctx.broken ? 'incomplete-application-chain' : !first || !last || latest !== previous + 1 ||
          latest > ctx.ordinal || latest < previousReportOrdinal ? 'missing-applied-pair' : at - last.publishedAt > maxFireWindow ||
          at - first.issuedAt > maxEvidenceAge ? 'unbounded-fire-window' : undefined;
        ctx.pending.set(action.seq, { wire, nativeSequence: message.seq, reason, ...(reason ? {} : {
          revisions: [first.rev, last.rev], applications: [[first.publishedAt, first.seenAt], [last.publishedAt, last.seenAt]],
          fireFrom: last.publishedAt, issuedFrom: first.issuedAt, readUntil: at, exportWindowMs: [lastRead ?? startedAt, at],
        }) });
        trim(ctx.pending);
      }
    },
  };
  return { server, client, results: () => structuredClone(findings), snapshot(rev, requestedEpoch) {
    return scope?.epoch === requestedEpoch ? scope.issued.get(rev)?.rows : undefined;
  } };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { stage: { type: 'string' } } });
    if (!values.stage) throw Error('Use --stage NEW_DISPOSABLE_OVERLAY_DIRECTORY');
    console.log(JSON.stringify(stageShotRevisionProbe(values.stage)));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
