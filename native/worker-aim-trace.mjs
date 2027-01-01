import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { enginePin, transformWorkerSource } from './worker-mode.mjs';

export const marker = 'ZM_WORKER_AIM_TRACE_V1';
export const aimTraceLimit = 4096;
const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const deviceHeader = 'src/xrEngine/device.h';
const deviceSource = 'src/xrEngine/device.cpp';
const shooting = 'src/xrGame/ShootingObject.cpp';
const manager = 'src/xrGame/Level_Bullet_Manager.cpp';
const header = 'src/xrGame/Level_Bullet_Manager.h';
const normalize = value => value.replaceAll('\r\n', '\n');

const changes = {
  [shooting]: [
    ['#include "game_cl_single.h"', '#include "game_cl_single.h"\n#include "ai/stalker/ai_stalker.h"\n\n#include <atomic>'],
    ['void CShootingObject::FireBullet(const Fvector& pos,', `namespace
{
u32 ReserveZoneMAimTrace(u16 parent_id, u16 weapon_id)
{
	static const bool enabled = [] {
		wchar_t setting[2] = {};
  return IsZoneMWorkerMode() && GetEnvironmentVariableW(L"ZONEM_WORKER_AIM_TRACE", setting, 2) == 1 && setting[0] == L'1';
	}();
	if (!enabled || !IsGameTypeSingle() || weapon_id == u16(-1)) return 0;
	static std::atomic<u32> count{0};
	constexpr u32 limit = ${aimTraceLimit};
	if (count.load(std::memory_order_relaxed) > limit || !smart_cast<CAI_Stalker*>(Level().Objects.net_Find(parent_id)))
		return 0;
	const u32 sequence = count.fetch_add(1, std::memory_order_relaxed) + 1;
	if (sequence <= limit) return sequence;
	if (sequence == limit + 1)
		Msg("${marker} ${enginePin} limit %lu", GetCurrentProcessId());
	return 0;
}
}

void CShootingObject::FireBullet(const Fvector& pos,`],
    ['\tFvector dir;\n\trandom_dir(dir, shot_dir, fire_disp);', `	const u32 traceSequence = ReserveZoneMAimTrace(parent_id, weapon_id);
	Fvector traceStart{}, traceAim{};
	if (traceSequence)
	{
		traceStart = pos;
		traceAim = shot_dir;
	}
	Fvector dir;
	random_dir(dir, shot_dir, fire_disp);`],
    ['\tLevel().BulletManager().AddBullet(pos,', '\tu32 tracedBulletId = 0;\n\tconst u32 traceAt = traceSequence ? Device.dwTimeGlobal : 0;\n\tLevel().BulletManager().AddBullet(pos,'],
    ['\t                                  iShotNum);', `	                                  iShotNum,
	                                  traceSequence ? &tracedBulletId : nullptr);
	if (traceSequence)
		Msg("${marker} ${enginePin} shot %lu %u %u %u %u %u %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g",
			GetCurrentProcessId(), traceSequence, traceAt, unsigned(parent_id), unsigned(weapon_id), tracedBulletId, fire_disp,
			traceStart.x, traceStart.y, traceStart.z, traceAim.x, traceAim.y, traceAim.z, dir.x, dir.y, dir.z);`],
  ],
  [manager]: [
    ['                               int iShotNum)\n{\n\tVERIFY(u16(-1)!=cartridge.bullet_material_idx);',
      '                               int iShotNum, u32* tracedBulletId)\n{\n\tVERIFY(u16(-1)!=cartridge.bullet_material_idx);'],
    ['\tbullet.flags.aim_bullet = AimBullet;\n\n\t// demonized - bullet on init callback',
      '\tbullet.flags.aim_bullet = AimBullet;\n\tif (tracedBulletId) *tracedBulletId = bullet.bulletId;\n\n\t// demonized - bullet on init callback'],
  ],
  [header]: [
    ['bool SendHit, bool AimBullet = false, int iShotNum = 0);',
      'bool SendHit, bool AimBullet = false, int iShotNum = 0, u32* tracedBulletId = nullptr);'],
  ],
};
export const aimTraceSources = Object.freeze(Object.keys(changes));

