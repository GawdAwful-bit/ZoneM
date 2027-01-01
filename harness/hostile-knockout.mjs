import { randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseTargetPublication, positionKey } from './target-capacity-status.mjs';

const protocol = 'ZM_HOSTILE_KNOCKOUT_1';
const noncePattern = /^[0-9a-f]{32}$/;
const generationPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const request = 'hostile-knockout.flag', receipt = 'hostile-knockout.txt';
const medkits = new Set(['medkit', 'medkit_army', 'medkit_scientic']);
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const engineId = (n) => Number.isInteger(n) && n >= 0 && n < 65535;
const finite = (n, low, high) => Number.isFinite(n) && n >= low && n <= high;
const nativeReceipts = new WeakSet();

function replace(source, anchor, patch) {
  if (source.split(anchor).length !== 2) throw Error('Hostile knockout overlay anchor changed: ' + anchor);
  return source.replace(anchor, () => patch);
}

export function buildHostileKnockoutOverlay(source, nonce = randomBytes(16).toString('hex')) {
  if (!noncePattern.test(nonce)) throw Error('Invalid disposable hostile probe nonce');
  const helper = readFileSync(new URL('./hostile-knockout.script', import.meta.url), 'utf8').replace('__ZONE_M_HOSTILE_NONCE__', nonce);
  let script = replace(source, 'local function before_death(_,flags)', `${helper}\nlocal function before_death(_,flags)`);
  script = replace(script, '    db.actor:hit(impact)', '    pcall(hostile_knockout.submit,t,impact)\n    db.actor:hit(impact)');
  script = replace(script, "RegisterScriptCallback('actor_on_before_death',before_death)", `RegisterScriptCallback('actor_on_before_hit',function(...) pcall(hostile_knockout.before_hit,...) end)
            RegisterScriptCallback('actor_on_hit_callback',function(...) pcall(hostile_knockout.on_hit,...) end)
            RegisterScriptCallback('actor_on_before_death',function(who,flags)
                local ok,serial=pcall(hostile_knockout.before_death,who)
                before_death(who,flags)
                if ok and serial then pcall(hostile_knockout.after_death,serial,flags) end
            end)`);
  return { nonce, script };
}

function read(dir, name, limit) {
  const file = join(dir, name);
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw Error(`Invalid private ${name} mailbox`);
    const value = readFileSync(file,'utf8');
    if (Buffer.byteLength(value) <= limit) return value;
  } catch (error) {
    if (!['ENOENT','EBUSY','EPERM'].includes(error.code)) throw error;
  }
}

export function armHostileKnockout({ disposable, mailbox, report, nonce } = {}) {
  if (disposable !== true || !noncePattern.test(nonce ?? '')) throw Error('Use an explicit disposable hostile knockout probe');
  const dir = resolve(mailbox), root = realpathSync(resolve(report));
  const child = relative(root, dir);
  if (!child || isAbsolute(child) || child.startsWith('..' + sep) || child === '..' ||
      realpathSync(dir) !== dir || !lstatSync(dir).isDirectory()) throw Error('Hostile probe mailbox must be inside the private report');
  const scene = read(dir, 'scene.txt', 65536), generation = scene?.split(' ', 1)[0];
  if (lstatSync(join(dir, receipt), { throwIfNoEntry:false })) throw Error('The disposable hostile receipt already exists');
  if (!scene?.endsWith('\nEND\n') || !generationPattern.test(generation ?? '') ||
      read(dir, 'link.txt', 32) !== 'online' || read(dir, 'replica.txt', 16) !== 'client' ||
      read(dir, 'test.flag', 1024) === undefined)
    throw Object.assign(Error('Wait for the freshly copied disposable recipient to be online'),{code:'HOSTILE_MAILBOX_NOT_READY'});
  const marker = `${protocol} ${nonce} ${generation}\n`;
  writeFileSync(join(dir, request), marker, { flag:'wx' });
  const privateDir = () => {
    if (realpathSync(dir) !== dir) throw Error('The hostile knockout mailbox moved');
    return dir;
  };
  return {
    generation,
    read() { return parseHostileKnockoutReceipt(read(privateDir(), receipt, 512), { nonce, generation }); },
    close() {
      const current = read(privateDir(), request, 128);
      if (current === undefined) return;
      if (current !== marker) throw Error('The hostile knockout marker changed');
      unlinkSync(join(dir, request));
    },
  };
}

function validStrike({ seq, source, type, power, direction }) {
  return positive(seq) && engineId(source) && [1,2,3].includes(type) && power > 0 && power <= 10 &&
    direction?.length === 3 && direction.every(Number.isFinite) && Math.abs(Math.hypot(...direction)-1) <= 0.05;
}

const number = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;
const values = (fields) => fields.every(field => number.test(field)) ? fields.map(Number) : [];

