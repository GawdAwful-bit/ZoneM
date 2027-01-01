import { singleUseFood } from '../src/food.mjs';
import {surfaceLevels} from '../src/maps.mjs';
import { closeSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { connect } from './session.mjs';
import { validPosition, validYaw, PLAYTEST } from '../src/world.mjs';

const equipment=id=>typeof id==='string' && /^wpn_[a-z0-9_]{1,59}$/.test(id);
const sceneID = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);
const impactSides = new Set(['front', 'back', 'left', 'right']);
const nativeHeaderBytes = 80;
const largeNativeReport = 256;
const nativePrefixWindowMs = 100;

export function createNativeMailboxReader(clock = () => performance.now()) {
  let buffer, consumedHeader, preferFullAt;
  return {
    read(file, encoding) {
      // Prefer one full read once a batched fire update could be due. In
      // either mode check the file on every poll, including early shots.
      if (!consumedHeader || clock() >= preferFullAt) return readFileSync(file, encoding);
      buffer ??= Buffer.allocUnsafe(nativeHeaderBytes);
      const fd = openSync(file, 'r');
      try {
        const size = readSync(fd, buffer, 0, nativeHeaderBytes, 0);
        if (size >= consumedHeader.length && buffer.subarray(0, consumedHeader.length).equals(consumedHeader)) return '';
        // The positioned read leaves the descriptor at byte zero. Joining
        // prefix and payload could mix reports during an in-place rewrite.
        return readFileSync(fd, encoding);
      } finally {
        closeSync(fd);
      }
    },
    consume(connection, sequence, size) {
      consumedHeader = size >= largeNativeReport ? Buffer.from(connection + ' ' + sequence + ' ') : undefined;
      if (consumedHeader) preferFullAt = clock() + nativePrefixWindowMs;
    },
    reset() { consumedHeader = undefined; },
  };
}

function readScene(data, connection) {
  if (data.length > 4096 || !data.endsWith('END\n')) return;
  const [header, ...lines] = data.trimEnd().split('\n');
  const [key, seq, hp, weapon, loaded, reserve, condition, aim, compatible, reload, kit, army, scientific] = header.split(' ');
  if (key !== connection || !Number.isSafeInteger(+seq) || !sceneID(weapon)) return;
  let strikeAck,pm,outfit,addons,use;
  const actions = [], received=[], stock=Object.create(null);
  for (const line of lines.slice(0, -1)) {
    const [type, id, x, y, z, yaw, health, last] = line.split(' ');
    if(type==='u' && /^[0-9a-f]{32}$/.test(id))use=id;
    if(type==='addons' && /^[1-7]$/.test(id) && equipment(weapon))addons=+id;
    if(type==='outfit' && /^[a-z0-9_]{1,64}$/.test(id))outfit=id;
    if(type==='pm' && Number.isSafeInteger(+id) && +id>=0 && +id<=8 &&
        Number.isFinite(+x) && +x>=0 && +x<=1)pm={loaded:+id,condition:+x,ready:y==='1'};
    if (type==='q' && /^[a-zA-Z0-9_.-]{1,96}$/.test(id) && Number.isSafeInteger(+x) && +x>=0 && +x<=100000) stock[id]=+x;
    if (type==='h' && Number.isSafeInteger(+id) && +id>0) strikeAck=+id;
    if (type==='l' && /^[0-9a-f-]{36}$/.test(id) && received.length<8) received.push(id);
    if (type === 'a' && sceneID(y))
      actions.push({
        seq: +id,
        type: x,
        id: y,
        count: +z,
        ...((x==='claim'||x==='treat') && {token:yaw}), ...(x==='aid' && {section:yaw}),
        ray: x === 'shot' ? line.split(' ').slice(5).map(Number) : undefined,
        position: x === 'drop' ? { x: +yaw, y: +health, z: +last } : undefined,
      });
  }
  const message = {
    type: 'scene',
    seq: +seq,
    inventory: { ...(use && {use}), ...(addons && {addons}), ...(outfit && {outfit}), ...(pm && {pm}), ...(Object.keys(stock).length && {stock}), ...(kit!==undefined && {kits:{medkit:+kit,medkit_army:+army,medkit_scientic:+scientific}}), hp: +hp, weapon, loaded: +loaded, reserve: +reserve, ...(compatible!==undefined && {compatible:+compatible}), ...(condition!==undefined && {condition:+condition}), ...(aim==='1' && {aim:true}), ...(reload==='1' && {reload:true}) },
    actions,
    ...(lines.includes("v") && {restored:true}), ...(received.length && {received}), ...(strikeAck && {strikeAck}),
  };
  if (JSON.stringify(message).length <= 3900) return message;
}

