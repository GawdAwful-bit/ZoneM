import { open, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { captureNpcWalkTrace, removeNpcWalkTrace, stageNpcWalkTrace } from './npc-walk-trace.mjs';

const seconds = 30;
export const mixedWalkTraceWindowMs = 46000;

export function validateMixedNpcWalkTrace({native,mixed,durationMs,zoneAtMs,restart}) {
  if (!native || !mixed || !Number.isSafeInteger(durationMs))
    throw Error('Use --walk-trace with --native and --mixed');
  const firstInterruption=Math.min(Math.floor(durationMs/2),zoneAtMs[0] ?? Infinity,
    restart ? Math.floor(durationMs*2/3) : Infinity);
  if (firstInterruption<mixedWalkTraceWindowMs)
    throw Error('Use --walk-trace with at least 46 seconds of mixed steady load before the first drop, travel or restart');
}

// Keep our position in the append-only log and scan only new bytes. An
// interrupted write is not a steady marker until its newline arrives.
export async function waitForMixedSteady(file,{signal}={}) {
  const buffer=Buffer.alloc(16384);
  let offset=0, pending='';
  for (;;) {
    signal?.throwIfAborted();
    let handle, bytesRead=0;
    try {
      handle=await open(file,'r');
      ({ bytesRead }=await handle.read(buffer,0,buffer.length,offset));
    } catch (error) {
      if (!['ENOENT','EBUSY','EPERM'].includes(error.code)) throw error;
    } finally { await handle?.close(); }
    offset+=bytesRead;
    if (offset>4*1024*1024) throw Error('Mixed steady marker was absent from the startup log');
    if (bytesRead) {
      pending+=buffer.toString('latin1',0,bytesRead);
      const lines=pending.split('\n');
      pending=lines.pop();
      for (const line of lines) {
        if (!line.includes('"steady-start"')) continue;
        let marker;
        try { marker=JSON.parse(line); }
        catch { throw Error('Invalid mixed steady marker'); }
        if (marker.v===1 && marker.type==='steady-start' && marker.phase==='steady') return;
      }
    }
    if (bytesRead<buffer.length) await wait(120,undefined,{signal});
  }
}

const message = error => error?.code ? 'NPC walk trace failed ('+error.code+')' : error?.message ?? 'Unknown NPC walk trace failure';

export function createMixedNpcWalkTrace(game,{disposable,log,output,signal}) {
  const report={ok:false,status:'not-started',durationMs:seconds*1000};
  const stop=new AbortController();
  const captureSignal=signal ? AbortSignal.any([signal,stop.signal]) : stop.signal;
  let capture, task, removeScratch;

  return {
    report,
    stage() {
      try {
        capture=stageNpcWalkTrace(game,{disposable});
        report.status='staged';
      } catch (error) {
        report.status='staging-failed';
        report.error=message(error);
      }
    },
    start() {
      if (!capture || task) return;
      report.status='waiting-for-steady';
      task=(async()=>{
        try {
          await waitForMixedSteady(log,{signal:captureSignal});
          report.status='capturing';
          const {data,report:summary}=await capture({
            seconds,tracks:4,signal:captureSignal,
            onArmed: cleanup=>{ removeScratch=cleanup; },
          });
          report.summary=summary;
          await writeFile(output,data,{flag:'wx'});
          report.trace=basename(output);
          if (summary.status!=='complete') {
            report.status='incomplete';
            report.error='Observer capture ended early ('+summary.status+')';
          } else if (!summary.measuredTracks) {
            report.status='empty';
            report.error='No ordinary walking intervals were measured';
          } else {
            report.status='complete';
            report.ok=true;
          }
        } catch (error) {
          const phase=report.status;
          report.status=captureSignal.aborted ? 'cancelled' : 'failed';
          report.error=captureSignal.aborted
            ? 'Mixed trial ended during the NPC walk trace phase '+phase
            : message(error);
        }
      })();
    },
    async finish() {
      stop.abort();
      await task;
    },
    cleanup() {
      if (report.status==='not-started' || report.status==='staged') {
        report.status='not-captured';
        report.error='Mixed trial did not start the NPC walk capture';
      }
      for (const action of [removeScratch,capture && (()=>removeNpcWalkTrace(game,{disposable}))]) {
        try { if (action) action(); }
        catch (error) {
          (report.cleanupErrors ??= []).push(message(error));
          report.ok=false;
        }
      }
    },
  };
}
