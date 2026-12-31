import { openTaskProjectionClient, formatTaskView } from './task-projection.mjs';

// The worker adapter returns a fresh native observation or nothing. Its
// local run and engine object ID must never cross the network.
const validTask=row=>row?.id==='task_fanat_training_1' && row.stage===0 && row.status==='selected';
function clean(row) {
  if(!row)return;
  const {seq,active,task,level,stage,title,target}=row;
  const view=active===false?{seq,active}:{seq,active,task,level,stage,title,target};
  try {formatTaskView(view,'0'.repeat(32));return view;} catch {return undefined;}
}

export function trainingProjection({ledger,observer,disposable}) {
  if(!disposable || typeof ledger?.snapshot!=='function'||typeof observer?.read!=='function')
    throw Error('Use a private training ledger and a trusted native observer');
  return {
    snapshot:(world,character)=>ledger.snapshot(world,character),
    objective(world,character) {
      if(!validTask(ledger.snapshot(world,character)))return;
      return clean(observer.read());
    }
  };
}

// Bind once after each authenticated welcome. A new bridge generation
// invalidates the old marker even if the player rejoins the same server.
export function trainingReceiver(mailbox,{disposable}={}) {
  let current;
  const channel=openTaskProjectionClient(mailbox,{disposable,readObserved:()=>current});
  return {
    receive(frame) {
      if(frame?.type!=='scene'||!validTask(frame.training))return false;
      current=clean(frame.objective);
      try {return !!current && channel.publish();}
      finally {current=undefined;}
    },
    close:channel.close,
    status:channel.status
  };
}