export function writeScene(frame, connection, pending, loot, vitals, pm, kits, stashRows) {
  const lines = [
    [connection, frame?.ack ?? 0, frame?.down ? 1 : 0, frame?.revives ?? 0, frame?.recover ?? 0].join(' '),
  ];
  if(kits)lines.push(['kits',kits.medkit,kits.medkit_army,kits.medkit_scientic].join(' '));
  if(pm) lines.push(['pm',pm.loaded,pm.reserve,pm.condition].join(' '));
  if (vitals) lines.push('v '+vitals.hp+' '+(vitals.down?1:0));
  if (frame?.aid) {
    const a=frame.aid;
    if(!sceneID(a.target)||!sceneID(a.token)||!Number.isSafeInteger(a.seq)||!Number.isSafeInteger(a.count)||
        !['medkit','medkit_army','medkit_scientic'].includes(a.section))throw Error('Invalid aid request');
    lines.push(['m',a.target,a.seq,a.token,a.section,a.count].join(' '));
  }
  if (frame?.healed===1) lines.push('healed 1');
  if (frame) {
    if (!Array.isArray(frame.strikes??[]) || (frame.strikes?.length??0)>16) throw Error('Invalid host hits');
    for (const h of frame.strikes??[]) {
      if(!Number.isSafeInteger(h.seq) || h.seq<1 || !Number.isInteger(h.source) || h.source<0 || h.source>=65535 ||
         !Number.isInteger(h.type) || h.type<1 || h.type>3 || !Number.isFinite(h.power) || h.power<=0 || h.power>10 ||
         !Array.isArray(h.direction) || h.direction.length!==3 || !h.direction.every(Number.isFinite) ||
         Math.abs(Math.hypot(...h.direction)-1)>0.05) throw Error('Invalid host hit');
      lines.push(['h',h.seq,h.source,h.type,h.power,...h.direction].join(' '));
    }
    for (const p of frame.rows) {
      if (
        !sceneID(p.id) ||
        !validPosition(p) ||
        !Number.isFinite(p.yaw) ||
        !validYaw(p) ||
        !(Number.isFinite(p.hp) && p.hp >= 0 && p.hp <= 1)
      )
        throw Error('Invalid native NPC');
      if (
        typeof p.model !== 'string' ||
        !/^[a-zA-Z0-9_.\\/-]{1,160}$/.test(p.model) ||
        p.model.includes('..') ||
        !['m', 's'].includes(p.kind) ||
        typeof p.section !== 'string' ||
        !/^[a-zA-Z0-9_.-]{1,96}$/.test(p.section) ||
        (p.target && !sceneID(p.target)) || (p.attack!==undefined && (!Number.isSafeInteger(p.attack) || p.attack<0 || p.attack>9999999999)) || (p.impact !== undefined && (!Number.isSafeInteger(p.impact) || p.impact<0 || p.impact>9999999999))
      )
        throw Error('Invalid NPC identity');
      const npc = ['n', p.id, p.x, p.y, p.z, p.yaw, p.hp, p.kind, p.section, p.model, p.target || '-', p.impact ?? 0, p.attack ?? 0];
      if (p.kind === 'm' && p.hp > 0 && p.impact > 0 && impactSides.has(p.impactSide))
        npc.push('-', `hit=${p.impact}:${p.impactSide}`);
      else if (equipment(p.held)) npc.push(p.held);
      lines.push(npc.join(' '));
    }
    for (const d of frame.drops) {
      if (
        !sceneID(d.id) ||
        !sceneID(d.source) ||
        !validPosition(d) ||
        !Number.isInteger(d.count) ||
        d.count < 1 ||
        d.count > 16
      )
        throw Error('Invalid native ammo');
      lines.push(['d', d.id, d.x, d.y, d.z, d.count, d.source].join(' '));
    }
    for (const p of frame.peers) {
      if (!sceneID(p.id) || !Number.isFinite(p.hp) || !Number.isSafeInteger(p.shots)) continue;
      lines.push(['p', p.id, p.hp, p.shots, equipment(p.weapon)?p.weapon:'-',p.aim?1:0,p.reload?1:0,/^[a-z0-9_]{1,64}$/.test(p.outfit??'')?p.outfit:'-', ...(Number.isInteger(p.addons) && p.addons>0 && p.addons<=7 ? [p.addons] : [])].join(' '));
    }
  }
  if(frame?.use) {
    const {offers,request,approved}=frame.use;
    if(offers && typeof offers==='object' && !Array.isArray(offers)) {
      const tokens=new Set();
      for(const [section,token] of Object.entries(offers)){
        if(!singleUseFood.includes(section)||typeof token!=='string'||!/^[0-9a-f]{32}$/.test(token)||tokens.has(token))
          throw Error('Invalid native use offer');
        tokens.add(token);
        lines.push('u '+section+' '+token);
      }
    } else if(typeof request==='string' && /^[0-9a-f]{32}$/.test(request) && typeof approved==='boolean')
      lines.push('U '+request+' '+(approved?1:0));
    else throw Error('Invalid native use receipt');
  }
  if(frame?.track) {
    if(!Array.isArray(frame.track)||frame.track.length>8) throw Error('Invalid inventory check');
    for(const section of frame.track) {
      if(typeof section!=='string'||!/^[a-zA-Z0-9_.-]{1,96}$/.test(section))throw Error('Invalid inventory section');
      lines.push('q '+section);
    }
  }
  if(frame?.body) {
    const {target,revision,rows,outcome}=frame.body;
    if(target!==undefined) {
      if(!sceneID(target)||!Number.isSafeInteger(revision)||revision<1||!Array.isArray(rows)||rows.length>64)
        throw Error('Invalid corpse list');
      lines.push(['b',target,revision,Number.isSafeInteger(frame.body.request)?frame.body.request:0].join(' '));
      for(const row of rows) {
        if(!sceneID(row.token)||typeof row.section!=='string'||!/^[a-zA-Z0-9_.-]{1,96}$/.test(row.section)||
           !Number.isInteger(row.count)||row.count<1||row.count>16||!Number.isFinite(row.condition)||
           row.condition<0||row.condition>1||!Number.isInteger(row.ammo)||row.ammo<0||row.ammo>100)
          throw Error('Invalid corpse item');
        lines.push(['i',row.token,row.section,row.count,row.condition,row.ammo].join(' '));
      }
    }
    if(outcome && Number.isSafeInteger(outcome.seq) && sceneID(outcome.token))
      lines.push(['c',outcome.seq,outcome.token,outcome.accepted===true?1:0].join(' '));
  }
  for (const p of loot.values()) lines.push(['r', p.id ?? p.seq, p.section, p.count, p.condition, p.ammo,p.scope ?? '-'].join(' '));
  for (const [id, count] of pending) lines.push(['w', id, count].join(' '));
  if (stashRows) lines.push(...stashRows);
  return lines.join('\n') + '\nEND\n';
}

