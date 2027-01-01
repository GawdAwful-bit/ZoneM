import { openStashPlacement } from './stash-placement.mjs';

const admissionFields = ['worldId', 'characterId', 'level', 'generation', 'run', 'processEpoch'];
const bridgeFields = ['worldId', 'characterId', 'level', 'generation'];
const bindingFields = [...admissionFields, 'backpackId', 'revision', 'actorNativeId', 'bagNativeId', 'nativeName'];
const same = (keys, left, right) => !!left && !!right && keys.every(key => left[key] === right[key]);
const pid = value => Number.isSafeInteger(value) && value > 0;
const validPlayer = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(value);

// Wire only within the disposable runner. Admission and native ownership are
// supplied by the trusted supervisor, separately from the player's scene.
export function openStashPlayerPlacement(db, {
  disposable, worldId, playerIds, admissionFor, exclusive, workerFor, placement, reachable, timeout,
} = {}) {
  if (disposable !== true || !Array.isArray(playerIds) || !playerIds.length || !playerIds.every(validPlayer) ||
      [admissionFor, exclusive, workerFor, placement, reachable].some(fn => typeof fn !== 'function'))
    throw Error('Player stash placement requires a disposable runner with trusted admission, ownership and worker policies');

  const allowed = new Set(playerIds);
  const bindings = new Map();
  function registered(binding) {
    const record = bindings.get(binding?.backpackId);
    if (same(bindingFields, record?.binding, binding)) return record;
  }
  function admission(id, scope, fields) {
    if (!allowed.has(id) || scope?.worldId !== worldId) return false;
    const current = admissionFor(id);
    return current?.active === true && same(fields, current, scope);
  }
  function worker(level) {
    const endpoint = workerFor(level);
    if (!pid(endpoint?.pid) || typeof endpoint.channel?.send !== 'function' || typeof endpoint.channel?.snapshot !== 'function') return;
    return endpoint;
  }
  const authority = openStashPlacement(db, {
    enabled: true, disposable, worldId, timeout,
    ownerFor: binding => registered(binding)?.owner,
    exclusive(binding) {
      const record = registered(binding);
      const endpoint = worker(binding.level);
      return !!record && !!endpoint && endpoint.pid !== record.pid &&
        exclusive(record.owner, record.binding) === true;
    },
  });

  const stashPlacement = {
    enabled: true, playerIds: [...allowed], placement, reachable,
    openAuthority: authority.openAuthority,
    canSpend: authority.canSpend,
    workerFor(level) {
      const endpoint = worker(level);
      if (endpoint && ![...bindings.values()].some(record => record.pid === endpoint.pid)) return endpoint.channel;
    },
  };

  return {
    stashPlacement,
    fencesProjection: authority.fencesProjection,
    registerProjection(id, owner, binding) {
      if (!pid(owner?.pid) || !admission(id, binding, admissionFields) ||
          !same(admissionFields, owner.scope, binding)) return false;
      const endpoint = worker(binding.level);
      if (!endpoint || endpoint.pid === owner.pid) return false;
      const current = bindings.get(binding.backpackId);
      if (current) return current.owner === owner && current.pid === owner.pid && same(bindingFields, current.binding, binding) &&
        authority.registerProjection(owner, binding);

      const record = {owner, pid: owner.pid, binding: Object.freeze({...binding})};
      bindings.set(binding.backpackId, record);
      let accepted;
      try {
        accepted = authority.registerProjection(owner, record.binding);
        return accepted;
      } finally {
        if (!accepted) bindings.delete(binding.backpackId);
      }
    },
    bridgeHooks(id) {
      if (!allowed.has(id)) throw Error('Stash bridge must belong to an allowed player');
      return {
        resolveCustody(intent, options) {
          if (admission(id, intent, bridgeFields)) return authority.resolveCustody(intent, options);
        },
        unsubmittedPlacement(scope) {
          if (admission(id, scope, bridgeFields)) return authority.unsubmittedPlacement(scope);
        },
      };
    },
  };
}
