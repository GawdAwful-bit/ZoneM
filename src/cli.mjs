import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { startServer } from './server.mjs';

const [command, ...names] = process.argv.slice(2);
if (command === 'init') {
  const ids = names.length ? names : ['stalker'];
  if (ids.some((id) => !/^[A-Za-z0-9_-]{1,40}$/.test(id)) || new Set(ids).size !== ids.length) {
    throw Error('Choose distinct player IDs using letters, digits, _ and -');
  }
  mkdirSync('runtime', { recursive: true });
  const accounts = Object.fromEntries(ids.map((id) => [id, randomBytes(32).toString('hex')]));
  const network = { host: '127.0.0.1', port: 25370 };
  function save(name, data) {
    writeFileSync('runtime/' + name + '.json', JSON.stringify(data, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
  }
  save('server', { ...network, maxPlayers: 256, dbPath: 'runtime/zonem.sqlite', enabled: [], accounts });
  for (const [id, token] of Object.entries(accounts)) save('player-' + id, { ...network, id, token });
  console.log('Created private server and player configs in runtime/. Keep the server config private.');
} else if (command === 'serve') {
  const config = JSON.parse(readFileSync(names[0] ?? 'runtime/server.json', 'utf8'));
  const { cert, key, ...options } = config;
  if (cert || key) options.transport = { cert: readFileSync(cert), key: readFileSync(key) };
  const server = await startServer(options);
  console.log('ZoneM listening on', options.host, server.port, 'modules', options.enabled);
  const timer = setInterval(() => console.log(JSON.stringify(server.stats())), 30000);
  async function stop() {
    clearInterval(timer);
    await server.close();
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} else throw Error('Use npm run init or npm start');
