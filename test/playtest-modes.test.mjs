import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

for (const [options,reason] of [
  [['--darkscape','test'],/Use --darkscape with/],
  [['--portal-dir','test','--native','--worker','test'],/Use --darkscape with/],
  [['--darkscape','test','--garbage','test','--worker','test','--portal-dir','test','--native','--mixed','32'],/Use --darkscape with/],
  [['--darkscape','.','--garbage','.','--worker','.','--portal-dir','.','--native'],/Use separate worker/],
  [['--shot-render'],/Use --shot-render with/],
  [['--shot-render','--shot-squads'],/Use --shot-squads with/],
  [['--mixed-contacts'],/Use --mixed 8/],
  [['--loadout-aim'],/Use --loadout-aim alone/],
  [['--loadout-aim','--native','--worker','test','--internet'],/Use --loadout-aim alone/],
  [['--lethal-pair'],/Use --lethal-pair alone/],
  [['--lethal-pair','--native','--worker','test','--geometry','test','--spawn','test','--internet'],/Use --lethal-pair alone/],
  [['--loadout'],/Use --loadout/],
  [['--loadout','--native','--gear','--worker','test'],/Use --loadout/],
  [['--stash-pair'],/Use one of --stash-use or --stash-pair/],
  [['--stash-use'],/Use one of --stash-use or --stash-pair/],
  [['--stash-take'],/Use one of --stash-use or --stash-pair/],
  [['--stash-use','--stash-take'],/Use --stash-take without --stash-use/],
  [['--stash-pair','--stash-use','--native','--worker','test'],/Use one of --stash-use or --stash-pair/],
  [['--mixed-trips','5'],/Use --mixed-trips/],
  [['--mixed-restart'],/Use --mixed 8/],
  [['--peer-light'],/Use --peer-light with --patrols/],
  [['--peer-light','--patrols','test','--internet'],/Use --patrols STOPPED_CHECKPOINT/],
  [['--background','--native'],/Use --background/],
  [['--background','--native','--internet'],/Use --background/],
]) test('reject unsafe or incomplete playtest before launching ' + options.join(' '),t=>{
  const root=mkdtempSync(join(tmpdir(),'zonem-modes-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const child=spawnSync(process.execPath,['harness/playtest.mjs','--alpha',root,'--bravo',root,
    '--server',root,...options],{encoding:'utf8'});
  assert.equal(child.status,1);
  assert.match(child.stderr,reason);
  assert.deepEqual(readdirSync(root),[]);
});
