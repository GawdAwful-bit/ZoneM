// Build the pinned offline cases. Keep upstream source and binaries inside ignored scratch space.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { revision } from './raylink-reference.mjs';

const engine = '6901ffec08e008dfd36745486b08f8adc9dee74f';
const tests = ['xfer','xfer_fuzz','levels_lead','srv_handback_offline','world_server_rules',
  'levels_adopt','levels_logic','levels_dynamic','levels_accept','mapserver','dedicated'];

export function squadInput(report) {
  const { original, casualty, reconciliation } = report;
  const id = original.squad.id;
  const after = reconciliation.ownerAfterDeath;
  assert.ok([report, casualty, reconciliation].every(r => r.outcome === 'passed'));
  assert.ok(Number.isInteger(id) && id > 0 && id < 65535);
  assert.ok(report.tag && report.tag === original.tag && original.members.length > 1);
  const ids = original.members.map(m => m.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(after.frame.members.map(m => m.id).sort(), [...ids].sort());
  assert.deepEqual(after.frame.members.filter(m => m.alive === false).map(m=>m.id), [casualty.nativeVictim]);
  assert.ok(after.frame.members.filter(m => m.id !== casualty.nativeVictim).every(m => m.alive && m.group === id));
  assert.ok(after.items.length && original.members.some(m => m.items.length));
  // Native object ID is scoped to this one recorded world. Never remap a lifetime hash to 16 bits.
  return [id, JSON.stringify(original), JSON.stringify(after), ''].join('\n');
}

export function runReference({ compiler, engineRepo, scriptsRepo, report }) {
  const harness = fileURLToPath(new URL('.', import.meta.url));
  const scratch = resolve('.local');
  mkdirSync(scratch,{recursive:true});
  const cwd = mkdtempSync(join(scratch, 'raylink-ref-'));
  const env = {...process.env,GIT_NO_REPLACE_OBJECTS:'1',TEMP:cwd,TMP:cwd,TMPDIR:cwd};
  for(const key of Object.keys(env)) if(/^COOP_FUZZ_/i.test(key)) delete env[key];
  env.COOP_FUZZ_THREADS='4';
  const run = (cmd,args,input) => execFileSync(cmd,args,{cwd,env,input,windowsHide:true,
    timeout:240000,encoding:'utf8',maxBuffer:4*1024*1024});
  function extract(repo, pin, name, paths, prefix='') {
    const archive = join(cwd,name+'.tar');
    run('git',['-C',resolve(repo),'archive','--format=tar','--output='+archive,'--prefix='+prefix,pin,...paths]);
    run('tar',['-xf',archive]);
  }
  const units = tests.map(n => 'tests/test_'+n+'.cpp');
  extract(engineRepo,engine,'source',['src/xrCoop','src/xrGame/coop/srv/coop_levels_map.h'],'engine/');
  extract(scriptsRepo,revision,'cases',['tests/*.h',...units]);
  const exe = join(cwd,process.platform === 'win32' ? 'reference.exe' : 'reference');
  const sources = ['coop_wire','coop_protocol','coop_content_rules'].map(n=>'engine/src/xrCoop/'+n+'.cpp');
  run(compiler,['-std=c++17','-O1','-Itests','-Iengine/src','-Iengine/src/xrCoop',
    ...(process.platform==='win32'?['-fms-extensions','-static']:[]),...units,...sources,
    join(harness,'raylink-runner.cpp'),join(harness,'raylink-squad.cpp'),'-o',exe]);
  const results = run(exe,[]);
  assert.match(results,/300000 runs on /);
  assert.match(results,/RayLink reference: 265 cases, 0 failed/);
  console.log(results.trim());
  if(report) {
    const input=squadInput(JSON.parse(readFileSync(report,'utf8')));
    console.log(run(exe,['--squad'],input).trim());
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  runReference({ compiler:process.env.CXX || 'clang++', engineRepo:process.argv[2] || '.local/ray417',
    scriptsRepo:process.argv[3] || '.local/raylua417', report:process.argv[4] });
