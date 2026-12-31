import { constants, createReadStream, createWriteStream } from 'node:fs';
import { access, copyFile, lstat, mkdir, mkdtemp, realpath, rename, rm, stat, statfs } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const STOCK_SIZE = 9742156148;
export const STOCK_MD5 = 'd6bce51a4e6d98f9610ef0aa967ba964';
export const MONOLITH_SHA256 = '92a9c77ba0b63f4a57ca27321ac3796eb6faa7f21f0099badb3b5800d6ea0f6b';
const RELEASE =
  'https://github.com/themrdemonized/xray-monolith/releases/download/2026.12.26/STALKER-Anomaly-modded-exes-MT_2026.12.26.zip';
const MANUAL =
  'Select the official Anomaly 1.5.3 full archive with --archive <path> or an existing stock-based installation with --existing <path-to-exe>.';
const USAGE =
  'Usage: node installer.mjs --root <launcher-dir> (--archive <official-7z> | --existing <path-to-exe>) [--monolith <release-zip>]';
const GB = 1024 ** 3;

// Paths, lengths, and SHA-256 digests from the verified Anomaly 1.5.3 full release.
const stockFiles = `
fsgame.ltx 2602 6ad36594a36076efa16545278ecb540ede7ae1eece1942d450a5431ba4d5fa30
default-44100.mhr 80354 2f4fac6d172a3cb68ebb63f325caa3b193df3c5330cbf10998a1cd70842621b2
default-48000.mhr 80354 3dcc7b744a666cfd72212d490eb377121b3a69b071bd19fe7f5ddb14786f40c9
bin/alsoft.ini 20127 3a9b04d2da63dd80877319754df9ad6b52a2ff6f84d1ed3cc049eb2b7a6e0341
bin/discord_game_sdk.dll 3876152 fcf6a965fa6e85d816fd0d128619dd62f0fd11b0f2f2169a8c861ef60f336e67
bin/icudt65.dll 27980288 40cbf615b25a4275fbea640bc05aef8086385e2794afe3c57aaed9077481ca1b
bin/icuuc65.dll 1890816 0e3bfa71eec8d4419ab15e828d222b98046a8310e5bb85141571493318016dbb
bin/soft_oal.dll 998912 14256d3228dfa3af57011c723da1768575e013d126c5ef5c428ecaee1079e836
bin/tbb.dll 391040 325f009b65cb1af24fb0a31753712989ee6e836b9ba0f5185fda3eaad0ab5a5f
db/configs/ai.db0 14937 1b0186b0681d59fc4451279f90083336bc96064faef6660d9623e551ac561156
db/configs/configs.db0 6466242 982300de3e0298f336ce43876a2e83bcc78f9ec0113a808e25cddb08a2f34722
db/configs/scripts.db0 1664911 a6e61429c1c726bc15b48bef175e6db707a2ae3cb5079fc94b0ef0606487056b
db/configs/spawns.db0 17406321 e15e90d55bc3c968ba7996ea3ab28f3e923242672acfa69df54ca2aa1036f167
db/files.db0 390057 a83b6b51af87d7a7648f97704ec800e8488e5108bbbbe8ca25be06452860a101
db/levels/level_jupiter.db0 427449955 3c04c1bc43c7e5f5ddfa571159a5773d610a52bedbc91f8b1dde9f0ad9f84fd5
db/levels/level_jupiter_underground.db0 65005822 fc0694f6d8fc844f9077f670114222d51cc3d0d449a79e4c10d7796323b25135
db/levels/level_k00_marsh.db0 332049798 3d63465230a13011e26b608d00a93c54b21f981823d09fe5936ef753e0229369
db/levels/level_k01_darkscape.db0 171999551 c395e667cc0791f0adfc5a8089adc412cf48fa8d54f13ac6f7443947f9a8e932
db/levels/level_k02_trucks_cemetery.db0 376391954 ad0a8b40bf79a72bd38a1719c8e3af14a9ef3736dfd6f4a12561280dac95712c
db/levels/level_l01_escape.db0 295730493 9a93beb69091a68ddc190b37158f0c1c5cb52d4e92fe679df229426e835df316
db/levels/level_l02_garbage.db0 220411030 f052263dde95f56c17d47db0db08ee8756d02c5b9f2c0c20f34abca68cfce52f
db/levels/level_l03_agroprom.db0 249862144 cc700d949b028f636d3c6b63c60057011cbfaffdca6fb67bf79ef6844441ab98
db/levels/level_l03u_agr_underground.db0 110766688 ba4b08ac366953d3e2eb3d951dbffe961392172087631eabf53a04ce93e3a199
db/levels/level_l04_darkvalley.db0 335378504 9a8f300c52d8cab4b0e6e52cb03de383910ff44db7bf27a0f2261d0296f8338f
db/levels/level_l04u_labx18.db0 61116596 abda82cd1ed286205af107c17ffb78cce92640b2ac939004e5bfa2bfc48d5e9c
db/levels/level_l05_bar.db0 215019282 c40488363b5adaf087f62e98b8c21652bc386a7b078b26f8ab2092a9bca6be7f
db/levels/level_l06_rostok.db0 180603017 19fa0d2f134dcac883416148a6b5062c825c3275c063e4351302e05ee96e6f67
db/levels/level_l07_military.db0 288550402 1a4a88fb26002e9f3a2a5e44d2c5b42734f738a939e02c270b82df3d19f61908
db/levels/level_l08_yantar.db0 190028662 0697cee0307ec39f66c30e75959856d3f531acd224983a5c2db348a93fa1a6a5
db/levels/level_l08u_brainlab.db0 50297830 814eac8b7ea1700b1ede1c4d772a55e8784cf9e555f393ff70244583d9f204cf
db/levels/level_l09_deadcity.db0 224399959 773aeda3cd614d9988723c67ac0d918f6f381c1a5072d73de04ac2c2e89210b0
db/levels/level_l10_limansk.db0 229729833 d367b259c89c74c5cdeadd3a0f9861ac7424f254ba22a2cefacd31817e173600
db/levels/level_l10_radar.db0 229228761 415557d911cef266440eabc2a854ef0262cc985a6b65feb2b631e4b47ad0817c
db/levels/level_l10_red_forest.db0 169327434 faa03c57f8b30bc9257baaa9ec587556124f379d8f88ff84ca92722ec0d51602
db/levels/level_l10u_bunker.db0 81461341 4691beb8684834170ef5aceb68bc53820cac09685c6752c895dc5a965d5d5135
db/levels/level_l11_hospital.db0 52178368 75eb9a639ddd8dc1e076fb7b5ccb3b740501c50c166f1d5b1774d7f81e5fe682
db/levels/level_l11_pripyat.db0 305606337 7e63de90f82de7443e08d82f9efa8aafd8f3214040b599731fb15af5cd24e260
db/levels/level_l12_stancia.db0 237300894 4f87b00aac24df7da21e2d85c5af1a8379c460606fc44162573b4b8d01ec0e72
db/levels/level_l12_stancia_2.db0 364282852 4e7a8565261d636e7ce49f14e99237210121a2e6def71e80b2b9eeb8b1a4e9d3
db/levels/level_l12u_control_monolith.db0 43363947 03ba104653a97d4351d416c7db9566a9f013cbf7e8d3aea3c93bd99ca93a7938
db/levels/level_l12u_sarcofag.db0 118121868 ebd4a481006b40e4494b1d66f7f2d3bbd9a03611bddea9cf9a9871f3072e4a75
db/levels/level_l13_generators.db0 344962236 b4f58b6641324275100a27284895d000e04bf3659bdf5461caf1ef32d93fa1ed
db/levels/level_l13u_warlab.db0 94203759 03c68acb6e5d3a375a337c0debf3521f7956c582204b1044bb2548300bc202d2
db/levels/level_labx8.db0 26563606 dec4f62786feb2bfb88d363e007019347037e9d4df4198d7d71d23d4e4f68381
db/levels/level_pripyat.db0 508998195 f060b5da4276d7a281d7374adba25c59bb9b2bc72a6cc1da34b6292bbb526c83
db/levels/level_y04_pole.db0 141332401 3adc47e07c494bea0acb2ea951369bad93a57a0d9d35cd50c53d1950237f4dc0
db/levels/level_zaton.db0 415301142 d0471ebc4f40b50e32747a00e8cd85938e8a5495d3176cf08e95f1ffcddb6e23
db/levels/levels.db0 2120877 c6bc4c57f18a34ebc5fd0b6b46ca485469e810b821609369ab1d5b4a0c07aba8
db/meshes/anims.db0 1278817 c0d8f420406b58fbee50c9b23312a67c0cd98267a4bce8906391e25dc9a6eb68
db/meshes/meshes.db0 105828115 907e28db58a51b84bfea53cc01d11db1140cf9b74a268e5f73a24eccf97aac98
db/meshes/meshes_actors.db0 424776457 68c9daefb7d06aefd6bbdb384f4f114829daa9eeacc3e3052224faae94cd4773
db/meshes/meshes_dynamics.db0 444009913 12b06a1a7fedf07d2a3164055a07f4b24c8fa269144daa1d10c252ab223432e5
db/meshes/meshes_weapons.db0 462575032 ee391fdcb417f5ac00ba6f9cb12e36943fd656e6655065adf623d638e539e331
db/shaders.db0 935729 f18413b82890ea43bc55ec50df2c6477d451c8dabfe09cc4b5c040f0ee8de669
db/sounds/sounds.db0 195156921 7e3bc73ceba6670d5703e2afbf70f407898813a56d28a4d5aa0799284dd1a4d7
db/sounds/sounds_ambient.db0 132901583 1693bd0a8d283e077dbc45fe3967e29d222acba9e7583268574587e17e711ce7
db/sounds/sounds_music.db0 400590793 9f32f96eb90c6c61e6bc434f864b88b330e1bfce917cae8ffb4c1f5c6b2fc4ce
db/sounds/sounds_voices.db0 362236244 9c9a0c4bfd97b5e33b803c0dc78fd3025459756751fa743c231a84319f4f37cc
db/textures/textures.db0 536936846 b1dbd2cf23a372e4346a8da2da9684377ba86eed8a30b885596ffe45000fd5bf
db/textures/textures.db1 537372991 454b0f8558ca0b60c4f6ce79f7adca4ab254167d419778f5a5e6e4afd067378a
db/textures/textures.db2 538265858 190990ed559d231086f16a4d7adfe0cb7bcbe1c831d952a582ac90d333110192
db/textures/textures.db3 537144601 0efc89eb42018c4a7dadf67ad0e9d5cf7e77b904916b4903ca4bf3e89110e137
db/textures/textures.db4 421714604 55de6ff6039093396260cbcb9e7b982d9396cdb5d85af9a6c9ce2be6b3278068
db/textures/textures_actors.db0 537119289 f6be15db88e40742bea8dc4de1f295a4fa8f08fd1aaeadbd848f61ae1150a5de
db/textures/textures_actors.db1 387798266 9444c748f5ce9e0b0955157f388c1cbda1bd3bc928949f76a8173f60b0602de4
db/textures/textures_concrete.db0 537279792 db737380c888521f0bd8938a81141a733848b99745a00c8909ab6392a68bd631
db/textures/textures_concrete.db1 38354230 d579bcbaac1b60485bfc2bbf4c4cf543cf8658b4f6623a1f470b10b1dac96515
db/textures/textures_detail.db0 513288641 5fc72266b05ba452015636720f48c4c1bb369c219e3ad996624d4a5b8d45a0af
db/textures/textures_metal.db0 538861081 58b6428f524476c8d5ff3146c4d997f2c9319d986ce2e6db6328b905e46f75bd
db/textures/textures_metal.db1 104489345 e4edb71c60e94de9082be45fa4cb778a6ff9856c3ef1fc01cc9a91534010bc94
db/textures/textures_sky.db0 298048856 61d9e390bfb9266470117ba95e19c13b8482a875987d7ec09dfe15d8fa47b694
db/textures/textures_stone.db0 478670177 b3fc03d92004cc1c6ac08ce9bf9e27ccde823263b771b742bcdbcf4cf08067e7
db/textures/textures_ui.db0 66704429 04b87e5ca2fc9f51a3d360b9f585124df507f9eb758461007579b6b5d19b0422
db/textures/textures_weapons.db0 536981947 b68122ab2e90285cd608ee0b96f595f2642df46df626738af0051e2a41d64e03
db/textures/textures_weapons.db1 539409018 1b69a88d15da0e0a972c4bc2c7455ce77bcf943d75b5ca9e7a8d1ade5040faaa
db/textures/textures_weapons.db2 285666626 c0c2a743f54b54b1decbb2c90533c56341bfee0f0cc271960c127e4ca4031761
`.trim().split('\n').map((line) => {
  const [file, size, sha256] = line.trim().split(' ');
  return { file, size: Number(size), sha256 };
});

