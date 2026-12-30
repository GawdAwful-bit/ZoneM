export function createModule(ctx) {
  const { db, run, get, all, fail, identifier, integer, debit, credit } = ctx;
  db.exec(
    `CREATE TABLE IF NOT EXISTS module_housing (property_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL);`,
  );
  return (playerId, action, args) => {
    switch (action) {
      case 'housing.list':
        return {
          properties: all(
            'SELECT property_id AS propertyId, owner_id AS ownerId FROM module_housing ORDER BY property_id LIMIT 500',
          ),
        };
      case 'housing.buy': {
        const id = identifier(args.propertyId);
        if (get('SELECT 1 FROM module_housing WHERE property_id = ?', id)) fail('ALREADY_OWNED');
        debit(playerId, 100);
        run('INSERT INTO module_housing VALUES (?, ?)', id, playerId);
        return { propertyId: id, ownerId: playerId, cost: 100 };
      }
      default:
        fail('UNKNOWN_ACTION');
    }
  };
}
