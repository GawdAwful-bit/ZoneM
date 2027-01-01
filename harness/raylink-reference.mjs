// Run only pinned Lua examples against their upstream stubs. No checkout, native modules or live game.
import { execFileSync } from 'node:child_process';
import { Lua } from 'wasmoon-lua5.1';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const revision = 'c9c61d5da95403c2a9bdbfd4dfda8375f65ab20a';
const suites = new Map([['srv_levels_brain',49],['srv_levels',17],['srv_dedicated',85],['srv_far_levels',37]]);
export async function referenceTrial(repo, suite = 'srv_levels_brain') {
  if (!suites.has(suite)) throw Error('Unknown reference suite');
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding:'utf8',
    windowsHide:true, maxBuffer:2**21, env:{...process.env,GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1'} });
  if (git('rev-parse','--verify',revision+'^{commit}').trim() !== revision) throw Error('Expected the pinned RayLink-Coop snapshot');
  const test = 'tests/lua/test_' + suite + '.lua';
  const files = new Set(git('ls-tree','-r','--name-only',revision,'tests/lua/support','gamedata/scripts','gamedata_gamma/scripts','tools/sets.txt',test)
    .split('\n').filter(p => /^(tests\/lua\/(support\/(stubs\.d\/)?)?[\w-]+\.lua|tools\/sets\.txt|gamedata(_gamma)?\/scripts\/[\w-]+\.script)$/.test(p)));
  const sources = new Map();
  const read = p => {
    if (!files.has(p)) return;
    if (!sources.has(p)) sources.set(p,git('cat-file','blob',revision+':'+p));
    return sources.get(p);
  };
  const vm = await Lua.create();
  const lines = [];
  try {
    vm.ctx.stubs = [...files].filter(n=>n.startsWith('tests/lua/support/stubs.d/'))
      .map(n=>n.split('/').at(-1)).sort().join('\n');
    vm.ctx.variant = suite === 'srv_far_levels' ? 'gamma' : 'anomaly';
    vm.ctx.blob = read;
    vm.ctx.capture = line => lines.push(line);
    await vm.doString(String.raw`
      local get, emit = blob, capture
      debug = {getupvalue=debug.getupvalue, getinfo=debug.getinfo}
      blob, capture, package, require, module, loadlib = nil,nil,nil,nil,nil,nil
      os = {time=os.time,date=os.date,clock=os.clock,exit=function(code) assert(code==0) end, getenv=function(key) if key == "COOP_LUA_VARIANT" then return variant end end}
      io = {open=function(name,mode)
        assert(mode=="r" or mode=="rb")
        local body=get((name:gsub("\\","/")))
        if not body then return nil end
        return { close=function() end, read=function(_,fmt) assert(fmt=="*a") return body end }
      end}
      -- Only the static stub listing is available, with no operating system access.
      function io.popen(request)
        assert(request:gsub("\\","/")=="dir /b /on tests/lua/support/stubs.d/*.lua 2>nul", request)
        return { lines=function() return stubs:gmatch("[^\n]+") end, close=function() end }
      end
      function print(s) emit(tostring(s)) end
      function loadfile(name) return loadstring(assert(get(name), name), "@"..name) end
      function dofile(name) return assert(loadfile(name))() end
    `);
    await vm.doString(read(test));
    const summary = /^(\d+) passed, (\d+) failed$/.exec(lines.at(-1));
    const passed=Number(summary?.[1]), failed=Number(summary?.[2]);
    if (!Number.isSafeInteger(passed) || passed !== suites.get(suite) || failed !== 0 ||
        lines.at(-1) !== passed + ' passed, 0 failed')
      throw Error('Reference did not pass: '+lines.filter(x=>x.includes('FAIL')).join(', ')+' '+lines.at(-1));
    return {suite,passed,failed,revision,sources:[...sources.keys()]};
  } finally { vm.global.close(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  for (const suite of process.argv[3] ? [process.argv[3]] : suites.keys())
    console.log(JSON.stringify(await referenceTrial(process.argv[2] ?? '.local/raylua417',suite)));
