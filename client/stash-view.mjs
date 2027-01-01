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
export function withStashViews(placement, { interaction = false } = {}) {
  if (typeof interaction !== 'boolean') throw Error('Invalid stash interaction option');
  if (placement === undefined ? !interaction :
    !['reset','session','rows','attach','receive'].every(key => typeof placement?.[key] === 'function'))
    throw Error('Stash views require an authenticated scene bridge');
  let scope, pending, catalogue, presentation;
  let serial = 0, lastIntent = 0, nextBrowse = 0;

  function clearInteraction() {
    catalogue = presentation = undefined;
    serial = lastIntent = nextBrowse = 0;
  }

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
      clearInteraction();
      placement?.reset();
    },
    session(active) {
      placement?.session(active);
      if (!matches(world,active?.worldId) || !matches(uuid,active.characterId) ||
          !matches(level,active.level) || !matches(uuid,active.generation)) {
        scope = pending = undefined;
        clearInteraction();
        return;
      }
      if (!keys.every(key => active[key] === scope?.[key])) {
        pending = undefined;
        clearInteraction();
      }
      scope = Object.fromEntries(keys.map(key => [key,active[key]]));
    },
    rows() {
      const lines = placement?.rows() ?? (scope ? [
        ['stash-session',scope.generation,scope.worldId,scope.characterId,scope.level].join(' '),
      ] : []);
      const now = performance.now();
      if (!interaction || !scope || !catalogue || now >= catalogue.expires) return lines;
      const view = [['stashv-state',scope.generation,scope.worldId,scope.characterId,scope.level,catalogue.serial].join(' ')];
      for (const {container,position:{x,y,z}} of catalogue.stashes)
        view.push(['stashv-box',container.containerId,container.revision,x,y,z].join(' '));
      if (presentation && now < presentation.expires) view.push(...presentation.lines);
      return [...lines,...view];
    },
    attach(native,message,now,canSend) {
      placement?.attach(native,message,now,canSend);
      if (!scope || !native.startsWith(scope.generation + ' ')) return;
      if (!canSend) {
        if (interaction) {
          if (pending?.automatic || pending?.intent) pending = undefined;
          catalogue = presentation = undefined;
        }
        return;
      }
      if (pending && now >= pending.expires) pending = undefined;
      if (interaction) {
        const rows = native.split('\n').filter(line => line.startsWith('stashv-'));
        const match = rows.length === 1 && /^stashv-use ([1-9]\d{0,9}) ([a-f0-9-]{36})$/.exec(rows[0]);
        if (match && +match[1] > lastIntent && catalogue && now < catalogue.expires &&
            catalogue.stashes.some(row => row.container.containerId === match[2]) &&
            (!pending || pending.automatic)) {
          pending = undefined;
          request('view',match[2]);
          pending.intent = lastIntent = +match[1];
          presentation = undefined;
        }
        if (!message.stash && !pending && now >= nextBrowse) {
          request('nearby');
          pending.automatic = true;
          pending.expires = now + 1800;
          nextBrowse = now + 850;
        }
      }
      if (!pending || message.stash || now < pending.nextSend) return;
      if (JSON.stringify({...message,stash:pending.input}).length > 3900) return;
      message.stash = {...pending.input};
      pending.sent = true;
      pending.nextSend = now+1500;
    },
    receive(frame) {
      if (!Object.hasOwn(frame ?? {},'action')) return placement?.receive(frame);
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
      if (interaction) {
        const expires = performance.now() + 2700;
        if (frame.action === 'nearby') {
          catalogue = {serial:++serial,expires,stashes:result.stashes ?? []};
        } else if (pending.intent) {
          const { intent } = pending;
          const lines = [];
          if (result.ok) {
            const {x,y,z} = result.position;
            lines.push(['stashv-open',intent,result.container.containerId,result.container.revision,x,y,z,result.items.length].join(' '));
            for (const row of result.items) lines.push(['stashv-item',row.id,row.revision,row.condition,row.section].join(' '));
          } else lines.push(['stashv-denied',intent].join(' '));
          presentation = {lines,expires};
        }
      }
      pending = undefined;
      return result;
    },
  };
}