export function parseArgs(args) {
  const result = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (
      !['--root', '--archive', '--existing', '--monolith'].includes(key) ||
      !args[i + 1] ||
      args[i + 1].startsWith('--') ||
      result[key.slice(2)]
    )
      throw new Error(USAGE);
    result[key.slice(2)] = path.resolve(args[++i]);
  }
  requireSource(result);
  return result;
}

function requireSource({ root, archive, existing }) {
  if (!root) throw new Error('The --root launcher directory is required.');
  if (archive && existing) throw new Error('Choose one of --archive or --existing.');
  if (!archive && !existing) throw new Error(MANUAL);
}

export async function digest(file, algorithm) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
export async function verifyArchive(file, kind, io = { stat, digest }) {
  const info = await io.stat(file);
  if (!info.isFile()) throw new Error(`Archive is not a file: ${file}`);
  if (kind === 'stock' && (info.size !== STOCK_SIZE || (await io.digest(file, 'md5')) !== STOCK_MD5))
    throw new Error(`Anomaly archive does not match the published 1.5.3 size and MD5. ${MANUAL}`);
  if (kind === 'monolith' && (await io.digest(file, 'sha256')) !== MONOLITH_SHA256)
    throw new Error('Monolith archive SHA-256 mismatch.');
}
async function download(url, dest) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'ZoneM installer' },
    signal: AbortSignal.timeout(30 * 60 * 1000),
  });
  if (!response.ok || !response.body) throw new Error(`Download failed (HTTP ${response.status}): ${url}`);
  const total = Number(response.headers.get('content-length'));
  const input = Readable.fromWeb(response.body);
  let bytes = 0,
    next = 0;
  input.on('data', (chunk) => {
    bytes += chunk.length;
    if (Date.now() >= next) {
      next = Date.now() + 1500;
      const progress = total ? Math.floor((100 * bytes) / total) + '%' : Math.round(bytes / 1048576) + ' MiB';
      console.log('Downloading ' + path.basename(dest) + '   ' + progress);
    }
  });
  await pipeline(input, createWriteStream(dest, { flags: 'wx' }));
}
async function exists(p) {
  try {
    await lstat(p);
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}

async function plainDirectory(directory) {
  const parent = path.dirname(directory);
  if (parent !== directory) await plainDirectory(parent);
  if (!(await lstat(directory)).isDirectory())
    throw new Error(`Expected a regular directory without links: ${directory}`);
}

async function stockFile(file, size) {
  await plainDirectory(path.dirname(file));
  const info = await lstat(file);
  if (!info.isFile()) throw new Error(`Expected a regular file without links: ${file}`);
  if (size !== undefined && info.size !== size)
    throw new Error(`Stock file size does not match Anomaly 1.5.3: ${file}`);
}

async function existingSource(executable, destination, files) {
  const selection = path.resolve(executable);
  const name = path.basename(selection).toLowerCase();
  const parent = path.dirname(selection);
  let source;
  if (name === 'anomalylauncher.exe') source = parent;
  else if (name === 'anomalydx11.exe' && path.basename(parent).toLowerCase() === 'bin')
    source = path.dirname(parent);
  else throw new Error('Select AnomalyLauncher.exe in the game directory or AnomalyDX11.exe in its bin folder.');
  await stockFile(selection);
  const relative = path.relative(await realpath(source), await realpath(destination));
  if (relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)))
    throw new Error('Choose a launcher directory outside the source Anomaly installation.');
  for (const { file, size } of files) {
    try {
      await stockFile(path.join(source, file), size);
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error(`Anomaly 1.5.3 stock file is missing: ${file}. ${MANUAL}`);
      throw error;
    }
  }
  return source;
}

