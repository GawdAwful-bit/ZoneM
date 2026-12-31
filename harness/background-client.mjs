import { spawn } from 'node:child_process';
import { join } from 'node:path';

// The helper only accepts sibling Anomaly processes with a matching full image path.
export function backgroundClient(windowHelper, path, child, control) {
  if(!child.pid) return;
  const helper=spawn(windowHelper,['-WorkerId',String(child.pid),'-WorkerExe',join(path,'Game','bin','AnomalyDX11.exe')],
    {windowsHide:true,stdio:'ignore'});
  helper.once('error',error=>control.abort(error));
  helper.once('exit',code=>{
    if(code!==0 && child.exitCode===null) control.abort(Error('Test window helper failed'));
  });
  helper.unref();
}
