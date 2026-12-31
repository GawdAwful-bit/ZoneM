import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyzeCapture, analyzePresentMon, observeProcess } from '../native/graphics-probe.mjs';

const cli = fileURLToPath(new URL('../native/graphics-probe.mjs', import.meta.url));
const pid = 1042;
const capture = {
  schema: 1,
  pid,
  executable: 'Monolith, DX11.exe',
  startedAt: '2026-12-31T16:00:00.000Z',
  state: 'complete',
  samples: [
    { qpcBegin: '9007199254740993', qpcEnd: '9007199254741093', modules: ['DXGI.dll', 'user32.dll'],
      gpuEnginePercent: null, hasMainWindow: true },
    { qpcBegin: '9007199254741193', qpcEnd: '9007199254741293', modules: ['C:\\Windows\\D3D11.dll', 'DXGI.dll'],
      gpuEnginePercent: [0, 32.5], hasMainWindow: false },
    { qpcBegin: '9007199254741393', qpcEnd: '9007199254741493', modules: null,
      gpuEnginePercent: [], hasMainWindow: null },
  ],
};
const trace = `\uFEFFApplication,ProcessID,CPUStartQPC,SwapChainAddress,PresentRuntime\r
"Monolith, DX11.exe",${pid},9007199254740992,0x1,DXGI\r
"monolith, DX11.exe",${pid},9007199254740993,0x000A,DXGI\r
"Monolith, DX11.exe",${pid},9007199254741393,0xa,DXGI\r
"Monolith, DX11.exe",${pid},9007199254741493,0xB,D3D9\r
"Monolith, DX11.exe",${pid},9007199254741494,0xC,DXGI\r
"Monolith, DX11.exe",75,9007199254741393,0xF,DXGI\r
"Another ""Game"", DX11.exe",${pid},9007199254741393,0xFA,DXGI\r
`;

test('runtime samples report graphics evidence and missing telemetry separately', () => {
  const result = analyzeCapture(capture);
  assert.deepEqual(result.modules, { sampled: 2, graphicsDlls: ['d3d11.dll', 'dxgi.dll'] });
  assert.deepEqual(result.gpu, { sampled: 2, activeSamples: 1, maximumEnginePercent: 32.5 });
  assert.deepEqual(result.mainWindow, { sampled: 2, observedSamples: 1 });
  assert.deepEqual(result.window, { qpcBegin: '9007199254740993', qpcEnd: '9007199254741493' });
  assert.equal(result.identity.executable, 'monolith, dx11.exe');
  assert.throws(() => analyzeCapture({ ...capture, samples: [...capture.samples].reverse() }), /backwards/);
  assert.throws(() => analyzeCapture({ ...capture, samples: [] }), /metadata/);
});

test('matched presentation records use process identity and exact QPC bounds', () => {
  const result = analyzePresentMon(trace, analyzeCapture(capture));
  assert.deepEqual(result, { matched: 3, outsideWindow: 2, otherExecutables: 1,
    swapChains: 2, runtimes: ['D3D9', 'DXGI'] });
  assert.throws(() => analyzePresentMon(trace.replace('CPUStartQPC', 'CPUStartTime'), analyzeCapture(capture)), /--qpc_time/);
  assert.throws(() => analyzePresentMon(trace + '"truncated', analyzeCapture(capture)), /quoted/);
  assert.throws(() => analyzePresentMon(trace, analyzeCapture({ ...capture, state: 'pid-reused', samples: [] })), /window/);
});

test('offline CLI can replay a Windows capture and ingest a closed PresentMon CSV', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-native-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const input = join(root, 'capture.json');
  const csv = join(root, 'presentmon.csv');
  writeFileSync(input, JSON.stringify({ capture }));
  writeFileSync(csv, trace, 'utf16le');
  const result = JSON.parse(execFileSync(process.execPath, [cli, '--replay', input, '--presentmon', csv], { encoding: 'utf8' }));
  assert.equal(result.presentMon.matched, 3);
  assert.equal(result.conclusion, 'graphics-or-window-evidence-observed');

  writeFileSync(input, JSON.stringify({ ...capture, state: 'process-exited', samples: [] }));
  const incomplete = JSON.parse(execFileSync(process.execPath, [cli, '--replay', input], { encoding: 'utf8' }));
  assert.equal(incomplete.observation.state, 'process-exited');
  assert.equal(incomplete.observation.modules.sampled, 0);
  assert.equal(incomplete.observation.gpu.maximumEnginePercent, null);
  assert.equal(incomplete.conclusion, 'no-positive-evidence-in-this-window');
});

test('Windows sampler observes an explicitly selected Node process without launching a game',
  { skip: process.platform !== 'win32' || process.arch !== 'x64', timeout: 15000 }, async (t) => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { windowsHide: true, stdio: 'ignore' });
    const exited = once(child, 'close');
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited;
    });
    await once(child, 'spawn');
    let observed;
    try {
      observed = await observeProcess(child.pid, { samples: 1, intervalMs: 250 });
    } catch (error) {
      if (error.cause?.code === 'ENOENT' || /PSSecurityException|running scripts is disabled|not digitally signed/.test(error.stderr ?? '')) {
        t.skip('The host does not allow the PowerShell 7 file sampler.');
        return;
      }
      throw error;
    }
    const result = analyzeCapture(observed);
    assert.equal(result.identity.pid, child.pid);
    assert.equal(result.identity.executable, 'node.exe');
    assert.equal(result.state, 'complete');
    assert.equal(result.modules.sampled, 1);
  });
