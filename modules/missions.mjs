export function createModule(ctx) {
  const { db, run, get, all, fail, identifier, integer, debit, credit } = ctx;
  db.exec(
    `CREATE TABLE IF NOT EXISTS module_missions (id INTEGER PRIMARY KEY AUTOINCREMENT, poster_id TEXT NOT NULL, description TEXT NOT NULL, reward INTEGER NOT NULL, status TEXT NOT NULL, accepted_by TEXT);`,
  );
  return (playerId, action, args) => {
    switch (action) {
      case 'missions.list':
        return {
          missions: all(
            'SELECT id AS missionId, poster_id AS posterId, description, reward, status, accepted_by AS acceptedBy FROM module_missions ORDER BY id DESC LIMIT 500',
          ),
        };
      case 'missions.post': {
        const description = args.description;
        if (
          typeof description !== 'string' ||
          description.trim().length < 1 ||
          description.length > 240 ||
          /[\x00-\x1f\x7f]/.test(description)
        )
          fail('INVALID_ARGUMENT');
        const reward = integer(args.reward, 1, 1000000);
        debit(playerId, reward);
        const result = run(
          "INSERT INTO module_missions (poster_id, description, reward, status) VALUES (?, ?, ?, 'open')",
          playerId,
          description.trim(),
          reward,
        );
        return {
          missionId: Number(result.lastInsertRowid),
          posterId: playerId,
          description: description.trim(),
          reward,
          status: 'open',
        };
      }
      case 'missions.accept': {
        const id = integer(args.missionId, 1, Number.MAX_SAFE_INTEGER);
        const mission = get('SELECT poster_id, status FROM module_missions WHERE id = ?', id);
        if (!mission) fail('NOT_FOUND');
        if (mission.poster_id === playerId) fail('FORBIDDEN');
        if (mission.status !== 'open') fail('INVALID_STATE');
        run("UPDATE module_missions SET status = 'accepted', accepted_by = ? WHERE id = ?", playerId, id);
        return { missionId: id, status: 'accepted', acceptedBy: playerId };
      }
      case 'missions.confirm': {
        const id = integer(args.missionId, 1, Number.MAX_SAFE_INTEGER);
        const mission = get(
          'SELECT poster_id, status, accepted_by, reward FROM module_missions WHERE id = ?',
          id,
        );
        if (!mission) fail('NOT_FOUND');
        if (mission.poster_id !== playerId) fail('FORBIDDEN');
        if (mission.status !== 'accepted') fail('INVALID_STATE');
        credit(mission.accepted_by, mission.reward);
        run("UPDATE module_missions SET status = 'completed' WHERE id = ?", id);
        return {
          missionId: id,
          status: 'completed',
          recipientId: mission.accepted_by,
          reward: mission.reward,
        };
      }
      case 'missions.cancel': {
        const id = integer(args.missionId, 1, Number.MAX_SAFE_INTEGER);
        const mission = get('SELECT poster_id, status, reward FROM module_missions WHERE id = ?', id);
        if (!mission) fail('NOT_FOUND');
        if (mission.poster_id !== playerId) fail('FORBIDDEN');
        if (mission.status !== 'open') fail('INVALID_STATE');
        credit(playerId, mission.reward);
        run("UPDATE module_missions SET status = 'cancelled' WHERE id = ?", id);
        return { missionId: id, status: 'cancelled', refund: mission.reward };
      }
      default:
        fail('UNKNOWN_ACTION');
    }
  };
}
