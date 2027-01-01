import { createModuleRegistry } from '../modules/index.mjs';
import { openFoodPortions } from '../src/food-portions.mjs';

// This harness adapter uses the ordinary authenticated command dispatcher.
// The controller supplies the selected account's live run and active state
// from its own bridge, never from the command arguments.
export function foodPortionRegistry(liveScope) {
  return {
    createModules(db, enabled, settings) {
      const characters = new Map();
      let ledger;
      const registry = createModuleRegistry([{
        name: 'portions',
        apiVersion: 1,
        schemaVersion: 0,
        dependencies: [],
        migrations: [],
        actions: {
          'portions.state': 'query',
          'portions.bind': 'command',
          'portions.offer': 'query',
          'portions.approve': 'command',
          'portions.confirm': 'command',
        },
        onEvent(_,event) {
          if (event.type === 'player.join' && event.characterId) characters.set(event.playerId,event.characterId);
          if (event.type === 'player.leave') characters.delete(event.playerId);
        },
        create({ fail }) {
          return (principal,action,args) => {
            const character = characters.get(principal);
            const scope = liveScope(principal);
            if (!character || !scope?.run || scope.active !== true) fail('FOOD_SESSION_INACTIVE');
            ledger ??= openFoodPortions(db);
            const session = ledger.session(character,scope.run);
            switch (action) {
              case 'portions.state': return session.state();
              case 'portions.bind': return session.bind(args.sample);
              case 'portions.offer': return session.offer(args.sample,scope.active);
              case 'portions.approve': return session.approve(args.token,args.sample,scope.active);
              case 'portions.confirm': return session.confirm(args.token,args.evidence);
              default: return fail('UNKNOWN_ACTION');
            }
          };
        },
      }]);
      return registry.createModules(db,enabled,settings);
    },
  };
}
