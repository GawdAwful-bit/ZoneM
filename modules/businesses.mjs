export function createModule(ctx) {
  const { db, run, get, all, fail, identifier, integer, debit, credit } = ctx;
  db.exec(
    `CREATE TABLE IF NOT EXISTS module_businesses (business_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, stock INTEGER NOT NULL DEFAULT 0, price INTEGER NOT NULL DEFAULT 10); CREATE TABLE IF NOT EXISTS module_goods (player_id TEXT NOT NULL, business_id TEXT NOT NULL, quantity INTEGER NOT NULL, PRIMARY KEY (player_id, business_id));`,
  );
  return (playerId, action, args) => {
    switch (action) {
      case 'businesses.list':
        return {
          businesses: all(
            'SELECT business_id AS businessId, owner_id AS ownerId, stock, price FROM module_businesses ORDER BY business_id LIMIT 500',
          ),
        };
      case 'businesses.goods':
        return {
          goods: all(
            'SELECT business_id AS businessId, quantity FROM module_goods WHERE player_id = ? ORDER BY business_id LIMIT 500',
            playerId,
          ),
        };
      case 'businesses.buy': {
        const id = identifier(args.businessId);
        if (get('SELECT 1 FROM module_businesses WHERE business_id = ?', id)) fail('ALREADY_OWNED');
        debit(playerId, 200);
        run('INSERT INTO module_businesses (business_id, owner_id) VALUES (?, ?)', id, playerId);
        return { businessId: id, ownerId: playerId, cost: 200, stock: 0, price: 10 };
      }
      case 'businesses.stock': {
        const id = identifier(args.businessId),
          quantity = integer(args.quantity, 1, 1000);
        const business = get('SELECT owner_id, stock FROM module_businesses WHERE business_id = ?', id);
        if (!business) fail('NOT_FOUND');
        if (business.owner_id !== playerId) fail('FORBIDDEN');
        if (business.stock + quantity > 1000000) fail('STOCK_LIMIT');
        debit(playerId, quantity * 5);
        run('UPDATE module_businesses SET stock = stock + ? WHERE business_id = ?', quantity, id);
        return { businessId: id, stock: business.stock + quantity, cost: quantity * 5 };
      }
      case 'businesses.price': {
        const id = identifier(args.businessId),
          price = integer(args.price, 1, 100000);
        const business = get('SELECT owner_id FROM module_businesses WHERE business_id = ?', id);
        if (!business) fail('NOT_FOUND');
        if (business.owner_id !== playerId) fail('FORBIDDEN');
        run('UPDATE module_businesses SET price = ? WHERE business_id = ?', price, id);
        return { businessId: id, price };
      }
      case 'businesses.trade': {
        const id = identifier(args.businessId),
          quantity = integer(args.quantity, 1, 1000);
        const business = get(
          'SELECT owner_id, stock, price FROM module_businesses WHERE business_id = ?',
          id,
        );
        if (!business) fail('NOT_FOUND');
        if (business.owner_id === playerId) fail('FORBIDDEN');
        if (business.stock < quantity) fail('INSUFFICIENT_STOCK');
        const total = quantity * business.price;
        debit(playerId, total);
        credit(business.owner_id, total);
        run('UPDATE module_businesses SET stock = stock - ? WHERE business_id = ?', quantity, id);
        run(
          'INSERT INTO module_goods (player_id, business_id, quantity) VALUES (?, ?, ?) ON CONFLICT(player_id, business_id) DO UPDATE SET quantity = quantity + excluded.quantity',
          playerId,
          id,
          quantity,
        );
        return { businessId: id, quantity, total, sellerId: business.owner_id };
      }
      default:
        fail('UNKNOWN_ACTION');
    }
  };
}
