import { randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, realpath, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { lstat, open, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, parse, resolve, sep } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { analyzeNpcWalkTrace, maxTraceBytes } from './npc-walk-trace-analysis.mjs';

const script = new URL('./npc-walk-trace.script', import.meta.url);
const scriptName = 'zonem_npc_walk_trace.script';
const flagName = 'npc-walk-trace.flag';
const generationPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const finalLine = /\nEND (complete|scope|clock|limit)\n$/;
const entry = path => lstatSync(path,{throwIfNoEntry:false});
const canonical=path=>process.platform==='win32' ? resolve(path).toLowerCase() : resolve(path);
const nativeRealpath=promisify(realpath.native);

function physicalDirectory(path,allowWindowsAlias=false) {
  const error=()=>Error('Use a physical disposable game directory');
  if (!entry(path)?.isDirectory()) throw error();
  const physical=realpathSync.native(path);
  if (canonical(physical)===canonical(path)) return physical;
  if (!allowWindowsAlias || process.platform!=='win32') throw error();
  // Windows may expand 8.3 names in TEMP. Accept the spelling only if
  // every component is a real directory, never a symlink or a junction.
  let parent=parse(path).root;
  for (const part of path.slice(parent.length).split(sep)) {
    parent=join(parent,part);
    if (!entry(parent)?.isDirectory()) throw error();
  }
  return physical;
}

function regular(path,max) {
  const info=entry(path);
  if (!info) return;
  if (!info.isFile() || info.nlink!==1 || info.size>max) throw Error('Invalid NPC walk trace file');
  return info;
}

function bounded(path,max) {
  if (!regular(path,max)) return;
  const buffer=readFileSync(path);
  if (buffer.length>max) throw Error('NPC walk trace file exceeded its size limit');
  return buffer;
}

async function readCapture(path,max=maxTraceBytes,{prefix,tail}={}) {
  let file;
  try {
    const info=await lstat(path);
    if (!info.isFile() || info.nlink!==1 || info.size>max) throw Error('Invalid NPC walk trace file');
    file=await open(path,'r');
    if (!prefix && !tail) {
      const data=await file.readFile();
      if (data.length>max) throw Error('NPC walk trace file exceeded its size limit');
      return data;
    }
    const bytes=Buffer.alloc(prefix ?? tail);
    const { bytesRead }=await file.read(bytes,0,bytes.length,tail ? Math.max(0,info.size-tail) : 0);
    return bytes.toString('utf8',0,bytesRead);
  }
  catch (error) {
    if (!['ENOENT','EBUSY','EPERM'].includes(error.code)) throw error;
  }
  finally { await file?.close(); }
}

function layout(game,disposable) {
  if (disposable!==true) throw Error('Pass --disposable for a private trial game');
  const root=physicalDirectory(resolve(game),true);
  const ini=bounded(join(root,'fsgame.ltx'),65536)?.toString() ?? '';
  const aliases=new Map();
  for (const line of ini.split(/\r?\n/)) {
    const match=/^\s*(\$\w+\$)\s*=([^;]*)/i.exec(line.toLowerCase());
    if (!match) continue;
    if (aliases.has(match[1])) throw Error('Duplicate game filesystem alias');
    aliases.set(match[1],match[2].split('|').map(value=>value.trim()));
  }
  if (aliases.has('$fs_root$')) throw Error('Unexpected game root alias');
  for (const [alias,parent,child] of [['$app_data_root$','$fs_root$','appdata'],
    ['$game_data$','$fs_root$','gamedata'], ['$game_scripts$','$game_data$','scripts']]) {
    const values=aliases.get(alias);
    if (values?.[2]!==parent || values?.[3]?.replace(/[\\/]$/,'')!==child)
      throw Error('Expected stock aliases inside the disposable game');
  }
  const scripts=physicalDirectory(join(physicalDirectory(join(root,'gamedata')),'scripts'));
  const appdata=join(root,'appdata'), mailbox=join(appdata,'zonem');
  if (entry(appdata)) physicalDirectory(appdata);
  if (entry(mailbox)) physicalDirectory(mailbox);
  return {target:join(scripts,scriptName),mailbox};
}

function removeOwned(path,expected,max) {
  const actual=bounded(path,max);
  if (!actual) return;
  if (!actual.equals(expected)) throw Error('NPC walk trace file changed during the trial');
  unlinkSync(path);
}

export function stageNpcWalkTrace(game,{disposable}={}) {
  const paths=layout(game,disposable);
  const {target,mailbox}=paths;
  if (bounded(join(mailbox,'link.txt'),16)?.toString()==='online' || entry(join(mailbox,flagName)))
    throw Error('Stage the NPC walk probe before connecting the disposable client');
  writeFileSync(target,readFileSync(script),{flag:'wx'});
  return options=>captureFrom(paths,options);
}

export function removeNpcWalkTrace(game,{disposable}={}) {
  const {target,mailbox}=layout(game,disposable);
  if (entry(join(mailbox,flagName))) throw Error('NPC walk capture is still armed');
  removeOwned(target,readFileSync(script),16384);
}

export async function captureNpcWalkTrace(game,{disposable,...options}={}) {
  return captureFrom(layout(game,disposable),options);
}

async function captureFrom({target,mailbox},{seconds=30,tracks=4,signal,onArmed}={}) {
  if (!Number.isInteger(seconds) || seconds<5 || seconds>60 || !Number.isInteger(tracks) || tracks<1 || tracks>6)
    throw Error('Use 5 to 60 seconds and 1 to 6 tracks');
  for (const directory of [dirname(target),mailbox]) {
    if (!(await lstat(directory)).isDirectory() || canonical(await nativeRealpath(directory))!==canonical(directory))
      throw Error('Use a physical disposable game directory');
  }
  const [staged,expected,header,link,role]=await Promise.all([
    readCapture(target,16384),readCapture(script,16384),readCapture(join(mailbox,'scene.txt'),65536,{prefix:80}),
    readCapture(join(mailbox,'link.txt'),16),readCapture(join(mailbox,'replica.txt'),16),
  ]);
  if (!staged || !expected || !staged.equals(expected)) throw Error('Stage the current NPC walk probe first');
  const generation=header?.split(' ',1)[0];
  if (!generationPattern.test(generation ?? '') || link?.toString()!=='online' || role?.toString()!=='client')
    throw Error('Wait for the disposable replica observer to finish connecting');
  signal?.throwIfAborted();
  const run=randomBytes(16).toString('hex');
  const trace=join(mailbox,'npc-walk-trace-'+run+'.txt');
  const flag=join(mailbox,flagName);
  const contents=Buffer.from(['ZMWALK1',run,generation,seconds*1000,tracks].join(' ')+'\n');
  if (await lstat(trace).catch(error=>{if (error.code!=='ENOENT') throw error;}))
    throw Error('Unexpected existing NPC walk trace');
  signal?.throwIfAborted();
  await writeFile(flag,contents,{flag:'wx'});
  try {
    onArmed?.(() => {
      try { removeOwned(flag,contents,160); }
      finally { if (regular(trace,maxTraceBytes)) unlinkSync(trace); }
    });
    const end=performance.now()+seconds*1000+15000;
    while (performance.now()<end) {
      signal?.throwIfAborted();
      const tail=await readCapture(trace,maxTraceBytes,{tail:64});
      if (tail && finalLine.test(tail)) {
        const data=await readCapture(trace);
        if (data) {
          const report=analyzeNpcWalkTrace(data.toString());
          await unlink(trace);
          return { data, report };
        }
      }
      await wait(450,undefined,{signal});
    }
    throw Error('NPC walk probe did not complete within the capture window');
  } finally {
    const armed=await readCapture(flag,160);
    if (armed) {
      if (!armed.equals(contents)) throw Error('NPC walk trace file changed during the trial');
      await unlink(flag);
    }
  }
}

if (import.meta.main) {
  try {
    const {values,positionals}=parseArgs({allowPositionals:true,options:{
      game:{type:'string'},disposable:{type:'boolean'},seconds:{type:'string'},tracks:{type:'string'},
      trace:{type:'string'},output:{type:'string'},
    }});
    const [command]=positionals;
    if (positionals.length!==1 || !['stage','capture','analyze','clean'].includes(command))
      throw Error('Use stage, capture, analyze or clean');
    if (command==='analyze' && !values.trace) throw Error('Pass --trace for analysis');
    if (command!=='analyze' && !values.game) throw Error('Pass --game and --disposable for the private trial');
    if (command==='stage') stageNpcWalkTrace(values.game,values);
    if (command==='clean') removeNpcWalkTrace(values.game,values);
    if (command==='capture' || command==='analyze') {
      let report;
      if (values.output && entry(values.output)) throw Error('Use a new report path');
      if (command==='capture') {
        if (values.trace && (entry(values.trace) || resolve(values.trace)===resolve(values.output ?? '.')))
          throw Error('Use a separate new trace path');
        const control=new AbortController();
        const cancel=()=>control.abort(Error('NPC walk capture interrupted'));
        process.once('SIGINT',cancel);
        process.once('SIGTERM',cancel);
        try {
          const result=await captureNpcWalkTrace(values.game,{
            disposable:values.disposable, seconds:values.seconds===undefined ? 30 : Number(values.seconds),
            tracks:values.tracks===undefined ? 4 : Number(values.tracks), signal:control.signal,
          });
          report=result.report;
          if (values.trace) writeFileSync(values.trace,result.data,{flag:'wx'});
        } finally {
          process.removeListener('SIGINT',cancel);
          process.removeListener('SIGTERM',cancel);
        }
      } else {
        const data=bounded(values.trace,maxTraceBytes);
        if (!data) throw Error('NPC walk trace file is missing');
        report=analyzeNpcWalkTrace(data.toString());
      }
      const json=JSON.stringify(report,null,2)+'\n';
      if (values.output) writeFileSync(values.output,json,{flag:'wx'});
      else process.stdout.write(json);
      if (report.status!=='complete' || !report.measuredTracks) process.exitCode=1;
    }
  } catch (error) {
    console.error(error.code ? 'NPC walk trace failed ('+error.code+')' : error.message);
    process.exitCode=1;
  }
}
