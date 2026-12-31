import { spawn } from 'node:child_process';
import { createReadStream, existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { summarizeNativeUsage } from './native-usage.mjs';

// PowerShell -File does not accept a list of roots on every supported host.
// Pass the list as data. No paths or other user input become PowerShell code.
const command = '& $env:ZM_USAGE_SCRIPT -Roots (ConvertFrom-Json -InputObject $env:ZM_USAGE_ROOTS) ' +
  '-Report $env:ZM_USAGE_TRACE -Seconds $env:ZM_USAGE_LIMIT -Interval 3 -StopOnReport $env:ZM_USAGE_STOP -ParentPid $env:ZM_USAGE_PARENT';

export function sampleMixedUsage({ roots, report, seconds }) {
  if (!Array.isArray(roots) || roots.length < 2 || roots.length > 4 ||
      !Number.isInteger(seconds) || seconds < 30 || seconds > 28800) throw Error('Invalid native sampling plan');
  const paths = roots.map(path => resolve(path));
  if (new Set(paths.map(x => x.toLowerCase())).size !== paths.length) throw Error('Duplicate sampling root');
  const output = join(report, 'mixed-native.ndjson');
  const stopFile = join(report, 'mixed-native.stop');
  if (existsSync(output) || existsSync(stopFile)) throw Error('Mixed native trace already exists');
  const sampler = spawn('pwsh.exe', ['-NoProfile','-NonInteractive','-Command',command], {
    windowsHide:true, stdio:'ignore', env:{ ...process.env,
      ZM_USAGE_SCRIPT:fileURLToPath(new URL('./native-usage.ps1',import.meta.url)),
      ZM_USAGE_ROOTS:JSON.stringify(paths), ZM_USAGE_TRACE:output, ZM_USAGE_STOP:stopFile,
      ZM_USAGE_LIMIT:String(seconds+240), ZM_USAGE_PARENT:String(process.pid) }
  });
  const exited = new Promise(resolve => {
    sampler.once('error',()=>resolve(false));
    sampler.once('close',code=>resolve(code===0));
  });
  return async () => {
    // Only this spawned monitoring process belongs to this helper.
    const timer = setTimeout(()=>sampler.kill(),10000);
    try {
      writeFileSync(stopFile,'done\n',{flag:'wx'});
      if (!(await exited)) throw Error('Native sampling failed');
      const trace = createInterface({input:createReadStream(output),crlfDelay:Infinity});
      return await summarizeNativeUsage(trace);
    } finally {
      clearTimeout(timer);
      if (sampler.exitCode === null && sampler.pid) sampler.kill();
    }
  };
}
