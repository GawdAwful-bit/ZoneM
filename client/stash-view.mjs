import { randomUUID } from 'node:crypto';
import { validPosition } from '../src/world.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const world = /^[a-f0-9]{32}$/;
const level = /^[a-z0-9_]{1,64}$/;
const section = /^[A-Za-z0-9_.-]{1,96}$/;
const codes = new Set(['INVALID_STASH_REQUEST', 'STASH_REQUEST_CONFLICT', 'STASH_VIEW_UNAVAILABLE', 'STASH_VIEW_TOO_LARGE']);
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const revision = (value) => Number.isSafeInteger(value) && value >= 0;
const keys = ['worldId', 'characterId', 'level', 'generation'];

function fromScope(record, scope) {
  const { container, position } = record ?? {};
  if (container?.worldId !== scope.worldId || container.level !== scope.level ||
      !matches(uuid,container.containerId) || !revision(container.revision) ||
      position?.level !== scope.level || !validPosition(position)) return;
  return {
    container: { worldId: scope.worldId, level: scope.level, containerId: container.containerId,
      revision: container.revision },
    position: { level: scope.level, x: position.x, y: position.y, z: position.z },
  };
}

function readRows(values) {
  if (!Array.isArray(values) || values.length > 64) return;
  const items = [], ids = new Set();
  for (const item of values) {
    const {id,section: name,count,ammo,revision: version,condition} = item ?? {};
    if (!matches(uuid,id) || ids.has(id) || !matches(section,name) || count !== 1 || ammo !== 0 ||
        !revision(version) || !Number.isFinite(condition) || condition < 0 || condition > 1) return;
    ids.add(id);
    items.push({id,section:name,count,ammo,revision:version,condition});
  }
  return items;
}

// Wrap the placement adapter passed to startBridge. Read-only requests are
// transient and always yield the single scene stash field to placement.
export function withStashViews(placement) {
  if (!['reset','session','rows','attach','receive'].every(key => typeof placement?.[key] === 'function'))
    throw Error('Stash views require an existing authenticated placement bridge');
  let scope, pending;

  function request(action, containerId) {
    const now = performance.now();
    if (!scope || (pending && now < pending.expires)) return;
    const input = {action,request:randomUUID()};
    if (containerId !== undefined) input.containerId = containerId;
    pending = {input,expires:now+10_000,nextSend:0};
    return input.request;
  }

  return {
    nearby: () => request('nearby'),
    open: (id) => matches(uuid,id) ? request('view',id) : undefined,
    reset() {
      scope = pending = undefined;
      placement.reset();
    },
    session(active) {
      placement.session(active);
      if (!matches(world,active?.worldId) || !matches(uuid,active.characterId) ||
          !matches(level,active.level) || !matches(uuid,active.generation)) {
        scope = pending = undefined;
        return;
      }
      if (!keys.every(key => active[key] === scope?.[key])) pending = undefined;
      scope = Object.fromEntries(keys.map(key => [key,active[key]]));
    },
    rows: () => placement.rows(),
    attach(native,message,now,canSend) {
      placement.attach(native,message,now,canSend);
      if (!pending || !scope || !canSend || message.stash || now >= pending.expires || now < pending.nextSend ||
          !native.startsWith(scope.generation + ' ')) return;
      if (JSON.stringify({...message,stash:pending.input}).length > 3900) return;
      message.stash = {...pending.input};
      pending.sent = true;
      pending.nextSend = now+1500;
    },
    receive(frame) {
      if (!Object.hasOwn(frame ?? {},'action')) return placement.receive(frame);
      if (!scope || !pending?.sent || performance.now() >= pending.expires || frame.type !== 'stash-result' ||
          frame.action !== pending.input.action || frame.request !== pending.input.request) return;
      const result = {type:frame.type,action:frame.action,request:frame.request,generation:scope.generation,ok:frame.ok};
      if (frame.ok === false && codes.has(frame.code)) result.code = frame.code;
      else if (frame.ok === true && frame.action === 'nearby') {
        if (!Array.isArray(frame.stashes) || frame.stashes.length > 8) return;
        const stashes = frame.stashes.map(record => fromScope(record,scope));
        if (stashes.some(stash => !stash) || new Set(stashes.map(stash => stash.container.containerId)).size !== stashes.length) return;
        result.stashes = stashes;
      } else if (frame.ok === true && frame.action === 'view') {
        const stash = fromScope(frame,scope);
        const items = readRows(frame.items);
        if (!stash || stash.container.containerId !== pending.input.containerId || !items) return;
        Object.assign(result,stash,{items});
      } else return;
      pending = undefined;
      return result;
    },
  };
}
