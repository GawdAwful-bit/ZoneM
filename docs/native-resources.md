# Windows resource preflight for native trials

Use the preflight before provisioning disposable worker and client roots. It returns a local JSON snapshot of Windows commit headroom, available physical RAM, and free space on the system, effective temporary, and test volumes. It reads counters and volume metadata and never starts, stops, or enumerates games. The test path can be a planned directory. The tool checks its nearest existing parent without creating anything.

```powershell
$env:TEMP = 'E:\ZoneM\.local\temp98'
$env:TMP = $env:TEMP
node harness/native-resources.mjs --test-root E:\ZoneM\.local\trial98 --workers 2 --clients 2 --test-write-gib 30
```

Use an existing local TEMP directory and run the command from the same shell that will run the trial. Counts describe **additional** concurrent processes. Already-running processes are reflected in the operating system's current resource usage. `--test-write-gib` is the total additional allocation expected on the test drive, including copied assets, logs and checkpoints. It defaults to zero, since hard-linked archive reuse and full copies have different costs. ZoneM tries to hard-link large archives and copies them if a link cannot be created. [Worker provisioning](../dedicated/worker.mjs)

`fits` is true when every measured resource meets its estimate. Each check reports `availableBytes`, `requiredBytes`, and `shortfallBytes`. The normal command exits successfully after reporting a shortage. Add `--require-headroom` to return exit code 1 for a valid report with a shortage. Invalid input or a failed measurement returns exit code 2. The sampler invokes the built-in Windows PowerShell without a window or profile, with a 25-second timeout and bounded output.

## Planning assumptions

These values are initial planning estimates. Set the per-process budgets using measurements from the intended build, map and workload. All sizes are GiB, where 1 GiB is 1,073,741,824 bytes.

| Option | Default | What it budgets |
| --- | ---: | --- |
| `--workers`, `--clients` | 1, 0 | Additional native processes, up to 64 of each |
| `--worker-commit-gib`, `--client-commit-gib` | 4, 5 | Incremental commit charge per new process |
| `--worker-ram-gib`, `--client-ram-gib` | 3, 4 | Incremental resident memory per new process |
| `--commit-reserve-gib`, `--ram-reserve-gib` | 4, 2 | Headroom above the estimated process demand |
| `--system-free-gib`, `--temp-free-gib`, `--test-free-gib` | 12, 3, 5 | Disk free-space floors after budgeted writes |
| `--pagefile-growth-gib` | 8 | Additional space reserved on the Windows system volume for possible page-file growth |
| `--temp-write-gib`, `--test-write-gib` | 0, 0 | Additional allocations on the temporary and test volumes |

Commit headroom is the current `CommitLimit` minus `CommittedBytes`, floored at zero. The RAM check uses `AvailableBytes` independently. The page-file disk allowance protects free space and is never added to current commit headroom. When roles share a Windows volume, planned allocations add together while the highest free-space floor applies once. If Windows and TEMP are on different volumes, moving temporary work to E: leaves the C: page-file allowance and reserve in the report. The tool does not read page-file placement or predict when Windows will resize one. Its page-file allowance is a planning assumption for the system volume.

For an already-authorized disposable baseline process, repeat `--sample-pid` for up to 16 explicit PIDs. A sample returns current private bytes, current working set, and peak working set since that process started. Use several samples across boot, map loading and save/reload to inform a conservative commit budget. Private bytes are a process-level input and Windows aggregate commit remains the capacity check. Missing or exited processes are reported as `unavailable`. Process samples never change the plan automatically.

```powershell
node harness/native-resources.mjs --test-root E:\ZoneM\.local\trial98 --workers 0 --clients 0 --sample-pid 1234
```

## Reference decisions and verification

- Vanilla CoP PvP's `IsOutOfVirtualMemory` checks `GlobalMemoryStatusEx` before startup and compares historical minimums. This tool separately budgets current commit headroom and available RAM for a planned set of 64-bit processes. [CoP startup check](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrEngine/x_ray.cpp#L596-L635)
- xrRazom's `out_of_memory_handler` logs process heap and allocator details when an allocation fails. Pinned Monolith retains a similar diagnostic. Those paths remain useful for failure analysis. The preflight instead samples Windows-wide counters before provisioning and uses private bytes and working set as optional measurements for setting the budgets. [xrRazom out-of-memory handler](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrCore/xrDebugNew.cpp#L601-L627) · [Pinned Monolith handler](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrCore/xrDebugNew.cpp#L509-L536)

Run `node --test test/native-resources.test.mjs` for the synthetic inputs. Set `ZONEM_NATIVE_RESOURCES_LIVE_TEST=1` in a Windows test shell to also validate the OS sampler against the test process itself. All four focused tests passed with that option. A read-only two-worker, two-client sample reported 7.73 GiB of available commit, 0.97 GiB of available RAM, and 0.26 GiB free on C:. E: held both TEMP and the test path. No native game trial was launched, so the defaults remain planning estimates. Volume measurements represent free space on the local fixed volume. Per-user quotas and resource changes after sampling can affect actual capacity.

On Windows, all four tests passed with the optional live sampler enabled. During concurrent local trials, the sampler reported 4.40 GiB of commit headroom and 1.59 GiB of available RAM. It marked the host below the configured reserve. No launch or machine-wide change was made by the sampler.
