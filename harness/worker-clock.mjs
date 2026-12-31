import {setTimeout as delay} from 'node:timers/promises';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {provisionWorker,startWorker} from '../dedicated/worker.mjs';
import {connectSimulation} from '../src/simulation.mjs';

export function clockSample(raw,epoch,serial) {
  const fields=raw.split('\n');
  if(fields.length!==3 || fields[1]!=='END' || fields[2]!=='')return;
  const [id,n,target,before,after,gap,action,factor,weather,...rest]=fields[0].split(' ');
  if(id!==epoch || Number(n)!==serial)return;
  if(rest.length || !/^\d{29}$/.test(id) || ![target,before,after].every(v=>/^\d+$/.test(v)&&Number(v)<1440)
      || !/^-?\d+$/.test(gap) || Number(gap)!==(Number(target)-Number(before)+2160)%1440-720
      || !/^(observed|matched|outside|effect|script|advance|slowing)$/.test(action) ||
      !Number.isFinite(Number(factor)) || !/^[a-zA-Z0-9_.-]+$/.test(weather))
    throw Error('Invalid native clock sample');
  return {serial,minute:+target,before:+before,after:+after,gap:+gap,action,factor:+factor,weather};
}

export async function exerciseWorkerClock(source,destination) {
  const root=provisionWorker(source,destination);
  const results=[];
  for(const workerClock of ['observe','align']) {
    const worker=await startWorker(root,{persist:workerClock==='align',workerClock});
    let simulation;
    try {
      const clockEpoch=worker.clockEpoch;
      simulation=connectSimulation(worker.dir,'l01_escape',{clockEpoch});
      let serial=0;
      async function sample(minute,weather='w_clear1') {
        simulation.syncClock({minute:(minute+1440)%1440,weather});
        serial++;
        const deadline=performance.now()+(serial===1?100000:12000);
        do {
          if(worker.child.exitCode!==null || worker.child.signalCode)throw Error('Clock worker exited early');
          let raw;
          try { raw=readFileSync(join(worker.dir,'clock-sample.txt'),'utf8'); }
          catch(e){if(!['ENOENT','EBUSY','EPERM','EACCES'].includes(e.code))throw e}
          const actual=raw && clockSample(raw,clockEpoch,serial);
          if(actual){
            results.push({workerClock,...actual});
            console.log(JSON.stringify(results.at(-1)));
            return actual;
          }
          await delay(100);
        } while(performance.now()<deadline);
        throw Error('No fresh clock receipt from native worker');
      }
      const first=await sample(600);
      if(workerClock==='observe') {
        const next=await sample(first.before+8,'w_cloudy1');
        assert.equal(next.action,'observed');
        assert.equal(next.after,next.before);
        assert.equal(next.factor,first.factor);
      } else {
        assert.ok(first.gap>30 && first.gap<=90,'Expected the stock morning offset in fresh Cordon');
        let alignment=first;
        while(alignment.gap>1 && serial<48) {
          assert.equal(alignment.action,'advance');
          alignment=await sample(600);
        }
        assert.ok(Math.abs(alignment.gap)<=1,'Clock did not converge to the initial target');
        assert.equal(alignment.weather,'w_clear1');
        const ahead=await sample(alignment.after+6);
        assert.equal(ahead.action,'advance');
        const next=await sample(ahead.before+6);
        assert.equal((next.before-ahead.before+1440)%1440>=2,true);
        const slow=await sample(next.after-6);
        assert.equal(slow.action,'slowing');
        const held=await sample(next.after-6);
        assert.ok(Math.abs(held.factor-5.4)<0.02);
        await delay(7300);
        const recovered=await sample(held.before+300);
        assert.equal(recovered.action,'outside');
        assert.ok(Math.abs(recovered.factor-6)<0.02);
      }
    } finally {simulation?.close();await worker.stop()}
  }
  return results;
}

if(process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])) {
  const [flag,source,destination,...extra]=process.argv.slice(2);
  if(flag!=='--live'||!source||!destination||extra.length)throw Error('Use --live STOPPED_WORKER NEW_DIRECTORY');
  await exerciseWorkerClock(source,destination);
}
