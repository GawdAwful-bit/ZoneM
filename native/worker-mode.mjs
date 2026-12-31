import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const enginePin = '5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12';

const engine = 'src/xrEngine/';
const patches = {
  ['src/xrCore/xrParams.h']: [
    ['\tcpu_affinity,\n};', '\tcpu_affinity,\n\tzonem_peer_bones,\n};'],
  ],
  [`${engine}device.h`]: [
    ['extern ENGINE_API CRenderDevice Device;',
      'ENGINE_API bool IsZoneMWorkerMode();\nextern ENGINE_API CRenderDevice Device;'],
  ],
  [`${engine}device.cpp`]: [
    ['#include <chrono>', '#include <chrono>\n#include <thread>'],
    ['ENGINE_API CRenderDevice Device;', `ENGINE_API bool IsZoneMWorkerMode()
{
#if defined(INGAME_EDITOR) || defined(_EDITOR) || defined(DEDICATED_SERVER)
	return false;
#else
	static const bool enabled = [] {
		wchar_t value[2] = {};
		return GetEnvironmentVariableW(L"ZONEM_WORKER_MODE", value, 2) == 1 && value[0] == L'1';
	}();
	return enabled;
#endif
}

ENGINE_API CRenderDevice Device;`],
    ['load_screen_renderer.start(b_wait_user_input);',
      'load_screen_renderer.start(b_wait_user_input && !IsZoneMWorkerMode());'],
    ['void CRenderDevice::on_idle()\n{', `void CRenderDevice::on_idle()
{
	const bool worker = IsZoneMWorkerMode();
	const auto workerFrameStart = worker ? std::chrono::steady_clock::now() : std::chrono::steady_clock::time_point{};`],
    ['\tDevice.isRendering = true;\n\tDevice.LuaGCDone = false;', `	// End() owns precache countdown and cleanup. Keep it during loads.
	const bool skipWorkerRender = worker && g_pGameLevel && g_pGameLevel->bReady && !dwPrecacheFrame;
	Device.isRendering = true;
	Device.LuaGCDone = false;`],
    ['    if (PCL_currentFrame)\n        slReflexSleep(*PCL_currentFrame);',
      '    if (!skipWorkerRender && PCL_currentFrame)\n        slReflexSleep(*PCL_currentFrame);'],
    ['\tif (Device.Paused() || IsMainMenuActive() || ps_framelimiter)',
      '\tif (!skipWorkerRender && (Device.Paused() || IsMainMenuActive() || ps_framelimiter))'],
    ['\tif (b_is_Active && Begin())\n\t{', '\tif (!skipWorkerRender && b_is_Active && Begin())\n\t{'],
    ['\tif (!b_is_Active)\n\t\tSleep(1);', `	if (skipWorkerRender)
	{
		static bool announced = false;
		if (!announced)
		{
			Log("* ZoneM worker: steady-state scene drawing and presentation disabled");
			announced = true;
		}
		// Bound idle CPU use once presentation no longer provides pacing.
		std::this_thread::sleep_until(workerFrameStart + std::chrono::milliseconds(16));
	}
	else if (!b_is_Active)
		Sleep(1);`],
    ['\tseqAppStart.Process(rp_AppStart);\n\n\t//m_pRender->ClearTarget();\n\tSetForegroundWindow(m_hWnd);', `	if (IsZoneMWorkerMode())
		b_is_Active = TRUE;
	seqAppStart.Process(rp_AppStart);

	//m_pRender->ClearTarget();
	if (!IsZoneMWorkerMode())
		SetForegroundWindow(m_hWnd);`],
    ['void CRenderDevice::OnWM_Activate(WPARAM wParam, LPARAM lParam)\n{', `void CRenderDevice::OnWM_Activate(WPARAM wParam, LPARAM lParam)
{
	if (IsZoneMWorkerMode())
		return;
`],
  ],
  [`${engine}x_ray.cpp`]: [
    ['\t// Title window\n    logoWindow = CreateDialog',
      '\t// Title window\n\tif (!IsZoneMWorkerMode())\n\t{\n    logoWindow = CreateDialog'],
    ['\tUpdateWindow(logoWindow);\n', '\tUpdateWindow(logoWindow);\n\t}\n'],
    ['\tDestroyWindow(logoWindow);\n\tlogoWindow = NULL;',
      '\tif (logoWindow)\n\t\tDestroyWindow(logoWindow);\n\tlogoWindow = NULL;'],
  ],
  [`${engine}Device_Initialize.cpp`]: [
    ['\t\tm_hWnd = CreateWindowEx(WS_EX_TOPMOST,', `		const DWORD windowStyle = IsZoneMWorkerMode() ? WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE : WS_EX_TOPMOST;
		m_hWnd = CreateWindowEx(windowStyle,`],
  ],
  [`${engine}Device_create.cpp`]: [
    ['\tDWORD style;\n\tif (g_screenmode == 0)', `	if (IsZoneMWorkerMode())
		g_screenmode = 0;
	DWORD style;
	if (g_screenmode == 0)`],
    ['\tSetWindowPos(m_hWnd, HWND_TOP, monX, monY, w, h, SWP_FRAMECHANGED);',
      '\tSetWindowPos(m_hWnd, HWND_TOP, monX, monY, w, h,\n\t\tSWP_FRAMECHANGED | (IsZoneMWorkerMode() ? SWP_NOACTIVATE : 0));'],
    ['\tMapWindowPoints(m_hWnd, nullptr, reinterpret_cast<LPPOINT>(&winRect), 2);\n\tClipCursor(&winRect);\n\tSetActiveWindow(m_hWnd);', `	if (!IsZoneMWorkerMode())
	{
		MapWindowPoints(m_hWnd, nullptr, reinterpret_cast<LPPOINT>(&winRect), 2);
		ClipCursor(&winRect);
		SetActiveWindow(m_hWnd);
	}`],
  ],
  [`${engine}Device_destroy.cpp`]: [
    ['\tShowCursor(TRUE);\n\tClipCursor(NULL);\n\tm_pRender->ValidateHW();', `	if (!IsZoneMWorkerMode())
	{
		ShowCursor(TRUE);
		ClipCursor(NULL);
	}
	m_pRender->ValidateHW();`],
    ['\tShowCursor(TRUE);\n\tu32 tm_start', '\tif (!IsZoneMWorkerMode())\n\t\tShowCursor(TRUE);\n\tu32 tm_start'],
    ['\tShowCursor(FALSE);\n\tRECT winRect;\n\tGetClientRect(m_hWnd, &winRect);\n\tclientWidth = winRect.right;\n\tclientHeight = winRect.bottom;\n\tMapWindowPoints(m_hWnd, nullptr, reinterpret_cast<LPPOINT>(&winRect), 2);\n\tClipCursor(&winRect);', `	RECT winRect;
	GetClientRect(m_hWnd, &winRect);
	clientWidth = winRect.right;
	clientHeight = winRect.bottom;
	if (!IsZoneMWorkerMode())
	{
		ShowCursor(FALSE);
		MapWindowPoints(m_hWnd, nullptr, reinterpret_cast<LPPOINT>(&winRect), 2);
		ClipCursor(&winRect);
	}`],
    ['bool CRenderDevice::ChangeOutputMonitor(HMONITOR hTargetMon)\n{', `bool CRenderDevice::ChangeOutputMonitor(HMONITOR hTargetMon)
{
	if (IsZoneMWorkerMode())
		return false;`],
  ],
  [`${engine}xr_ioc_cmd.cpp`]: [
    ['\t\tu32 prev_mode = g_screenmode;\n\t\tCCC_Token::Execute(args);',
      '\t\tif (IsZoneMWorkerMode())\n\t\t\treturn;\n\t\tu32 prev_mode = g_screenmode;\n\t\tCCC_Token::Execute(args);'],
  ],
  [`${engine}EngineThreading.cpp`]: [
    ['#include "../../Include/xrRender/Kinematics.h"', `#include "../../Include/xrRender/Kinematics.h"
#include <unordered_set>

extern unsigned ZoneMCopyPeerBoneAnchors(const IGame_Level* level, Fvector* positions, unsigned capacity);`],
    ['void XRay::Engine::CalculateBonesThread()', `namespace
{
void ZoneMCalculatePeerBones(const xr_vector<SpatialSnapshot>& camera, const Fvector* anchors, unsigned count)
{
    constexpr float radius = 100.f;
    constexpr u32 renderableMask = STYPE_RENDERABLE | STYPE_RENDERABLESHADOW;
    std::unordered_set<const IKinematics*> seen;
    seen.reserve(camera.size());
    for (const auto& snapshot : camera)
        seen.insert(snapshot.pKin);

    // Hold each native spatial reference only during this task. Resolve its
    // visual at the point of use instead of caching peer visuals across frames.
    xr_vector<ISpatialShared> candidates;
    size_t added = 0, duplicates = 0;
    for (unsigned i = 0; i < count; ++i)
    {
        g_SpatialSpace->q_sphere(candidates, ISpatial_DB::O_ORDERED, renderableMask, anchors[i], radius);
        for (const auto& spatial : candidates)
        {
            if (!spatial || !(spatial->spatial.type & renderableMask) ||
                (spatial->spatial.type & (STYPE_PARTICLE | STYPE_LIGHTSOURCE)) ||
                !(anchors[i].distance_to_sqr(spatial->spatial.sphere.P) <= radius * radius))
                continue;

            auto* renderable = spatial->dcast_Renderable();
            auto* visual = renderable ? renderable->renderable.visual : nullptr;
            auto* bones = visual ? visual->dcast_PKinematics() : nullptr;
            if (!bones)
                continue;
            if (!seen.insert(bones).second)
            {
                ++duplicates;
                continue;
            }
            bones->CalculateBones(TRUE);
            ++added;
        }
    }

    static bool announced = false;
    if (added && !announced)
    {
        Log("* ZoneM worker: peer bone pass participated");
        announced = true;
    }
    static ULONGLONG lastSample = 0;
    const ULONGLONG now = GetTickCount64();
    if (!lastSample || now - lastSample >= 5000)
    {
        Msg("* ZoneM worker: peer bones sample anchors=%u camera=%zu added=%zu duplicates=%zu",
            count, camera.size(), added, duplicates);
        lastSample = now;
    }
}
}

void XRay::Engine::CalculateBonesThread()`],
    ['    for (const auto& snapshot : spatialsSnapshot)\n        snapshot.pKin->CalculateBones(TRUE);', `    for (const auto& snapshot : spatialsSnapshot)
        snapshot.pKin->CalculateBones(TRUE);

    Fvector peerAnchors[32];
    const unsigned peerCount = ZoneMCopyPeerBoneAnchors(g_pGameLevel, peerAnchors, 32);
    if (peerCount)
        ZoneMCalculatePeerBones(spatialsSnapshot, peerAnchors, peerCount);`],
  ],
  ['src/Layers/xrRender/LightTrack.cpp']: [
    ['void CROS_impl::update(IRenderable* O)', `// Called on the game thread for a live ZoneM target while steady rendering
// is disabled. Reuse the engine's environment, occlusion and light sampling.
bool ZoneMTrackLight(CObject* object)
{
    if (!object || object->getDestroy() || !object->renderable.visual)
        return false;
    CROS_impl* tracker = static_cast<CROS_impl*>(object->renderable_ROS());
    if (!tracker)
        return false;
    tracker->update(object);
    return true;
}

void CROS_impl::update(IRenderable* O)`],
  ],
  ['src/xrGame/level_script.cpp']: [
    ["void CLevel::script_register(lua_State* L)", `extern bool ZoneMSchedulePeer(int, float, float, float);
extern bool ZoneMTrackLight(CObject* object);

static bool ZoneMUpdatePeerLight(u16 id)
{
    static const bool enabled = [] {
        wchar_t value[2] = {};
        return IsZoneMWorkerMode() &&
            GetEnvironmentVariableW(L"ZONEM_WORKER_PEER_LIGHT", value, 2) == 1 && value[0] == L'1';
    }();
    if (!enabled || !g_pGameLevel || !g_pGameLevel->bReady || Device.dwPrecacheFrame)
        return false;
    if (!ZoneMTrackLight(Level().Objects.net_Find(id)))
        return false;
    static const bool announced = [] {
        Log("* ZoneM worker: peer light sampling active");
        return true;
    }();
    return announced;
}

void CLevel::script_register(lua_State* L)`],
    ["def(\"get_start_time\", &get_start_time),", `def("zonem_update_peer_light", &ZoneMUpdatePeerLight),
			def("zonem_schedule_peer", &ZoneMSchedulePeer),
			def("get_start_time", &get_start_time),`],
  ],
  ['src/xrGame/CustomMonster.h']: [
    ["virtual void shedule_Update(u32 DT);", `virtual void shedule_Update(u32 DT);
	virtual BOOL AlwaysTheCrow() override;
	virtual float shedule_Scale() override;`],
  ],
  ['src/xrGame/CustomMonster.cpp']: [
    ["void CCustomMonster::shedule_Update(u32 DT)", `extern float ZoneMPeerDistanceSquared(const Fvector& point);

BOOL CCustomMonster::AlwaysTheCrow()
{
    const float nearest = ZoneMPeerDistanceSquared(Position());
    return (nearest >= 0.f && nearest <= 10000.f) || inherited::AlwaysTheCrow();
}

float CCustomMonster::shedule_Scale()
{
    const float stock = inherited::shedule_Scale();
    const float nearest = ZoneMPeerDistanceSquared(Position());
    if (nearest < 0.f) return stock;
    const float peerScale = _sqrt(nearest) / 200.f;
    return peerScale < stock ? peerScale : stock;
}

void CCustomMonster::shedule_Update(u32 DT)`],
  ],
  ['src/xrGame/Weapon.h']: [
    ["virtual void shedule_Update(u32 dt);", `virtual void shedule_Update(u32 dt);
	virtual BOOL AlwaysTheCrow() override;
	virtual float shedule_Scale() override;`],
  ],
  ['src/xrGame/Weapon.cpp']: [
    ["void CWeapon::OnH_B_Independent(bool just_before_destroy)", `extern float ZoneMPeerDistanceSquared(const Fvector& point);

BOOL CWeapon::AlwaysTheCrow()
{
    const float nearest = ZoneMPeerDistanceSquared(H_Parent() ? H_Parent()->Position() : Position());
    return (nearest >= 0.f && nearest <= 10000.f) || inherited::AlwaysTheCrow();
}

float CWeapon::shedule_Scale()
{
    const float stock = inherited::shedule_Scale();
    const float nearest = ZoneMPeerDistanceSquared(H_Parent() ? H_Parent()->Position() : Position());
    if (nearest < 0.f) return stock;
    const float peerScale = _sqrt(nearest) / 200.f;
    return peerScale < stock ? peerScale : stock;
}

void CWeapon::OnH_B_Independent(bool just_before_destroy)`],
  ],
  ['src/xrGame/ai/stalker/ai_stalker.cpp']: [
    ["return (character_physics_support()->interactive_motion());", `return character_physics_support()->interactive_motion() || inherited::AlwaysTheCrow();`],
  ],
  ['src/xrGame/Level.cpp']: [
    ['void CLevel::OnFrame()', `#include <mutex>
namespace {
bool ZoneMPeerScheduleEnabled()
{
    static const bool enabled = [] {
        if (!IsZoneMWorkerMode())
            return false;
        wchar_t value[2] = {};
        return GetEnvironmentVariableW(L"ZONEM_WORKER_PEER_SCHEDULE", value, 2) == 1 && value[0] == L'1';
    }();
    return enabled;
}

struct ZoneMScheduleFrame
{
    Fvector positions[32];
    unsigned count = 0;
    ULONGLONG published = 0;
    const IGame_Level* level = nullptr;
};
std::mutex zoneMScheduleLock;
ZoneMScheduleFrame zoneMSchedule;
}

// The host Lua callback is the sole writer. A zero slot publishes the entire batch.
bool ZoneMSchedulePeer(int slot, float x, float y, float z)
{
    if (!ZoneMPeerScheduleEnabled())
        return false;
    static ZoneMScheduleFrame pending;
    if (slot == 1)
        pending.count = 0;
    if (slot == 0)
    {
        if (x != static_cast<float>(pending.count))
        {
            pending.count = 0;
            return false;
        }
        pending.published = GetTickCount64();
        pending.level = g_pGameLevel;
        {
            std::lock_guard<std::mutex> guard(zoneMScheduleLock);
            zoneMSchedule = pending;
        }
        static bool announced = false;
        if (!announced && pending.count)
        {
            Log("* ZoneM worker: peer schedule published");
            announced = true;
        }
        pending.count = 0;
        return true;
    }
    if (slot < 1 || slot > 32 || static_cast<unsigned>(slot) != pending.count + 1 ||
        !(x >= -100000.f && x <= 100000.f && y >= -100000.f && y <= 100000.f && z >= -100000.f && z <= 100000.f))
    {
        pending.count = 0;
        return false;
    }
    pending.positions[pending.count++].set(x,y,z);
    return true;
}

float ZoneMPeerDistanceSquared(const Fvector& point)
{
    if (!ZoneMPeerScheduleEnabled())
        return -1.f;
    std::lock_guard<std::mutex> guard(zoneMScheduleLock);
    if (!zoneMSchedule.count || GetTickCount64() - zoneMSchedule.published > 1600)
        return -1.f;
    float best = point.distance_to_sqr(zoneMSchedule.positions[0]);
    for (unsigned i = 1; i < zoneMSchedule.count; ++i)
    {
        const float d = point.distance_to_sqr(zoneMSchedule.positions[i]);
        if (d < best) best = d;
    }
    return best;
}

unsigned ZoneMCopyPeerBoneAnchors(const IGame_Level* level, Fvector* positions, unsigned capacity)
{
    if (!Core.ParamsData.test(ECoreParams::zonem_peer_bones) || !ZoneMPeerScheduleEnabled())
        return 0;
    std::lock_guard<std::mutex> guard(zoneMScheduleLock);
    if (!level || zoneMSchedule.level != level || !zoneMSchedule.count ||
        GetTickCount64() - zoneMSchedule.published > 1600)
        return 0;
    const unsigned count = capacity < zoneMSchedule.count ? capacity : zoneMSchedule.count;
    for (unsigned i = 0; i < count; ++i)
        positions[i] = zoneMSchedule.positions[i];
    return count;
}

void CLevel::OnFrame()`],
    ['\tif (GameID() != eGameIDSingle)\n\t\tpsDeviceFlags.set(rsDisableObjectsAsCrows, true);', `	// Test the multiplayer active-object workload without changing ALife game type.
	static const bool zoneMUpdateActiveObjects = [] {
		if (!IsZoneMWorkerMode())
			return false;
		wchar_t value[2] = {};
		const bool enabled = GetEnvironmentVariableW(L"ZONEM_WORKER_ACTIVE_OBJECTS", value, 2) == 1 && value[0] == L'1';
		if (enabled)
			Log("* ZoneM worker: multiplayer active-object updates enabled");
		return enabled;
	}();
	if (GameID() != eGameIDSingle || zoneMUpdateActiveObjects)
		psDeviceFlags.set(rsDisableObjectsAsCrows, true);`],
  ],
  ['src/Layers/xrRenderDX10/dx10HW.cpp']: [
    ['void CHW::updateWindowProps(HWND m_hWnd)\n{', `void CHW::updateWindowProps(HWND m_hWnd)
{
    // The worker already has a hidden window sized by CRenderDevice::Create().
    if (IsZoneMWorkerMode())
        return;
`],
  ],
};

