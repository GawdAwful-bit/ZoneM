import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { createMixedProtectionRelease } from '../harness/mixed-protection-release.mjs';
import { createScene } from '../src/scene.mjs';
import { ownerControls } from '../src/server.mjs';

const adminLua=readFileSync(new URL('../client/gamedata/scripts/zonem_admin.script',import.meta.url),'utf8');
const clientLua=readFileSync(new URL('../client/gamedata/scripts/zonem.script',import.meta.url),'utf8');

function fixture(isDown=()=>false) {
  const humans=['alpha','bravo'].map(id=>({id,welcome:{},welcomes:3,retries:2}));
  const sent=[];
  const players=new Map(humans.map(({id})=>[id,{
    pose:{id,level:'l01_escape',x:id==='bravo'?2:0,y:0,z:0},
    controls:true,sceneReady:true,socket:{write(data){ sent.push({id,...JSON.parse(data)}); }},
  }]));
  const api=ownerControls(players,{},isDown);
  const server={getPlayers:api.roster,onPlaytest:api.queue};
  const confirm=(id,request,ok=true)=>api.confirm(players.get(id),{request,ok});
  const release=()=>createMixedProtectionRelease({disposable:true,server,humans});
  return {humans,players,server,sent,confirm,release};
}

async function bravoGame(t) {
  const lua=await Lua.create();
  t.after(()=>lua.global.close());
  const start=clientLua.indexOf('local function before_death(_,flags)');
  const end=clientLua.indexOf('local nearest_body,aim_target,loot_probe',start);
  assert.ok(start>=0 && end>start);
  await lua.doString(String.raw`
    local files, native_god, now = {}, false, 100
    local actor = { health=1, alive=function(self) return self.health>0 end }
    db = { actor=actor }
    level = { name=function() return 'l01_escape' end }
    local console = {}
    function console:get_string(key) return native_god and 'on' or 'off' end
    function console:get_bool(key) return native_god end
    function console:execute(command) native_god=command=='g_god on' end
    function get_console() return console end
    function getFS() return {update_path=function(_,_,path) return path end} end
    io.open=function(path,mode)
      if mode=='rb' and files[path] then
        return {read=function() return files[path] end,close=function() return true end}
      end
      if mode=='wb' then return {write=function(_,line) files[path]=line end,close=function() return true end} end
    end
    zonem_admin = (function()
  ` + adminLua + String.raw`
      return {god=god,protected_health=protected_health,frame=frame}
    end)()
    local scene_key,refreshed,downed,actions='scene',100,false,0
    local function supported_level(value) return value=='l01_escape' end
    local function time_global() return now end
    local function scene_action(verb,id,count)
      assert(verb=='down' and id=='actor' and count==0)
      actions=actions+1
    end
  ` + clientLua.slice(start,end) + String.raw`
    function command(line)
      files['zonem/mod.txt']=line
      now=now+100
      zonem_admin.frame(now,true)
      return files['zonem/mod-ack.txt']
    end
    function before_death_result()
      local flags={ret_value=true}
      before_death(0,flags)
      return string.format('%.2f %d %s %s',actor.health,actions,tostring(flags.ret_value),tostring(native_god))
    end
  `);
  return lua;
}

test('protected soak state vetoes the existing callback, then the acknowledged release permits stock down replication',async t=>{
  const scene=createScene();
  const {players,server,sent,confirm,release}=fixture(id=>scene.down(id));
  const lua=await bravoGame(t);
  async function acknowledgeBravo(msg) {
    lua.ctx.line=`${msg.request} ${Number(msg.god)} 0 - 0\n`;
    const result=await lua.doString('return command(line)');
    assert.equal(result,msg.request+' ok\n');
    assert.equal(confirm('bravo',msg.request),true);
  }
  for (const id of ['alpha','bravo']) assert.ok(server.onPlaytest({id,action:'god',value:'on'}));
  assert.ok(confirm('alpha',sent[0].request));
  await acknowledgeBravo(sent[1]);
  assert.equal(await lua.doString('return before_death_result()'),'1.00 0 false true');

  const released=release();
  assert.equal(released(),false);
  assert.deepEqual(sent.slice(2).map(({id,god})=>[id,god]),[['alpha',false],['bravo',false]]);
  assert.ok(confirm('alpha',sent[2].request));
  assert.equal(confirm('bravo',sent[1].request),false);
  assert.equal(released(),false);
  await acknowledgeBravo(sent[3]);
  assert.equal(released(),true);
  const [hp,count,ret,native]=String(await lua.doString('return before_death_result()')).split(' ');
  assert.deepEqual([hp,count,ret,native],['0.05','1','false','false']);
  const update=(id,health,actions)=>scene.update(players.get(id).pose,{
    seq:1,inventory:{hp:health,weapon:'-',loaded:0,reserve:0,kits:{}},actions,
  },100);
  assert.equal(update('bravo',Number(hp),[{type:'down',id:'actor',seq:Number(count),count:0}]).down,true);
  assert.equal(update('alpha',1,[]).peers.find(peer=>peer.id==='bravo')?.hp,0);
});

test('a previous off flag is insufficient, and the release fails on a native refusal or reconnect',()=>{
  const {humans,server,players,sent,confirm,release}=fixture();
  assert.throws(()=>createMixedProtectionRelease({server,humans}),/disposable/);
  players.get('alpha').socket.writableNeedDrain=true;
  const released=release();
  assert.equal(released(),false);
  assert.deepEqual(sent.map(({id})=>id),['bravo']);
  assert.equal(confirm('bravo',sent[0].request),true);
  players.get('alpha').socket.writableNeedDrain=false;
  assert.equal(released(),false);
  assert.deepEqual(sent.map(({id})=>id),['bravo','alpha']);
  assert.equal(confirm('alpha',sent[1].request,false),true);
  assert.throws(released,/did not acknowledge/);
  const next=release();
  assert.equal(next(),false);
  humans[0].welcomes++;
  assert.throws(next,/changed connections/);
});
