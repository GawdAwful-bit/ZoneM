import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { payloadFiles } from '../launcher/controller.mjs';
import { stagePrivateStashView, stashViewPayloadFiles } from '../launcher/stash-view.mjs';
import { PLAYTEST } from '../src/world.mjs';

const source = readFileSync(new URL('../client/gamedata/scripts/zonem.script',import.meta.url),'latin1');
const config = {build:PLAYTEST,secure:true,token:'c'.repeat(64)};
const packageRoot = resolve('.');

function fixture(t) {
  const root = mkdtempSync(join(packageRoot,'.zonem-stash-launcher-'));
  t.after(() => rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const game = join(root,'Game');
  const scripts = join(game,'gamedata','scripts');
  const mailbox = join(game,'appdata','zonem');
  mkdirSync(scripts,{recursive:true});
  mkdirSync(mailbox,{recursive:true});
  const payload = join(root,'payload');
  for (const file of stashViewPayloadFiles) {
    mkdirSync(dirname(join(payload,file)),{recursive:true});
    copyFileSync(join(packageRoot,file),join(payload,file));
  }
  return {root,game,scripts,mailbox,payload};
}

test('the disposable custom package stages read-only stash files and removes its own artifacts', t => {
  const f = fixture(t);
  const marker = join(f.mailbox,'stash-view.flag');
  assert.throws(() => stagePrivateStashView(f.game,f.payload,config),/disposable authenticated TLS/);
  assert.throws(() => stagePrivateStashView(f.game,f.payload,{...config,secure:false},{disposable:true}),/TLS/);
  assert.equal(existsSync(marker),false);
  writeFileSync(marker,'foreign flag');
  assert.throws(() => stagePrivateStashView(f.game,f.payload,config,{disposable:true}),/replace an existing file/);
  assert.equal(readFileSync(marker,'utf8'),'foreign flag');
  rmSync(marker);

  const privateStash = stagePrivateStashView(f.game,f.payload,config,{disposable:true});
  t.after(privateStash.close);
  assert.equal(readFileSync(marker,'utf8'),'ZM_STASH_USE_1\n');
  assert.equal(existsSync(join(f.mailbox,'test.flag')),false);
  for (const file of stashViewPayloadFiles.filter(path => path.endsWith('.script')))
    assert.deepEqual(readFileSync(join(f.scripts,basename(file))),readFileSync(join(f.payload,file)));
  const generation = randomUUID(), characterId = randomUUID(), worldId = 'a'.repeat(32);
  privateStash.stash.session({generation,characterId,worldId,level:'l01_escape'});
  assert.deepEqual(privateStash.stash.rows(),[`stash-session ${generation} ${worldId} ${characterId} l01_escape`]);
  const scene = {type:'scene',seq:1};
  privateStash.stash.attach(generation + ' 1 1 wpn_pm 8 32\nEND\n',scene,performance.now(),true);
  assert.equal(scene.stash.action,'nearby');
  assert.equal(privateStash.stash.receive({type:'stash-result',ok:true,request:'placement'}),undefined);
  privateStash.close();
  for (const file of stashViewPayloadFiles.filter(path => path.endsWith('.script')))
    assert.equal(existsSync(join(f.scripts,basename(file))),false);
  assert.equal(existsSync(marker),false);
});

test('ordinary stock packages exclude private stash files and reject the launcher opt-in', async t => {
  const f = fixture(t);
  const packageSource = readFileSync(new URL('../launcher/package.mjs',import.meta.url),'utf8');
  assert.match(packageSource,/if \(custom\) \{\s+for \(const name of stashViewPayloadFiles\)/);
  for (const file of stashViewPayloadFiles) assert(!payloadFiles.includes(file),file);
  const controller = join(f.root,'controller.mjs');
  copyFileSync(join(packageRoot,'launcher/controller.mjs'),controller);
  writeFileSync(join(f.payload,'launcher','content.mjs'),'export const customClientEngine = null;');
  const launcher = await import(pathToFileURL(controller));
  await assert.rejects(launcher.play('unused',{stashView:{disposable:true}}),/explicit disposable custom-engine/);
});

function block(start,end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end,from+start.length);
  assert(from >= 0 && to > from);
  return source.slice(from,to);
}

test('the main Lua entry points require the private flag and keep native, peer and corpse Use priorities', async t => {
  const lua = await Lua.create();
  t.after(() => lua.global.close());
  lua.ctx.source = source;
  lua.ctx.wiring = block('stash_view=(function()','local function scene_action');
  lua.ctx.dispatch = block('    local function use(key,test)','    local function spend(t)') + '\nreturn use';
  const result = await lua.doString(String.raw`
    assert(loadstring(source))
    local clock, flags, created, resets, used = 10,{},0,0,0
    function read_file(name) return flags[name] end
    function time_global() return clock end
    function replica_mode() return flags['replica.txt']=='client' end
    function supported_level(map) return map=='l01_escape' end
    level={name=function() return 'l01_escape' end,get_target_obj=function() return native_target end}
    db={actor={}}
    scene_key,refreshed='generation',clock
    zonem_stash_view={new=function(options)
        created=created+1
        return {
            reset=function() resets=resets+1 end,
            update=function(data) assert(data=='complete scene') end,
            focus=function() if options.online() then return 'stash' end end,
            use=function() if options.online() then used=used+1;return true end end,
            append=function(lines) lines[#lines+1]='stashv-use 1 id' end,
        }
    end}
    assert(loadstring(wiring))()
    stash_view.start()
    assert(created==0 and not stash_view.focus())
    flags['stash-view.flag']='ZM_STASH_USE_1\n'
    stash_view.start()
    assert(created==0)
    flags['replica.txt'],flags['link.txt']='client','online'
    stash_view.start()
    assert(created==1 and stash_view.focus()=='stash')
    stash_view.update('complete scene')
    local lines={'generation header'}
    stash_view.append(lines)
    assert(lines[2]=='stashv-use 1 id')
    lines={string.rep('x',4091)}
    stash_view.append(lines)
    assert(#lines==1)

    key_bindings={kUSE=1}
    function dik_to_bind(key) return key end
    function record(message) last=message end
    function target() return peer_target end
    function offer() last='peer' end
    function loot_nearest() last='corpse' end
    local use=assert(loadstring(dispatch))()
    native_target,peer_target,nearest_body=true,true,true
    use(1,false);assert(last=='native target' and used==0)
    native_target=nil
    use(1,false);assert(last=='peer' and used==0)
    peer_target=nil
    use(1,false);assert(last=='corpse' and used==0)
    nearest_body=nil
    use(1,true);assert(last=='no target' and used==0)
    use(1,false);assert(used==1)
    flags['link.txt']=nil
    clock=111
    stash_view.tick()
    assert(resets==1 and not stash_view.focus())
    return true
  `);
  assert.equal(result,true);
});
