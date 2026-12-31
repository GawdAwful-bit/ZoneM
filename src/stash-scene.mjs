import { validPosition } from './world.mjs';

const requestId = /^[A-Za-z0-9_-]{1,64}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const worldKey = /^[a-f0-9]{32}$/;
const levelId = /^[a-z0-9_]{1,64}$/;
const section = /^[A-Za-z0-9_.-]{1,96}$/;
const maxPending = 8; // Matches the bounded native worker channel.
export const stashDiscoveryLimit = 8;
const publicErrors = new Set([
  'STASH_BACKPACK_UNAVAILABLE', 'STASH_OUT_OF_REACH', 'STASH_REQUEST_CONFLICT',
  'STASH_INVALID_ANCHOR', 'STASH_WORKER_UNAVAILABLE', 'STASH_WORKER_CHANGED',
  'STASH_WORKER_TIMEOUT', 'STASH_CHECKPOINT_REQUIRED',
]);

const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const revision = (value) => Number.isSafeInteger(value) && value >= 0;
const errorFrame = (request, code, action) => ({ type: 'stash-result', ...(action ? { action } : {}), request, ok: false, code });

function placementRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 3 ||
      !['request', 'backpackId', 'revision'].every((key) => Object.hasOwn(input, key)) ||
      !matches(requestId, input.request) || !matches(uuid, input.backpackId) || !revision(input.revision)) return;
  const { request, backpackId, revision: version } = input;
  return { request, backpackId, revision: version };
}

function viewRequest(input, action) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.hasOwn(input, 'action') ||
      !Object.hasOwn(input, 'request') ||
      !matches(requestId, input.request)) return;
  if (action === 'nearby' && Object.keys(input).length === 2) return { request: input.request };
  if (action === 'view' && Object.keys(input).length === 3 && Object.hasOwn(input, 'containerId') &&
      matches(uuid, input.containerId)) return { request: input.request, containerId: input.containerId };
}

function publicStash(result, worldId, level) {
  const { container, position } = result ?? {};
  if (!container || container.worldId !== worldId || container.level !== level ||
      !matches(uuid, container.containerId) || !revision(container.revision) ||
      !position || position.level !== level || !validPosition(position))
    throw Error('Stash authority returned an invalid container');
  const { containerId, revision: version } = container;
  const { x, y, z } = position;
  return { container: { worldId, level, containerId, revision: version }, position: { level, x, y, z } };
}

function publicItems(items) {
  if (!Array.isArray(items) || items.length > 64) throw Error('Invalid stash contents');
  const ids = new Set();
  return items.map(({ id, section: itemSection, count, ammo, condition, revision: version }) => {
    if (!matches(uuid, id) || ids.has(id) || !matches(section, itemSection) || count !== 1 || ammo !== 0 ||
        !Number.isFinite(condition) || condition < 0 || condition > 1 || !revision(version))
      throw Error('Invalid stash item');
    ids.add(id);
    return { id, section: itemSection, count, ammo, condition, revision: version };
  });
}

function viewResult(action, input, result, worldId, level) {
  const header = { type: 'stash-result', action, request: input.request, ok: true };
  if (action === 'nearby') {
    if (!Array.isArray(result) || result.length > stashDiscoveryLimit) throw Error('Invalid nearby stashes');
    const stashes = result.map((stash) => publicStash(stash, worldId, level));
    if (new Set(stashes.map(({ container }) => container.containerId)).size !== stashes.length)
      throw Error('Duplicate nearby stashes');
    return { ...header, stashes };
  }
  const stash = publicStash(result, worldId, level);
  if (stash.container.containerId !== input.containerId) throw Error('Stash result changed identity');
  const frame = { ...header, ...stash, items: publicItems(result.items) };
  // The transport must fit the complete verified inventory or withhold it.
  if (JSON.stringify(frame).length > 3900) return errorFrame(input.request, 'STASH_VIEW_TOO_LARGE', action);
  return frame;
}

// A scene extension for an explicitly enabled private server. The caller owns
// socket admission and supplies the frame returned by its real scene.update.
export function createStashScene({ enabled, worldId, stashes, liveSession, onError = () => {} } = {}) {
  if (enabled !== true || !matches(worldKey, worldId) || typeof stashes?.place !== 'function' ||
      typeof liveSession !== 'function' || typeof onError !== 'function')
    throw Error('Stash scene requires explicit enablement and trusted world policies');

  const pending = new Map();
  let closed = false;

  function activeSession(handle) {
    if (closed) return;
    const live = liveSession(handle);
    if (live?.active === true && matches(uuid, live.characterId) && matches(levelId, live.pose?.level)) return live;
  }

  function dispatch(handle, incoming, acceptedScene) {
    if (incoming?.type !== 'scene' || !Object.hasOwn(incoming, 'stash') ||
        acceptedScene?.type !== 'scene' || acceptedScene.down !== false) return;
    const live = activeSession(handle);
    if (!live) return;
    const { characterId, pose: { level } } = live;
    const action = ['nearby', 'view'].includes(incoming.stash?.action) ? incoming.stash.action : undefined;
    const input = action ? viewRequest(incoming.stash, action) : placementRequest(incoming.stash);
    if (!input) {
      const request = incoming.stash?.request;
      return Promise.resolve(errorFrame(matches(requestId, request) ? request : null, 'INVALID_STASH_REQUEST', action));
    }

    const current = pending.get(characterId);
    if (current) {
      if (current.handle !== handle || current.input.request !== input.request)
        return Promise.resolve(errorFrame(input.request, 'STASH_BUSY', action));
      if (current.action !== action || Object.keys(input).some((key) => current.input[key] !== input[key]))
        return Promise.resolve(errorFrame(input.request, 'STASH_REQUEST_CONFLICT', action));
      return; // The original dispatch will report this attempt's outcome.
    }
    if (pending.size >= maxPending) return Promise.resolve(errorFrame(input.request, 'STASH_BUSY', action));

    function stillCurrent() {
      const current = activeSession(handle);
      return current?.characterId === characterId && current.pose.level === level;
    }

    const task = Promise.resolve().then(async () => {
      if (!stillCurrent()) return;
      try {
        if (action) {
          const read = action === 'nearby' ? stashes.nearby : stashes.read;
          if (typeof read !== 'function') return errorFrame(input.request, 'STASH_VIEW_UNAVAILABLE', action);
          const result = await read.call(stashes, handle, input.containerId);
          if (stillCurrent()) return viewResult(action, input, result, worldId, level);
          return;
        }
        const result = await stashes.place(handle, input);
        if (stillCurrent()) return { type: 'stash-result', request: input.request, ok: true,
          ...publicStash(result, worldId, level) };
      } catch (error) {
        if (!stillCurrent() || error?.code === 'STASH_UNAUTHENTICATED') return;
        if (action) {
          if (!['STASH_OUT_OF_REACH', 'STASH_NOT_READY'].includes(error?.code)) onError(error);
          return errorFrame(input.request, 'STASH_VIEW_UNAVAILABLE', action);
        }
        if (publicErrors.has(error?.code)) return errorFrame(input.request, error.code);
        onError(error);
        return errorFrame(input.request, 'STASH_UNAVAILABLE');
      }
    }).finally(() => pending.delete(characterId));
    pending.set(characterId, { handle, input, action, task });
    return task;
  }

  async function close() {
    closed = true;
    await Promise.allSettled([...pending.values()].map(({ task }) => task));
  }

  return { dispatch, close };
}
