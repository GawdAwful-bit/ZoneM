import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Lua } from 'wasmoon-lua5.1';
import { trace } from '../src/simulation.mjs';
import { shotRevisionEvidenceContext } from './shot-revision-probe.mjs';

const frameStep = 16;
const renderer = new URL('../client/gamedata/scripts/zonem_render.script', import.meta.url);
const rendererMock = String.raw`
local objects = {}
local function noop() end
local function attachment()
    local children = {}
    return { ph_freeze=noop, set_collidable=noop, set_obstacle=noop, set_cam_collide=noop,
        set_ph_contact_callback=noop, set_rotation=noop, set_visible=noop, play_motion=function() return 0 end,
        bone_id=function() return -1 end,
        set_position=function(self,x,y,z) self.x,self.y,self.z=x,y,z end,
        add_attachment=function(_,key) children[key]=attachment();return children[key] end,
        get_attachment=function(_,key) return children[key] end,
        remove_attachment=function(_,key) children[key]=nil end }
end
function getFS() return {exist=function() return true end} end
level = {
    get_attachment=function(name) return objects[name] end,
    remove_attachment=function(name) objects[name]=nil end,
    add_attachment=function(name) local root=attachment();objects[name]=root;return root end,
}
assert(loadstring(renderer_source))()
function evaluate_pair(older,newer,gap,times)
    local samples={}
    clear()
    frame(0)
    accept_population(older,0)
    frame(gap)
    accept_population(newer,gap)
    for i,elapsed in ipairs(times) do
        frame(gap+elapsed)
        for index,row in ipairs(newer) do
            local o=objects['zonem_population_'..row.id]
            if o then samples[#samples+1]=string.format('%d %d %.12g %.12g %.12g',i,index,o.x,o.y,o.z) end
        end
    end
    return table.concat(samples,'\n')
end
`;

function luaRows(rows) {
  const entries = rows.map(({ id, kind, section, model, target, x, y, z, yaw, hp, attack, impact, held }) => {
    const fields = { id, kind, section, model, target, aim: target !== '-', x, y, z, yaw, hp, attack, impact, held };
    const present = Object.entries(fields).filter(([, value]) => value !== undefined);
    return `{${present.map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(',')}}`;
  });
  return `{${entries.join(',')}}`;
}

function samplingPlan([older, newer], [fireStart, fireEnd]) {
  const [earliestOlder, latestOlder] = older.applied;
  const [earliestNewer, latestNewer] = newer.applied;
  const minGap = Math.max(0, earliestNewer - latestOlder);
  const maxGap = Math.min(fireEnd, latestNewer) - earliestOlder;
  if (maxGap < minGap) return [];
  const gaps = [...new Set([minGap, (minGap + maxGap) / 2, maxGap])];
  return gaps.flatMap((gap) => {
    const firstPossibleLatest = Math.max(earliestNewer, earliestOlder + gap);
    const lastPossibleLatest = Math.min(latestNewer, latestOlder + gap, fireEnd);
    if (lastPossibleLatest < firstPossibleLatest) return [];
    const from = Math.max(0, fireStart - lastPossibleLatest), until = fireEnd - firstPossibleLatest;
    const elapsed = [from];
    for (let t = from + frameStep; t < until; t += frameStep) elapsed.push(t);
    if (until > from) elapsed.push(until);
    return [{ gap, elapsed }];
  });
}

async function renderScenarios(lua, [older, newer], plan) {
  const scenes = [];
  const args = `${luaRows(older.rows)},${luaRows(newer.rows)}`;
  for (const { gap, elapsed } of plan) {
    const raw = await lua.doString(`return evaluate_pair(${args},${gap},{${elapsed.join(',')}})`);
    const views = elapsed.map(() => []);
    for (const line of raw ? raw.split('\n') : []) {
      const [sample, row, x, y, z] = line.split(' ').map(Number);
      if (!views[sample - 1] || !newer.rows[row - 1] || ![x,y,z].every(Number.isFinite)) throw Error('Invalid replica sample');
      views[sample - 1].push({ ...newer.rows[row - 1], x, y, z });
    }
    scenes.push(...views.map((rows, i) => ({ rows, gapMs: gap, elapsedMs: elapsed[i] })));
  }
  return scenes;
}