export function parseHostileKnockoutReceipt(text, { nonce, generation }) {
  if (!text?.endsWith('\nEND\n')) return;
  const [header, row, extra] = text.slice(0,-5).split('\n');
  const fields = values(row?.split(' ') ?? []);
  const [seq,source,type,power,x,y,z,nativeAt,hpBefore,hpLethal,hpDown,action] = fields;
  const strike = { seq,source,type,power,direction:[x,y,z] };
  if (text.length > 512 || extra !== undefined || header !== `${protocol} ${nonce} ${generation}` || fields.length !== 12 ||
      !validStrike(strike) || !Number.isSafeInteger(nativeAt) || nativeAt < 0 || !(hpBefore > 0 && hpBefore <= 1) ||
      !finite(hpLethal,-1000,0) || !finite(hpDown,0.049,0.051) || !positive(action)) throw Error('Invalid native hostile knockout receipt');
  const report = Object.freeze({ generation,...strike,direction:Object.freeze(strike.direction),nativeAt,hpBefore,hpLethal,hpDown,action });
  nativeReceipts.add(report);
  return report;
}

function workerStrikes(raw) {
  if (!raw?.endsWith('\nEND\n') || raw.length > 16384) return [];
  const parsed = [];
  const lines = raw.slice(0,-5).split('\n');
  if (lines.length > 64) return [];
  for (const line of lines) {
    const fields = line.split(' '), key = fields[1];
    const [seq,source,power,type,x,y,z,origin] = values([fields[0],...fields.slice(2)]);
    const strike = { seq,source,power,type,direction:[x,y,z] };
    if (fields.length !== 9 || !noncePattern.test(key) || !positive(origin) || !validStrike(strike) ||
        seq <= (parsed.at(-1)?.seq ?? 0)) return [];
    parsed.push({ ...strike, key, origin });
  }
  return parsed;
}

function sameStrike(a,b) {
  return a.seq === b.seq && a.source === b.source && a.type === b.type && Math.abs(a.power-b.power)<0.000002 &&
    a.direction.every((axis,i) => Math.abs(axis-b.direction[i])<0.000002);
}

function remember(map, key, value, max = 64) {
  map.set(key,value);
  if (map.size > max) map.delete(map.keys().next().value);
}

