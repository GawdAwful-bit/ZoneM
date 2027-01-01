import { constants, copyFileSync, cpSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { provisionWorker } from '../dedicated/worker.mjs';
import { buildHostileKnockoutOverlay } from './hostile-knockout.mjs';

const flag = 'hostile-knockout';
const allowed = new Set(['alpha','bravo','server','worker','geometry','background','native',flag]);
export function validateHostileKnockoutOptions(values) {
  if (!['alpha','bravo','server','worker','geometry','native'].every(name=>values[name]) ||
      Object.entries(values).some(([name,value])=>value && !allowed.has(name)))
    throw Error('Use --hostile-knockout alone with two private --native clients, --worker and --geometry');
}

const entry = path => lstatSync(path,{throwIfNoEntry:false});
const samePath = (a,b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
function directory(path) {
  const full=resolve(path);
  if (!entry(full)?.isDirectory() || !samePath(realpathSync(full),full)) throw Error('Expected a physical disposable directory');
  return full;
}
function regular(path, limit=Infinity) {
  const stat=entry(path);
  if (!stat?.isFile() || stat.size>limit) throw Error('Expected a regular staged client file');
  return path;
}
function nested(parent,child) {
  const path=relative(parent,child);
  return path==='' || (!isAbsolute(path) && path!=='..' && !path.startsWith('..'+sep));
}

// Copy only cold launcher layouts. The worker copier excludes appdata and
// privately copies loose data; only large stock archives may be hardlinked.
export function stageHostileKnockout({disposable,alpha,bravo,worker,report}={}) {
  if (disposable!==true) throw Error('Hostile knockout staging requires a disposable playtest');
  const root=directory(report), sources=[alpha,bravo,worker].map(directory);
  if (sources.some((source,i)=>nested(source,root) || nested(root,source) ||
      sources.some((other,j)=>j!==i && nested(source,other))))
    throw Error('Use separate stopped sources and a fresh private playtest directory');
  const clients=sources.slice(0,2).map(source=>{
    const game=directory(join(source,'Game')), payload=directory(join(source,'payload'));
    if (entry(join(game,'appdata','zonem')) || entry(join(game,'.zonem-host.lock')))
      throw Error('Stop both disposable launcher sources before copying');
    const installed=directory(join(game,'gamedata','scripts'));
    const scripts=directory(join(payload,'client','gamedata','scripts'));
    // The launcher carries optional modules (e.g. the stash panel) that a
    // regular Game does not install. Preserve the installed set in the copy.
    const names=readdirSync(installed).filter(name=>/^zonem\w*\.script$/.test(name));
    if (!names.includes('zonem.script')) throw Error('Missing the stock ZoneM client script');
    for (const name of names) {
      const contents=path=>readFileSync(regular(join(path,name),1024*1024));
      if (!contents(installed).equals(contents(scripts))) throw Error('Game and launcher payload disagree');
    }
    const files=['controller.mjs','node.exe'].map(name=>[name,regular(join(source,name))]);
    return {game,payload,scripts,names,files};
  });
  const workerSource=sources[2];
  if (entry(join(workerSource,'.zonem-host.lock'))) throw Error('Use a stopped disposable worker source');
  const overlay=buildHostileKnockoutOverlay(readFileSync(join(clients[1].scripts,'zonem.script'),'utf8'));
  const paths=clients.map(({game,payload,scripts,names,files},i)=>{
    const out=join(root,'hostile-'+(i===0?'alpha':'bravo'));
    mkdirSync(out);
    cpSync(payload,join(out,'payload'),{recursive:true,force:false,errorOnExist:true,filter(path) {
      const stat=lstatSync(path);
      if (!stat.isFile() && !stat.isDirectory()) throw Error('Unexpected special file in the launcher payload');
      return true;
    }});
    for (const [name,from] of files) copyFileSync(from,join(out,name),constants.COPYFILE_EXCL);
    const privateGame=provisionWorker(game,join(out,'Game'));
    const target=join(privateGame,'gamedata','scripts');
    mkdirSync(target,{recursive:true});
    for (const name of names) {
      if (i===1 && name==='zonem.script') {
        writeFileSync(join(target,name),overlay.script,{flag:'wx'});
        writeFileSync(join(out,'payload','client','gamedata','scripts',name),overlay.script);
      } else copyFileSync(join(scripts,name),join(target,name),constants.COPYFILE_EXCL);
    }
    return out;
  });
  return {paths,nonce:overlay.nonce,worker:provisionWorker(workerSource,join(root,'hostile-worker'))};
}

const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
const head=(p,h)=>({...p,y:p.y+h});
const position=({x,y,z})=>({x,y,z,level:'l01_escape'});
const yaw=(from,to)=>Math.atan2(from.x-to.x,to.z-from.z);
const hostile=row=>/^e\d{1,5}_\d+$/.test(row.id) && row.hp>0.9 && row.kind==='s' &&
  row.held && /(?:^|_)bandit(?:_|$)/.test(row.section);
const point=(origin,meters,angle)=>({...origin,x:origin.x+meters*Math.cos(angle),z:origin.z+meters*Math.sin(angle)});
const navOptions={radius:0.65,maxVertical:0.7};

export function validHostilePositions(source,victim,helper,graph) {
  if (!source || !victim || !helper || distance(victim,helper)<1.3 || distance(victim,helper)>2.25 ||
      Math.abs(victim.y-helper.y)>0.55 || !graph.allowsMovement(helper,victim) || !graph.allows(helper,victim))
    return false;
  if (distance(source,victim)<3.4 || distance(source,victim)>13) return false;
  return [1.2,1.55].every(height=>graph.clearShot(head(source,1.45),head(victim,height))) &&
    [1.1,1.5].every(from=>[0.8,1.25,1.7].every(to=>!graph.clearShot(head(source,from),head(helper,to))));
}

export function planHostileKnockout(rows,graph) {
  // Check a limited number of stock actors and measured cells. Favor quieter
  // sites so a second armed bandit is less likely to contaminate the evidence.
  const actors=rows.filter(hostile).slice(0,32);
  const isolation=p=>Math.min(100,...actors.filter(other=>other!==p).map(other=>distance(p,other)));
  const ranked=actors.map(source=>({source,isolation:isolation(source)})).sort((a,b)=>b.isolation-a.isolation);
  for (const {source} of ranked.slice(0,8)) {
    for (const range of [6,8.5,4,11]) {
      for (let index=0;index<24;index++) {
        const angle=Math.PI/2+source.yaw+(index%2===0?1:-1)*Math.ceil(index/2)*Math.PI/12;
        const victim=graph.nearestNode(point(source,range,angle),navOptions);
        if (!victim || !graph.clearShot(head(source,1.45),head(victim,1.25))) continue;
        for (const offset of [0,1,-1,2,-2,3,-3,4]) {
          const helper=graph.nearestNode(point(victim,1.8,angle+offset*Math.PI/4),navOptions);
          if (validHostilePositions(source,victim,helper,graph))
            return {source, victim:{...position(victim),yaw:yaw(victim,source)},helper:{...position(helper),yaw:yaw(helper,victim)}};
        }
      }
    }
  }
}
