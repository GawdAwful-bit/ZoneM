import { spawn } from 'node:child_process';
import {
  existsSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  statSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { scenario } from './scenario.mjs';

const { values } = parseArgs({
  options: {
    root: { type: 'string', default: '.local/Anomaly' },
    exe: { type: 'string', default: 'AnomalyDX11.exe' },
    save: { type: 'string' },
    timeout: { type: 'string', default: '180' },
    screenshot: { type: 'boolean', default: true },
    preflight: { type: 'boolean', default: false },
  },
  allowNegative: true,
});

const root = resolve(values.root);
const app = join(root, 'appdata');
const directory = join(app, 'zonem');
const target = join(root, 'gamedata', 'scripts', 'zonem.script');
const source = resolve('client/gamedata/scripts/zonem.script');
const exe = join(root, 'bin', values.exe);
const timeout = Number(values.timeout) * 1000;
const report = resolve('artifacts/game-' + Date.now());
const start = Date.now();
const events = [];
function log(event, data) {
  events.push({ elapsedMs: Date.now() - start, event, data });
  console.error(event, data ?? '');
}
function preflight() {
  if (!/^AnomalyDX(?:8|9|10|11)(?:AVX)?\.exe$/i.test(values.exe) || !existsSync(exe))
    throw Error('Missing Anomaly executable ' + exe);
  if (values.save !== undefined && !/^[a-zA-Z0-9_-]+$/.test(values.save))
    throw Error('Use a simple save stem without extension');
  if (values.save && !existsSync(join(app, 'savedgames', values.save + '.scop')))
    throw Error('Missing test save');
  if (!(timeout >= 10000 && timeout <= 900000)) throw Error('Timeout must be 10–900 seconds');
  if (!existsSync(join(root, 'fsgame.ltx')) || !existsSync(join(root, 'db')))
    throw Error('Expected an unpacked game installation');
  if (existsSync(target) && !readFileSync(target).equals(readFileSync(source)))
    throw Error('Another ZoneM addon is already installed');
  if (existsSync(directory)) throw Error('Use an isolated test install. appdata/zonem already exists.');
}
function collect(folder, pattern) {
  const files = join(app, folder);
  if (!existsSync(files)) return [];
  const fresh = readdirSync(files).filter(
    (name) => pattern.test(name) && statSync(join(files, name)).mtimeMs >= start - 100,
  );
  for (const file of fresh) copyFileSync(join(files, file), join(report, file));
  return fresh;
}

async function run() {
  preflight();
  if (values.preflight) return console.log('Game files found at', root);
  mkdirSync(report, { recursive: true });
  mkdirSync(join(root, 'gamedata', 'scripts'), { recursive: true });
  mkdirSync(app, { recursive: true });
  mkdirSync(join(app, 'screenshots'), { recursive: true });
  mkdirSync(directory);
  const configName = 'zonem-' + start + '.ltx';
  const config = join(app, configName);
  const installed = !existsSync(target);
  const settings = join(root, 'gamedata', 'configs', 'axr_options.ltx');
  const original = existsSync(settings) ? readFileSync(settings) : undefined;
  let stagedSettings = false;
  const controller = new AbortController();
  const cancel = () => controller.abort(Error('Interrupted'));
  let game, exit, outcome, exitCode;
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    if (installed) copyFileSync(source, target, 1);
    if (!values.save) {
      // Mirror the stock 1.5.3 menu's developer quick-start settings.
      mkdirSync(join(root, 'gamedata', 'configs'), { recursive: true });
      if (original) writeFileSync(join(report, 'axr_options.backup'), original);
      writeFileSync(
        settings,
        [
          '[temp]',
          'rspec_default = true',
          '[character_creation]',
          'new_game_test = true',
          'new_game_difficulty = 1',
          'new_game_economy = 1',
          'new_game_faction = stalker',
          'new_game_map = rookie_village',
          'new_game_loadout = device_pda_1',
          '',
        ].join('\r\n'),
      );
      stagedSettings = true;
    }
    writeFileSync(join(directory, 'test.flag'), '', { flag: 'wx' });
    writeFileSync(
      config,
      'rs_screenmode windowed\nvid_mode 1280x720\nkeypress_on_start off\nsnd_volume_eff 0\nsnd_volume_music 0\n',
      { flag: 'wx' },
    );
    const world = values.save ? values.save + '/single/alife/load' : 'all/single/alife/new';
    const args = [
      '-nointro',
      '-nosplash',
      '-noprefetch',
      '-ltx',
      configName,
      '-start',
      'server(' + world + ')',
      'client(localhost)',
    ];
    log('launch', { exe: values.exe, args });
    game = spawn(exe, args, { cwd: root, windowsHide: true, stdio: 'ignore' });
    exit = new Promise((resolve) => {
      game.once('error', (error) => {
        controller.abort(error);
        resolve();
      });
      game.once('exit', (code, signal) => {
        exitCode = code;
        log('game exited', { code, signal });
        resolve();
        // Permit the bridge to consume a final quit acknowledgement.
        setTimeout(() => controller.abort(Error('Game exited before scenario finished')), 300).unref();
      });
    });
    outcome = await scenario(directory, {
      timeout,
      screenshot: values.screenshot,
      movement: !values.save,
      signal: controller.signal,
      log,
    });
    await Promise.race([exit, sleep(15000, null, { ref: false })]);
    if (exitCode !== 0) throw Error('No clean game exit after quit');
    const shots = collect('screenshots', /\.(jpg|png|tga|bmp)$/i);
    if (values.screenshot && !shots.length) throw Error('Screenshot was not produced');
    outcome.screenshots = shots;
    outcome.ok = true;
    console.log(JSON.stringify(outcome, null, 2));
  } catch (error) {
    log('failed', error.message);
    process.exitCode = 1;
  } finally {
    if (game?.pid && game.exitCode === null && game.signalCode === null) {
      game.kill();
      await exit;
    }
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    if (stagedSettings) {
      if (original) writeFileSync(settings, original);
      else if (existsSync(settings)) unlinkSync(settings);
    }
    collect('logs', /\.log$/i);
    writeFileSync(join(report, 'report.json'), JSON.stringify({ ok: false, ...outcome, events }, null, 2));
    console.error('Artifacts', report);
    if (installed && existsSync(target) && readFileSync(target).equals(readFileSync(source)))
      unlinkSync(target);
    if (existsSync(config)) unlinkSync(config);
    for (const name of ['actor.txt', 'world.txt', 'world.txt.tmp', 'test.flag']) {
      const file = join(directory, name);
      if (existsSync(file)) unlinkSync(file);
    }
    rmdirSync(directory);
  }
}

await run();
