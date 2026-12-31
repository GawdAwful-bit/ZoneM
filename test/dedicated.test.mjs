import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { loadConfig, run } from '../dedicated/server.mjs';
import { PLAYTEST } from '../src/world.mjs';
import { visits } from '../examples/visits.mjs';

const makeDir = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-dedicated-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

async function availablePort() {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function connect(t, port, id, token, type = 'join') {
  const socket = net.connect({ port, host: '127.0.0.1', signal: t.signal });
  const closed = new Promise((resolve) => socket.once('close', resolve));
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  await once(socket, 'connect');
  const send = (frame) => socket.write(JSON.stringify(frame) + '\n');
  send({ type, v: 1, build: PLAYTEST, id, token, level: 'l01_escape', x: 0, y: 0, z: 0 });
  async function next() {
    while (true) {
      const line = await lines.next();
      assert.ok(!line.done, 'Connection closed without a response');
      const frame = JSON.parse(line.value);
      if (['welcome', 'ready', 'error', 'pong', 'result'].includes(frame.type)) return frame;
    }
  }
  return { socket, closed, send, next };
}

test('external server module upgrades with the same world and private player', { timeout: 10000 }, async (t) => {
  const dir = makeDir(t);
  const port = await availablePort();
  const token = 'b'.repeat(64);
  writeFileSync(join(dir, 'server.cfg'), `port=${port}\noperatorReports=true\n`);
  writeFileSync(join(dir, 'accounts.json'), JSON.stringify({ guest: token }));
  const moduleSettings = { visits: { version: 1, values: { countJoins: true } } };
  const events = [];
  let first;
  for (const version of [1, 2]) {
    const module = visits(version);
    const observer = {
      ...module,
      onEvent(ctx, event) {
        events.push(event);
        module.onEvent(ctx, event);
      },
    };
    const app = await run(dir, { extensions: [observer], moduleSettings });
    try {
      const check = await connect(t, port, 'guest', token, 'check');
      assert.equal((await check.next()).type, 'ready');
      await check.closed;
      const denied = await connect(t, port, 'guest', 'a'.repeat(64));
      assert.equal((await denied.next()).code, 'AUTH');
      await denied.closed;
      const guest = await connect(t, port, 'guest', token);
      const welcome = await guest.next();
      assert.equal(welcome.type, 'welcome');
      assert.deepEqual(welcome.manifest.modules, [{ name: 'visits', schema: version }]);
      assert.ok(!JSON.stringify(welcome).includes('countJoins'));
      first ??= welcome;
      assert.equal(welcome.characterId, first.characterId);
      assert.equal(welcome.worldId, first.worldId);
      guest.send({ type: 'command', request: 'read', action: 'visits.count' });
      assert.deepEqual((await guest.next()).data, { count: version });
      if (version === 1) {
        guest.socket.end();
        await guest.closed;
        while (app.server.stats().online) await delay(10, undefined, { signal: t.signal });
      }
    } finally {
      await app.stop();
    }
    assert.equal(app.server.stats().moduleErrors, 0);
  }
  const sequence = ['server.start', 'player.join', 'player.leave', 'server.stop'];
  assert.deepEqual(events.map((e) => e.type), [...sequence, ...sequence]);
  for (const e of events) {
    assert.ok(Object.isFrozen(e));
    assert.equal(e.version, 1);
    assert.equal(e.worldId, first.worldId);
    assert.deepEqual(Object.keys(e).sort(), ['characterId', 'playerId', 'type', 'version', 'worldId']);
    if (e.type.startsWith('player.')) {
      assert.equal(e.playerId, 'guest');
      assert.equal(e.characterId, first.characterId);
    }
  }
  const db = new DatabaseSync(join(dir, 'data/world.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT last_character FROM visits').get().last_character, first.characterId);
  } finally {
    db.close();
  }
});