// Feeds from the private host mailbox and the two trusted controller callbacks.
// This object never publishes a target, strike, aid request or character state.
export function createHostileKnockoutWitness({ disposable, generation, recipient, rescuer, source, pose, rescuerPose } = {}) {
  const id = /^[A-Za-z0-9_-]{1,40}$/;
  const sourceId = /^e(\d+)_\d+$/.exec(source?.id ?? '');
  if (disposable !== true || !generationPattern.test(generation ?? '') || !id.test(recipient ?? '') || !id.test(rescuer ?? '') ||
      recipient === rescuer || !sourceId || !engineId(+sourceId[1]) || typeof source.section !== 'string' || !source.section ||
      ![pose,rescuerPose].every(point => point && [point.x,point.y,point.z].every(value => finite(value,-100000,100000))))
    throw Error('Invalid disposable hostile witness scope');
  const expected = +sourceId[1], position = positionKey(pose), second = positionKey(rescuerPose);
  if (position === second) throw Error('The two accepted positions must identify distinct proxies');
  const slots = new Map([[recipient,{anchor:pose,keys:new Map([[position,true]])}],
    [rescuer,{anchor:rescuerPose,keys:new Map([[second,true]])}]]);
  const victimKeys=slots.get(recipient).keys, helperKeys=slots.get(rescuer).keys;
  const origins = new Map(), worker = new Map(), routed = new Map(), native = new Map(), requests = new Map();
  let order=0, revision=0, down, peerDown, knockout, offer, treatment, receiptAck, healed, nativeHealed, peerHealed, failed;
  const diagnostics={publications:0,bound:0,selectedWorker:0,routed:0};
  function acceptPose(point) {
    const slot=slots.get(point.id);
    if (!slot || point.level!=='l01_escape' ||
        Math.hypot(point.x-slot.anchor.x,point.y-slot.anchor.y,point.z-slot.anchor.z)>0.45 ||
        ![point.x,point.y,point.z].every(value=>finite(value,-100000,100000))) {
      failed='an accepted player pose escaped the stationary trial';
      return;
    }
    const key=positionKey(point);
    slot.keys.delete(key);
    remember(slot.keys,key,true,8);
  }
  function observeWorker(publication, strikes) {
    const frame = parseTargetPublication(publication ?? '');
    if (frame && frame.sequence > revision) {
      revision = frame.sequence;
      diagnostics.publications++;
      const roster=[...frame.rows];
      const victim=roster.filter(([,point])=>victimKeys.has(point) && !helperKeys.has(point));
      const helper=roster.filter(([,point])=>helperKeys.has(point) && !victimKeys.has(point));
      if (roster.length===2 && victim.length===1 && helper.length===1) {
        remember(origins,revision,victim[0][0],32);
        diagnostics.bound++;
      }
    }
    for (const strike of workerStrikes(strikes)) {
      if (strike.source !== expected || origins.get(strike.origin) !== strike.key) continue;
      const old = worker.get(strike.seq);
      if (old && (!sameStrike(old,strike) || old.key !== strike.key || old.origin !== strike.origin)) failed = 'worker strike changed';
      else if (!old) { remember(worker,strike.seq,strike); diagnostics.selectedWorker++; }
    }
  }

  function observe(player, event) {
    if (player !== recipient && player !== rescuer) return;
    const at = ++order;
    if (['welcome','zone','retry'].includes(event.type)) { failed = 'client session changed'; return; }
    if (event.type==='native' && event.actions?.some(action=>action.type==='shot')) failed='player fire observed during hostile trial';
    if (player === recipient) {
      if (event.type === 'scene') {
        if (event.strikes?.some(strike=>strike.source!==expected || strike.type!==1) && source.kind==='s')
          failed='recipient received damage outside the selected gunman trial';
        if (event.rows?.some(row => row.id === source.id && row.section === source.section && row.hp > 0))
          for (const strike of event.strikes ?? []) if (validStrike(strike) && strike.source === expected) {
            if (!routed.has(strike.seq)) diagnostics.routed++;
            remember(routed,strike.seq,strike);
          }
        if (event.down === true && !down) down = { at, ack:event.ack, revives:event.revives };
        if (treatment && at > treatment.at && event.down === false && event.healed === 1 && event.revives === down.revives+1)
          healed ??= { at, revives:event.revives };
      }
      if (event.type === 'native') {
        for (const action of event.actions ?? []) {
          if (action.type === 'recover') failed = 'self-recovery intent observed';
          if (action.type === 'down' && action.id === 'actor' && !native.has(action.seq))
            remember(native,action.seq,{ at, hp:event.inventory?.hp, strikeAck:event.strikeAck });
        }
        if (healed && finite(event.inventory?.hp,0.95,1)) nativeHealed ??= { at,hp:event.inventory.hp };
      }
    } else if (event.type === 'scene') {
      if (event.strikes?.length || event.down === true) failed = 'rescuer also received hostile damage';
      const ally = event.peers?.find(peer => peer.id === recipient);
      if (ally?.hp === 0) peerDown ??= { at };
      const aid = event.aid;
      const action = aid && requests.get(aid.seq);
      if (knockout && aid?.target === recipient && action?.section === aid.section && action?.count === aid.count &&
          event.ack >= aid.seq && positive(aid.count) && medkits.has(aid.section) && generationPattern.test(aid.token))
        offer = { ...aid, at };
      if (treatment && event.ack >= treatment.seq) receiptAck ??= { at,ack:event.ack };
      if (receiptAck && finite(ally?.hp,0.95,1)) peerHealed ??= { at,hp:ally.hp };
    } else if (knockout && event.type === 'native') {
      for (const action of event.actions ?? []) {
        if (action.id !== recipient) continue;
        if (action.type === 'aid') remember(requests,action.seq,action);
        if (!treatment && action.type === 'treat' && offer && action.token === offer.token && action.seq > offer.seq &&
            event.inventory?.kits?.[offer.section] === offer.count-1)
          treatment = { at,seq:action.seq,section:offer.section,before:offer.count,after:offer.count-1 };
      }
    }
  }

  function verifyKnockout(local) {
    if (failed) throw Error(failed);
    if (knockout) return knockout;
    if (!nativeReceipts.has(local) || local.generation !== generation || local.source !== expected) return;
    const hit = worker.get(local.seq), wire = routed.get(local.seq), report = native.get(local.action);
    if (!hit || !wire || !report || !sameStrike(hit,local) || !sameStrike(wire,local) ||
        !finite(report.hp,0.049,0.051) || report.strikeAck < local.seq || !positive(report.strikeAck) ||
        !down || down.at <= report.at || !positive(down.ack) || down.ack < local.action || !Number.isSafeInteger(down.revives) ||
        !peerDown || peerDown.at <= report.at) return;
    const { key:_,...publicHit } = hit;
    knockout = { strike:publicHit, action:local.action, nativeAt:local.nativeAt,hpBefore:local.hpBefore,hpLethal:local.hpLethal,
      hpDown:report.hp, strikeAck:report.strikeAck, source:source.id, recipient };
    return knockout;
  }

  return { observeWorker, observe, verifyKnockout, acceptPose, diagnostics:()=>({...diagnostics}),
    sampleWorker(dir) { observeWorker(read(dir,'targets.txt',4096),read(dir,'attacks.txt',16384)); },
    verifyAid() {
      if (failed) throw Error(failed);
      if (!knockout || !healed || !nativeHealed || !peerHealed || !receiptAck) return;
      return { recipient,rescuer, section:treatment.section,before:treatment.before,after:treatment.after,
        treatSequence:treatment.seq,revives:healed.revives,nativeHp:nativeHealed.hp,peerHp:peerHealed.hp };
    },
  };
}