export const workerSources = Object.freeze(Object.keys(patches));

export function transformWorkerSource(path, source) {
  const edits = Object.hasOwn(patches, path) && patches[path];
  if (!edits) throw Error(`Unexpected worker source: ${path}`);
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  for (const [anchor, replacement] of edits) {
    const oldText = anchor.replaceAll('\n', newline);
    const index = source.indexOf(oldText);
    if (index === -1 || source.indexOf(oldText, index + 1) !== -1)
      throw Error(`Expected one worker-mode anchor in ${path}: ${anchor.split('\n')[0]}`);
    source = source.slice(0, index) + replacement.replaceAll('\n', newline) + source.slice(index + oldText.length);
  }
  return source;
}

function git(root, ...args) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']) delete env[name];
  return execFileSync('git', ['--no-replace-objects', '-C', root, ...args], {
    env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
}

const canonical = (path) => {
  const physical = realpathSync.native(path);
  return process.platform === 'win32' ? physical.toLowerCase() : physical;
};
const reference = fileURLToPath(new URL('../.local/engine9', import.meta.url));
const normalize = (source) => source.replaceAll('\r\n', '\n');

function sourceFile(root, path) {
  let current = root;
  const parts = path.split('/');
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const stat = lstatSync(current);
    const validType = index === parts.length - 1 ? stat.isFile() : stat.isDirectory();
    if (!validType || stat.isSymbolicLink()) throw Error(`Unsafe worker source: ${path}`);
  }
  return current;
}