test('failed joins and observers are isolated and counted in operator reports', { timeout: 10000 }, async (t) => {
  const dir = makeDir(t);
  const port = await availablePort();
  const token = 'd'.repeat(64);
  writeFileSync(join(dir, 'server.cfg'), `port=${port}\noperatorReports=true\n`);
  writeFileSync(join(dir, 'accounts.json'), JSON.stringify({ guest: token }));
  const broken = {
    ...visits(),
    onEvent(ctx, event) {
      if (event.type !== 'player.join') return;
      ctx.run("INSERT INTO visits (player,count) VALUES ('guest',1)");
      throw Error('private module diagnostic');
    },
  };
  const app = await run(dir, {
    extensions: [broken],
    moduleSettings: { visits: { version: 1, values: { countJoins: true } } },
  });
  const db = new DatabaseSync(join(dir, 'data/world.sqlite'));
  try {
    db.exec(`CREATE TRIGGER block_character BEFORE INSERT ON characters
      BEGIN SELECT RAISE(ABORT, 'private database diagnostic'); END;`);
    const denied = await connect(t, port, 'guest', token);
    assert.equal((await denied.next()).code, 'INTERNAL');
    await denied.closed;
    assert.equal(app.server.stats().online, 0);
    assert.equal(app.server.stats().moduleErrors, 0);
    db.exec('DROP TRIGGER block_character');
    const guest = await connect(t, port, 'guest', token);
    assert.equal((await guest.next()).type, 'welcome');
    assert.equal(app.server.stats().moduleErrors, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM visits').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM characters').get().n, 1);
  } finally {
    db.close();
    await app.stop();
  }
  const report = JSON.parse(readFileSync(join(dir, 'health.json')));
  assert.equal(report.saveErrors, 1);
  assert.equal(report.moduleErrors, 1);
  const log = readFileSync(join(dir, 'logs/server.log'), 'utf8');
  assert.match(log, /Audit module-error id=visits/);
  assert.doesNotMatch(log, /diagnostic/);
});

test('dedicated config validates values and resolves paths', (t) => {
  const dir = makeDir(t);
  writeFileSync(join(dir, 'server.cfg'), 'name=Example\nenabledModules=housing,missions\n');
  const config = loadConfig(dir);
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.public, false);
  assert.equal(config.allowProfiles, false);
  assert.equal(config.accounts, join(dir, 'accounts.json'));
  assert.equal(config.bannedFile, join(dir, 'bans.txt'));
  assert.equal(config.tickRate, 20);
  assert.equal(config.visibilityRadius, 150);
  assert.equal(config.maxVisible, 47);
  assert.equal(config.npcTargetLimit, 8);
  assert.equal(config.squadTracking,false);
  assert.equal(config.squadEnrollment,false);
  writeFileSync(join(dir,'server.cfg'),'squadEnrollment=true\n');
  assert.throws(()=>loadConfig(dir),/requires squadTracking/);
  writeFileSync(join(dir,'server.cfg'),'squadTracking=true\nsquadEnrollment=true\n');
  assert.equal(loadConfig(dir).squadEnrollment,true);
  writeFileSync(join(dir,'server.cfg'),'squadTracking=true\npersistSimulation=false\n');
  assert.throws(()=>loadConfig(dir),/requires persistSimulation/);
  writeFileSync(join(dir,'server.cfg'),'squadTracking=true\nworkerClock=observe\n');
  assert.equal(loadConfig(dir).squadTracking,true);
  assert.equal(loadConfig(dir).workerClock,'observe');
  assert.equal(config.persistCharacters, true);
  assert.equal(config.operatorReports, false);
  assert.deepEqual(config.enabled, ['housing', 'missions']);
  writeFileSync(
    join(dir, 'server.cfg'),
    'npcTargetLimit=32\ntickRate=30\nvisibilityRadius=500\nmaxVisible=1\npersistCharacters=false\nbannedFile=\n',
  );
  const tuned = loadConfig(dir);
  assert.equal(tuned.tickRate, 30);
  assert.equal(tuned.visibilityRadius, 500);
  assert.equal(tuned.maxVisible, 1);
  assert.equal(tuned.npcTargetLimit, 32);
  assert.equal(tuned.persistCharacters, false);
  assert.equal(tuned.bannedFile, '');
  for (const bad of [
    'port=0',
    'host=0.0.0.0',
    'tlsCert=cert.pem',
    'tickRate=9',
    'tickRate=31',
    'tickRate=20.5',
    'visibilityRadius=19',
    'visibilityRadius=501',
    'maxVisible=0',
    'maxVisible=48',
    'npcTargetLimit=0',
    'npcTargetLimit=33',
    'npcTargetLimit=4.5',
    'persistCharacters=yes',
    'operatorReports=yes',
    'enabledModules=trade',
    'x=y',
    'port=3\nport=4',
  ]) {
    writeFileSync(join(dir, 'server.cfg'), bad);
    assert.throws(() => loadConfig(dir));
  }
});

