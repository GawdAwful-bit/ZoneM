import {surfaceLevels} from './maps.mjs';
const supported = new Set(surfaceLevels);

export function createZones({ start, maxResident=Infinity, enabled=['l01_escape','l02_garbage'] }) {
  if(!Array.isArray(enabled) || !enabled.length || enabled.some(level=>!supported.has(level))) throw Error('Unsupported zone configuration');
  const levels=new Set(enabled);
  if (typeof start !== 'function') throw new TypeError('Zone starter must be a function');
  const zones = new Map();
  const holders=new Map();
  let stopping, lastStart=Promise.resolve(), sequence=0;
  if(maxResident!==Infinity && (!Number.isSafeInteger(maxResident)||maxResident<1))throw Error('Invalid zone capacity');

  // Reserve both ends of a transfer until the destination checkpoint commits.
  function retain(level) {
    if(stopping || !levels.has(level)) throw Error('Unavailable zone');
    holders.set(level,(holders.get(level)??0)+1);
    const zone=zones.get(level);
    if(zone)zone.used=++sequence;
    let released=false;
    return ()=>{
      if(released)return;
      released=true;
      const count=holders.get(level)-1;
      if(!count)holders.delete(level);
      else holders.set(level,count);
    };
  }

  async function boundedStart(level) {
    if(stopping) throw Error('Zone manager is stopping');
    const resident=[...zones].filter(([,zone])=>zone.worker);
    if(resident.length>=maxResident){
      const candidate=resident.filter(([name,zone])=>name!=='l01_escape' && !holders.has(name) && !zone.failed)
        .sort(([,a],[,b])=>a.used-b.used)[0];
      if(!candidate)throw Error('All simulation slots occupied');
      const [name,zone]=candidate;
      zone.retiring=true;
      try { await zone.worker.stop(); }
      catch(error){ zone.failed=true; throw error; }
      zones.delete(name);
      if(stopping)throw Error('Zone manager is stopping');
    }
    return start(level);
  }

  function ensure(level) {
    if (!levels.has(level)) return Promise.reject(new Error('Unsupported zone'));
    if (stopping) return Promise.reject(new Error('Zone manager is stopping'));
    const existing = zones.get(level);
    if(existing?.retiring) return Promise.reject(new Error('Zone retiring'));
    if (existing) {existing.used=++sequence;return existing.started;}

    // Register the promise before invoking start, including synchronous starters.
    const zone = {used:++sequence};
    const opening=maxResident===Infinity?Promise.resolve().then(()=>start(level)):lastStart.then(()=>boundedStart(level));
    zone.started = opening
      .then((worker) => {
        zone.worker = worker;
        return worker.simulation;
      })
      .catch((error) => {
        zones.delete(level);
        throw error;
      });
    if(maxResident!==Infinity)lastStart=zone.started.catch(()=>{});
    zones.set(level, zone);
    return zone.started;
  }

  function stop() {
    if (stopping) return stopping;
    const started = [...zones.values()];
    stopping = Promise.allSettled(started.map((zone) => zone.started)).then(async () => {
      const results = await Promise.allSettled(
        started.filter((zone) => zone.worker && !zone.retiring).map(async ({ worker }) => worker.stop()),
      );
      zones.clear();
      const errors = results.filter((result) => result.status === 'rejected').map((result) => result.reason);
      if (errors.length) throw new AggregateError(errors, 'Failed to stop zone workers');
    });
    return stopping;
  }

  function at(level) {
    const zone=zones.get(level);
    if (!stopping && !zone?.retiring) return zone?.worker?.simulation;
  }

  const simulation = {
    view(pose, now) {
      return at(pose?.level)?.view(pose, now) ?? [];
    },
    syncClock(clock) {
      for (const level of zones.keys()) at(level)?.syncClock?.(clock);
    },
    defend(pose,...args) { return at(pose.level)?.defend?.(pose,...args); },
    captureShot(pose,...args) {
      return at(pose?.level)?.captureShot?.(pose,...args) ?? null;
    },
    shoot(pose, ...args) {
      return at(pose?.level)?.shoot(pose, ...args);
    },
    inspectState(pose,...args) {return at(pose.level)?.inspectState?.(pose,...args);},
    loot(pose, action, now, geometry,...receipt) {
      return at(pose?.level)?.loot(pose, action, now, geometry,...receipt);
    },
    collect(id, level) {
      return at(level)?.collect(id) ?? [];
    },
    leave(id) {
      if (stopping) return;
      for (const zone of zones.values()) zone.worker?.simulation.leave(id);
    },
    ready() {
      if (stopping || !zones.size) return false;
      for (const zone of zones.values()) if (!zone.worker?.simulation.ready()) return false;
      return true;
    },
  };
  return { ensure, stop, retain, simulation, levels:Object.freeze([...levels]) };
}