async function importStock(source, stage, files) {
  // Hash the bytes being written, so even a changed source cannot be published.
  // Streaming also copies only file contents and creates independent destination files.
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  const total = files.reduce((sum, entry) => sum + entry.size, 0);
  let imported = 0;
  let nextProgress = 0;
  for (const { file, size, sha256 } of files) {
    const from = path.join(source, file);
    const to = path.join(stage, file);
    await stockFile(from, size);
    await mkdir(path.dirname(to), { recursive: true });
    const hash = createHash('sha256');
    let bytes = 0;
    const input = createReadStream(from, { flags, end: size, highWaterMark: 1024 * 1024 });
    input.on('data', (chunk) => {
      bytes += chunk.length;
      hash.update(chunk);
      if (Date.now() >= nextProgress) {
        nextProgress = Date.now() + 1500;
        console.log(`Importing Anomaly 1.5.3   ${Math.floor(100 * (imported + bytes) / total)}%`);
      }
    });
    await pipeline(input, createWriteStream(to, { flags: 'wx' }));
    if (bytes !== size || hash.digest('hex') !== sha256)
      throw new Error(`Stock file SHA-256 does not match Anomaly 1.5.3: ${file}. ${MANUAL}`);
    imported += bytes;
  }
}

async function find7z(root) {
  const candidates = [
    path.join(root, 'tools', '7z.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, '7-Zip', '7z.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], '7-Zip', '7z.exe'),
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      await access(p);
      return p;
    } catch {}
  }
  // Allow an installed 7-Zip on PATH.
  try {
    await run('7z', ['i']);
    return '7z';
  } catch {
    throw new Error('7-Zip is required. Install it or place 7z.exe and its supporting files in tools/.');
  }
}
async function run(command, args, progressLabel) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, progressLabel ? [...args, '-bsp1'] : args, {
      stdio: ['ignore', progressLabel ? 'pipe' : 'ignore', 'ignore'],
      windowsHide: true,
    });
    if (progressLabel) {
      let pending = '';
      let lastPercent = -1;
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        const output = pending + chunk;
        for (const [, value] of output.matchAll(/(?:^|[\r\n\x08])\s*(\d{1,3})%/g)) {
          const percent = Number(value);
          if (percent > lastPercent && percent <= 100) {
            console.log(`${progressLabel}   ${percent}%`);
            lastPercent = percent;
          }
        }
        pending = output.slice(-8);
      });
    }
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`7-Zip failed with exit code ${code}.`)),
    );
  });
}
export async function install(options, overrides = {}) {
  requireSource(options);
  const deps = { exists, statfs, find7z, download, verifyArchive, run, stockFiles, ...overrides };
  const { root, archive, existing, monolith } = options;
  const game = path.join(root, 'Game');
  if (await deps.exists(game))
    throw new Error(`Game already exists: ${game}. No installation files were changed.`);
  for (const name of ['zonem.script', 'zonem_render.script', 'zonem_loot.script', 'zonem_admin.script', 'zonem_ui.script', 'zonem_menu.script', 'zonem_loadout.script'])
    await access(path.join(root, 'payload', 'client', 'gamedata', 'scripts', name));
  const space = await deps.statfs(root);
  const needed = 25 * GB;
  if (Number(space.bavail) * Number(space.bsize) < needed)
    throw new Error(`At least ${needed / GB} GiB of free disk space is required in the launcher directory.`);
  const source = existing && await existingSource(existing, root, deps.stockFiles);
  const seven = await deps.find7z(root);
  const work = await mkdtemp(path.join(root, '.zonem-install-'));
  try {
    const release = monolith || path.join(work, 'monolith.zip');
    const stage = path.join(work, 'Game');
    await mkdir(stage);
    if (source) {
      console.log('Importing verified Anomaly 1.5.3 files...');
      await importStock(source, stage, deps.stockFiles);
    } else {
      console.log('Verifying Anomaly archive...');
      await deps.verifyArchive(archive, 'stock');
      console.log('Extracting Anomaly...');
      await deps.run(seven, ['x', archive, `-o${stage}`, '-y', '-bso0'], 'Extracting Anomaly');
    }
    if (!monolith) {
      console.log('Downloading Monolith release...');
      await deps.download(RELEASE, release);
    }
    console.log('Verifying Monolith archive...');
    await deps.verifyArchive(release, 'monolith');
    console.log('Applying Monolith...');
    await deps.run(seven, ['x', release, `-o${stage}`, '-y', '-bso0'], 'Applying Monolith');
    for (const required of ['bin/AnomalyDX11.exe', 'fsgame.ltx', 'db/mods/00_modded_exes_gamedata.db0'])
      if (!(await deps.exists(path.join(stage, required))))
        throw new Error(`Extracted installation is missing ${required}.`);
    const scripts = path.join(stage, 'gamedata', 'scripts');
    await mkdir(scripts, { recursive: true });
    for (const directory of ['appdata/logs', 'appdata/savedgames', 'appdata/screenshots', 'db/addons', 'db/patches'])
      await mkdir(path.join(stage, directory), { recursive: true });
    for (const name of ['zonem.script', 'zonem_render.script', 'zonem_loot.script', 'zonem_admin.script', 'zonem_ui.script', 'zonem_menu.script', 'zonem_loadout.script'])
      await copyFile(
        path.join(root, 'payload', 'client', 'gamedata', 'scripts', name),
        path.join(scripts, name),
      );
    const contentPath = path.resolve(root, 'payload/launcher/content.mjs');
    if (await exists(contentPath)) {
      const content = await import(pathToFileURL(contentPath));
      if (content.customClientEngine) {
        const { withClientEngine } = await import(pathToFileURL(path.resolve(root, 'payload/launcher/client-engine.mjs')));
        await withClientEngine(root, work, { upstream: content.upstreamClientEngine, custom: content.customClientEngine },
          () => {});
      }
    }
    if (await deps.exists(game))
      throw new Error(`Game appeared during installation: ${game}. Refusing to overwrite it.`);
    console.log('Finalizing installation...');
    await rename(stage, game);
    console.log(`Installed: ${game}`);
  } finally {
    try {
      await rm(work, { recursive: true, force: true });
    } catch (error) {
      console.error(`Could not remove installer staging folder ${work}: ${error.message}`);
    }
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await install(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`Installation failed: ${error.message}`);
    process.exitCode = 1;
  }
}