test('dedicated server starts from another cwd and stops cleanly', { timeout: 10000 }, async (t) => {
  const dir = makeDir(t);
  const port = await availablePort();
  writeFileSync(join(dir, 'server.cfg'), `port=${port}\n`);
  const module = pathToFileURL(join(process.cwd(), 'dedicated/server.mjs')).href;
  const script = `import { run } from ${JSON.stringify(module)}; const app = await run(${JSON.stringify(dir)}); process.send('ready'); process.on('message', async () => { await app.stop(); process.exit(0); });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    cwd: tmpdir(),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  t.after(() => child.kill());
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const [message] = await Promise.race([
    once(child, 'message'),
    once(child, 'exit').then(() => {
      throw Error(stderr);
    }),
  ]);
  assert.equal(message, 'ready');
  const accounts = JSON.parse(readFileSync(join(dir, 'accounts.json'), 'utf8'));
  const invite = JSON.parse(readFileSync(join(dir, 'invites/player-stalker.json'), 'utf8'));
  assert.match(accounts.stalker, /^[a-f0-9]{64}$/);
  assert.equal(invite.token, accounts.stalker);
  const socket = net.connect(port, '127.0.0.1');
  await once(socket, 'connect');
  socket.destroy();
  child.send('stop');
  const [code] = await once(child, 'exit');
  assert.equal(code, 0, stderr);
  assert.match(readFileSync(join(dir, 'logs/server.log'), 'utf8'), /Server stopped/);
  assert.equal(existsSync(join(dir, 'health.json')), false);
});

test('dedicated bans reject login and disconnect active players after reload', { timeout: 10000 }, async (t) => {
  const dir = makeDir(t);
  const port = await availablePort();
  const accounts = { blocked: 'a'.repeat(64), guest: 'b'.repeat(64) };
  const bans = join(dir, 'moderation.txt');
  writeFileSync(join(dir, 'server.cfg'), `port=${port}\nbannedFile=moderation.txt\ntickRate=30\noperatorReports=true\n`);
  writeFileSync(join(dir, 'accounts.json'), JSON.stringify(accounts));
  writeFileSync(bans, '\uFEFF# Existing bans\r\n\r\n blocked \r\n');
  const app = await run(dir);
  const healthPath = join(dir, 'health.json');
  try {
    const health = JSON.parse(readFileSync(healthPath, 'utf8'));
    assert.equal(health.status, 'running');
    assert.equal(health.online, 0);
    assert.equal(health.tickRate, 30);

    const blocked = await connect(t, port, 'blocked', accounts.blocked, 'check');
    assert.deepEqual(await blocked.next(), { type: 'error', code: 'BANNED' });
    await blocked.closed;

    const guest = await connect(t, port, 'guest', accounts.guest);
    const welcome = await guest.next();
    assert.equal(welcome.type, 'welcome');
    assert.equal(welcome.hz, 30);

    const replacement = join(dir, 'moderation.next');
    writeFileSync(replacement, 'blocked\nguest\n');
    renameSync(replacement, bans);
    assert.deepEqual(await guest.next(), { type: 'error', code: 'BANNED' });
    await guest.closed;

    const retry = await connect(t, port, 'guest', accounts.guest);
    assert.deepEqual(await retry.next(), { type: 'error', code: 'BANNED' });
    await retry.closed;
  } finally {
    await app.stop();
  }
  const health = readFileSync(healthPath, 'utf8');
  const stopped = JSON.parse(health);
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.online, 0);
  assert.equal(stopped.peakPlayers, 1);
  assert.equal(stopped.saveErrors, 0);
  const log = readFileSync(join(dir, 'logs/server.log'), 'utf8');
  assert.match(log, /Audit ban id=blocked/);
  assert.match(log, /Audit join id=guest/);
  assert.match(log, /Audit ban id=guest/);
  assert.match(log, /Audit leave id=guest/);
  for (const [id, token] of Object.entries(accounts)) {
    assert.ok(!log.includes(token));
    assert.ok(!health.includes(token));
    assert.ok(!health.includes(id));
  }
});

test('operator reports count persistence errors without exposing database details', { timeout: 10000 }, async (t) => {
  const dir = makeDir(t);
  const port = await availablePort();
  const token = 'c'.repeat(64);
  writeFileSync(join(dir, 'server.cfg'), `port=${port}\noperatorReports=true\n`);
  writeFileSync(join(dir, 'accounts.json'), JSON.stringify({ guest: token }));
  const app = await run(dir);
  try {
    const guest = await connect(t, port, 'guest', token);
    const { type, spawn } = await guest.next();
    assert.equal(type, 'welcome');

    const db = new DatabaseSync(join(dir, 'data/world.sqlite'));
    try {
      db.exec(`CREATE TRIGGER reject_save BEFORE UPDATE ON characters
        BEGIN SELECT RAISE(ABORT, 'private save detail'); END;`);
    } finally {
      db.close();
    }
    guest.send({ ...spawn, type: 'move', seq: 1, x: spawn.x + 0.1 });
    guest.send({ type: 'ping' });
    assert.equal((await guest.next()).type, 'pong');
    assert.equal(app.server.stats().moves, 1);
    guest.socket.end();
    await guest.closed;
    while (app.server.stats().online) await delay(10, undefined, { signal: t.signal });
  } finally {
    await app.stop();
  }
  const health = readFileSync(join(dir, 'health.json'), 'utf8');
  assert.ok(JSON.parse(health).saveErrors >= 1);
  const log = readFileSync(join(dir, 'logs/server.log'), 'utf8');
  assert.match(log, /Audit save-error id=guest/);
  assert.doesNotMatch(log + health, /private save detail/);
});

test('dedicated stock pack selection is private to a verified join or check', {timeout:15000}, async t=>{
  const dir=makeDir(t), port=await availablePort(), token='a'.repeat(64);
  const ref={id:'field',version:'1.0.0'};
  const packs={schema:1,roots:[ref],packs:[{...ref,requires:[],assets:[
    {path:'textures/field/exhibit.dds',bytes:136,sha256:'a'.repeat(64)}
  ]}]};
  writeFileSync(join(dir,'accounts.json'),JSON.stringify({guest:token}));
  writeFileSync(join(dir,'packs.json'),JSON.stringify(packs));
  writeFileSync(join(dir,'server.cfg'),'port='+port+'\npackManifest=packs.json\n');
  const app=await run(dir);
  try{
    for(const [mode,expected] of [['check','ready'],['join','welcome']]){
      const conn=await connect(t,port,'guest',token,mode);
      const frame=await conn.next();
      conn.socket.destroy();
      assert.equal(frame.type,expected);
      assert.deepEqual(frame.packs,packs);
    }
  } finally {await app.stop();}
  writeFileSync(join(dir,'packs.json'),'null');
  await assert.rejects(run(dir),/pack manifest/i);
});

test('legacy nativeCheckpoints settings never advertise local saves', {timeout:15000}, async t=>{
  const dir=makeDir(t), port=await availablePort(), token='5'.repeat(64);
  writeFileSync(join(dir,'accounts.json'),JSON.stringify({guest:token,other:'3'.repeat(64)}));
  writeFileSync(join(dir,'server.cfg'),'port='+port+'\nnativeCheckpoints=true\n');
  const app=await run(dir);
  async function request(id,token,type){
    const c=await connect(t,port,id,token,type);
    const frame=await c.next();
    c.socket.destroy();
    await c.closed;
    return frame;
  }
  try{
    assert.equal((await request('guest',token,'check')).resume,undefined);
    const welcome=await request('guest',token,'join');
    assert.equal(welcome.resume,undefined);
    await delay(150);
    assert.deepEqual((await request('guest',token,'check')).resume,welcome.resume);
    assert.equal((await request('other','3'.repeat(64),'check')).resume,undefined);
    assert.equal((await request('guest','4'.repeat(64),'check')).resume,undefined);
  }finally{await app.stop()}
});

test('extra maps need the base pair, stock portals and independent worker directories', async t => {
  const dir=makeDir(t);
  const file=join(dir,'server.cfg');
  writeFileSync(file,'agropromGame=agr\n');
  await assert.rejects(run(dir),/Additional workers require/);
  writeFileSync(file,'simulationGame=c\ngarbageGame=g\nportalDir=routes\ndarkscapeGame=./g\n');
  await assert.rejects(run(dir),/separate worker directory/);
});

test('surface map configuration resolves worker roots and limits resident processes',async t=>{
  const dir=makeDir(t);
  const cfg=join(dir,'server.cfg');
  const base='simulationGame=one\ngarbageGame=two\nportalDir=portals\nworkerRoot=other\nmaxZoneWorkers=2\n';
  writeFileSync(cfg,base+'additionalMaps=k02_trucks_cemetery, l04_darkvalley\n');
  const config=loadConfig(dir);
  assert.equal(config.additionalWorkers.k02_trucks_cemetery,join(dir,'other','k02_trucks_cemetery'));
  assert.equal(config.maxZoneWorkers,2);
  assert.equal(config.persistSimulation,true);
  for (const names of ['l01_escape','l02_garbage','l03_agroprom','k01_darkscape','../bad','l05_bar,l05_bar','fake_start']) {
    writeFileSync(cfg,base+'additionalMaps='+names);
    assert.throws(()=>loadConfig(dir),/additionalMaps/);
  }
  writeFileSync(cfg,base+'additionalMaps=l05_bar\npersistSimulation=false');
  await assert.rejects(run(dir),/persistSimulation/);
});
