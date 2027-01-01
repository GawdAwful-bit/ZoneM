import { readFileSync, realpathSync } from 'node:fs';
import { createStashBridge, openStashBridgeJournal } from '../client/stash-bridge.mjs';
import { stashClientTransportOverlay } from './stash-client.mjs';
import { openStashCustody } from './stash-custody.mjs';
import { openStashWorld } from './stash-world.mjs';

const custodyLua = new URL('../dedicated/zonem_stash_custody.script',import.meta.url);
const placementLua = new URL('./stash-placement.script',import.meta.url);
const payloadKeys = ['request','backpackId','revision'];
const scopeKeys = ['worldId','characterId','level','generation'];
const exact = (keys,a,b) => !!a && !!b && keys.every((key) => a[key] === b[key]);

export function stashPlacementOverlay({ disposable, ...input } = {}) {
  if (disposable !== true) throw Error('Stash placement overlay requires a disposable game');
  const files = stashClientTransportOverlay(input);
  files.set('zonem_stash_custody.script',readFileSync(custodyLua));
  files.set('zonem_stash_placement.script',readFileSync(placementLua));
  return files;
}

function mainFile(db) {
  const file = db.prepare('PRAGMA database_list').all().find(({ name }) => name === 'main')?.file;
  return file ? realpathSync(file) : undefined;
}

function unavailable() {
  return Object.assign(Error('STASH_BACKPACK_UNAVAILABLE'),{ code: 'STASH_BACKPACK_UNAVAILABLE' });
}

// One private owner connects the authoritative lot ledger, the owning native
// process and the existing scene policy. Client intent never registers a lot.
export function openStashPlacement(db, {
  enabled, disposable, worldId, ownerFor, exclusive, timeout,
} = {}) {
  if (enabled !== true || disposable !== true || typeof ownerFor !== 'function' || typeof exclusive !== 'function')
    throw Error('Managed stash placement requires a disposable trusted owning runtime');
  const file = mainFile(db);
  const runtimes = new WeakMap();
  function nativeFor(binding) {
    const owner = ownerFor(binding);
    if (!owner || !['retire','observe','checkpoint'].every((method) => typeof owner[method] === 'function')) return;
    if (!runtimes.has(owner)) {
      runtimes.set(owner,{
        retire(command) {
          return custody.authorization(command) ? owner.retire(command) : 'unavailable';
        },
        observe: (command) => owner.observe(command),
        checkpoint: (command) => owner.checkpoint(command),
      });
    }
    return runtimes.get(owner);
  }
  const custody = openStashCustody(db,{
    enabled: true, worldId, nativeFor,
    exclusive: (binding) => !!nativeFor(binding) && exclusive(binding) === true,
    timeout,
  });

  return {
    registerProjection(owner,binding) {
      return !!binding && !!nativeFor(binding) && owner === ownerFor(binding) &&
        exclusive(binding) === true && custody.registerProjection(binding);
    },
    holds: custody.holds,
    fencesProjection: custody.fencesProjection,
    resolveCustody: custody.resolveCustody,
    unsubmittedPlacement: custody.unsubmittedPlacement,
    canSpend: custody.canSpend,
    openAuthority(connection,policy) {
      if (policy?.worldId !== worldId || (connection !== db && (!file || mainFile(connection) !== file)))
        throw Error('Placement and retirement must use the same world ledger');
      const stashes = openStashWorld(connection,{ ...policy,canSpend: custody.canSpend });
      const committed = connection.prepare(`SELECT 1 FROM test_native_stashes s
        JOIN inventory_consumption c ON c.item_id=s.backpack AND c.units=1
        WHERE s.character_id=? AND s.request=? AND s.backpack=? AND s.backpack_revision=? AND s.level=?`);
      return {
        read: stashes.read,
        nearby: stashes.nearby,
        recover: stashes.recover,
        place(handle,input) {
          const live = policy.liveSession(handle);
          const replay = custody.recordedRetirement(live,input) &&
            committed.get(live.characterId,input.request,input.backpackId,input.revision,live.pose.level);
          if (!replay && !custody.permitRequest(live,input)) return Promise.reject(unavailable());
          return stashes.place(handle,input);
        },
      };
    },
  };
}

// Commit the same request to the bridge before publishing an arm or a resume.
export function openStashPlacementBridge({ disposable, journalPath, resolveCustody, unsubmittedPlacement, onError } = {}) {
  if (disposable !== true || typeof resolveCustody !== 'function' ||
      (unsubmittedPlacement !== undefined && typeof unsubmittedPlacement !== 'function'))
    throw Error('Use a private placement journal and trusted custody resolver');
  const journal = openStashBridgeJournal(journalPath);
  const pending = new Set();
  let closing;

  function arm(scope,payload) {
    const stored = journal.pending(scope);
    if (stored) return stored.level === scope.level && exact(payloadKeys,stored.payload,payload);
    return journal.arm(scope,payload);
  }

  function pendingForSession(scope) {
    const stored = journal.pending(scope);
    if (stored || closing) return stored;
    const recovered = unsubmittedPlacement?.(scope);
    if (!recovered || journal.seenRequest(scope,recovered.request) || journal.seenLot(scope,recovered.backpackId)) return;
    if (arm(scope,recovered)) return journal.pending(scope);
  }

  function resolve(evidence,options) {
    if (closing) return;
    const task = Promise.resolve().then(async () => {
      const proof = await resolveCustody(evidence,options);
      if (proof?.exclusive !== true || proof.section !== 'itm_backpack' || proof.count !== 1 ||
          !exact([...scopeKeys,'request','actorNativeId','bagNativeId','nativeName'],proof,evidence)) return;
      const { request,backpackId,revision } = proof;
      if (!arm(evidence,{ request,backpackId,revision })) return;
      return proof;
    });
    pending.add(task);
    return task.finally(() => pending.delete(task));
  }

  try {
    const stash = createStashBridge({
      journal: {
        ...journal,
        arm,
        pending: pendingForSession,
        seenLot(scope,backpackId) {
          const stored = journal.pending(scope);
          // The resolver just pre-armed this offer. Finished receipts and
          // every other lot still use the original replay check.
          if (stored?.level === scope.level && stored.payload.backpackId === backpackId && !stored.result)
            return false;
          return journal.seenLot(scope,backpackId);
        },
      },
      resolveCustody: resolve,
      onError,
    });
    return {
      stash,
      close() {
        if (!closing) {
          stash.reset();
          closing = Promise.allSettled(pending).then(() => journal.close());
        }
        return closing;
      },
    };
  } catch (error) {
    journal.close();
    throw error;
  }
}