export function workerMode(checkout, { apply = false } = {}) {
  const root = realpathSync.native(checkout);
  if (canonical(root) !== canonical(git(root, 'rev-parse', '--show-toplevel').toString().trim()) ||
      git(root, 'rev-parse', 'HEAD').toString().trim() !== enginePin)
    throw Error(`Expected a checkout root at Monolith ${enginePin}`);
  if (apply) {
    let referencePath;
    try { referencePath = canonical(reference); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (canonical(root) === referencePath) throw Error('Use a private checkout. The local reference is read-only.');
  }

  const changes = [];
  let alreadyApplied = 0;
  for (const path of workerSources) {
    const file = sourceFile(root, path);
    const original = readFileSync(file, 'latin1');
    const pinned = normalize(git(root, 'show', `${enginePin}:${path}`).toString('latin1'));
    const patched = transformWorkerSource(path, pinned);
    if (normalize(original) === patched) {
      alreadyApplied++;
      continue;
    }
    if (normalize(original) !== pinned) throw Error(`Worker source differs from the pin: ${path}`);
    changes.push({ file, original, patched: transformWorkerSource(path, original) });
  }
  if (alreadyApplied && changes.length) throw Error('Worker patch is only partially applied. Use a clean private checkout.');
  if (apply && changes.length) replaceSources(changes);
  return { files: workerSources, status: alreadyApplied ? 'already-applied' : apply ? 'applied' : 'ready' };
}

function replaceSources(changes) {
  const token = randomUUID();
  const staged = [];
  const replaced = [];
  const temporary = [];
  const rollbackErrors = [];
  try {
    for (const change of changes) {
      const pending = `${change.file}.zonem-${token}.new`;
      const backup = `${change.file}.zonem-${token}.old`;
      writeFileSync(pending, change.patched, { encoding: 'latin1', flag: 'wx' });
      temporary.push(pending);
      writeFileSync(backup, change.original, { encoding: 'latin1', flag: 'wx' });
      temporary.push(backup);
      staged.push({ pending, backup, file: change.file });
    }
    for (const entry of staged) {
      renameSync(entry.pending, entry.file);
      replaced.push(entry);
    }
  } catch (error) {
    for (const entry of replaced.reverse()) {
      try { renameSync(entry.backup, entry.file); }
      catch (failure) { rollbackErrors.push(failure); }
    }
    if (rollbackErrors.length)
      throw new AggregateError([error, ...rollbackErrors], `Worker patch rollback failed. Recovery files have suffix .zonem-${token}.old.`);
    throw error;
  } finally {
    if (!rollbackErrors.length) {
      for (const file of temporary) {
        try { unlinkSync(file); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [checkout, flag, ...extra] = process.argv.slice(2);
  if (!checkout || checkout.startsWith('-') || (flag && flag !== '--apply') || extra.length) {
    console.error('Usage: node native/worker-mode.mjs <private Monolith checkout> [--apply]');
    process.exitCode = 1;
  } else {
    try {
      const result = workerMode(checkout, { apply: flag === '--apply' });
      console.log(`ZoneM worker-mode patch ${result.status} (${result.files.length} source files).`);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
