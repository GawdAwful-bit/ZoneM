const idleRate = 6;
const stockWindowMs = 20_000;
const heartbeatMs = 60_000;
const hazardKinds = ['emission', 'psiStorm'];

function nativeMs(parts) {
  const [year, month, day, hour, minute, second, ms] = parts;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, ms);
  return date.getTime();
}

export function stockForecast(view, source) {
  if (view.status !== 'ready' || source?.status !== 'ready' || source.factor !== idleRate ||
      source.normalFactor !== idleRate || source.emission || source.psiStorm || view.emission.active || view.psiStorm.active) return;
  const clock = nativeMs(view.gameTime);
  return hazardKinds.map(kind => {
    const schedule = view[kind].schedule;
    const due = nativeMs(schedule.last) + schedule.delta * 1000;
    const remainingGameMs = due - clock;
    return { kind, due: new Date(due).toISOString(), remainingGameMs,
      estimatedWallSeconds: Math.max(0, Math.ceil(remainingGameMs / idleRate / 1000)) };
  }).sort((a, b) => a.remainingGameMs - b.remainingGameMs);
}

export function watchAlignedStockEvent({ report, now, eventSeconds, checkpoint }) {
  const started = now();
  const state = report.activeWait = { budgetSeconds: eventSeconds, elapsedSeconds: 0, decisions: {}, pairs: 0 };
  let lastHeartbeat = started, seenSource, seenFollower, eventKey, forecast;

  function save(phase) {
    state.elapsedSeconds = Math.floor((now() - started) / 1000);
    checkpoint(phase);
    lastHeartbeat = now();
  }

  return {
    observe(view, source, follower, decision) {
      state.decisions[decision] = (state.decisions[decision] ?? 0) + 1;
      if (source?.status === 'ready' && follower?.status === 'ready' &&
          (seenSource !== source.sequence || seenFollower !== follower.sequence)) {
        seenSource = source.sequence;
        seenFollower = follower.sequence;
        const pair = { elapsedSeconds: Math.floor((now() - started) / 1000), source, follower,
          signedSkewMs: nativeMs(source.gameTime) - nativeMs(follower.gameTime) };
        state.firstPair ??= pair;
        const previous = state.latestPair;
        state.latestPair = pair;
        if (previous && (nativeMs(source.gameTime) < nativeMs(previous.source.gameTime) ||
            nativeMs(follower.gameTime) < nativeMs(previous.follower.gameTime)))
          throw Error('A native clock moved backward during the active wait');
        state.pairs++;
        if (!state.worstSkew || Math.abs(pair.signedSkewMs) > Math.abs(state.worstSkew.signedSkewMs)) state.worstSkew = pair;
        if (!source.emission && !source.psiStorm && !follower.emission && !follower.psiStorm &&
            (source.factor !== idleRate || follower.factor !== idleRate ||
            source.normalFactor !== idleRate || follower.normalFactor !== idleRate)) state.lastNonStockIdlePair = pair;
      }

      const active = view.status === 'ready' && hazardKinds.filter(kind => view[kind].active);
      if (active?.length) {
        const key = JSON.stringify(active.map(kind => [kind, view[kind].startedAt]));
        const ages = active.map(kind => nativeMs(view.gameTime) - nativeMs(view[kind].startedAt));
        report.lastNaturalEvent = { ...view, decision };
        state.firstNaturalEvent ??= { ...view, decision };
        if (eventKey && eventKey !== key) throw Error('The first natural stock event changed before admission');
        eventKey = key;
        if (ages.some(age => age > stockWindowMs)) throw Error('The first natural stock event exceeded the existing 20-game-second admission window');
      } else if (view.status === 'ready' && eventKey) {
        throw Error('The first natural stock event ended before admission');
      }

      const countdown = stockForecast(view, source);
      if (countdown) {
        state.firstForecast ??= countdown;
        state.latestForecast = countdown;
      }
      forecast = countdown?.[0];
      if (!eventKey && now() - lastHeartbeat >= heartbeatMs) save('waiting-for-natural-event');
    },
    interval() {
      return forecast?.remainingGameMs > 60_000 ? 200 : 50;
    },
    save,
  };
}
