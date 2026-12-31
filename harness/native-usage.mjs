import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const whole=n=>Number.isSafeInteger(n) && n>=0;
const round=n=>Math.round(n*1000)/1000;
const mib=n=>round(n/1048576);

// Process time includes all threads. An average of 1 means one fully utilized logical core.
export async function summarizeNativeUsage(lines) {
  let slots, last=-1, first, frames=0, peak=0, complete=0;
  const generations=new Map();
  for await(const line of lines) {
    const frame=JSON.parse(line);
    slots??=frame.slots;
    if(!whole(slots) || slots<1 || slots>32 || frame.slots!==slots || !whole(frame.ms) ||
        frame.ms<=last || !Array.isArray(frame.samples) || frame.samples.length>slots)
      throw Error('Invalid native sample or non-monotonic timer');
    const seen=new Set();
    let total=0;
    first??=frame.ms;
    last=frame.ms;
    frames++;
    for(const s of frame.samples) {
      if(!whole(s.slot) || s.slot>=slots || seen.has(s.slot) || !whole(s.pid) || !s.pid ||
          typeof s.started!=='string' || !Number.isFinite(Date.parse(s.started)) ||
          !Number.isFinite(s.cpuMs) || s.cpuMs<0 || !whole(s.privateBytes) ||
          !whole(s.workingSetBytes) || !whole(s.handles))
        throw Error('Invalid or overlapping native process observation');
      seen.add(s.slot);
      total+=s.privateBytes;
      const key=[s.slot,s.pid,s.started].join('/');
      let g=generations.get(key);
      if(!g) {
        g={slot:s.slot, start:frame.ms, end:frame.ms, first:s, last:s, samples:0,
           privatePeak:0, residentPeak:0, handlePeak:0, gaps:0, frame:frames-1};
        generations.set(key,g);
      }
      if(g.last.cpuMs>s.cpuMs)throw Error('Native CPU counter regressed');
      if(g.frame!==frames-1)g.gaps++;
      g.frame=frames;
      g.samples++;
      g.end=frame.ms;
      g.last=s;
      g.privatePeak=Math.max(g.privatePeak,s.privateBytes);
      g.residentPeak=Math.max(g.residentPeak,s.workingSetBytes);
      g.handlePeak=Math.max(g.handlePeak,s.handles);
    }
    if(seen.size===slots) {
      peak=Math.max(peak,total);
      complete++;
    }
  }
  if(!frames)throw Error('Empty native usage trace');
  return {slots,frames,complete,seconds:round((last-first)/1000),peakCompletePrivateMiB:complete?mib(peak):null,
    workers:[...generations.values()].sort((a,b)=>a.slot-b.slot || a.start-b.start).map(g=>({
      slot:g.slot, samples:g.samples, gaps:g.gaps, fromSec:round((g.start-first)/1000),
      seconds:round((g.end-g.start)/1000),
      cores:g.start===g.end ? null : round((g.last.cpuMs-g.first.cpuMs)/(g.end-g.start)),
      firstMiB:mib(g.first.privateBytes), lastMiB:mib(g.last.privateBytes),
      peakMiB:mib(g.privatePeak), residentPeakMiB:mib(g.residentPeak),
      handlePeak:g.handlePeak, handleChange:g.last.handles-g.first.handles,
    }))};
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if(process.argv.length!==3)throw Error('Usage: node harness/native-usage.mjs <native.ndjson>');
  const trace=createInterface({input:createReadStream(process.argv[2]),crlfDelay:Infinity});
  console.log(JSON.stringify(await summarizeNativeUsage(trace),null,2));
}
