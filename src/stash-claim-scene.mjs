const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const documented = new Set(['INVALID_STASH_CLAIM','STASH_CLAIM_BUSY','STASH_CLAIM_CONFLICT',
  'STASH_OUT_OF_REACH','ITEM_CHANGED','CONTAINER_CHANGED','STASH_ITEM_UNAVAILABLE',
  'STASH_RETIREMENT_UNVERIFIED','STASH_WORKER_UNAVAILABLE','STASH_WORKER_CHANGED','STASH_CHECKPOINT_REQUIRED']);
const valid = value => typeof value==='string' && uuid.test(value);
const denied = (request,code)=>({type:'stash-result',action:'take',request,ok:false,code});

// Feed the existing scene adapter this facade, while the claim coordinator
// keeps a private reference to the raw, verified native read.
export function fenceStashViews(stashes,claims) {
  return {...stashes,
    async nearby(handle) {
      return (await stashes.nearby(handle)).filter(row=>!claims.blocked(row.container.containerId));
    },
    async read(handle,id) {
      const version=claims.version(id);
      const check=()=>{
        if (claims.blocked(id) || claims.version(id)!==version)
          throw Object.assign(Error('Stash claim changed during the view'),{code:'STASH_CLAIM_BUSY'});
      };
      check();
      const result=await stashes.read(handle,id);
      check();
      return result;
    },
  };
}

export function withStashClaimScene(scene,{enabled,claims,liveSession,onError=()=>{}}={}) {
  if (enabled!==true || typeof scene?.dispatch!=='function' || typeof scene?.close!=='function' ||
      typeof claims?.claim!=='function' || typeof liveSession!=='function' || typeof onError!=='function')
    throw Error('Stock stash take requires an explicitly enabled authenticated scene');
  const pending=new Map();
  let closed=false;
  return {
    dispatch(handle,incoming,accepted) {
      if (closed) return;
      if (incoming?.stash?.action!=='take') return scene.dispatch(handle,incoming,accepted);
      if (incoming.type!=='scene' || accepted?.type!=='scene' || accepted.down!==false) return;
      const live=liveSession(handle);
      if (live?.active!==true || !valid(live.characterId)) return;
      const {characterId,pose:{level}={}}=live;
      const {action:_action,...input}=incoming.stash;
      if (!valid(input.request)) return Promise.resolve(denied(null,'INVALID_STASH_CLAIM'));
      if (pending.has(characterId) || pending.size>=8) return Promise.resolve(denied(input.request,'STASH_CLAIM_BUSY'));
      const current=()=>{
        const now=liveSession(handle);
        return !closed && now?.active===true && now.characterId===characterId && now.pose?.level===level;
      };
      const task=Promise.resolve().then(async()=>{
        if (!current()) return;
        try {
          const {container,item}=await claims.claim(handle,input);
          if (current()) return {type:'stash-result',action:'take',request:input.request,ok:true,container,item};
        } catch (error) {
          if (!current() || error?.code==='STASH_UNAUTHENTICATED') return;
          if (documented.has(error?.code)) return denied(input.request,error.code);
          onError(error);
          return denied(input.request,'STASH_CLAIM_UNAVAILABLE');
        }
      }).finally(()=>pending.delete(characterId));
      pending.set(characterId,task);
      return task;
    },
    async close() {
      closed=true;
      await Promise.allSettled([...pending.values(),Promise.resolve().then(()=>scene.close())]);
    },
  };
}
