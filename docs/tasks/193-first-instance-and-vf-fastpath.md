# Task 193 · Storage-backed first instance and repeat fast paths

Base is `1790264`. Depends on [Task 190](190-browser-host-ipc-overhaul.md),
[Task 191](191-core-js-wasm-hotloops.md), [Task 192](192-browser-unpaced-throughput.md),
[ADR 015](../adr/015-validated-rust-draw-runs.md) and
[ADR 016](../adr/016-two-stage-draw-runs.md).

BrowserHost owns per-turn default-buffer observation, storage execution
and direct repeat staging. JS owns the repeat validation and anchor.
The Node wrapper and DawnHost own native variant admission, storage
submission and draw execution. Benchmark tooling and host fixtures own
the acceptance evidence. No public operation, GL error order or ABI change.

The [specification map](../spec-map.md#transfer-of-an-offscreencanvas-rendering-result)
governs discard after composition, not after submission. Retain the
same attachments until a visible compositor swap, and drop color,
depth and stencil together. GLES 2.0.25 §§2.6, 2.10 and 3.5 require
unchanged primitive assembly and draw-time uniform values. Each host
consumes its inputs synchronously and preserves draw, upload and
render-target ordering. Storage indexing is private to the translated
vertex shader. It must not change observable pixels.

## Acceptance

1. Build pinned native artifacts and run the Aquarium 500/20K exact
   pixel gate on Apple M6 Metal against Base ordinary and auto across
   Browser JS, Browser Rust/Wasm and Node Dawn before timing. Any
   difference keeps implicit-gradient storage execution opt-in.
2. Exercise per-turn reset, repeat staging, storage boundaries, and
   invalidation in deterministic tests. Run doctor, check, ci:check,
   rustfmt, workspace tests, the ABI check and actual Wasm. Run Node
   parity and the full one-worker Chrome suite under the GPU lock.
3. Compare Base and Task across the eight frozen scenes and both browser
   pacing lanes, with timer-paced and unpaced Node controls, in three
   rotations of 30 warmup and 120 timed frames. Audit exact raw RGBA
   and six cubemap faces, and measure the Interactive Cubes policy
   crossover on all three routes.
4. Keep receipts at `artifacts/browser-sync/task-193/`. Push the task branch
   and leave the PR unmerged after Linux `ci/required` passes.

## Early Metal gate

Default-policy candidate rejected before timing. On macOS 27.2.1
(26B131), Apple M6 Metal, Chrome 158.0.8127.108 and pinned Node Dawn,
Aquarium 20K had **1 changed pixel / 0 pixels with RGB delta above 2 /
1 maximum channel delta** on every route, against both Base ordinary
and Base auto. Pixel (994, 375) changed from RGBA (129, 100, 96, 255)
to (128, 100, 96, 255) in each raw PNG. The candidate issued 19,912
Browser JS, 19,996 Browser Wasm and 19,981 Dawn separate storage draws
out of 20,110 physical draws per route. Slot-0 binds fell from 20,110
to 215, 131 and 146, respectively. Aquarium 500 was byte-exact,
but default auto did not admit storage below the 1,024-draw window.
Raw evidence is in `pixel-gate/`, including `comparison.json`.

The packed V row is 192 bytes. All 20,110 rows would require
3,861,120 bytes (3.68 MiB), versus 5,148,160 bytes at 256-byte UBO
stride for the same number of rows. A 256 KiB page holds 1,365 rows,
so 15 pages hold them before per-streak alignment and fragmentation.
Actual Browser staging used 3,823,104 and 3,839,232 payload bytes
(JS and Wasm). Keep the 16 retained pages and ordered ordinary fallback
when the cap is reached. Dawn can submit encoded storage before
restaging a remaining suffix.

Default auto therefore retains ordinary uniform draws on implicit
gradients on all three routes. The existing gradient opt-in still
fuses by default. To probe separate storage draws, set
`allowImplicitGradientDrawRuns: true` and
`separateImplicitGradientDrawRuns: true` together. Neither option
bypasses ordinary policy, missing metadata or variant certification.

## Execution and regressions

- A synchronous default-target operation may poll a pending DOM
  publication once until the microtask reset. Publication, a resize
  record and default reset invalidate the verdict immediately. The
  next turn can observe an expired swapchain texture and clear all
  default attachments. Transferred OffscreenCanvas keeps its own
  usability probe and per-turn verdict.
- The JS core still proves the repeat and owns the anchor. BrowserHost
  can use live V/F bytes while that proof, the target, the pass and the
  write epoch match. An ordinary repeat stages directly into the arena,
  including at page rollover. A V+F repeat copies both blocks straight
  into the pending slab. Constant-F runs reject dirty F, and ordinary
  repeats do not suppress run discovery. A later dirty-V range cannot
  restage stale combined F from the original anchor.
- The initial Wasm replay reused one row buffer and one draw template.
  The review follow-up removes that intermediate row buffer. A
  regression proved that a covering vertex prefix could leave a deferred ordinary range that
  the next slab row overwrote. Flush that range before staging the
  next row. This fix is included in the measured build. The earlier
  partial run is retained as `campaign-preflight/` and is not used
  for reported timings.
- Mocks verify the DOM call count and next-turn color/depth/stencil
  reset, byte ownership, dirty F, arena rollover, resize/loss/epoch
  misses, chunk-first-instance reset and the 16-page Browser fallback.
  Dawn's real indexed test stages 2,176 separate draws in 4,456,448
  storage bytes over two submissions. All final pixels are green,
  proving the suffix used its own V row and rebound the preserved F row.

## Verification

- Locked Mini `pnpm run doctor`, `pnpm check` (606 TypeScript and
  124 native Rust unit tests), `pnpm ci:check`,
  `cargo fmt --all -- --check`, `cargo test --workspace --locked`,
  `node tools/rust.mjs abi`, and `pnpm rust:test:wasm` (113 actual
  Wasm tests) passed. The compiler and Wasm hash pairs match Base.
- The pinned native build and shared-lock Node parity and first-instance
  probes passed. Chrome passed all 273 tests with one worker, including
  original CTS regression coverage and the expanded implicit-LOD
  resource-ordering case on both browser cores. The 21-file original
  selection passed 2,433 assertions per route, plus its separate
  shared-buffer case. Receipts are
  `checks/`, `parity.json`, `first-instance-native.json`,
  `chrome-results.json` and `cts/`.

## Hardware protocol

Apple M6 Mac mini, macOS 27.2.1 (26B131), headless installed Chrome
158.0.8127.108 (WebGPU Apple metal-3, no fallback), Node 24.14.0
(ABI 137), Rust 1.94.1 and Three.js r162. Dawn and ANGLE use Chromium
`77a6c69`, Dawn `922930e` and ANGLE `d1c0f87` on Metal. The campaign
records source and binary hashes. Each cell starts a fresh process and
each Chrome cell uses an isolated profile. All measurements share the
Mini GPU lock.

The three rotating rounds use 30 warmup and 120 timed frames per cell
with fixed seed, fixture pose, assets and draw counts. Each pooled
lane reports 360 samples. Browser rAF is the compositor-paced
control. Browser unpaced yields a MessageChannel task between frames.
Node has no rAF. Its paired paced control uses a 60 Hz timer with
missed ticks skipped, and its unpaced control runs back to back.
The two Node controls use the same scenes and completion rule.

CPU latency includes the scene update, API calls, validation, staging
and host encoding/submission through explicit `gl.flush()`.
Completed latency extends through a covering WebGPU queue fence or
`gl.finish()`. Timings exclude startup, warmup, interframe pacing
waits and pixel readback. Duty cycle and effective completed frames/s
include interframe gaps and are not utilization or displayed FPS.
The frozen default is `auto` throughout, except for the separately
labeled Interactive Cubes policy crossover. Draw and upload counters
are collected on separate, untimed frames.

## Apple M6 results

The final build passed **174 exact raw RGBA comparisons** (0 changed
pixels / 0 with RGB delta above 2 / 0 maximum channel delta). The audit
compares Base against Task for every route and pace, both paces within
each build, and both Interactive Cubes policies. Each cubemap
comparison includes all six face images. Default Aquarium 20K remained
at 20,110 physical indexed draws on all three Refral routes.

The 402 timed cells produced 48,240 samples. The table gives
Task / Base ratios of pooled CPU and completed p50. Below 1 is faster.
The crossover shows CPU p50/p95 · completed p50/p95 in milliseconds.

| Scene | JS rAF | JS unpaced | Wasm rAF | Wasm unpaced | Dawn 60 Hz | Dawn unpaced |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Animometer 20K | 0.989 / 0.996 | 1.020 / 1.018 | 0.978 / 0.984 | 1.003 / 1.007 | 0.989 / 0.992 | 0.919 / 0.923 |
| Attrib-256 | 0.983 / 0.986 | 1.091 / 1.014 | 0.932 / 0.967 | 1.050 / 1.008 | 0.693 / 0.891 | 0.718 / 0.830 |
| Aquarium 500 | 0.959 / 0.981 | 0.934 / 0.974 | 1.166 / 1.063 | 1.461 / 1.214 | 0.956 / 0.970 | 0.961 / 0.969 |
| Aquarium 20K | 0.857 / 0.918 | 0.866 / 0.927 | 1.184 / 1.107 | 1.183 / 1.111 | 0.975 / 0.979 | 0.961 / 0.964 |
| Dynamic Cubemap | 0.961 / 0.964 | 0.928 / 0.952 | 1.050 / 1.058 | 0.848 / 0.912 | 0.968 / 0.971 | 0.967 / 0.970 |
| Suzanne 3000 | 1.036 / 1.025 | 0.996 / 1.005 | 1.032 / 1.014 | 1.007 / 0.954 | 1.031 / 1.015 | 0.998 / 1.032 |
| Interactive Cubes | 0.968 / 0.994 | 0.873 / 0.910 | 0.998 / 0.999 | 1.010 / 1.008 | 0.980 / 0.981 | 0.981 / 0.981 |
| Shapes Four | 1.049 / 1.034 | 0.982 / 0.944 | 0.970 / 0.958 | 1.000 / 1.015 | 1.037 / 1.027 | 0.989 / 0.990 |

| Interactive Cubes | Auto | Auto-two-stage | CPU / completed p50 ratio | Physical draws |
| --- | ---: | ---: | ---: | ---: |
| JS rAF | 3.925/6.675 · 6.850/9.950 | 5.480/6.835 · 6.615/7.985 | 1.396 / 0.966 | 2000 → 4 |
| JS unpaced | 1.475/1.570 · 2.895/3.150 | 1.135/1.190 · 1.560/1.755 | 0.769 / 0.539 | 2000 → 4 |
| Wasm rAF | 4.325/4.895 · 6.835/7.685 | 5.195/7.915 · 6.285/8.995 | 1.201 / 0.920 | 2000 → 4 |
| Wasm unpaced | 2.100/2.205 · 3.675/3.855 | 1.730/1.965 · 2.295/2.555 | 0.824 / 0.624 | 2000 → 4 |
| Dawn 60 Hz | 5.711/9.265 · 6.658/10.285 | 6.537/7.873 · 7.313/8.663 | 1.145 / 1.098 | 2000 → 4 |
| Dawn unpaced | 2.246/2.329 · 2.800/2.939 | 1.542/1.621 · 1.944/2.035 | 0.687 / 0.694 | 2000 → 4 |

Interactive Cubes `auto-two-stage` won both unpaced medians on all
three routes. CPU p50 fell 23% (JS), 18% (Wasm), and 31% (Dawn).
Completed p50 fell 46%, 38%, and 31%, respectively. Both browser
rAF CPU medians and both Node 60 Hz medians instead increased.
The decision remains pacing-dependent despite the reduction from
2,000 physical draws to four. This does not change the default policy.

On Aquarium 20K, JS CPU p50 improved 13–14% and completed p50 improved
7–8%, but Wasm CPU p50 regressed 18% and completion regressed 11%
at both paces. Aquarium 500 Wasm CPU p50 also rose, from 0.575 to
0.840 ms unpaced. Treat ordinary slab replay as a follow-up
profiling target. The whole-path measurements do not isolate the
extra scratch copy from other host work. The default pixel guard
remained active throughout.

Full Base/Task and native controls, p50/p95, per-round results and
wall/duty-cycle/throughput data are in `campaign/timing.json` and
`campaign/ratios.json`. `frames/` and `pixels/` preserve every
sample and audit. `pixel-comparison.json`, `draw-counts.json`,
`ipc-audit.json`, `runtime.patch`, and `environment.json` record
the compared bytes, counters and measured build. Chrome timer steps
were 0.005–0.010 ms and Node 0.000041–0.000875 ms. No A/A lane was
collected, so small deltas are not evidence of a speedup.

## Reproduction

Use the locked Mini tools and a clean Base checkout at `1790264`.
Both worktrees need the pinned compiler, Wasm module, external
benchmarks, Three.js fixtures and native artifacts. Rebuild the Task
addon and Node bundle with `pnpm native:build`. The Rust sources and
Wasm ABI did not change, so the exact pinned Base Wasm is reused.
The full Chrome suite also needs the pinned `third_party/` sources
and `artifacts/fixtures/`.

```sh
out=artifacts/browser-sync/task-193
python3 tools/native-gpu-lock.py benchmarks/browser-sync/first-instance-comparison.mjs \
  "$BASE_WORKTREE" "$out/campaign"
python3 tools/native-gpu-lock.py packages/node/parity-probe.mjs "$out/parity.json"
python3 tools/native-gpu-lock.py packages/node/first-instance-probe.mjs "$out/first-instance-native.json"
python3 tools/native-gpu-lock.py node_modules/@playwright/test/cli.js test \
  --workers=1 --output "$out/playwright"
```

The early gate receipts include the command runner in `pixel-gate.mjs`
and the three policies/builds in each cell name. It was run with the
pre-gate candidate where the separate path was enabled under auto.
The final timed driver keeps both gradient opt-ins off.

## Review follow-up · Wasm ordinary slab replay

PR #175 identified a scalar copy of each decoded uniform row followed
by a second copy into the arena. BrowserHost owns the fix and the
targeted staging regression. Reuse the slab's synchronous row views
and the bound ordinary pass once the first ordinary draw establishes
its identity. Flush an earlier deferred range before the next row's
uniforms, and keep borrowed bytes out of pending host state. This
does not change WebGL validation, storage admission or the ABI.

The focused acceptance uses the same pinned Mini, Base `1790264`,
and three rotating 30-warmup/120-sample runs for Aquarium 500 and
20K on JS/Wasm, rAF/unpaced. Compare raw RGBA before timing and run
`pnpm check`, `pnpm ci:check` and the full one-worker Chrome suite.

The fixed replay passes each row view directly into `UniformArena` or
the V+F staging slab. It reuses one draw template and drops its borrowed
vertex view at callback exit. Ordinary replay uses the same bound-pass
emitter as the JS repeat hook once the first row establishes a pass
anchor. The indexed mock verifies one setup for four draws. The range
and V+F mocks verify flush order and consumption before return.

The focused run covered 48 timed cells and 5,760 frames, with the
same clocks and hardware as above. All 16 raw RGBA comparisons
passed **0 changed pixels / 0 pixels with RGB delta above 2 /
0 maximum channel delta**. The table gives pooled CPU p50/p95 ·
completed p50/p95 in ms per frame. The full eight-scene table above
describes the earlier PR head and is not overwritten by these results.

| Scene | Core | Pace | Base `1790264` | Fixed task |
| --- | --- | --- | ---: | ---: |
| Aquarium 500 | JS | rAF | 2.855/3.810 · 5.530/6.880 | 3.130/3.890 · 5.895/7.030 |
| Aquarium 500 | JS | Unpaced | 0.455/0.540 · 1.160/1.425 | 0.425/0.505 · 1.130/1.350 |
| Aquarium 500 | Wasm | rAF | 3.365/4.195 · 5.945/6.965 | 3.415/4.530 · 5.970/7.510 |
| Aquarium 500 | Wasm | Unpaced | 0.580/0.705 · 1.315/1.845 | 0.575/0.720 · 1.315/1.740 |
| Aquarium 20K | JS | rAF | 8.175/8.365 · 15.805/17.000 | 6.995/7.155 · 14.610/16.115 |
| Aquarium 20K | JS | Unpaced | 8.135/8.290 · 15.690/17.170 | 7.040/7.215 · 14.495/16.055 |
| Aquarium 20K | Wasm | rAF | 8.525/8.695 · 16.240/17.550 | 8.190/8.410 · 15.860/17.680 |
| Aquarium 20K | Wasm | Unpaced | 8.590/8.910 · 16.365/17.695 | 8.210/8.395 · 15.880/17.510 |

The earlier 18% Wasm CPU p50 regression on Aquarium 20K reversed
to a 3.9% rAF and 4.4% unpaced improvement against freshly paired
Base. Aquarium 500 Wasm unpaced returned from 0.840 to 0.575 ms
CPU p50, with Base at 0.580 ms. Aquarium 500 Wasm rAF medians are
close to Base (+1.5% CPU, +0.4% completed), but p95 is still around
8% higher in both clocks. JS Aquarium 500 rAF also has a higher
CPU median (+9.6%) in this run, while its unpaced CPU median improved
6.6%. No A/A lane was collected. These results resolve the large
Wasm median regressions, not every small-scene pacing or tail delta.
The default implicit-gradient pixel gate is unchanged.

`pnpm check` (608 TypeScript and 124 Rust tests), `pnpm ci:check`
and all 273 Chrome Playwright tests passed. The pinned compiler,
Wasm module and native artifacts were unchanged in this follow-up.

```sh
out=artifacts/browser-sync/task-193/slab-replay
python3 tools/native-gpu-lock.py benchmarks/browser-sync/first-instance-comparison.mjs \
  "$BASE_WORKTREE" "$out/paired" --aquarium-browser-only
python3 tools/native-gpu-lock.py node_modules/@playwright/test/cli.js test \
  --workers=1 --output "$out/playwright"
```

Receipts are under `artifacts/browser-sync/task-193/slab-replay/`.
`paired/` contains per-frame timings, raw PNGs, exact comparisons and
the measured runtime diff. `checks/` holds the portable and Chrome logs.