export function parseActor(text) {
  if (text.length > 512 || !text.endsWith('\n')) return;
  const fields = text.slice(0, -1).split(' ');
  const enhanced = fields[0] === 'ZM2';
  if (
    (enhanced ? ![9, 10].includes(fields.length) : fields.length !== 8) ||
    (!enhanced && fields[0] !== 'ZM1') ||
    !fields.every(Boolean)
  )
    return;
  const [, seq, level, x, y, z, command, peers, yaw] = fields;
  const pose = { seq: +seq, level, x: +x, y: +y, z: +z, command: +command, peers: +peers };
  if (enhanced) {
    if (!Number.isFinite(+yaw) || Math.abs(+yaw) > Math.PI + 1e-6) return;
    pose.yaw = +yaw;
    if (fields.length === 10) {
      if (!/^[0-7]$/.test(fields[9])) return;
      pose.flags = +fields[9];
    }
  }
  if (
    ![pose.seq, pose.command, pose.peers].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    !pose.seq ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(level) ||
    !validPosition(pose)
  )
    return;
  return pose;
}

export function startBridge(directory, config, { onEvent = () => {}, onError = console.error, stash } = {}) {
  const controlled = config.build === PLAYTEST;
  if (stash && (!controlled || !(config.secure || config.ca || config.caPem) ||
      !(config.identity || /^[a-f0-9]{64}$/.test(config.token ?? ''))))
    throw Error('Stash transport requires an authenticated playtest over TLS');
  if (stash && !['reset', 'session', 'rows', 'attach', 'receive'].every((key) => typeof stash[key] === 'function'))
    throw Error('Invalid optional stash bridge');
  mkdirSync(directory, { recursive: true });
  // This cache only deduplicates delivery to this live Anomaly process.
  // A new game always receives the server's current holdings.
  const applied = new Set();
  let vitals,pm,kits;
  let session,
    actor,
    state,
    ready = false,
    command = 0,
    verb = 'idle';
  let lastUpdate = 0,
    retryAt = 0,
    failures = 0,
    correction,
    stopped = false;
  let connection,
    scene,
    lastScene,
    nativeSeq = -1;
  // The staged shot overlay instruments the full native read, including
  // duplicates, to bound its export timestamps. Keep that exact read path.
  const nativeMailbox = arguments[2]?.shotRevisionProbe ? undefined : createNativeMailboxReader();
  const readNativeFile = nativeMailbox?.read ?? readFileSync;
  let receiptScope;
  let stashScope;
  let serverLevel,
    levels = ['l01_escape'],
    pendingTravel,
    loading,
    lastPing = 0;
  // Local owners pair the Windows panel with one Game folder. Remote servers
  // cannot trigger this channel, even if they send playtest messages.
  const localUI = controlled && ['127.0.0.1','localhost','::1'].includes(config.host ?? '127.0.0.1');
  const uiReady = join(directory,'ui-ready.txt');
  let uiBeat = 0;
  const transferFile = join(directory, 'travel.txt');
  const modFile = join(directory, 'mod.txt'), modAck = join(directory, 'mod-ack.txt');
  let pendingMod, itemCatalog;
  function stopUI() {
    if (localUI) rmSync(uiReady, {force:true});
    uiBeat = 0;
  }
  function clearMod() {
    pendingMod = undefined;
    for (const file of [modFile, modAck]) rmSync(file, {force:true});
  }
  function applyMod(msg) {
    if (typeof msg.request !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(msg.request) ||
        typeof msg.god !== 'boolean' || typeof msg.noclip !== 'boolean') throw Error('Invalid playtest control');
    if (msg.section !== undefined) {
      itemCatalog ??= JSON.parse(readFileSync(new URL('../dedicated/admin-items.json',import.meta.url),'utf8'));
      if (typeof msg.section !== 'string' || !/^(?:[a-z0-9_]{1,64}|ammo_[0-9]{0,2}\.[0-9]{1,3}[a-z0-9_]{1,48})$/.test(msg.section) ||
          !Object.hasOwn(itemCatalog,msg.section) || !Number.isInteger(msg.count) || msg.count<1 || msg.count>10)
        throw Error('Invalid playtest item');
    }
    if (pendingTravel || !ready || loading || !connection) {
      session.send({type:'playtestAck', request:msg.request, ok:false});
      return;
    }
    if (msg.request===pendingMod) return;
    clearMod();
    const line = [msg.request, Number(msg.god), Number(msg.noclip), msg.section ?? '-', msg.section ? msg.count : 0].join(' ');
    writeFileSync(modFile + '.tmp', line + '\n');
    renameSync(modFile + '.tmp', modFile);
    pendingMod = msg.request;
  }
  function pollMod() {
    if (!pendingMod) return;
    let text;
    try { text=readFileSync(modAck,'utf8').trim(); }
    catch (error) { if (error.code==='ENOENT') return; throw error; }
    if (text !== pendingMod+' ok' && text !== pendingMod+' failed') return;
    session.send({type:'playtestAck', request:pendingMod, ok:text.endsWith(' ok')});
    clearMod();
  }
  let lastMoveSeq = 0, previousPlacement;
  function resetScene() {
    lastMoveSeq = 0;
    previousPlacement = undefined;
    stopUI();
    clearMod();
    connection = randomUUID();
    stash?.reset();
    scene = lastScene = state = undefined;
    nativeSeq = -1;
    nativeMailbox?.reset();
    grants.clear();
    loot.clear();
  }
  function place(p) {
    correction = p;
    verb = 'place';
    ++command;
  }
  const grants = new Map(),
    loot = new Map();
  function nativePoll(readFileSync = readNativeFile) {
    if (!controlled || !ready || !connection) return;
    pollMod();
    const now = performance.now();
    const activeStash = stashScope && !loading && !pendingTravel && actor.level === serverLevel && stash;
    if (activeStash) stash.session({ ...stashScope, level: serverLevel, generation: connection });
    if (localUI && (!uiBeat || now-uiBeat >= 500)) {
      writeFileSync(uiReady,connection.replaceAll('-','')+'\n');
      uiBeat = now;
    }
    const pending=new Map([...loot].filter(([id,r])=>!r.id || !applied.has(receiptScope+id)));
    const text = writeScene(scene, connection, grants, pending, vitals, pm, kits,
      activeStash ? stash.rows() : undefined);
    if (text !== lastScene) {
      const path = join(directory, 'scene.txt');
      writeFileSync(path + '.tmp', text);
      renameSync(path + '.tmp', path);
      lastScene = text;
    }
    let input;
    try {
      input = readFileSync(join(directory, 'native.txt'), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    const message = readScene(input, connection);
    if (!message || message.seq === nativeSeq) return;
    nativeSeq = message.seq;
    nativeMailbox?.consume(connection, nativeSeq, input.length);
    if(message.restored) vitals=undefined;
    if(kits && ['medkit','medkit_army','medkit_scientic'].every(section=>message.inventory.kits?.[section]===kits[section]))
      kits=undefined;
    if(message.inventory.pm?.ready && pm && message.inventory.pm.loaded===pm.loaded && message.inventory.reserve===pm.reserve)
      pm=undefined;
    if(receiptScope) {
      for(const id of message.received??[]) applied.add(receiptScope+id);
      for(const [id,r] of loot) if(r.id && applied.has(receiptScope+id)){
        message.received??=[];
        if(!message.received.includes(id) && message.received.length<8)message.received.push(id);
      }
    }
    if (activeStash) stash.attach(input, message, now, scene?.down === false);
    session.send(message);
    onEvent({ ...message, type: 'native' });
  }
  let clock;
  let link, lastSky;
  function publish(players) {
    if (controlled) {
      const nextLink = stopped
        ? 'offline'
        : pendingTravel || loading
          ? 'connecting'
          : ready
            ? 'online'
            : !levels.includes(actor?.level)
              ? 'outside'
              : failures
                ? 'retry'
                : 'connecting';
      if (nextLink !== link) {
        writeFileSync(join(directory, 'link.txt'), nextLink);
        link = nextLink;
      }
    }
    if (controlled && clock && clock !== lastSky) {
      writeFileSync(join(directory, 'sky-target.txt'), clock.minute + ' ' + clock.weather + '\n');
      lastSky = clock;
    }
    const enhanced = actor?.yaw !== undefined;
    const lines = [enhanced ? ['ZM2', command, verb, actor.seq].join(' ') : 'ZM1 ' + command + ' ' + verb];
    if (correction) lines[0] += ' ' + [correction.x, correction.y, correction.z, correction.yaw].join(' ');
    for (const p of players) {
      if (p.id === config.id) continue;
      if (!/^[a-zA-Z0-9_-]{1,40}$/.test(p.id) || !validPosition(p) || p.level !== actor.level)
        throw Error('Invalid remote pose');
      const row = [p.id, p.x, p.y, p.z];
      if (enhanced) {
        const yaw = p.yaw ?? 0;
        if (!Number.isFinite(yaw) || Math.abs(yaw) > Math.PI + 1e-6) throw Error('Invalid remote yaw');
        row.push(yaw);
        if (typeof p.name === 'string' && /^[A-Za-z0-9_-]{2,24}$/.test(p.name)) row.push(p.name);
        if (Number.isInteger(p.flags) && p.flags >= 0 && p.flags <= 7) row.push('@' + p.flags);
      }
      lines.push(row.join(' '));
    }
    const file = join(directory, 'world.txt');
    writeFileSync(file + '.tmp', lines.join('\n') + '\nEND\n');
    renameSync(file + '.tmp', file);
  }
  function disconnect() {
    session?.close();
    stopUI();
    clearMod();
    if (loading) rmSync(transferFile, { force: true });
    serverLevel = loading = pendingTravel = undefined;
    lastMoveSeq = 0;
    previousPlacement = undefined;
    stashScope = undefined;
    stash?.reset();
    scene = connection = lastScene = undefined;
    nativeSeq = -1;
    nativeMailbox?.reset();
    grants.clear();
    loot.clear();
    session = state = clock = undefined;
    ready = false;
    correction = undefined;
    verb = 'idle';
    publish([]);
  }
  function receive(msg) {
    if (msg.type === 'stash-result') {
      if (msg.action === 'take' && (!ready || !stashScope || loading || pendingTravel ||
          actor.level !== serverLevel || scene?.down !== false)) return;
      const result = stash?.receive(msg);
      if (result) onEvent(result);
      return;
    }
    if (controlled && msg.type === 'playtest') return applyMod(msg);
    if (msg.type === 'welcome' && controlled && msg.build !== PLAYTEST) throw Error('INCOMPATIBLE');
    if (controlled && msg.type === 'welcome')
      levels = ['l01_escape',...surfaceLevels.filter(l=>l!=='l01_escape' && Array.isArray(msg.levels) && msg.levels.includes(l))];
    if (pendingTravel && ['state', 'scene', 'correction'].includes(msg.type)) return;
    if (msg.type === 'correction' || (controlled && ['welcome', 'zone'].includes(msg.type))) {
      const p = msg.type === 'correction' ? msg.pose : msg.spawn;
      if (
        !controlled ||
        actor.yaw === undefined ||
        !p ||
        !levels.includes(p.level) ||
        !validPosition(p) ||
        !Number.isFinite(p.yaw) ||
        !validYaw(p)
      )
        throw Error('Invalid server placement');
      if (msg.type === 'correction') {
        if (!loading && p.level === actor.level) {
          // Several predicted moves may already be in flight when the first
          // correction arrives. Their replies can outlive the native place ACK.
          const seq = msg.rejectedSeq;
          const stamped = Number.isSafeInteger(seq) && seq > 0 && seq <= lastMoveSeq;
          const duplicate = stamped && previousPlacement && seq <= previousPlacement.through &&
            ['level','x','y','z','yaw'].every(key => previousPlacement.pose[key] === p[key]);
          if (!duplicate && (!correction || (stamped && previousPlacement))) {
            place(p);
            previousPlacement = stamped ? { through: lastMoveSeq, pose: p } : undefined;
          }
        }
      } else {
        serverLevel = p.level;
        pendingTravel = undefined;
        resetScene();
        if (actor.level === serverLevel) place(p);
        else {
          loading = p;
          correction = undefined;
          writeFileSync(transferFile, p.level);
          verb = 'travel';
          ++command;
        }
      }
    }
    if (controlled && msg.type === 'scene') {
      for (const { id, count } of msg.grants) {
        if (!sceneID(id) || !Number.isInteger(count) || count < 1 || count > 16)
          throw Error('Invalid native grant');
        if (grants.size >= 16) grants.delete(grants.keys().next().value);
        grants.set(id, count);
      }
      if (![msg.ack, msg.revives, msg.recover].every((n) => Number.isSafeInteger(n) && n >= 0))
        throw Error('Invalid native status');
      for (const [k,r] of loot) if(r.id) loot.delete(k);
      if ((msg.rewards?.length ?? 0)>16) throw Error('Invalid loot batch');
      for (const r of msg.rewards ?? []) {
        if (
          (r.id !== undefined ? !receiptScope || typeof r.id!=='string' || !/^[0-9a-f-]{36}$/.test(r.id)
           : !Number.isSafeInteger(r.seq) || r.seq <= 0) ||
          typeof r.section !== 'string' ||
          !/^[a-zA-Z0-9_.-]{1,96}$/.test(r.section) ||
          !Number.isInteger(r.count) ||
          r.count < 1 ||
          r.count > 64 ||
          !Number.isFinite(r.condition) ||
          r.condition < 0 ||
          r.condition > 1 ||
          !Number.isInteger(r.ammo) ||
          r.ammo < 0 ||
          r.ammo > 4096
        )
          throw Error('Invalid loot response');
        if (loot.size >= 16) loot.delete(loot.keys().next().value);
        loot.set(r.id ?? r.seq, r.id ? {...r,scope:receiptScope} : r);
      }
      scene = msg;
    }
    if (msg.type === 'welcome') {
      kits=msg.kits;
      if(kits && !['medkit','medkit_army','medkit_scientic'].every(section=>
          Number.isSafeInteger(kits[section]) && kits[section]>=0 && kits[section]<=4096))
        throw Error('Invalid server medical inventory');
      pm=msg.pm;
      if(pm && (!Number.isSafeInteger(pm.loaded)||pm.loaded<0||pm.loaded>8||!Number.isSafeInteger(pm.reserve)||
        pm.reserve<0||pm.reserve>100000||!Number.isFinite(pm.condition)||pm.condition<0||pm.condition>1))
        throw Error('Invalid server PM loadout');
      vitals=msg.vitals;
      if (vitals && (!Number.isFinite(vitals.hp) || vitals.hp<0 || vitals.hp>1 ||
          typeof vitals.down!=='boolean')) throw Error('Invalid character health');
      receiptScope = /^[0-9a-f]{32}$/.test(msg.worldId) && /^[0-9a-f-]{36}$/.test(msg.characterId)
        ? msg.worldId+'-'+msg.characterId : undefined;
      stashScope = stash && msg.id === config.id && typeof msg.worldId === 'string' &&
        typeof msg.characterId === 'string' && /^[a-f0-9]{32}$/.test(msg.worldId) &&
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(msg.characterId)
        ? { worldId: msg.worldId, characterId: msg.characterId } : undefined;
      failures = 0;
      retryAt = 0;
      ready = true;
    }
    if (msg.type === 'state') state = msg;
    if (
      controlled &&
      msg.type === 'clock' &&
      Number.isInteger(msg.minute) &&
      msg.minute >= 0 &&
      msg.minute < 1440 &&
      ['w_clear1', 'w_partly1', 'w_cloudy1', 'w_clear2'].includes(msg.weather)
    )
      clock = msg;
    if (msg.type === 'error') throw Error(/^[A-Z_]{1,48}$/.test(msg.code) ? msg.code : 'SERVER_ERROR');
    onEvent(msg);
  }
  function poll() {
    const now = performance.now();
    const travelEnabled = controlled && levels.length > 1;
    if (session && now - lastUpdate > (travelEnabled ? 150000 : 5000)) disconnect();
    if (session && ready && travelEnabled && now - lastPing > 2000) {
      session.send({ type: 'ping' });
      lastPing = now;
    }
    const next = parseActor(readFileSync(join(directory, 'actor.txt'), 'utf8'));
    if (!next) return;
    if (next.seq === actor?.seq && next.level === actor?.level) {
      // NPC samples and actor motion have independent clocks. Keep native
      // sequence deduplication and never publish across a pending transition.
      if (session && ready && !loading && !pendingTravel && !correction &&
          next.level === serverLevel && now-lastUpdate < 500) nativePoll();
      return;
    }
    if (next.level === 'fake_start') {
      if (session && !travelEnabled) disconnect();
      return;
    }
    lastUpdate = performance.now();
    if (
      actor &&
      (next.level !== actor.level || next.seq < actor.seq) &&
      !(travelEnabled && ready && levels.includes(next.level))
    )
      disconnect();
    actor = next;
    command = Math.max(command, actor.command);
    onEvent({ type: 'actor', ...actor });
    if (!session) {
      if (controlled && !levels.includes(actor.level)) {
        if (!retryAt) onEvent({ type: 'outside' });
        retryAt = performance.now();
      } else if (performance.now() >= retryAt) {
        session = connect({...config,liveWorld:controlled}, actor, receive, controlled ? reconnect : fail);
      }
    } else if (controlled && ready && loading) {
      if (actor.level === serverLevel) {
        rmSync(transferFile, { force: true });
        place(loading);
        loading = undefined;
      }
    } else if (controlled && ready && actor.level !== serverLevel) {
      if (!pendingTravel) {
        pendingTravel = actor.level;
        correction = undefined;
        verb = 'idle';
        resetScene();
        session.send({ type: 'travel', level: actor.level });
      }
    } else if (ready && correction) {
      // The acknowledgement sample precedes the engine placement. Send the next sample.
      if (actor.command === command) {
        correction = undefined;
        verb = 'idle';
      }
    } else if (ready) {
      const { seq, x, y, z, yaw } = actor;
      lastMoveSeq = seq;
      session.send({ type: 'move', seq, x, y, z, yaw, flags: actor.flags });
      nativePoll();
    }
    publish(loading || pendingTravel ? [] : (state?.players ?? []));
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    disconnect();
  }
  function reconnect(error) {
    if (stopped) return;
    if (
      [
        'AUTH',
        'PASSWORD',
        'BANNED',
        'INCOMPATIBLE',
        'FULL',
        'CORDON_ONLY',
        'ZONE_UNAVAILABLE',
        'PROTOCOL',
        'Invalid server placement',
      ].includes(error.message)
    )
      return fail(error);
    try {
      disconnect();
    } catch (e) {
      if (!['EPERM', 'EBUSY'].includes(e.code)) return fail(e);
    }
    const delay = Math.min(10000, 500 * 2 ** Math.min(failures++, 5));
    retryAt = performance.now() + delay;
    onEvent({ type: 'retry', delay });
  }
  function fail(error) {
    stop();
    onError(error);
  }
  const timer = setInterval(() => {
    try {
      poll();
    } catch (error) {
      if (!['ENOENT', 'EBUSY', 'EPERM'].includes(error.code)) fail(error);
    }
  }, 40);
  return {
    stop,
    issue(next) {
      if (
        ![
          'garbage',
          'cordon',
          'probe',
          'screenshot',
          'quit',
          'step',
          'walk',
          'restore',
          'alpha',
          'bravo',
          'turn',
          'testweapon',
          'reloadweapon',
          'lootbody',
          'aimnpc',
          'downplayer',
          'testkit',
          'aimally',
          'revive',
          'dropammo',
          'takeammo',
          'crouch',
          'stand',
          'lookdown',
        ].includes(next)
      )
        throw Error('Invalid test verb');
      verb = next;
      return ++command;
    },
    command(action, args = {}, request = randomUUID()) {
      if (!ready) throw Error('No active player');
      session.send({ type: 'command', action, args, request });
      return request;
    },
  };
}

if (import.meta.main) {
  const [dir, file = 'runtime/player-stalker.json'] = process.argv.slice(2);
  if (!dir) throw Error('Pass the game appdata/zonem directory and player config');
  const input = createInterface({ input: process.stdin });
  const bridge = startBridge(dir, JSON.parse(readFileSync(file, 'utf8')), {
    onEvent(msg) {
      if (['welcome', 'result'].includes(msg.type)) console.log(msg);
    },
    onError(error) {
      console.error(error.message);
      process.exitCode = 1;
      input.close();
    },
  });
  input.on('line', (line) => {
    try {
      const { action, args, request } = JSON.parse(line);
      console.log('Request', bridge.command(action, args, request));
    } catch (error) {
      console.error(error.message);
    }
  });
  process.once('SIGINT', () => {
    input.close();
    bridge.stop();
  });
}
