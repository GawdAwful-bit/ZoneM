import { execFileSync } from 'node:child_process';
import { createHash,randomUUID } from 'node:crypto';
import { closeSync,linkSync,lstatSync,openSync,readFileSync,realpathSync,renameSync,unlinkSync,writeFileSync } from 'node:fs';
import { join,relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { enginePin,transformWorkerSource } from './worker-mode.mjs';

export const marker = 'ZM_WORKER_SIGHT_TRACE_V1';
export const sightTraceLimits = Object.freeze({ sight:4096,shot:1024,pose:1024 });
const reference = fileURLToPath(new URL('../.local/engine9',import.meta.url));
const deviceHeader = 'src/xrEngine/device.h';
const deviceSource = 'src/xrEngine/device.cpp';
const shooting = 'src/xrGame/ShootingObject.cpp';
const header = 'zonem_worker_sight_trace.h';
export const sightTraceHeader = `src/xrGame/${header}`;
const normalize = value => value.replaceAll('\r\n','\n');

// Exact normalized outputs of the existing aim trace and detail graphics patches.
const prerequisites = {
  [shooting]:'b903b481d0f2cc65ef2ceb708f496bcb2cbd5f3fce85213025874814c6a69689',
  'src/xrGame/Level_Bullet_Manager.cpp':'b95886d2e1a07d0cab5d670396a93f5ad15d4535ae1285f631fd25ba30d6ba32',
  'src/xrGame/Level_Bullet_Manager.h':'1d01bac95d32fcdf8ed11578643c5241ee649a888cd8b20071e353c66ac21f01',
  'src/Layers/xrRender/DetailManager.cpp':'73a910f1e7e46692ef27c327c47386f10c7874be4ff43f2fe552ed2b1992598f',
};

const traceHeader = `#pragma once

#include "Level.h"
#include "../xrEngine/device.h"
#include <atomic>

namespace ZoneMWorkerSight
{
constexpr u16 noObject = u16(-1);

struct Options
{
	u16 shooter = noObject;
	u16 target = noObject;
};

inline u16 ReadId(const wchar_t* name, u16 fallback)
{
	wchar_t value[6] = {};
	const DWORD length = GetEnvironmentVariableW(name, value, 6);
	if (length == 0) return fallback;
	if (length >= 6) return 0;
	u32 id = 0;
	for (DWORD i = 0; i < length; ++i)
	{
		if (value[i] < L'0' || value[i] > L'9') return 0;
		id = 10 * id + (value[i] - L'0');
	}
	return id < noObject ? u16(id) : 0;
}

inline const Options& Settings()
{
	static const auto options = [] {
		wchar_t enabled[2] = {};
		if (!IsZoneMWorkerMode() || GetEnvironmentVariableW(L"ZONEM_WORKER_SIGHT_TRACE", enabled, 2) != 1 || enabled[0] != L'1')
			return Options{};
		const u16 shooter = ReadId(L"ZONEM_WORKER_SIGHT_SHOOTER", 0);
		const u16 target = ReadId(L"ZONEM_WORKER_SIGHT_TARGET", noObject);
		if (!shooter || !target || shooter == target) return Options{};
		return Options{shooter, target};
	}();
	return options;
}

inline bool IsShooter(u16 id)
{
	return id != noObject && id == Settings().shooter && IsGameTypeSingle();
}

template<u32 limit>
inline u32 Reserve(std::atomic<u32>& counter, const char* stream)
{
	u32 value = counter.load(std::memory_order_relaxed);
	while (value <= limit)
	{
		if (!counter.compare_exchange_weak(value, value + 1, std::memory_order_relaxed)) continue;
		if (value < limit) return value + 1;
		Msg("${marker} ${enginePin} limit %lu %s %u", GetCurrentProcessId(), stream, limit);
		break;
	}
	return 0;
}

struct SightSample
{
	u32 sequence = 0;
	u32 count = 0;
	u32 previousAt = 0;
	u32 currentAt = 0;
	float horizon = -1.f;
	Fvector base{};
	Fvector previous{};
	Fvector current{};
};

inline u32 BeginSight(u16 shooter, u16 target)
{
	if (!IsShooter(shooter) || target == noObject || (Settings().target != noObject && target != Settings().target)) return 0;
	static std::atomic<u32> count{0};
	return Reserve<${sightTraceLimits.sight}>(count, "sight");
}

inline void LogSight(const SightSample& sample, u16 shooter, u16 target,
	unsigned action, u32 state, bool visible, bool exact, const Fvector& predicted, const Fvector& root,
	const Fvector& eye, float headYaw, float headPitch, float aimYaw, float aimPitch)
{
	Msg("${marker} ${enginePin} sight %lu %u %u %u %u %u %u %u %u %u %u %u %u %.9g"
		" %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g"
		" %.9g %.9g %.9g %.9g", GetCurrentProcessId(), sample.sequence, Device.dwTimeGlobal, Device.dwFrame,
		unsigned(shooter), unsigned(target), action, state, unsigned(visible), unsigned(exact), sample.count,
		sample.previousAt, sample.currentAt, sample.horizon, VPUSH(sample.base), VPUSH(predicted), VPUSH(root),
		VPUSH(sample.previous), VPUSH(sample.current), VPUSH(eye), headYaw, headPitch, aimYaw, aimPitch);
}

struct FireParams
{
	const u16 shooter;
	const u16 weapon;
	const bool enabled;
	const char* branch = "unobserved";
	u16 enemy = noObject;
	u32 at = 0;
	u32 frame = 0;
	Fvector origin{};
	Fvector direction{};
	Fvector eye{};
	Fvector eyeDirection{};
	float headYaw = 0.f;
	float headPitch = 0.f;
	float aimYaw = 0.f;
	float aimPitch = 0.f;

	FireParams(u16 shooterId, u16 weaponId) : shooter(shooterId), weapon(weaponId),
		enabled(weaponId != noObject && IsShooter(shooterId)) {}
};

inline thread_local FireParams* activeParams = nullptr;

class ParamsScope
{
	FireParams* const previous = activeParams;
public:
	explicit ParamsScope(FireParams& params) { activeParams = params.enabled ? &params : nullptr; }
	~ParamsScope() { activeParams = previous; }
	ParamsScope(const ParamsScope&) = delete;
	ParamsScope& operator=(const ParamsScope&) = delete;
};

class ShotScope;
inline thread_local const ShotScope* activeShot = nullptr;

class ShotScope
{
	const ShotScope* const previous = activeShot;
public:
	const FireParams& params;
	const bool burstStart;
	const int shotNumber;

	ShotScope(const FireParams& sample, bool cached, int number) : params(sample), burstStart(cached), shotNumber(number)
	{
		activeShot = sample.enabled ? this : nullptr;
	}
	~ShotScope() { activeShot = previous; }
	ShotScope(const ShotScope&) = delete;
	ShotScope& operator=(const ShotScope&) = delete;
};

inline u32 BeginShot(u16 shooter, u16 weapon)
{
	if (!activeShot || activeShot->params.shooter != shooter || activeShot->params.weapon != weapon) return 0;
	static std::atomic<u32> count{0};
	return Reserve<${sightTraceLimits.shot}>(count, "shot");
}

inline void LogShot(const ShotScope& shot, u32 sequence, u32 at, u32 frame, u32 bullet,
	const Fvector& start, const Fvector& pre)
{
	const auto& sample = shot.params;
	Msg("${marker} ${enginePin} shot %lu %u %u %u %u %u %u %u %d %u %u %s %u"
		" %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g"
		" %.9g %.9g %.9g %.9g", GetCurrentProcessId(), sequence, at, frame, unsigned(sample.shooter), unsigned(sample.weapon),
		bullet, unsigned(shot.burstStart), shot.shotNumber, sample.at, sample.frame, sample.branch, unsigned(sample.enemy),
		VPUSH(sample.origin), VPUSH(sample.direction), VPUSH(start), VPUSH(pre), VPUSH(sample.eye), VPUSH(sample.eyeDirection),
		sample.headYaw, sample.headPitch, sample.aimYaw, sample.aimPitch);
}

inline u32 BeginPose(u16 target)
{
	const auto& options = Settings();
	if (options.shooter == noObject || options.target == noObject || target != options.target || !IsGameTypeSingle()) return 0;
	static std::atomic<u32> count{0};
	return Reserve<${sightTraceLimits.pose}>(count, "pose");
}

inline void LogPose(u32 sequence, u16 target, const Fvector& before, const Fvector& requested, const Fvector& after)
{
	Msg("${marker} ${enginePin} pose %lu %u %u %u %u %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g %.9g",
		GetCurrentProcessId(), sequence, Device.dwTimeGlobal, Device.dwFrame, unsigned(target),
		VPUSH(before), VPUSH(requested), VPUSH(after));
}
}
`;

const sight = 'src/xrGame/sight_action.cpp';
const fire = 'src/xrGame/ai/stalker/ai_stalker_fire.cpp';
const weapon = 'src/xrGame/WeaponMagazined.cpp';
const pose = 'src/xrGame/script_game_object2.cpp';
export const sightTraceSources = Object.freeze([sight,fire,weapon,shooting,pose]);
const include = (after,path=header) => [after,`${after}\n#include "${path}"`];

const changes = {
  [sight]:[
    include('#include "Actor.h"'),
    ['void CSightAction::predict_object_position(bool use_exact_position)\n{', `void CSightAction::predict_object_position(bool use_exact_position)
{
	ZoneMWorkerSight::SightSample trace;
	if (m_object_to_look) trace.sequence = ZoneMWorkerSight::BeginSight(m_object->ID(), m_object_to_look->ID());
	const auto logSight = [&](bool visible) {
		if (!trace.sequence) return;
		const auto& head = m_object->movement().m_head;
		ZoneMWorkerSight::LogSight(trace, m_object->ID(), m_object_to_look->ID(), unsigned(m_sight_type),
			m_state_fire_object, visible, use_exact_position, m_vector3d, m_object_to_look->Position(),
			m_object->eye_matrix.c, head.current.yaw, head.current.pitch, head.target.yaw, head.target.pitch);
	};`],
    ['\t\tm_vector3d = m_object->sight().object_position();\n\t\treturn;', `		m_vector3d = m_object->sight().object_position();
		if (trace.sequence) trace.base = m_vector3d;
		logSight(false);
		return;`],
    ['\tu32 const count = m_object_to_look->ps_Size();\n\tif (count > 1)', `	u32 const count = m_object_to_look->ps_Size();
	if (trace.sequence)
	{
		trace.base = m_vector3d;
		trace.count = count;
	}
	if (count > 1)`],
    ['\t\tif (Device.dwTimeGlobal - previous_position.dwTime < 300)', `		if (trace.sequence)
		{
			trace.previousAt = previous_position.dwTime;
			trace.currentAt = current_position.dwTime;
			trace.previous = previous_position.vPosition;
			trace.current = current_position.vPosition;
		}
		if (Device.dwTimeGlobal - previous_position.dwTime < 300)`],
    ['\t\t\t\tm_vector3d.mad(velocity, predict_time);', '\t\t\t\tm_vector3d.mad(velocity, predict_time);\n\t\t\t\tif (trace.sequence) trace.horizon = predict_time;'],
    ['\texecute_position(m_object->eye_matrix.c);\n}\n\nvoid CSightAction::execute_fire_object()',
      '\texecute_position(m_object->eye_matrix.c);\n\tlogSight(true);\n}\n\nvoid CSightAction::execute_fire_object()'],
  ],
  [fire]:[include('#include "ai_stalker_impl.h"','../../'+header)],
  [weapon]:[
    include('#include "HudSound.h"'),
    ['\t\tE->g_fireParams(this, p1, d);', `		ZoneMWorkerSight::FireParams traceParams(E->ID(), ID());
		{
			ZoneMWorkerSight::ParamsScope capture(traceParams);
			E->g_fireParams(this, p1, d);
		}`],
    ['\t\t\tif (m_iShotNum > m_iBaseDispersionedBulletsCount)\n\t\t\t\tFireTrace(p1, d);\n\t\t\telse\n\t\t\t\tFireTrace(m_vStartPos, m_vStartDir);', `			{
				ZoneMWorkerSight::ShotScope sightShot(traceParams, m_iShotNum <= m_iBaseDispersionedBulletsCount, m_iShotNum);
				if (m_iShotNum > m_iBaseDispersionedBulletsCount)
					FireTrace(p1, d);
				else
					FireTrace(m_vStartPos, m_vStartDir);
			}`],
  ],
  [shooting]:[
    include('#include "ai/stalker/ai_stalker.h"'),
    ['\tconst u32 traceSequence = ReserveZoneMAimTrace(parent_id, weapon_id);\n\tFvector traceStart{}, traceAim{};\n\tif (traceSequence)',
      '\tconst u32 traceSequence = ReserveZoneMAimTrace(parent_id, weapon_id);\n\tconst u32 sightSequence = ZoneMWorkerSight::BeginShot(parent_id, weapon_id);\n\tconst auto* sightShot = ZoneMWorkerSight::activeShot;\n\tFvector traceStart{}, traceAim{};\n\tif (traceSequence || sightSequence)'],
    ['\tconst u32 traceAt = traceSequence ? Device.dwTimeGlobal : 0;',
      '\tconst u32 traceAt = (traceSequence || sightSequence) ? Device.dwTimeGlobal : 0;\n\tconst u32 sightFrame = sightSequence ? Device.dwFrame : 0;'],
    ['\t                                  traceSequence ? &tracedBulletId : nullptr);\n\tif (traceSequence)', `	                                  (traceSequence || sightSequence) ? &tracedBulletId : nullptr);
	if (sightSequence)
		ZoneMWorkerSight::LogShot(*sightShot, sightSequence, traceAt, sightFrame, tracedBulletId, traceStart, traceAim);
	if (traceSequence)`],
  ],
  [pose]:[
    include('#include "script_game_object_impl.h"'),
    ['\t\tF.c = pos;\n\t\tobj->movement().detail().make_inactual();', `		F.c = pos;
		const u32 sightPose = ZoneMWorkerSight::BeginPose(obj->ID());
		const Fvector sightBefore = sightPose ? obj->Position() : Fvector{};
		obj->movement().detail().make_inactual();`],
    ['\t\tobj->ForceTransform(F);\n\t\t//\t\tactor->XFORM().c = pos;', `		obj->ForceTransform(F);
		if (sightPose) ZoneMWorkerSight::LogPose(sightPose, obj->ID(), sightBefore, pos, obj->Position());
		//		actor->XFORM().c = pos;`],
  ],
};

function replaceExact(text,anchor,replacement,path) {
  if (text.split(anchor).length!==2) throw Error(`Expected one sight trace anchor in ${path}: ${anchor.split('\n')[0]}`);
  return text.replace(anchor,()=>replacement);
}

function captureFireBranches(source) {
  const start = source.indexOf('void CAI_Stalker::g_fireParams(');
  const end = source.indexOf('void CAI_Stalker::g_WeaponBones(',start);
  if (start<0 || end<0) throw Error('Missing pinned stalker fire-parameter block');
  let block = source.slice(start,end);
  const branches = ['no-item','throw','non-weapon-eye','dead-last','animation','stand','crouch'];
  let index = 0;
  block = block.replace(/^(\t+)return;$/gm,(_,indent)=>`${indent}recordSightParams("${branches[index++]}");\n${indent}return;`);
  if (index!==branches.length) throw Error('Unexpected number of pinned fire-parameter returns');
  block = replaceExact(block,'\n{\n','\n{\n'+`	const auto recordSightParams = [&](const char* branch) {
		auto* sample = ZoneMWorkerSight::activeParams;
		if (!sample || sample->shooter != ID()) return;
		const auto& head = movement().m_head;
		const auto* enemy = memory().enemy().selected();
		sample->branch = branch;
		sample->enemy = enemy ? enemy->ID() : ZoneMWorkerSight::noObject;
		sample->at = Device.dwTimeGlobal;
		sample->frame = Device.dwFrame;
		sample->origin = P;
		sample->direction = D;
		sample->eye = eye_matrix.c;
		sample->eyeDirection = eye_matrix.k;
		sample->headYaw = head.current.yaw;
		sample->headPitch = head.current.pitch;
		sample->aimYaw = head.target.yaw;
		sample->aimPitch = head.target.pitch;
	};
`,fire);
  let sniperChecks = 0;
  block = block.replace(/^(\t+)if \(sniper_fire_mode\(\)\)$/gm,(_,indent)=>{
    sniperChecks++;
    return `${indent}const bool sniper = sniper_fire_mode();\n${indent}if (sniper)`;
  });
  if (sniperChecks!==3) throw Error('Unexpected number of pinned sniper branches');
  block = replaceExact(block,'\t\t\tif (movement().movement_type() == eMovementTypeStand)',
    '\t\t\tconst bool stationary = movement().movement_type() == eMovementTypeStand;\n\t\t\tif (stationary)',fire);
  block = replaceExact(block,'recordSightParams("animation");','recordSightParams(sniper ? "animation-sniper" : "animation-last");',fire);
  block = replaceExact(block,'recordSightParams("stand");',
    'recordSightParams(sniper ? "standing-sniper" : (stationary ? "standing-eye" : "moving-head"));',fire);
  block = replaceExact(block,'recordSightParams("crouch");','recordSightParams(sniper ? "crouch-sniper" : "crouch-eye");',fire);
  block = replaceExact(block,'\tVERIFY\t\t\t\t(!fis_zero(D.square_magnitude()));\n#endif',
    '\tVERIFY\t\t\t\t(!fis_zero(D.square_magnitude()));\n\trecordSightParams("debug-last");\n#endif',fire);
  return source.slice(0,start)+block+source.slice(end);
}

function regularFile(root,path) {
  let file = root;
  const parts = path.split('/');
  for (const [index,part] of parts.entries()) {
    file = join(file,part);
    const stat = lstatSync(file);
    if (index===parts.length-1 ? !stat.isFile() || stat.nlink!==1 : !stat.isDirectory())
      throw Error(`Unsafe worker sight trace source: ${path}`);
  }
  return file;
}

function applySources(root,edits,newFile,newBytes) {
  const token = randomUUID();
  const staged = [];
  const replaced = [];
  let keepBackups = false;
  function stage(path,kind,bytes) {
    const file = `${path}.zonem-sight-trace-${token}.${kind}`;
    const fd = openSync(file,'wx');
    staged.push(file);
    try { writeFileSync(fd,bytes,'latin1'); }
    finally { closeSync(fd); }
    return file;
  }
  try {
    const pending = edits.map(edit=>({ ...edit,staged:stage(edit.file,'new',edit.patched),backup:stage(edit.file,'old',edit.original) }));
    const headerFile = stage(newFile,'new',newBytes);
    for (const edit of pending)
      if (readFileSync(regularFile(root,edit.path),'latin1')!==edit.original) throw Error('Engine source changed during sight trace preflight');
    for (const edit of pending) {
      renameSync(edit.staged,edit.file);
      replaced.push(edit);
    }
    // Publish the new header last and exclusively, like the other staged files.
    linkSync(headerFile,newFile);
  } catch (error) {
    const failures = [];
    for (const { backup,file } of replaced.reverse()) {
      try { renameSync(backup,file); }
      catch (failure) { failures.push(failure); }
    }
    if (failures.length) {
      keepBackups = true;
      throw new AggregateError([error,...failures],`Sight trace rollback failed. Backups end in .zonem-sight-trace-${token}.old`);
    }
    throw error;
  } finally {
    if (!keepBackups) for (const file of staged) {
      try { unlinkSync(file); }
      catch (error) { if (error.code!=='ENOENT') throw error; }
    }
  }
}

export function workerSightTrace(checkout,{ apply=false }={}) {
  const root = realpathSync.native(checkout);
  if (apply && lstatSync(reference,{ throwIfNoEntry:false }) && !relative(root,realpathSync.native(reference)))
    throw Error('The pinned reference checkout is read-only');
  const git = (...args)=>execFileSync('git',['--no-replace-objects','--no-lazy-fetch','-C',root,...args],
    { stdio:['ignore','pipe','pipe'],windowsHide:true }).toString('latin1');
  if (relative(root,realpathSync.native(git('rev-parse','--show-toplevel').trim())) || git('rev-parse','HEAD').trim()!==enginePin)
    throw Error(`Expected a checkout root at Monolith ${enginePin}`);
  const pinned = path=>git('show',`${enginePin}:${path}`);
  const read = path=>readFileSync(regularFile(root,path),'latin1');
  const workerHeader = normalize(transformWorkerSource(deviceHeader,pinned(deviceHeader)));
  const workerGate = normalize(transformWorkerSource(deviceSource,pinned(deviceSource)))
    .match(/ENGINE_API bool IsZoneMWorkerMode\(\)\n\{[\s\S]*?\n\}/)?.[0];
  if (normalize(read(deviceHeader))!==workerHeader || !workerGate || !normalize(read(deviceSource)).includes(workerGate))
    throw Error('Apply the pinned experimental worker patch first');
  const newFile = join(root,sightTraceHeader);
  if (lstatSync(newFile,{ throwIfNoEntry:false })) throw Error('Worker sight trace header already exists');
  const upstream = new Map();
  for (const [path,expected] of Object.entries(prerequisites)) {
    const contents = read(path);
    if (createHash('sha256').update(normalize(contents),'latin1').digest('hex')!==expected)
      throw Error(`Expected the applied aim trace and detail graphics stack: ${path}`);
    upstream.set(path,contents);
  }
  const edits = sightTraceSources.map(path=>{
    const file = regularFile(root,path);
    const original = readFileSync(file,'latin1');
    if (normalize(original)!==normalize(upstream.get(path) ?? pinned(path))) throw Error(`Sight trace source differs from the pin: ${path}`);
    const eol = original.includes('\r\n') ? '\r\n' : '\n';
    let patched = normalize(original);
    for (const [anchor,replacement] of changes[path]) patched = replaceExact(patched,anchor,replacement,path);
    if (path===fire) patched = captureFireBranches(patched);
    return { path,file,original,patched:patched.replaceAll('\n',eol) };
  });
  if (apply) applySources(root,edits,newFile,traceHeader.replaceAll('\n',edits[0].original.includes('\r\n') ? '\r\n' : '\n'));
  return { pin:enginePin,files:[...sightTraceSources,sightTraceHeader],applied:apply };
}

if (import.meta.main) {
  const [checkout,flag,...extra] = process.argv.slice(2);
  if (!checkout || checkout.startsWith('-') || (flag && flag!=='--apply') || extra.length) {
    console.error('Usage: node native/worker-sight-trace.mjs CHECKOUT [--apply]');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(workerSightTrace(checkout,{ apply:flag==='--apply' }))); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
