export const maxTraceBytes = 2 * 1024 * 1024;
const walkMin = 0.35, walkMax = 2.6;
const minStep = 0.02, atTarget = 0.025, still = 0.001;
const maxFrameGap = 120, lateInput = 240, maxWalkBracket = 1000;
const count = text => /^\d{1,6}$/.test(text ?? '') ? Number(text) : NaN;
const coordinate = text => /^-?\d{1,6}\.\d{5}$/.test(text ?? '') && Math.abs(Number(text)) <= 200000;
const finiteCoordinates = fields => fields.every(coordinate);
const distance = (a,b) => Math.hypot(a.x-b.x,a.z-b.z);
const round = n => Math.round(n*1000)/1000;

export function parseNpcWalkTrace(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text)>maxTraceBytes || !text.endsWith('\n'))
    throw Error('Incomplete or oversized NPC walk trace');
  const lines=text.slice(0,-1).split('\n');
  const [format,rawDuration,rawLimit,...tail]=lines.shift().split(' ');
  const duration=count(rawDuration), limit=count(rawLimit);
  const terminal=/^END (complete|scope|clock|limit)$/.exec(lines.pop() ?? '');
  if (format!=='ZMWALK1' || tail.length || !(duration>=5000 && duration<=60000) || !(limit>=1 && limit<=6) ||
      !terminal || lines.length>18000) throw Error('Invalid NPC walk trace boundary');

  const tracks=[];
  let time=0;
  for (const line of lines) {
    const [op,rawTime,rawSlot,...fields]=line.split(' ');
    const at=count(rawTime), slot=count(rawSlot);
    if (!(at>=time && at<=duration) || !(slot>=1 && slot<=limit))
      throw Error('Invalid NPC walk sample clock or slot');
    time=at;
    let track=tracks[slot-1];
    if (!track && op==='I' && slot===tracks.length+1) {
      track={slot,kind:fields[0],inputs:[],frames:[]};
      tracks.push(track);
    }
    if (!track || track.end!==undefined) throw Error('Invalid NPC walk slot lifetime');
    if (op==='I' && fields.length===4 && ['s','m'].includes(fields[0]) && track.kind===fields[0] &&
        ['0','1'].includes(fields[1]) && finiteCoordinates(fields.slice(2)) &&
        (!track.inputs.length || at>track.inputs.at(-1).at)) {
      track.inputs.push({at,ordinary:fields[1]==='1',x:+fields[2],z:+fields[3]});
    } else if (op==='F' && fields.length===4 && finiteCoordinates(fields) &&
        (!track.frames.length || at>track.frames.at(-1).at)) {
      track.frames.push({at,x:+fields[0],z:+fields[1],carrier:{x:+fields[2],z:+fields[3]}});
    } else if (op==='X' && fields.length===0) {
      track.end=at;
    } else throw Error('Invalid NPC walk sample');
  }
  return {duration,limit,status:terminal[1],tracks};
}

function distinct(inputs) {
  const results=[];
  for (const input of inputs) {
    const previous=results.at(-1);
    if (!previous || distance(input,previous)>=minStep) results.push({...input, repeats:0});
    else {
      previous.firstRepeat ??= input.at;
      previous.repeats++;
      previous.ordinary &&= input.ordinary;
    }
  }
  return results;
}

function walking(a,b) {
  const elapsed=b.at-a.at;
  const speed=distance(a,b)*1000/elapsed;
  return a.ordinary && b.ordinary && elapsed<=maxWalkBracket && speed>=walkMin && speed<=walkMax;
}

function continuous(a,b,c) {
  const dot=(b.x-a.x)*(c.x-b.x)+(b.z-a.z)*(c.z-b.z);
  return walking(a,b) && walking(b,c) && dot>=distance(a,b)*distance(b,c)*0.5;
}

function stats(values) {
  if (!values.length) return {count:0};
  values.sort((a,b)=>a-b);
  return {count:values.length,p95:round(values[Math.ceil(0.95*values.length)-1]),max:round(values.at(-1))};
}

function summarize(track) {
  const {slot,kind,inputs,frames}=track;
  const targets=distinct(inputs);
  const gaps=targets.slice(1).map((row,i)=>row.at-targets[i].at);
  const catchUp=[], bodySpeeds=[], carrierSpeeds=[], separations=[], walkingGaps=[];
  let nextFrame=0, qualified=0, measuredMs=0, eligibleMs=0, heldAtTargetMs=0, heldBehindTargetMs=0;
  let heldWithRepeatMs=0, lateAtTargetMs=0, longestHoldMs=0, interrupted=0;
  for (let i=1;i+1<targets.length;i++) {
    const a=targets[i], b=targets[i+1];
    if (!continuous(targets[i-1],a,b)) continue;
    qualified++;
    walkingGaps.push(b.at-a.at);
    eligibleMs+=b.at-a.at;
    while (nextFrame<frames.length && frames[nextFrame].at<a.at) nextFrame++;
    let previous, reached, largestGap=0, observedMs=0, hold=0;
    while (nextFrame<frames.length && frames[nextFrame].at<b.at) {
      const frame=frames[nextFrame++];
      const dt=frame.at-(previous?.at ?? a.at);
      largestGap=Math.max(largestGap,dt);
      const atEnd=distance(frame,a)<=atTarget;
      if (!reached && atEnd && largestGap<=maxFrameGap) reached=frame;
      if (previous && dt<=maxFrameGap) {
        observedMs+=dt;
        const moved=distance(previous,frame);
        bodySpeeds.push(moved*1000/dt);
        carrierSpeeds.push(distance(previous.carrier,frame.carrier)*1000/dt);
        separations.push(distance(frame,frame.carrier));
        if (moved<still) {
          hold+=dt;
          if (atEnd && distance(previous,a)<=atTarget) {
            heldAtTargetMs+=dt;
            lateAtTargetMs+=Math.max(0,frame.at-Math.max(previous.at,a.at+lateInput));
            if (a.firstRepeat!==undefined)
              heldWithRepeatMs+=Math.max(0,frame.at-Math.max(previous.at,a.firstRepeat));
          } else heldBehindTargetMs+=dt;
          longestHoldMs=Math.max(longestHoldMs,hold);
        } else hold=0;
      } else hold=0;
      previous=frame;
    }
    // A missing observation at either edge, or a later target arrival,
    // censors the interval beyond the frames it actually contains.
    if (!observedMs) interrupted++;
    if (reached) catchUp.push(reached.at-a.at);
    measuredMs+=observedMs;
  }
  return {slot,kind,receipts:inputs.length,distinctTargets:targets.length,
    repeatedTargets:inputs.length-targets.length,visibleSamples:frames.length,
    inputGapMs:stats(gaps), walkingInputGapMs:stats(walkingGaps), frameGapMs:stats(frames.slice(1).map((row,i)=>row.at-frames[i].at)),
    qualified,interrupted,eligibleMs,measuredMs,unobservedMs:eligibleMs-measuredMs,
    heldAtTargetMs,heldBehindTargetMs,heldWithRepeatMs,lateAtTargetMs,longestHoldMs,
    catchUpMs:{...stats(catchUp),censored:qualified-catchUp.length},
    bodySpeedMps:stats(bodySpeeds),carrierSpeedMps:stats(carrierSpeeds),bodyCarrierGapM:stats(separations)};
}

export function analyzeNpcWalkTrace(text) {
  const {duration,limit,status,tracks}=parseNpcWalkTrace(text);
  const results=tracks.map(summarize);
  return {durationMs:duration,trackLimit:limit,status,measuredTracks:results.filter(row=>row.measuredMs>0).length,
    tracks:results};
}
