import { closeSync, existsSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Only read the selected graphics settings and engine log. Never echo lines,
// account names, filenames, invite details or arbitrary engine error messages.
function read(path, limit) {
  const stat = lstatSync(path, {throwIfNoEntry:false});
  if (!stat?.isFile() || stat.size > limit) return '';
  const fd = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(stat.size);
    return buffer.toString('latin1', 0, readSync(fd, buffer));
  } finally { closeSync(fd); }
}

export function terrainReport(root) {
  const game = join(root,'Game');
  const app = join(game,'appdata');
  const logs = join(app,'logs');
  const files = readdirSync(logs, {withFileTypes:true})
    .filter(f => f.isFile() && /^xray_.*\.log$/i.test(f.name))
    .map(f => join(logs,f.name)).sort((a,b) => lstatSync(b).mtimeMs - lstatSync(a).mtimeMs);
  const log = files.length ? read(files[0], 64*1024*1024) : '';
  const settings = read(join(app,'zonem-user.ltx'), 512*1024);
  const lines = ['ZoneM terrain check (read only)'];
  const version = read(join(root,'payload','version.txt'),64).trim();
  if (/^v\d+\.\d+\.\d+$/.test(version)) lines.push('Build '+version);
  if (log) {
    const gpu = log.match(/^\* GPU \[vendor:[\da-f]+\]-\[device:[\da-f]+\]:\s*(?:NVIDIA (?:GeForce )?|AMD (?:Radeon )?)?((?:(?:RTX|GTX|RX) \d{3,4}|Arc [AB]\d{3})(?: (?:Ti|SUPER|XT|XTX))*)\b/im);
    const vram = log.match(/Texture memory:\s*(\d{1,6}) M/i);
    const maps = [...log.matchAll(/Loading HOM:.*?[\\/](l01_escape|l02_garbage)[\\/]level\.hom/gi)];
    lines.push('GPU '+(gpu?.[1] ?? 'unknown')+'   Texture memory '+(vram?.[1] ?? '?')+' MB',
      'Last supported map in log '+(maps.at(-1)?.[1] ?? 'unknown'));
    const missing = log.match(/^!.*?can't find texture[^\n]*/gmi) ?? [];
    lines.push('Missing textures '+missing.length+'   Terrain or detail '+missing.filter(l => /terrain|detail|grnd/i.test(l)).length);
    lines.push('Terrain shader fallbacks '+(log.match(/deffer_terrain_\w+\.ps is missing\. Replace with stub_default\.ps/gi)?.length ?? 0));
    const failures = [...log.matchAll(/Texture load HRESULT:\s*(0x[\da-f]{8})/gi)];
    lines.push('Texture load failures '+failures.length+(failures.length ? '   '+failures[0][1] : ''),
      'Shader errors '+(log.match(/^.*(?:error X\d{4}|shader compilation failed|failed to compile shader)/gmi)?.length ?? 0));
  } else lines.push('No readable engine log');
  const cache = join(app,'shaders_cache','r4');
  const shaders = existsSync(cache) ? readdirSync(cache).filter(n => /^deffer_(?:impl|terrain)/i.test(n)) : [];
  lines.push('Cached terrain shader groups '+shaders.length);
  if (!settings) lines.push('No saved renderer settings');
  for (const match of settings.matchAll(/^(renderer|r2_terrain_z_prepass|r3_msaa|r4_enable_tessellation|r2_steep_parallax|r2_detail_bump|texture_lod|r__tf_mipbias|ssfx_terrain_quality|vid_mode)[ \t]+(on|off|renderer_r\d|st_opt_\w{1,7}|\d{3,5}x\d{3,5}|[-\d.]+|\([0-9., -]{1,70}\))\r?$/gm))
    lines.push(match[1]+' '+match[2]);
  return lines.join('\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { console.log(terrainReport(resolve(process.argv[2] ?? '.'))); }
  catch { console.error('Cannot read ZoneM graphics data. Run the game once and check the folder.'); process.exitCode=1; }
}
