import { constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync,
  readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { provisionWorker } from '../dedicated/worker.mjs';
import { buildShotRevisionEvaluationOverlays, buildShotRevisionOverlays, createShotRevisionProbe } from './shot-revision-probe.mjs';

function replace(source, needle, edit) {
  if (source.split(needle).length !== 2) throw Error('Unexpected private shot controller source');
  return source.replace(needle, () => edit);
}

export function instrumentControllers(launcher, dedicated) {
  const client = replace(replace(replace(launcher,
    'catalogRoot, stashView } = {},', 'catalogRoot, stashView, shotRevisionProbe } = {},'),
    'PLAYTEST, startBridge, stashView }));', 'PLAYTEST, startBridge, stashView, shotRevisionProbe }));'),
    'PLAYTEST, startBridge, stashView }) {', 'PLAYTEST, startBridge, stashView, shotRevisionProbe }) {');
  return {
    client: replace(client, 'bridge = startBridge(dir, config, {', 'bridge = startBridge(dir, config, { shotRevisionProbe,'),
    server: replace(replace(dedicated,'simulation, zones, stashPlacement } = {}) {',
      'simulation, zones, stashPlacement, shotRevisionProbe } = {}) {'),
    'const server = await startServer({','const server = await startServer({ shotRevisionProbe,'),
  };
}

function text(file) {
  if (!lstatSync(file).isFile()) throw Error('Expected a regular playtest source');
  return readFileSync(file, 'utf8');
}

// Always instrument a new private copy. Keep both installed games, their
// profiles, and the build's ordinary script verification logic untouched.
export function stageShotObserver({ disposable, source, server, report, evaluation = false, nativeHistory = false }) {
  if (disposable !== true) throw Error('Shot revision tracing requires an isolated playtest');
  if (nativeHistory && !evaluation) throw Error('Native export history requires shot evaluation');
  const base = realpathSync(source);
  const game = join(base, 'Game');
  if (existsSync(join(game, 'appdata', 'zonem')) || existsSync(join(game, '.zonem-host.lock')))
    throw Error('Close the disposable source before staging a shot observer');
  const out = join(realpathSync(report), 'shot-observer');
  const rel = relative(base, out);
  if (!rel || !(isAbsolute(rel) || rel.startsWith('..' + sep))) throw Error('Use a separate report directory');
  const lua = 'gamedata/scripts/zonem.script';
  const payload = join(base, 'payload');
  const core = text(join(server, 'src/server.mjs'));
  const files = buildShotRevisionOverlays({ server: core, bridge: text(join(payload, 'client/bridge.mjs')),
    lua: text(join(payload, 'client', lua)), nativeHistory });
  const dependencies = evaluation ? ['scene', 'simulation', 'zones'] : [];
  const originals = Object.fromEntries(dependencies.map(key => [key, text(join(server, 'src', key + '.mjs'))]));
  const patches = evaluation ? buildShotRevisionEvaluationOverlays({ server: files[0], ...originals }) : [files[0]];
  const controllers = instrumentControllers(text(join(base, 'controller.mjs')), text(join(server, 'server.mjs')));
  mkdirSync(out);
  cpSync(payload, join(out, 'payload'), { recursive: true, force: false, errorOnExist: true, filter(path) {
    const stat = lstatSync(path);
    if (!stat.isDirectory() && !stat.isFile()) throw Error('Unexpected link or special payload file');
    return true;
  } });
  copyFileSync(join(base, 'node.exe'), join(out, 'node.exe'), constants.COPYFILE_EXCL);
  writeFileSync(join(out, 'controller.mjs'), controllers.client, { flag: 'wx' });
  const destination = provisionWorker(game, join(out, 'Game'));
  const scripts = join(destination, 'gamedata/scripts');
  mkdirSync(scripts, { recursive: true });
  writeFileSync(join(out, 'payload/client/bridge.mjs'), files[1]);
  writeFileSync(join(out, 'payload/client', lua), files[2]);
  const scriptRoot = join(out, 'payload/client/gamedata/scripts');
  for (const file of readdirSync(scriptRoot)) {
    if (!/^zonem[\w]*\.script$/.test(file)) continue;
    const installed = join(game, 'gamedata/scripts', file);
    if (!existsSync(installed)) continue;
    if (text(installed) !== text(join(payload, 'client/gamedata/scripts', file)))
      throw Error('The source game and launcher payload disagree');
    copyFileSync(join(scriptRoot, file), join(scripts, file), constants.COPYFILE_EXCL);
  }
  const observer = createShotRevisionProbe({ disposable: true, playerId: 'alpha', evaluation, nativeHistory });
  return {
    out, observer,
    async evaluate() {
      const evidence = observer.evaluationEvidence();
      const diagnostics = observer.diagnostics();
      if (!evidence.length) return { results: [], diagnostics };
      const { evaluateShotRevisions } = await import('./shot-revision-evaluation.mjs');
      const result = await evaluateShotRevisions(evidence, { rendererSource:text(join(scripts, 'zonem_render.script')) });
      return { ...result, diagnostics };
    },
    installServer(root) {
      if (realpathSync(root) !== join(realpathSync(report), 'private-server') ||
          dependencies.some(key => text(join(root, 'src', key + '.mjs')) !== originals[key]) ||
          text(join(root, 'src/server.mjs')) !== core || text(join(root, 'server.mjs')) !== text(join(server, 'server.mjs')))
        throw Error('Expected the fresh playtest server copy');
      ['server', ...dependencies].forEach((name, i) => writeFileSync(join(root, 'src', name + '.mjs'), patches[i]));
      writeFileSync(join(root, 'server.mjs'), controllers.server);
    },
  };
}
