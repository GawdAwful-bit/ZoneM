import test from 'node:test';
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { EventEmitter } from 'node:events';
import { scenePacket } from '../src/replication.mjs';
import { watchCompact, verifiedCompact } from '../harness/compact-watch.mjs';

test('test observer requires fresh baseline and delta on every authenticated loopback session', t => {
  const watch=watchCompact(36543,['alpha','bravo']);
  t.after(watch.close);
  const clients=['alpha','bravo'].map(id=>({id,welcomes:3}));
  function open(id,opts={}) {
    const socket=Object.assign(new EventEmitter(),{encrypted:true,remoteAddress:'127.0.0.1',
      remotePort:36543,authorized:true},opts);
    channel('net.client.socket').publish({socket});
    socket.emit('secureConnect');
    const send=frame=> {
      const line=JSON.stringify(frame)+'\n';
      socket.emit('data',line.slice(0,7));
      socket.emit('data',line.slice(7));
    };
    send({type:'welcome',id});
    return send;
  }
  open('alpha',{authorized:false});
  open('bravo',{remotePort:4444});
  open('other');
  assert.equal(watch.sessions.length,0);
  for (const c of clients) for(let i=0;i<3;i++) {
    const send=open(c.id);
    const player={npcDelta:true};
    const npc={id:'e1',section:'sim_default_stalker_0',x:0,y:0,z:0,yaw:0};
    for(let k=0;k<32;k++)
      send(scenePacket(player,{type:'scene',rows:[npc,{...npc,id:'e2',x:k}]}));
  }
  assert.equal(verifiedCompact(watch.sessions,clients),true);
  const send=open('alpha');
  clients[0].welcomes++;
  assert.equal(verifiedCompact(watch.sessions,clients),false);
  send({type:'scene',npcRev:3,npcDelta:[0]});
  assert.equal(watch.sessions.at(-1).errors,1);
  watch.close();
  open('alpha');
  assert.equal(watch.sessions.length,7);
});
