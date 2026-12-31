const supported = new Set(['l01_escape','l02_garbage','k01_darkscape','l03_agroprom']);

export function createZones({ start, enabled=['l01_escape','l02_garbage'] }) {
  if(!Array.isArray(enabled) || !enabled.length || enabled.some(level=>!supported.has(level))) throw Error('Unsupported zone configuration');
  const levels=new Set(enabled);
  if (typeof start !== 'function') throw new TypeError('Zone starter must be a function');
  const zones = new Map();
  let stopping;

  function ensure(level) {
    if (!levels.has(level)) return Promise.reject(new Error('Unsupported zone'));
    if (stopping) return Promise.reject(new Error('Zone manager is stopping'));
    const existing = zones.get(level);
    if (existing) return existing.started;

    // Register the promise before invoking start, including synchronous starters.
    const zone = {};
    zone.started = Promise.resolve()
      .then(() => start(level))
      .then((worker) => {
        zone.worker = worker;
        return worker.simulation;
      })
      .catch((error) => {
        zones.delete(level);
        throw error;
      });
    zones.set(level, zone);
    return zone.started;
  }

  function stop() {
    if (stopping) return stopping;
    const started = [...zones.values()];
    stopping = Promise.allSettled(started.map((zone) => zone.started)).then(async () => {
      const results = await Promise.allSettled(
        started.filter((zone) => zone.worker).map(async ({ worker }) => worker.stop()),
      );
      zones.clear();
      const errors = results.filter((result) => result.status === 'rejected').map((result) => result.reason);
      if (errors.length) throw new AggregateError(errors, 'Failed to stop zone workers');
    });
    return stopping;
  }

  function at(level) {
    if (!stopping) return zones.get(level)?.worker?.simulation;
  }

  const simulation = {
    view(pose, now) {
      return at(pose?.level)?.view(pose, now) ?? [];
    },
    defend(pose,...args) { return at(pose.level)?.defend?.(pose,...args); },
    shoot(pose, action, now, geometry) {
      return at(pose?.level)?.shoot(pose, action, now, geometry);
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
  return { ensure, stop, simulation, levels:Object.freeze([...levels]) };
}