function lifetimeIssue(id, frames, ingress) {
  const rows = [...frames.map((frame) => frame.rows), ingress].map((rows) => rows.find((row) => row.id === id));
  if (rows.some((row) => !row)) return 'absent';
  if (rows.some((row) => row.hp <= 0)) return 'dead';
  const [first] = rows;
  if (rows.some((row) => row.kind !== first.kind || row.section !== first.section || row.model !== first.model)) return 'changed-replica';
  const known = rows.map((row) => row.lifetime).filter((value) => value !== undefined);
  if (new Set(known).size > 1) return 'changed-authority';
  if (known.length !== rows.length) return 'unverified-authority';
}

function analyzeScenarios({ frames, ingressRows, originalTarget, pose, ray, seq, epoch, fireWindowMs, serverReceivedAt }, geometry, scenes) {
  const candidates = new Map();
  const obscured = new Map();
  const involved = new Set(originalTarget === null ? [] : [originalTarget]);
  const latest = frames[1].rows;
  const modeledIds = new Set(scenes.flatMap(({ rows }) => rows.map((row) => row.id)));
  const missingReplicas = latest.filter((row) => row.hp > 0 && !modeledIds.has(row.id)).map((row) => row.id);
  for (const { rows, gapMs, elapsedMs } of scenes) {
    const clear = trace(pose, ray, rows)?.id ?? null;
    const covered = geometry ? trace(pose, ray, rows, geometry)?.id ?? null : clear;
    if (!candidates.has(covered)) candidates.set(covered, { target: covered, samples: 0, example: { gapMs, elapsedMs } });
    candidates.get(covered).samples++;
    if (clear !== null) involved.add(clear);
    if (covered !== null) involved.add(covered);
    if (geometry && clear !== covered) {
      const key = JSON.stringify([clear, covered]);
      if (!obscured.has(key)) obscured.set(key, { blocked: clear, replacement: covered, samples: 0 });
      obscured.get(key).samples++;
    }
  }
  const lifetimes = [...involved].flatMap((id) => {
    const reason = lifetimeIssue(id, frames, ingressRows);
    return reason ? [{ id, reason }] : [];
  });
  const [only] = candidates.keys();
  const ingressTarget = trace(pose, ray, ingressRows, geometry)?.id ?? null;
  const reasons = [];
  if (!scenes.length) reasons.push('empty-timing-window');
  if (!geometry) reasons.push('geometry-unavailable');
  if (ingressTarget !== originalTarget) reasons.push('ingress-trace-disagreement');
  if (missingReplicas.length) reasons.push('unmodeled-replica');
  if (candidates.size > 1) reasons.push('ambiguous-samples');
  if (obscured.size) reasons.push('static-obstruction');
  if (lifetimes.length) reasons.push('lifetime-disagreement');
  return {
    epoch, seq, serverReceivedAt, fireWindowMs, revisions: frames.map(({ revision }) => revision),
    originalTarget, ingressTarget, samples: scenes.length, candidates: [...candidates.values()],
    obstruction: [...obscured.values()], lifetimes, missingReplicas, withheld: reasons,
    comparison: reasons.length ? 'withheld' : originalTarget === only ? 'agree' : 'disagree',
  };
}

// Trusted in-process observations only. There is no target or damage output
// suitable for dispatch, even when every sampled replica agrees.
export async function evaluateShotRevisions(evidence, { rendererSource = readFileSync(renderer, 'utf8') } = {}) {
  if (!Array.isArray(evidence) || !evidence.length || evidence.length > 8) throw Error('Expected one to eight trusted shot observations');
  if (typeof rendererSource !== 'string' || !rendererSource.length || Buffer.byteLength(rendererSource) > 256 * 1024)
    throw Error('Expected the trusted disposable client renderer source');
  const contexts = evidence.map((row) => {
    const context = shotRevisionEvidenceContext(row);
    if (!context) throw Error('Expected in-process evidence from the disposable shot revision probe');
    return context;
  });
  const lua = await Lua.create();
  try {
    lua.ctx.renderer_source = rendererSource;
    await lua.doString(rendererMock);
    const results = [];
    for (const [index, record] of evidence.entries()) {
      const plan = samplingPlan(record.frames, record.fireWindowMs);
      const scenes = await renderScenarios(lua, record.frames, plan);
      results.push(analyzeScenarios(record, contexts[index].geometry, scenes));
    }
    return { model: 'pair-only-sampled-renderer', rendererSha256: createHash('sha256').update(rendererSource).digest('hex'),
      frameStep, results };
  } finally {
    lua.global.close();
  }
}
