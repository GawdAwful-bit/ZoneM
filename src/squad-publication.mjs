import { surfaceLevels } from './maps.mjs';

const hex = (value) => typeof value === 'string' && value.length === 32 && !/[^0-9a-f]/.test(value);
const epoch = (value) => typeof value === 'string' && value.length === 29 && !/[^0-9]/.test(value);
const maxEvidenceFrame = 4 * 1024 * 1024;
const maxClaimedIds = 65536;

function claim(value) {
  if (value === '-') return { untracked: true };
  const [group, member, commander, list, extra] = (value ?? '').split(':');
  const aliases = group === '?' ? { group: member, member: commander } : { group, member };
  const contested = { group: hex(aliases.group) ? aliases.group : undefined,
    member: hex(aliases.member) ? aliases.member : undefined };
  if (hex(group) && hex(member) && group !== member && value === `${group}:${member}:dead`)
    return { group, member, dead: true, signature: 'dead' };
  const roster = list?.split(',');
  if (!hex(group) || !hex(member) || !hex(commander) || !roster || extra !== undefined ||
      roster.length > 64 || !roster.every((tag, index) => hex(tag) && tag !== group && (!index || tag > roster[index - 1])) ||
      !roster.includes(member) || !roster.includes(commander)) return contested;
  return { group, member, commander, roster, signature: `${commander}:${list}` };
}

function decode(text, workerEpoch) {
  if (typeof text !== 'string' || text.length > maxEvidenceFrame || !text.endsWith('\nEND\n')) return;
  const rows = text.slice(0, -5).split('\n');
  const match = /^([1-9][0-9]*) squad-v1 ([0-9]{29})$/.exec(rows.shift());
  const sequence = Number(match?.[1]);
  if (!Number.isSafeInteger(sequence) || rows.length > 2048) return;
  if (match[2] !== workerEpoch) return { foreignEpoch: true };
  const evidence = new Map();
  const stripped = [];
  for (const row of rows) {
    const id = /^n[ \t]+([^ \t\r\n]+)/.exec(row)?.[1];
    if (!id || evidence.has(id) || row.includes('\r')) return;
    const suffix = row.lastIndexOf(' squad=');
    evidence.set(id, claim(suffix < 0 ? undefined : row.slice(suffix + 7)));
    stripped.push(suffix < 0 ? row : row.slice(0, suffix));
  }
  return { sequence, evidence, text: [String(sequence), ...stripped, 'END', ''].join('\n') };
}

function conflicts(evidence) {
  const groups = new Map(), badGroups = new Set(), members = new Map(), badMembers = new Set();
  for (const proof of evidence.values()) {
    if (proof.group && !proof.dead) {
      const previous = groups.get(proof.group);
      if (!proof.signature || (previous && previous !== proof.signature)) badGroups.add(proof.group);
      groups.set(proof.group, proof.signature);
    }
    if (proof.member) {
      if (members.has(proof.member)) {
        badMembers.add(proof.member);
        if (members.get(proof.member)) badGroups.add(members.get(proof.member));
        if (proof.group) badGroups.add(proof.group);
      }
      members.set(proof.member, proof.group);
    }
  }
  return { badGroups, badMembers };
}

function authorizedClaims(authority, worker, rows, evidence, enrollment) {
  const { badGroups, badMembers } = conflicts(evidence);
  const claims = new Map(), groups = new Map();
  for (const row of rows) {
    const proof = evidence.get(row.id);
    if (!proof?.signature || badGroups.has(proof.group) || badMembers.has(proof.member)) continue;
    if (row.kind !== 's' || row.nativeStoryId !== undefined || row.scriptStoryId !== undefined ||
        (!!proof.dead !== (row.hp === 0))) {
      badGroups.add(proof.group);
      continue;
    }
    if (!groups.has(proof.group)) groups.set(proof.group, []);
    groups.get(proof.group).push(proof);
  }
  for (const [group, proofs] of groups) {
    if (badGroups.has(group)) continue;
    const deaths = proofs.filter((p) => p.dead).map((p) => p.member);
    const first = proofs[0];
    if (enrollment && group.startsWith(enrollment) && !deaths.length &&
        first.roster.length === proofs.length && first.roster.every((tag) => tag.startsWith(enrollment)) &&
        !authority.inspect(group)) {
      // All tags must belong to this boot. A restored or copied roster never
      // grants a new worker ownership just by appearing in its saved game.
      authority.register({ id: group, commander: first.commander, members: first.roster }, worker);
    }
    const state = authority.observeRoster(group, worker, deaths);
    if (!state) continue;
    const { squad, dead, revision } = state;
    const surviving = squad.members.filter((member) => !dead.has(member));
    for (const proof of proofs) {
      if (proof.dead ? dead.has(proof.member) :
        (squad.commander === proof.commander || dead.has(squad.commander)) &&
        surviving.length === proof.roster.length && surviving.every((member, i) => member === proof.roster[i]))
        claims.set(proof, revision);
    }
  }
  return claims;
}

