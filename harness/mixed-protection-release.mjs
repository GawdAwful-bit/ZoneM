// Use this with the playtest's bounded check() after protected soak traffic
// has drained. Queue admission alone does not mean the actor applied it.
export function createMixedProtectionRelease({ disposable, server, humans } = {}) {
  if (disposable !== true || typeof server?.getPlayers !== 'function' || typeof server.onPlaytest !== 'function' ||
      !Array.isArray(humans) || humans.length !== 2 ||
      humans.some(client=>!client || typeof client.id !== 'string' || !client.welcome ||
        !Number.isSafeInteger(client.welcomes) || client.welcomes < 1) ||
      humans[0].id === humans[1].id)
    throw Error('Mixed protection release requires two current disposable observers');
  const sessions=humans.map(client=>({client,id:client.id,welcome:client.welcome,welcomes:client.welcomes,retries:client.retries,
    queued:false}));

  return function released() {
    const roster=server.getPlayers();
    let confirmed=0;
    for (const session of sessions) {
      const {client,id,welcome,welcomes,retries}=session;
      if (client.id!==id || client.welcome!==welcome || client.welcomes!==welcomes || client.retries!==retries)
        throw Error(`${id} changed connections during mixed protection release`);
      const player=roster.find(row=>row.id===id);
      if (!player) throw Error(`${id} disconnected during mixed protection release`);
      if (!session.queued) {
        // Always request a fresh acknowledgement. A false roster flag can
        // also be the initial server value just after a reconnect.
        if (player.supported) session.queued=server.onPlaytest({id,action:'god',value:'off'})===true;
        continue;
      }
      if (player.result==='Game could not apply the request' || player.result==='Unconfirmed. Check in game before retrying')
        throw Error(`${id} did not acknowledge mixed protection release: ${player.result}`);
      if (player.god===false && player.result==='Applied') confirmed++;
    }
    return confirmed===sessions.length;
  };
}