function regularFile(root, path) {
  const parts = path.split('/');
  let file = root;
  for (const [index, part] of parts.entries()) {
    file = join(file, part);
    const stat = lstatSync(file);
    if (index === parts.length - 1 ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory())
      throw Error(`Unsafe worker aim trace source: ${path}`);
  }
  return file;
}

function replaceSources(edits) {
  const token = randomUUID();
  const temporary = [];
  const replaced = [];
  let keepBackups = false;
  try {
    for (const edit of edits) {
      edit.staged = `${edit.file}.zonem-aim-trace-${token}.new`;
      edit.backup = `${edit.file}.zonem-aim-trace-${token}.old`;
      for (const [file, bytes] of [[edit.staged, edit.patched], [edit.backup, edit.original]]) {
        const fd = openSync(file, 'wx');
        temporary.push(file);
        try { writeFileSync(fd, bytes, 'latin1'); }
        finally { closeSync(fd); }
      }
    }
    for (const { file, original } of edits)
      if (readFileSync(file, 'latin1') !== original) throw Error('Engine source changed during preflight');
    for (const edit of edits) {
      renameSync(edit.staged, edit.file);
      replaced.push(edit);
    }
  } catch (error) {
    const failures = [];
    for (const { backup, file } of replaced.reverse()) {
      try { renameSync(backup, file); }
      catch (failure) { failures.push(failure); }
    }
    if (failures.length) {
      keepBackups = true;
      throw new AggregateError([error, ...failures], `Aim trace rollback failed. Backups end in .zonem-aim-trace-${token}.old`);
    }
    throw error;
  } finally {
    if (!keepBackups) for (const file of temporary) {
      try { unlinkSync(file); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
}

export function workerAimTrace(checkout, { apply = false } = {}) {
  const root = realpathSync.native(checkout);
  if (apply && lstatSync(reference, { throwIfNoEntry: false }) && !relative(root, realpathSync.native(reference)))
    throw Error('The pinned reference checkout is read-only');
  const git = (...args) => execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', '-C', root, ...args],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).toString('latin1');
  if (relative(root, realpathSync.native(git('rev-parse', '--show-toplevel').trim())) || git('rev-parse', 'HEAD').trim() !== enginePin)
    throw Error(`Expected a checkout root at Monolith ${enginePin}`);
  const pinned = path => git('show', `${enginePin}:${path}`);
  const read = path => readFileSync(regularFile(root, path), 'latin1');
  const workerHeader = transformWorkerSource(deviceHeader, pinned(deviceHeader));
  const workerGate = normalize(transformWorkerSource(deviceSource, pinned(deviceSource)))
    .match(/ENGINE_API bool IsZoneMWorkerMode\(\)\n\{[\s\S]*?\n\}/)?.[0];
  if (normalize(read(deviceHeader)) !== normalize(workerHeader) || !workerGate || !normalize(read(deviceSource)).includes(workerGate))
    throw Error('Apply the pinned experimental worker patch first');

  const edits = aimTraceSources.map(path => {
    const file = regularFile(root, path);
    const original = readFileSync(file, 'latin1');
    if (normalize(original) !== normalize(pinned(path))) throw Error(`Aim trace source differs from the pin: ${path}`);
    const eol = original.includes('\r\n') ? '\r\n' : '\n';
    let patched = original;
    for (const [anchor, replacement] of changes[path]) {
      const exact = anchor.replaceAll('\n', eol);
      if (patched.split(exact).length !== 2) throw Error(`Expected one aim trace anchor in ${path}`);
      patched = patched.replace(exact, () => replacement.replaceAll('\n', eol));
    }
    return { file, original, patched };
  });
  if (apply) replaceSources(edits);
  return { pin: enginePin, files: aimTraceSources, applied: apply };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [checkout, flag, ...extra] = process.argv.slice(2);
  if (!checkout || checkout.startsWith('-') || (flag && flag !== '--apply') || extra.length) {
    console.error('Usage: node native/worker-aim-trace.mjs CHECKOUT [--apply]');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(workerAimTrace(checkout, { apply: flag === '--apply' }))); }
    catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
