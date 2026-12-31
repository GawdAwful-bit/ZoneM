import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { createCertificate } from '../dedicated/certificate.mjs';
import { provision } from '../dedicated/provision.mjs';
import { run } from '../dedicated/server.mjs';
import { startMaster } from '../master/master.mjs';
import { listServers } from '../master/directory.mjs';
import { player, browser, address } from '../launcher/browser.mjs';
import { query } from '../launcher/controller.mjs';
import { connect } from '../client/session.mjs';
import { PLAYTEST } from '../src/world.mjs';

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-browser-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
test('profile id survives renames and launcher moves, key stays independent', (t) => {
  const a = temp(t),
    b = temp(t);
  const one = player(a, 'Morning', a);
  const two = player(b, 'Sunset', a);
  assert.equal(one.id, two.id);
  assert.equal(player(a, undefined, a).name, 'Sunset');
  assert.notEqual(player(b, 'Morning', b).id, one.id);
  assert.throws(() => player(a, 'some address', a));
  assert.deepEqual(address('[::1]:435'), { host: '::1', port: 435 });
  for (const s of ['file://foo', 'host:0', 'host:65536', 'host/path', 'x:3 y', '[aa]'])
    assert.throws(() => address(s));
});
test(
  'TLS directory advertises, browses, joins and unlists without a player invite',
  { timeout: 18000 },
  async (t) => {
    const server = temp(t),
      client = temp(t),
      profile = temp(t);
    const host = '127.0.0.1';
    const { cert, key } = createCertificate(host);
    const master = await startMaster({ host, publicHost: host, port: 0, cert, key });
    const endpoint = { type: 'zonem-directory', v: 1, host, port: master.port, caPem: cert };
    const probe = net.createServer().listen(0, host);
    await once(probe, 'listening');
    const port = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));
    provision(server, { host, name: 'Cordon', players: 'private', bind: host, port: String(port) });
    const cfg = join(server, 'server.cfg');
    const initial = readFileSync(cfg, 'utf8');
    writeFileSync(join(server, 'ZoneM-directory.json'), JSON.stringify(endpoint));
    writeFileSync(join(server, 'password.txt'), 'server-specific');
    let app, session;
    try {
      app = await run(server);
      assert.deepEqual(await listServers(endpoint), []);
      await app.stop();
      app = null;
      writeFileSync(
        cfg,
        initial
          .replace('public=false', 'public=true')
          .replace('description=', 'description=Test location')
          .replace('tags=', 'tags=RP')
          .replace('region=', 'region=US')
          .replace('passwordFile=', 'passwordFile=password.txt'),
      );
      app = await run(server);
      for (let i = 0; i < 40 && !(await listServers(endpoint)).length; i++) await sleep(75);
      const ui = browser(client, query, profile);
      ui.configure(endpoint);
      const { servers, identity } = await ui.list('internet');
      assert.equal(servers.length, 1);
      const row = servers[0];
      assert.equal(row.name, 'Cordon');
      assert.equal(row.tags, 'RP');
      assert.equal(row.joinable, true);
      assert.equal(row.password, true);
      assert.ok(!JSON.stringify(servers).includes('server-specific'));
      const unreachable = browser(client, async () => { throw Error('TLS status unavailable'); }, profile);
      const offline = (await unreachable.list('internet')).servers[0];
      assert.equal(offline.name, 'Cordon');
      assert.equal(offline.tags, 'RP');
      assert.equal(offline.joinable, false);
      const otherRoot = temp(t);
      const another = browser(otherRoot, query, profile);
      const first = await another.direct(host + ':' + port);
      assert.equal(first.trusted, false);
      assert.throws(() => another.config(first.file));
      another.trust(first.file);
      assert.equal(another.config(first.file).id, identity.id);
      ui.favorite(row.file);
      const refreshed = browser(client, query, profile);
      assert.equal((await refreshed.list('favorites')).servers[0].favorite, true);
      const config = { ...ui.config(row.file), build: PLAYTEST, password: 'server-specific' };
      await assert.rejects(query({ ...config, password: 'wrong' }, PLAYTEST, true), /password is incorrect/);
      await assert.rejects(
        query({ ...config, identity: { ...config.identity, id: 'private' } }, PLAYTEST, true),
        /rejected/,
      );
      await query(config, PLAYTEST, true);
      const welcomed = Promise.withResolvers();
      session = connect(
        config,
        { level: 'l01_escape', x: 1, y: 1, z: 0, yaw: 0 },
        (m) => welcomed.resolve(m),
        welcomed.reject,
      );
      const msg = await welcomed.promise;
      assert.equal(msg.type, 'welcome');
      assert.equal(msg.id, identity.id);
      ui.record(row.file);
      assert.equal((await browser(client, query, profile).list('history')).servers[0].file, row.file);
      await assert.rejects(query(config, PLAYTEST, true), /already connected/);
      session.close();
      await app.stop();
      app = null;
      assert.deepEqual(await listServers(endpoint), []);
    } finally {
      session?.close();
      await app?.stop();
      await master.close();
    }
  },
);
