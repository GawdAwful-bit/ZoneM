// Trusted server-side example. Keep this file separate from the ZoneM runtime.
export function visits(schemaVersion = 2) {
  return {
    name: 'visits',
    apiVersion: 1,
    schemaVersion,
    dependencies: [],
    actions: { 'visits.count': 'query' },
    configVersion: 1,
    validateConfig: (config) => Object.keys(config).length === 1 && typeof config.countJoins === 'boolean',
    migrations: [
      { version: 1, sql: ['CREATE TABLE visits (player TEXT PRIMARY KEY, count INTEGER NOT NULL)'] },
      { version: 2, sql: ['ALTER TABLE visits ADD COLUMN last_character TEXT'] },
    ].slice(0, schemaVersion),
    create: ({ get }) => (player) => ({
      count: get('SELECT count FROM visits WHERE player=?', player)?.count ?? 0,
    }),
    onEvent({ run, config }, event) {
      if (event.version !== 1 || event.type !== 'player.join' || !config.countJoins) return;
      run('INSERT INTO visits (player,count) VALUES (?,1) ON CONFLICT(player) DO UPDATE SET count=count+1', event.playerId);
      if (schemaVersion >= 2)
        run('UPDATE visits SET last_character=? WHERE player=?', event.characterId ?? null, event.playerId);
    },
  };
}
