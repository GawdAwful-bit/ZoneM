import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const CACHE_FILE = '.zonem-content-cache.json';
const CACHE_MAX_BYTES = 32 * 1024;
const LARGE_DB = 32 * 1024 * 1024;
const READ_ONLY = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

// Anomaly 1.5.3 stock archives match the installer pins. Monolith MT 2026.12.26 files are
// pinned to the same verified overlay used by the installer and checked against both reference installs.
const manifest = `
bin/AnomalyDX11.exe 35018240 f3458ac5e85dba0a7443003ec934a79ea84243aaebfe01e38cac1526b3fb65fa
fsgame.ltx 2602 6ad36594a36076efa16545278ecb540ede7ae1eece1942d450a5431ba4d5fa30
default-44100.mhr 80354 2f4fac6d172a3cb68ebb63f325caa3b193df3c5330cbf10998a1cd70842621b2
default-48000.mhr 80354 3dcc7b744a666cfd72212d490eb377121b3a69b071bd19fe7f5ddb14786f40c9
bin/alsoft.ini 20127 3a9b04d2da63dd80877319754df9ad6b52a2ff6f84d1ed3cc049eb2b7a6e0341
bin/discord_game_sdk.dll 3876152 fcf6a965fa6e85d816fd0d128619dd62f0fd11b0f2f2169a8c861ef60f336e67
bin/icudt65.dll 27980288 40cbf615b25a4275fbea640bc05aef8086385e2794afe3c57aaed9077481ca1b
bin/icuuc65.dll 1890816 0e3bfa71eec8d4419ab15e828d222b98046a8310e5bb85141571493318016dbb
bin/nvngx_dlss.dll 58830448 2173e05733fde21c7ae77c7573d1d5b60d651e659f71708807a680afe2829e4d
bin/sl.common.dll 801408 9d39bf058d0dc64677fd4fab28c02b0564e16764bfdbe775d8dc5b759489cbb2
bin/sl.dlss.dll 419968 7779f3c653535808b6f98307de8b067ca38f1dba16e3c7362b13dcd7d4e7dabe
bin/sl.interposer.dll 647808 98ac2097902686441d6cbd1182fcf5cb15e9e7fa0744bfdf176ec728a4a49f1a
bin/sl.pcl.dll 359552 4a7bb40f1328cff599de932d5fc73cfd58bd32f3e29f7c19fa464ab3e2aaa440
bin/sl.reflex.dll 381056 cfbaed0b1c27d0ba415f67e2aeca32607adf2b83be084ee8ad49f7e34c89010c
bin/soft_oal.dll 998912 14256d3228dfa3af57011c723da1768575e013d126c5ef5c428ecaee1079e836
bin/tbb.dll 391040 325f009b65cb1af24fb0a31753712989ee6e836b9ba0f5185fda3eaad0ab5a5f
db/mods/00_modded_exes_gamedata.db0 703959 38eeb2a1459c1158131f921eb2d36a8e269073c41d80381f4d22a270324711e5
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
  const [file, size, sha256] = line.split(' ');
  return { file, size: Number(size), sha256 };
});

class ContentError extends Error {}

function problem(file, reason) {
  const location = file === '.' ? 'Game' : `Game/${file}`;
  return new ContentError(`${location} ${reason}. Restore the verified Anomaly 1.5.3 and Monolith MT 2026.12.26 files before joining.`);
}

async function info(path, label) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    throw problem(label, error.code === 'ENOENT' ? 'is missing' : 'could not be read');
  }
}

async function entries(game, folder) {
  const path = join(game, folder);
  if (!(await info(path, folder || '.')).isDirectory()) throw problem(folder || '.', 'must be a local directory');
  try {
    return await readdir(path, { withFileTypes: true });
  } catch {
    throw problem(folder || '.', 'could not be read');
  }
}

async function checkArchives(game, folder, expected) {
  for (const entry of await entries(game, folder)) {
    const file = `${folder}/${entry.name}`;
    if (entry.isSymbolicLink()) throw problem(file, 'must be local stock content');
    if (entry.isDirectory()) await checkArchives(game, file, expected);
    else if (/\.(?:db|xdb)\d*$/i.test(entry.name) && !expected.has(file.toLowerCase())) {
      throw problem(file, 'is an unexpected game archive');
    }
  }
}

async function checkLibraries(game, expected) {
  for (const folder of ['', 'bin']) {
    for (const entry of await entries(game, folder)) {
      const file = folder ? `${folder}/${entry.name}` : entry.name;
      if (/\.dll$/i.test(entry.name) && !expected.has(file.toLowerCase())) {
        throw problem(file, 'is an unexpected DLL');
      }
    }
  }
}

function identity(stats) {
  return [stats.dev, stats.ino, stats.size, stats.birthtimeNs, stats.mtimeNs, stats.ctimeNs].join(':');
}

async function verifyFile(game, asset, cached) {
  const { file, size, sha256 } = asset;
  const path = join(game, file);
  const stats = await info(path, file);
  if (!stats.isFile()) throw problem(file, 'must be a local file');
  if (stats.size !== BigInt(size)) throw problem(file, 'has the wrong size');
  const before = identity(stats);
  const fingerprint = `${sha256}:${before}`;
  if (cached === fingerprint && stats.ino !== 0n) return fingerprint;

  let handle;
  try {
    handle = await open(path, READ_ONLY);
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || identity(opened) !== before) throw problem(file, 'changed during verification');
    const hash = createHash('sha256');
    if (size) {
      for await (const chunk of handle.createReadStream({ autoClose: false, end: size - 1, highWaterMark: 1024 * 1024 })) {
        hash.update(chunk);
      }
    }
    if (identity(await info(path, file)) !== before) throw problem(file, 'changed during verification');
    if (hash.digest('hex') !== sha256) throw problem(file, 'does not match the expected SHA-256');
    return fingerprint;
  } catch (error) {
    if (error instanceof ContentError) throw error;
    throw problem(file, 'could not be verified');
  } finally {
    await handle?.close();
  }
}

async function readCache(path) {
  try {
    const stats = await lstat(path);
    if (!stats.isFile() || stats.size > CACHE_MAX_BYTES) return {};
    const handle = await open(path, READ_ONLY);
    try {
      const buffer = Buffer.alloc(CACHE_MAX_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead !== stats.size) return {};
      const hint = JSON.parse(buffer.toString('utf8', 0, bytesRead));
      return hint?.version === 1 && hint.files && typeof hint.files === 'object' ? hint.files : {};
    } finally {
      await handle.close();
    }
  } catch {
    return {};
  }
}

async function writeCache(path, files) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify({ version: 1, files }) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } catch {
    // An unavailable cache falls back to checking the archive contents on the next launch.
    await rm(temporary, { force: true }).catch(() => {});
  }
}

// The optional client pin is populated only in a newly built launcher payload.
export const customClientEngine = null;
export const upstreamClientEngine = manifest.find(({ file }) => file === 'bin/AnomalyDX11.exe');

export function contentVerifier(assets, { cacheThreshold = LARGE_DB } = {}) {
  const expected = new Set(assets.map(({ file }) => file.toLowerCase()));
  return async (root, { cache = true } = {}) => {
    const install = resolve(root);
    const game = join(install, 'Game');
    await checkLibraries(game, expected);
    await checkArchives(game, 'db', expected);

    const cachePath = join(install, CACHE_FILE);
    const previous = cache ? await readCache(cachePath) : {};
    const next = Object.create(null);
    const verified = [];
    let changed = false;
    for (const asset of assets) {
      const cacheable = cache && asset.file.startsWith('db/') && asset.size >= cacheThreshold;
      const old = cacheable && previous[asset.file];
      const fingerprint = await verifyFile(game, asset, old);
      verified.push([asset, fingerprint]);
      if (cacheable) {
        next[asset.file] = fingerprint;
        if (old !== fingerprint) changed = true;
      }
    }
    for (const [{ file, sha256 }, fingerprint] of verified) {
      const stats = await info(join(game, file), file);
      if (!stats.isFile() || `${sha256}:${identity(stats)}` !== fingerprint) {
        throw problem(file, 'changed during verification');
      }
    }
    if (changed) await writeCache(cachePath, next);
  };
}

const verifyStock = contentVerifier(manifest);
const verifyCustom = customClientEngine && contentVerifier(manifest.map((asset) => asset === upstreamClientEngine
  ? { ...asset, ...customClientEngine } : asset));

export function verifyContent(root, { stockEngine = false, ...options } = {}) {
  return (stockEngine || !verifyCustom ? verifyStock : verifyCustom)(root, options);
}
