import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Lua } from 'wasmoon-lua5.1';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

export async function auditRemotePlayers(mode) {
  if (!['visual', 'stock', 'unavailable', 'missing-body', 'throwing-body'].includes(mode)) {
    throw new Error('Unknown remote player safety fixture');
  }
  const lua = await Lua.create();
  try {
    lua.ctx.mode = mode;
    lua.ctx.clientSource = read('../client/gamedata/scripts/zonem.script');
    lua.ctx.rendererSource = read('../client/gamedata/scripts/zonem_render.script');
    const report = {};
    lua.ctx.result = (key, value) => { report[key] = value; };
    await lua.doString(read('./remote-player-safety.lua'));
    return report;
  } finally {
    lua.global.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) throw new Error('Usage: node harness/remote-player-safety.mjs');
  const report = {};
  for (const mode of ['visual', 'stock', 'unavailable', 'missing-body', 'throwing-body']) {
    report[mode] = await auditRemotePlayers(mode);
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  const failure = report['throwing-body'];
  if (failure.orphanedRoots > 0 || !failure.recoveredAfterLevelReset) process.exitCode = 1;
}
