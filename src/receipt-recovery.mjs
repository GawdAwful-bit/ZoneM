import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { types } from 'node:util';
import { surfaceLevels } from './maps.mjs';
import { parseWorkerResult } from './corpses.mjs';
import { receiptClaimLine } from './receipt-journal.mjs';

function mailbox(dir, name, maxBytes) {
  const path = join(dir, name);
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return;
  if (!entry.isFile() || entry.nlink !== 1 || entry.size > maxBytes)
    throw Error(`Invalid native receipt recovery mailbox: ${name}`);
  const contents = readFileSync(path);
  if (contents.length !== entry.size) throw Error(`Native receipt recovery mailbox changed: ${name}`);
  return contents.toString('utf8');
}

/** Startup hook for startWorker. The caller must hold the private worker lock. */
export function createWorkerReceiptRecovery({ journal, confirmLoot } = {}) {
  if (![journal?.list, journal?.recordReply, journal?.recordRejection, journal?.apply].every((method) => typeof method === 'function') ||
      typeof confirmLoot !== 'function' || types.isAsyncFunction(confirmLoot) || types.isGeneratorFunction(confirmLoot))
    throw new TypeError('Native receipt recovery requires a journal and synchronous confirmLoot');

  return function recoverReceipts({ dir, level, checkpoint }) {
    if (!surfaceLevels.includes(level) || typeof dir !== 'string') throw new TypeError('Invalid receipt recovery worker');
    let entries = journal.list().filter((entry) => entry.worker.level === level);
    if (!entries.length) return true;

    const epoch = /^([0-9]{29})\n$/.exec(mailbox(dir, 'worker-epoch.txt', 30) ?? '')?.[1];
    if (!epoch || mailbox(dir, 'worker-level.txt', 65) !== `${level}\n` ||
        entries.some((entry) => entry.worker.epoch !== epoch))
      throw Error(`Native receipt recovery cannot establish the original ${level} worker epoch`);

    const unresolved = entries.find((entry) => !entry.confirmed);
    if (unresolved) {
      const published = `${unresolved.sequence} claim ${unresolved.target} ${unresolved.token}\n`;
      const bound = receiptClaimLine(unresolved.worker, unresolved.sequence, unresolved.target, unresolved.token);
      const command = mailbox(dir, 'commands.txt', 256);
      if (command !== published && command !== bound)
        throw Error(`Native receipt recovery is missing the exact published ${level} claim`);
      const result = mailbox(dir, 'results.txt', 16384);
      const reply = parseWorkerResult('claim', result);
      if (reply?.seq !== unresolved.sequence || (reply.epoch && command !== bound))
        throw Error(`Native receipt recovery is missing a definitive ${level} claim reply`);
      if (reply.kind === 'rejected' && journal.recordRejection(unresolved.worker, unresolved.grant.id, result)) {
        entries = entries.filter((entry) => entry !== unresolved);
        if (!entries.length) return true;
      } else if (reply.kind !== 'item' || journal.recordReply(unresolved.worker, result)?.grant.id !== unresolved.grant.id) {
        throw Error(`Native receipt recovery is missing a definitive ${level} claim reply`);
      }
    }

    // The native host processes quit/save ahead of commands and stops dispatching
    // while quit is pending. A periodic checkpoint has no such ordering proof.
    const stem = checkpoint?.stem;
    if (!checkpoint?.marshaled || typeof stem !== 'string' ||
        mailbox(dir, 'quit.txt', 96) !== `save ${stem}\n` ||
        mailbox(dir, 'worker-saved.txt', 96) !== `${stem} marshal\n`)
      throw Error(`Native receipt recovery requires the verified ${level} shutdown checkpoint`);

    for (const { grant } of entries) {
      const status = journal.apply(grant.id, confirmLoot);
      if (status === undefined) throw Error(`Native receipt recovery could not credit the original ${level} claimant`);
    }
    return true;
  };
}
