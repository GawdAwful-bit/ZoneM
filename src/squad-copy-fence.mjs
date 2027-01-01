import { surfaceLevels } from './maps.mjs';

const tag = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const stockMember = /^sim_default_[A-Za-z0-9_.-]{1,84}$/;
const validWorld = worker => surfaceLevels.includes(worker?.level) && tag(worker.world);

function nativeId(lifetime) {
  if (typeof lifetime !== 'string' || lifetime.length > 64) return;
  const id = /^e(0|[1-9][0-9]{0,4})_[0-9]+$/.exec(lifetime)?.[1];
  if (id !== undefined && Number(id) < 65535) return Number(id);
}

/** Guard one controller-verified common seed at the squad publication boundary. */
export function createSquadCopyFence({ authority, branches, cohorts } = {}) {
  if (typeof authority?.inspect !== 'function' || typeof authority?.revision !== 'function' ||
      !Array.isArray(branches) || !branches.length || !Array.isArray(cohorts) || !cohorts.length)
    throw new TypeError('A squad authority and a verified common-seed catalogue are required');

  const worlds = new Map();
  for (const worker of branches) {
    if (!validWorld(worker) || worlds.has(worker.world)) throw Error('Invalid or repeated common-seed worker');
    worlds.set(worker.world, worker.level);
  }

  const groups = new Set(), members = new Set(), slots = new Map(), lifetimes = new Map();
  for (const { group, roster } of cohorts) {
    if (!tag(group) || groups.has(group) || !Array.isArray(roster) || !roster.length || roster.length > 64)
      throw Error('Invalid or repeated common-seed squad');
    const current = authority.inspect(group);
    const registered = current?.squad?.members;
    if (!validWorld(current?.owner) || worlds.get(current.owner.world) !== current.owner.level ||
        !Array.isArray(registered) || registered.length !== roster.length)
      throw Error('Common-seed roster or current owner is missing from the catalogue');
    groups.add(group);
    for (const { member, engineId, section, lifetime } of roster) {
      if (!tag(member) || !registered.includes(member) || members.has(member) ||
          !Number.isInteger(engineId) || engineId < 0 || engineId >= 65535 || typeof section !== 'string' || !stockMember.test(section) ||
          slots.has(engineId) || (lifetime !== undefined && nativeId(lifetime) !== engineId))
        throw Error('Invalid or repeated common-seed member binding');
      const identity = { group, member, section };
      members.add(member);
      slots.set(engineId, identity);
      if (lifetime !== undefined) lifetimes.set(lifetime, identity);
    }
  }

  function permits(worker, row, proof) {
    if (!validWorld(worker) || !row || (worlds.has(worker.world) && worlds.get(worker.world) !== worker.level)) return false;
    const inherited = lifetimes.get(row.id);
    const native = worlds.has(worker.world) ? slots.get(nativeId(row.id)) : undefined;
    const bound = inherited ?? (native?.section === row.section ? native : undefined);
    if (!bound) return !groups.has(proof?.group) && !members.has(proof?.member);
    if (row.kind !== 's' || row.section !== bound.section ||
        row.nativeStoryId !== undefined || row.scriptStoryId !== undefined || proof?.group !== bound.group || proof?.member !== bound.member)
      return false;
    try {
      const revision = authority.revision(bound.group, worker);
      return Number.isSafeInteger(revision) && revision >= 1;
    } catch {
      return false;
    }
  }

  return Object.freeze({ permits });
}
