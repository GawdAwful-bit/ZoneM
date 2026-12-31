import {execFileSync} from 'node:child_process';
import {lstatSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {visualOnlyPin} from './visual-only.mjs';

const folder='src/Layers/xrRender/';
export const graphBlobs={
  'r__dsgraph_types.h':'3976535be4579bae18b5678693b990167a5cbb63',
  'r__dsgraph_build.cpp':'c336df415ca4570f14af5906a9825d34099f5925',
};
function replace(text,needle,next,n=1) {
  const parts=text.split(needle);
  if(parts.length!==n+1)throw Error('Unexpected graph layout at '+needle.slice(0,40));
  return parts.join(next);
}
export function packetSource(name,original) {
  if(name==='r__dsgraph_types.h') {
    let s=replace(original,'#pragma once','#pragma once\n#include <memory>');
    s=replace(s,'namespace R_dsgraph\n{',`namespace R_dsgraph
{
    // A script attachment can submit the same leaf at multiple positions.
    // Only draw packets from that submission share its world-space snapshot.
    struct SubmittedTransform
    {
        std::shared_ptr<Fmatrix> snapshot;
        Fmatrix* value;

        SubmittedTransform(Fmatrix* matrix, bool own) : value(matrix)
        {
            if (own)
            {
                snapshot = std::make_shared<Fmatrix>(*matrix);
                value = snapshot.get();
            }
        }
    };
`);
    s=replace(s,'Fmatrix* pMatrix = nullptr;',`Fmatrix* pMatrix = nullptr;
        std::shared_ptr<Fmatrix> matrix_owner;`);
    return replace(s,'        bool operator<(const DSGraphItem& other)',`        DSGraphItem(T key, float _ssa, IRenderable* obj, dxRender_Visual* vis,
            const SubmittedTransform& transform, ShaderElement* se, bool hud, float custom_fov = 0.f, u32 tag = 0)
            : DSGraphItem(key, _ssa, obj, vis, transform.value, se, hud, custom_fov, tag)
        {
            matrix_owner = transform.snapshot;
        }

        bool operator<(const DSGraphItem& other)`);
  }
  if(name!=='r__dsgraph_build.cpp')throw Error('Unknown graph source');
  const a=original.indexOf('void CDSGraphManager::r_dsgraph_insert_dynamic(');
  const b=original.indexOf('extern float ps_r__ssaDISCARD_exp;',a);
  if(a<0||b<=a)throw Error('Missing dynamic insertion');
  // Leave the separate icon list and its own cleanup intact.
  let body=replace(original.slice(a,b),`    // Attachments can submit the same visual at several instance transforms in one pass.
    if (!get_UI3D() && val_pObject && !val_pObject->dcast_CObject())
    {
        owned_transforms.push_back(*xform);
        xform = &owned_transforms.back();
    }
`,'');
  body=replace(body,'float distSQ;',`const R_dsgraph::SubmittedTransform submitted(xform, val_pObject && !val_pObject->dcast_CObject());
    float distSQ;`);
  body=replace(body,'pVisual, xform,','pVisual, submitted,',28);
  return original.slice(0,a)+body+original.slice(b);
}

export function patchGraph(checkout,apply=false) {
  const root=realpathSync(checkout);
  const reference=fileURLToPath(new URL('../.local/engine9',import.meta.url));
  if(resolve(root).toLowerCase()===resolve(reference).toLowerCase())throw Error('Use a disposable engine checkout');
  const git=(...args)=>execFileSync('git',['--no-lazy-fetch','--no-replace-objects','-C',root,...args],
    {windowsHide:true,stdio:['ignore','pipe','pipe'],maxBuffer:2**21});
  if(git('rev-parse','HEAD').toString().trim()!==visualOnlyPin)throw Error('Wrong Monolith revision');
  const changes=[];
  for(const [name,blob] of Object.entries(graphBlobs)) {
    let path=root;
    for(const part of [...folder.slice(0,-1).split('/'),name]) {
      path=join(path,part);
      const s=lstatSync(path);
      if(s.isSymbolicLink() || (part===name ? !s.isFile() || s.nlink!==1 : !s.isDirectory()))
        throw Error('Linked or invalid rendering source');
    }
    const text=readFileSync(path,'latin1');
    const base=git('cat-file','blob',blob).toString('latin1').replaceAll('\r\n','\n');
    const next=packetSource(name,base);
    const current=text.replaceAll('\r\n','\n');
    if(current===next)continue;
    if(current!==base)throw Error('Unexpected render graph changes');
    changes.push([path,text.includes('\r\n')?next.replaceAll('\n','\r\n'):next]);
  }
  if(apply)for(const [file,text] of changes)writeFileSync(file,text,'latin1');
  return changes.length;
}
if(process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])) {
  const [source,flag,...extra]=process.argv.slice(2);
  if(!source || (flag && flag!=='--apply') || extra.length)throw Error('Supply a disposable checkout and optionally --apply');
  console.log('Render graph files requiring changes',patchGraph(source,flag==='--apply'));
}
