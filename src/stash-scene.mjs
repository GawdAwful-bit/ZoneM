import { validPosition } from './world.mjs';

const requestId = /^[A-Za-z0-9_-]{1,64}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const worldKey = /^[a-f0-9]{32}$/;
const levelId = /^[a-z0-9_]{1,64}$/;
const maxPending = 8; // Matches the bounded native worker channel.
const publicErrors = new Set([
  'STASH_BACKPACK_UNAVAILABLE', 'STASH_OUT_OF_REACH', 'STASH_REQUEST_CONFLICT',
  'STASH_INVALID_ANCHOR', 'STASH_WORKER_UNAVAILABLE', 'STASH_WORKER_CHANGED',
  'STASH_WORKER_TIMEOUT', 'STASH_CHECKPOINT_REQUIRED',
]);

const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const revision = (value) => Number.isSafeInteger(value) && value >= 0;
const errorFrame = (request, code) => ({ type: 'stash-result', request, ok: false, code });

function placementRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 3 ||
      !['request', 'backpackId', 'revision'].every((key) => Object.hasOwn(input, key)) ||
      !matches(requestId, input.request) || !matches(uuid, input.backpackId) || !revision(input.revision)) return;
  const { request, backpackId, revision: version } = input;
  return { request, backpackId, revision: version };
}

function placementResult(request, result, worldId, level) {
  const { container, position } = result ?? {};
  if (!container || container.worldId !== worldId || container.level !== level ||
      !matches(uuid, container.containerId) || !revision(container.revision) ||
      !position || position.level !== level || !validPosition(position))
    throw Error('Stash authority returned an invalid placement result');
  const { containerId, revision: version } = container;
  const { x, y, z } = position;
  return { type: 'stash-result', request, ok: true,
    container: { worldId, level, containerId, revision: version }, position: { level, x, y, z } };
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
    const input = placementRequest(incoming.stash);
    if (!input) {
      const request = incoming.stash?.request;
      return Promise.resolve(errorFrame(matches(requestId, request) ? request : null, 'INVALID_STASH_REQUEST'));
    }

    const current = pending.get(characterId);
    if (current) {
      if (current.handle !== handle || current.input.request !== input.request)
        return Promise.resolve(errorFrame(input.request, 'STASH_BUSY'));
      if (current.input.backpackId !== input.backpackId || current.input.revision !== input.revision)
        return Promise.resolve(errorFrame(input.request, 'STASH_REQUEST_CONFLICT'));
      return; // The original dispatch will report this attempt's outcome.
    }
    if (pending.size >= maxPending) return Promise.resolve(errorFrame(input.request, 'STASH_BUSY'));

    function stillCurrent() {
      const current = activeSession(handle);
      return current?.characterId === characterId && current.pose.level === level;
    }

    const task = Promise.resolve().then(async () => {
      if (!stillCurrent()) return;
      try {
        const result = await stashes.place(handle, input);
        if (stillCurrent()) return placementResult(input.request, result, worldId, level);
      } catch (error) {
        if (!stillCurrent() || error?.code === 'STASH_UNAUTHENTICATED') return;
        if (publicErrors.has(error?.code)) return errorFrame(input.request, error.code);
        onError(error);
        return errorFrame(input.request, 'STASH_UNAVAILABLE');
      }
    }).finally(() => pending.delete(characterId));
    pending.set(characterId, { handle, input, task });
    return task;
  }

  async function close() {
    closed = true;
    await Promise.allSettled([...pending.values()].map(({ task }) => task));
  }

  return { dispatch, close };
}