/** Compose the existing story registry with a native, frame-bound squad publication gate. */
export function createSquadPublication({ authority, storyRegistry, copyFence } = {}) {
  if (copyFence !== undefined && typeof copyFence?.permits !== 'function')
    throw new TypeError('Expected a verified squad copy fence');
  if (typeof authority?.observeRoster !== 'function' || typeof authority?.revision !== 'function')
    throw new TypeError('A durable squad authority is required');
  const workers = new Map();

  function forWorker({ level, world, epoch: workerEpoch, enrollment }) {
    if (enrollment !== undefined && (typeof enrollment !== 'string' || enrollment.length !== 24 ||
        /[^a-f0-9]/.test(enrollment))) throw Error('Invalid squad enrollment namespace');
    if (!surfaceLevels.includes(level) || !hex(world) || !epoch(workerEpoch))
      throw new TypeError('Expected a trusted managed worker level, world and epoch');
    const handle = Object.freeze({ level, world, epoch: workerEpoch });
    const claimed = new Set();
    let attached = false, storyHandle, pending, draft, live = new Map(), sequence = 0, stamp = 0;
    let blocked = false, epochChanged = false;
    const active = () => !epochChanged && workers.get(world) === handle;

    function project(worker, rows) {
      if (worker !== handle || !active() || !pending || rows.length !== pending.evidence.size) return [];
      const { evidence } = pending;
      for (const [id, proof] of evidence) {
        if (!(proof.group || proof.member) || claimed.has(id)) continue;
        if (claimed.size >= maxClaimedIds) throw Error('Managed worker squad evidence capacity exceeded');
        claimed.add(id);
      }
      // Check seed ownership before story arbitration and auto-enrollment.
      // Keep the complete evidence map for duplicate and roster conflicts.
      const eligible = copyFence ? rows.filter(row => copyFence.permits(handle, row, evidence.get(row.id))) : rows;
      const accepted = storyRegistry ? storyRegistry.project(storyHandle, eligible) : eligible;
      const allowed = [];
      const revisions = authorizedClaims(authority, handle, accepted, evidence, enrollment);
      for (const row of accepted) {
        const proof = evidence.get(row.id);
        if (!proof) continue;
        if (proof.untracked && !claimed.has(row.id)) {
          allowed.push({ row });
        } else if (revisions.has(proof)) {
          const revision = revisions.get(proof);
          const key = `squad:${proof.group}:${proof.member}`;
          const previous = live.get(row.id);
          const same = !blocked && previous?.key === key && previous.revision === revision &&
            previous.row.storyKey === row.storyKey && previous.row.migrationRevision === row.migrationRevision;
          allowed.push({ row, group: proof.group, revision, key, stamp: same ? previous.stamp : ++stamp });
        }
      }
      const ids = new Set(allowed.map(({ row }) => row.id));
      draft = new Map();
      return allowed.map((meta) => {
        const { row } = meta;
        const target = row.target === 'actor' || ids.has(row.target) ? row.target : '-';
        const projected = Object.freeze({ ...row, target,
          ...(meta.group && { storyKey: meta.key, migrationRevision: meta.stamp }) });
        draft.set(row.id, { ...meta, projected, proof: copyFence && evidence.get(row.id) });
        return projected;
      });
    }

    function isCurrent(worker, row) {
      if (worker !== handle || !active()) return false;
      const meta = live.get(row?.id);
      if (!meta || meta.projected !== row) return false;
      try {
        if (storyRegistry && !storyRegistry.isCurrent(storyHandle, meta.row)) return false;
        if (copyFence && !copyFence.permits(handle, meta.row, meta.proof)) return false;
        if (!meta.group) return true;
        const next = pending?.evidence.get(row.id);
        if (pending && (!next?.signature || meta.key !== `squad:${next.group}:${next.member}`)) return false;
        return !blocked && authority.revision(meta.group, handle) === meta.revision;
      } catch {
        return false;
      }
    }

    return {
      epoch: workerEpoch,
      get storyHandle() { return storyHandle; },
      registry: {
        attach(assignedLevel) {
          if (attached || assignedLevel !== level) throw Error('Invalid squad publication attachment');
          storyHandle = storyRegistry?.attach(level);
          attached = true;
          workers.set(world, handle);
          return handle;
        },
        detach(worker) {
          if (worker !== handle || !attached) return false;
          if (workers.get(world) === handle) workers.delete(world);
          return storyRegistry ? storyRegistry.detach(storyHandle) : true;
        },
        project, isCurrent,
      },
      ingest(population, text, now) {
        if (!active()) return false;
        const frame = decode(text, workerEpoch);
        if (frame?.foreignEpoch) {
          epochChanged = true;
          return false;
        }
        if (!frame) {
          if (typeof text === 'string' && text.endsWith('\nEND\n')) blocked = true;
          return false;
        }
        if (frame.sequence <= sequence) return false;
        pending = frame;
        try {
          if (!population.ingest(frame.text, now) || !draft) {
            blocked = true;
            return false;
          }
          live = draft;
          sequence = frame.sequence;
          blocked = false;
          return true;
        } catch (error) {
          blocked = true;
          throw error;
        } finally {
          pending = undefined;
          draft = undefined;
        }
      },
    };
  }

  return { forWorker };
}
