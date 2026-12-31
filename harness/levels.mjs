// Exercise fresh native worlds serially in one disposable worker folder.
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { surfaceLevels } from '../src/maps.mjs';
import { createPopulation } from '../src/population.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

async function sample(root,level){
  const start=performance.now();
  const host=await startWorker(root,{level});
  const feed=createPopulation(level);
  let frames=0, first;
  try {
    while(performance.now()-start<105000){
      if(host.child.exitCode!==null || host.child.signalCode!==null) throw Error('Native process exited');
      await delay(180);
      let frame;
      try{frame=readFileSync(join(host.dir,'population-out.txt'),'utf8');}
      catch(error){if(['EBUSY','EPERM','ENOENT'].includes(error.code)) continue; throw error;}
      const now=performance.now();
      if(!feed.ingest(frame,now))continue;
      frames++;
      first??=now;
      if(frames>=6 && now-first>=5000){
        const rows=frame.split('\n').filter(l=>l.startsWith('n '));
        return {level,frames,readyMs:Math.round(first-start),stalkers:rows.filter(l=>l.includes(' s ')).length,
          mutants:rows.filter(l=>l.includes(' m ')).length};
      }
    }
    throw Error('No advancing native population');
  } finally {await host.stop();}
}

if(import.meta.main){
  const [game,work,...requested]=process.argv.slice(2);
  if(!game||!work||requested.some(id=>!surfaceLevels.includes(id)))throw Error('Provide a source game, a new folder and optional stock level IDs');
  const root=provisionWorker(game,work);
  for(const level of requested.length?requested:surfaceLevels){
    console.error('Starting',level);
    try{console.log(JSON.stringify(await sample(root,level)));}
    catch(error){console.log(JSON.stringify({level,error:error.message}));process.exitCode=1;}
  }
}
