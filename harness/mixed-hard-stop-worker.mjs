import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';

const pending = new Map();
const handles = new Map();

process.on('message',(message) => {
  if (message?.kind === 'worker-reply') {
    const request = pending.get(message.request);
    if (!request) return;
    pending.delete(message.request);
    if (message.error) request.reject(Error(message.error));
    else request.resolve(message.value);
  } else if (message?.kind === 'worker-exit') {
    const child = handles.get(message.id);
    if (!child) return;
    child.exitCode = message.code;
    child.signalCode = message.signal;
    child.emit('close',child.exitCode,child.signalCode);
  }
});
process.on('disconnect',() => {
  for (const { reject } of pending.values()) reject(Error('Playtest worker owner disconnected'));
  pending.clear();
});

function call(action,parameters) {
  if (!process.connected) return Promise.reject(Error('Missing playtest worker owner'));
  const request = randomUUID();
  const { promise,resolve,reject } = Promise.withResolvers();
  pending.set(request,{ resolve,reject });
  process.send({ kind: 'worker-request',request,action,...parameters },(error) => {
    if (!error) return;
    pending.delete(request);
    reject(error);
  });
  return promise;
}

// The controller runs the real worker lifecycle. Its native handles belong to
// the playtest parent so a controller exit cannot orphan those processes.
export async function startWorker(path,options) {
  if (Object.values(options).some((value) => typeof value === 'function'))
    throw Error('Unsupported worker callback in the isolated mixed crash trial');
  const { id,pid,exitCode,signalCode,...fields } = await call('start',{ path,options });
  const child = Object.assign(new EventEmitter(),{ pid,exitCode,signalCode });
  handles.set(id,child);
  return {
    ...fields,child,
    snapshot: () => call('snapshot',{ id }),
    async stop() {
      try { await call('stop',{ id }); }
      finally { handles.delete(id); }
    },
  };
}
