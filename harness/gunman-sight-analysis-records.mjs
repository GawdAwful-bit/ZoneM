import { marker,sightTraceLimits } from '../native/worker-sight-trace.mjs';
import { enginePin } from '../native/worker-mode.mjs';

export const maxEngineLog = 32*1024*1024;
const maxU32 = 0xffffffff;
const maxId = 65534;
const unsigned = /^\d{1,10}$/;
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d{1,3})?$/;
const branches = new Set(['unobserved','no-item','throw','non-weapon-eye','dead-last','animation-sniper','animation-last',
  'standing-sniper','standing-eye','moving-head','crouch-sniper','crouch-eye','debug-last']);

function number(text,max=maxU32,min=0) {
  if (!unsigned.test(text) || Number(text)>max || Number(text)<min) throw Error('Invalid sight trace integer');
  return Number(text);
}

function float(text) {
  if (!decimal.test(text) || text.length>24 || !Number.isFinite(Number(text)) || Math.abs(Number(text))>1000000)
    throw Error('Invalid sight trace number');
  return Number(text);
}

const vector = (fields,start) => fields.slice(start,start+3).map(float);
const bit = text => number(text,1)===1;

function sight(fields) {
  if (fields.length!==35) throw Error('Invalid sight sample field count');
  const [seq,at,frame,shooter,target,action,state,visible,exact,count,previousAt,currentAt,horizon] = fields;
  const leadSeconds = float(horizon);
  if (leadSeconds<0 && leadSeconds!==-1) throw Error('Invalid sight prediction horizon');
  return { seq:number(seq,sightTraceLimits.sight,1),at:number(at),frame:number(frame),shooter:number(shooter,maxId),
    target:number(target,maxId),action:number(action),state:number(state),visible:bit(visible),exact:bit(exact),
    historyCount:number(count,4),previousAt:number(previousAt),currentAt:number(currentAt),leadSeconds,
    base:vector(fields,13),predicted:vector(fields,16),root:vector(fields,19),previous:vector(fields,22),
    current:vector(fields,25),eye:vector(fields,28),currentAngles:fields.slice(31,33).map(float),
    targetAngles:fields.slice(33,35).map(float) };
}

function shot(fields) {
  if (fields.length!==34) throw Error('Invalid sight shot field count');
  const [seq,at,frame,shooter,weapon,bullet,burst,shotNumber,paramsAt,paramsFrame,branch,enemy] = fields;
  if (!branches.has(branch)) throw Error('Invalid fire-parameter branch');
  const clock=number(at), frameIndex=number(frame), sourceAt=number(paramsAt), sourceFrame=number(paramsFrame);
  if (sourceAt>clock || sourceFrame>frameIndex) throw Error('Fire parameters follow their bullet');
  return { seq:number(seq,sightTraceLimits.shot,1),at:clock,frame:frameIndex,shooter:number(shooter,maxId),
    weapon:number(weapon,maxId),bullet:number(bullet),burstStart:bit(burst),shotNumber:number(shotNumber,0x7fffffff,1),
    paramsAt:sourceAt,paramsFrame:sourceFrame,branch,enemy:number(enemy,maxId+1),returnedOrigin:vector(fields,12),
    returnedDirection:vector(fields,15),origin:vector(fields,18),pre:vector(fields,21),eye:vector(fields,24),
    eyeDirection:vector(fields,27),currentAngles:fields.slice(30,32).map(float),targetAngles:fields.slice(32,34).map(float) };
}

function pose(fields) {
  if (fields.length!==13) throw Error('Invalid native pose field count');
  const [seq,at,frame,target] = fields;
  return { seq:number(seq,sightTraceLimits.pose,1),at:number(at),frame:number(frame),target:number(target,maxId),
    before:vector(fields,4),requested:vector(fields,7),after:vector(fields,10) };
}

export function parseGunmanSightTrace(log) {
  if (typeof log!=='string' || log.length>maxEngineLog) throw Error('Expected a bounded closed sight trace log');
  const prefix=marker+' ';
  const parsers={ sight,shot,pose };
  const streams={ sight:[],shot:[],pose:[] };
  const seen={ sight:new Set(),shot:new Set(),pose:new Set() };
  const limits=new Set();
  let pid=null;
  for (const line of log.split(/\r?\n/)) {
    const start=line.indexOf(prefix);
    if (start<0) continue;
    const record=line.slice(start+prefix.length).trimEnd();
    if (record.length>4096) throw Error('Oversized sight trace record');
    const [pin,kind,rawPid,...fields]=record.split(' ');
    const current=number(rawPid,maxU32,1);
    if (pin!==enginePin || (pid!==null && pid!==current)) throw Error('Mixed process or unexpected sight-trace pin');
    pid=current;
    if (kind==='limit') {
      const [stream,cap]=fields;
      if (fields.length!==2 || !Object.hasOwn(streams,stream) || number(cap)!==sightTraceLimits[stream] || limits.has(stream))
        throw Error('Invalid or duplicate sight trace limit');
      limits.add(stream);
      continue;
    }
    if (!Object.hasOwn(parsers,kind)) throw Error('Unknown sight trace record');
    const row=parsers[kind](fields);
    if (seen[kind].has(row.seq)) throw Error('Duplicate sight trace sequence');
    streams[kind].push(row);
    seen[kind].add(row.seq);
  }
  const coverage=Object.fromEntries(Object.entries(streams).map(([kind,rows])=>[kind,{
    count:rows.length,capReached:limits.has(kind) || rows.length===sightTraceLimits[kind],
    incomplete:rows.some(row=>row.seq>rows.length) || (limits.has(kind) && rows.length!==sightTraceLimits[kind]),
  }]));
  return { pid,streams,coverage };
}
