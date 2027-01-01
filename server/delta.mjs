// Build a small, version-locked edit list. No game assets or complete upstream files in the launcher.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
const base = '06a71fd017e2369935f946f9f1a5408d5c2a180b';
const git = (...args) => execFileSync('git', ['-C', 'server/RayLink', ...args], {encoding:'utf8'});
const digest = data => createHash('sha256').update(data).digest('hex').toUpperCase();
const entries = [];
for (const name of ['dedicated','storyline']) {
  const path = 'scripts/coop_srv_' + name + '.script';
  const file = 'gamedata/' + path;
  const original = git('show',base+':'+file);
  const patched = git('show','HEAD:'+file);
  const diff = git('diff','--no-ext-diff','--no-textconv','--diff-algorithm=myers','--no-indent-heuristic','-U0',base,'HEAD','--',file);
  const edits = [];
  for (const line of diff.split('\n')) {
    const m = /^@@ -(\d+)(?:,(\d+))? /.exec(line);
    if (m) {
      const remove = Number(m[2] ?? 1);
      edits.push({at:Number(m[1]) - Number(remove>0),remove,add:[]});
    } else if (edits.length && line.startsWith('+')) edits.at(-1).add.push(line.slice(1));
  }
  const lines = original.split('\n');
  for (const {at,remove,add} of edits.reverse()) lines.splice(at,remove,...add);
  if (lines.join('\n') !== patched) throw Error('Cannot reproduce ' + file);
  entries.push({path,before:digest(original),after:digest(patched),edits});
}
const output = JSON.stringify(entries,null,2)+'\n';
if (process.argv[2] === '--write') writeFileSync('server/freeplay.json',output);
else if (readFileSync('server/freeplay.json','utf8').replaceAll('\r\n','\n') !== output)
  throw Error('Stale patch. Run node server/delta.mjs --write');
console.log('PASS launcher edits reproduce both fork scripts byte for byte');
