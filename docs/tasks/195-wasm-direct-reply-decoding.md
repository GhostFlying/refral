# Task 195 · Browser Wasm direct reply decoding

Base `852cada`. Depends on [Task 191](191-core-js-wasm-hotloops.md),
[Task 192](192-browser-unpaced-throughput.md), [Task 194](194-browser-chunked-submit.md),
and [ADR 015](../adr/015-validated-rust-draw-runs.md).

The Wasm adapter and transport own reply decoding, the optional larger input slab and
fixed float setters. BrowserHost owns synchronous staging and dropping borrowed
anchors. The [specification map](../spec-map.md#pr1-behavior-mapping)
still governs ownership, stale locations, null calls, validation, and column order.
This task changes transport and staging only. JS semantics and the native ABI are unchanged.

1. Negotiate fixed local list records and 512 KiB input storage, retaining full
   handles for foreign locations and the legacy ABI7 wire format.
2. Decode aligned replies in place for the synchronous BrowserHost and dispatch
   referenced exact repeats without allocating a draw snapshot.
3. Verify rebuilt and Base modules with the same adapter, run portable checks,
   the locked Chrome suite and the three-round Base/Task campaign, with exact
   raw RGBA and transport counts. Store receipts in `artifacts/browser-sync/task-195/`.
4. Open the task PR, verify Linux `ci/required`, and leave it unmerged.

Acceptance commands include `pnpm rust:build`, `pnpm rust:test:wasm`,
`cargo fmt --all -- --check`, `cargo test --workspace --locked`,
`node tools/rust.mjs abi`, `pnpm run doctor`, `pnpm check` and `pnpm ci:check`.
The GPU suite and campaign run through `python3 tools/native-gpu-lock.py`.

## Transport and verification

The 512 KiB slab and fixed vec3, vec4, mat3 and mat4 records share a new
optional capability in batch v1. Local records omit the owner and implicit
length/transpose, but preserve generation to reject stale locations.
Without the bit, the adapter keeps 128 KiB and the old opcodes. Rust output
is a growable buffer with the existing kind-6 per-run limits. Aligned reads
use native typed words with a little-endian unaligned fallback.

BrowserHost stages borrowed V and F bytes synchronously. Run seeds keep
their own F, and pass and pending-run anchors are dropped on replay exit.
The adapter keeps geometry bytes and resource uploads separately owned.
A reentrant drain, context selection or allocating command preserves any
paused reply first. No draw run, fragment, or range references survive a
drain. No WebGL interface, validation, shader, or native link dependency
changed.

The Apple M6 Mini passed the full installed Chrome suite (277 tests, one
worker). The first run passed 276 tests and exposed a test sized for the
old slab. The final run crosses the negotiated 512 KiB boundary and still
checks ordered readback and synchronous errors. `pnpm rust:test:wasm`
passed 117 tests on both the Task and unmodified Base modules. The suite
covers foreign/stale and null locations, transpose and variable-list
fallbacks, raw float words, nested replay and memory growth, exact-repeat
decline and the range fallback. Both Wasm builds retain ABI7 and have no
imports. The native ABI harness linked both builds with the same
`-lSystem -lc -lm`.

`pnpm run doctor`, `pnpm check` (620 TypeScript and 125 native Rust tests,
plus tooling and support), `pnpm ci:check`, standalone workspace tests,
rustfmt and the ABI check passed. The compiler build was copied from the
pinned cache, so the doctor's missing local emcc notice did not affect
verification.

## Reproduction

In the locked Mini toolchain, use a clean Base worktree at `852cada`. Build
its Wasm separately, and copy the pinned compiler, Node Dawn addon, and
benchmark assets into both worktrees. The full Chrome suite also uses
`third_party/`, `artifacts/fixtures/`, and the trace Wasm in
`artifacts/core-selection/`. Do not hardlink build outputs to the cache.

```sh
out=artifacts/browser-sync/task-195
pnpm rust:build
pnpm rust:test:wasm
REFRAL_WASM_TEST_PATH="file://$BASE_WORKTREE/artifacts/core-wasm/refral_core.wasm" pnpm rust:test:wasm
CI=1 python3 tools/native-gpu-lock.py node_modules/@playwright/test/cli.js test --workers=1 --output "$out/playwright"
python3 tools/native-gpu-lock.py benchmarks/browser-sync/chunked-submit.mjs wasm-reply "$out/campaign" "$BASE_WORKTREE"
```

The campaign rotates lane order over three rounds, with 30 warmup and 120
timed frames per cell and fresh Chrome processes. CPU measures scene/API
work, input preparation/copies, encoding and explicit flush. Completed
extends through a covering WebGPU fence or WebGL finish. Neither is GPU
duration or FPS. Timers exclude pacing, setup, audit counters and
readback. Browser lanes use rAF or an unpaced task yield. The matching
paced Dawn control uses a 60 Hz Node timer, not browser rAF. Interactive
Cubes additionally compares both Wasm revisions under `auto-two-stage`.
Builds, adapters, individual frames, timer steps, draws, drain counts
and raw captures are in `campaign/` and `checks/` under the receipt
directory.

## Off-clock hardware audit

The Mini ran macOS 27.2.1 (26B131), Chrome 158.0.8127.108, Node 24.14.0
and Rust 1.94.1. Chrome WebGPU reported Apple metal-3 (not a fallback
adapter). Chrome native WebGL used ANGLE/Metal, and the pinned Node Dawn
addon used Metal. The compiler and addon fingerprints match between
revisions. `environment.json` records exact binary hashes and Chromium,
Dawn and ANGLE revisions.

All 144 required comparisons had **0 changed pixels / 0 pixels over RGB
delta 2 / 0 maximum channel delta**. This covers Base vs Task per browser
core and pacing lane, Browser JS vs Wasm vs Node Dawn, and Interactive
Cubes policy comparisons, with all eight raw scenes and the six cubemap
faces where applicable. Chrome native WebGL comparisons are separate
differential evidence (22 of 28 non-identical), not a same-route
regression. See `pixel-comparison.json` and
`native-webgl-pixel-comparison.json`.

| Scene | Wasm drains, Base → Task | Wasm input KiB, Base → Task | Wasm reply KiB, Base → Task |
| --- | ---: | ---: | ---: |
| Animometer 20K | 21 → 6 | 2578 → 2578 | 635 → 628 |
| Attrib-256 | 1 → 1 | 9 → 9 | 5 → 5 |
| Aquarium 500 | 3 → 2 | 130 → 113 | 190 → 190 |
| Aquarium 20K | 23 → 6 | 2797 → 2322 | 3927 → 3877 |
| Dynamic Cubemap | 2 → 2 | 71 → 62 | 111 → 111 |
| Suzanne 3000 | 4 → 1 | 464 → 403 | 446 → 444 |
| Interactive Cubes | 4 → 1 | 453 → 406 | 705 → 704 |
| Shapes Four | 1 → 1 | 70 → 65 | 181 → 181 |

Counts cover one frozen audit frame through flush. rAF and unpaced
drain counts agree. Physical rendering draws at the default policy
were unchanged. Interactive Cubes uses 2,000 ordinary draws under
`auto` and four physical draws (1,999 V+F rows) under
`auto-two-stage` on both revisions. The Task sends its 704 KiB reply in
one drain without copying the full reply to JS-owned memory.

## Paired timing

All 300 cells completed (36000 timed frames). Observed timer steps
were 0.005–0.015 ms in Chrome and 0.000041–0.001209 ms in Node.
Each latency cell below is CPU / completed p50 in ms. Ratios divide
Wasm by same-build Browser JS. Full p50/p95, per-round quantiles and
native reference timings are in `timing.json` and `wasm-js-ratios.json`.

### Unpaced

| Scene | Base Wasm | Task Wasm | Task JS | Base Wasm/JS | Task Wasm/JS |
| --- | ---: | ---: | ---: | ---: | ---: |
| Animometer 20K | 3.745 / 4.510 | 3.750 / 4.520 | 3.265 / 4.040 | 1.140 / 1.112 | 1.149 / 1.119 |
| Attrib-256 | 0.100 / 0.650 | 0.095 / 0.640 | 0.130 / 0.740 | 0.870 / 0.942 | 0.731 / 0.865 |
| Aquarium 500 | 0.570 / 1.335 | 0.575 / 1.300 | 0.425 / 1.105 | 1.341 / 1.197 | 1.353 / 1.176 |
| Aquarium 20K | 8.425 / 9.965 | 8.390 / 10.145 | 7.215 / 8.770 | 1.166 / 1.134 | 1.163 / 1.157 |
| Dynamic Cubemap | 0.510 / 1.245 | 0.530 / 1.245 | 0.450 / 1.200 | 1.146 / 1.037 | 1.178 / 1.038 |
| Suzanne 3000 | 1.430 / 2.360 | 1.395 / 2.320 | 1.250 / 2.160 | 1.144 / 1.090 | 1.116 / 1.074 |
| Interactive Cubes | 2.105 / 3.680 | 2.065 / 3.645 | 1.500 / 2.930 | 1.408 / 1.267 | 1.377 / 1.244 |
| Shapes Four | 0.640 / 1.340 | 0.655 / 1.360 | 0.555 / 1.260 | 1.143 / 1.055 | 1.180 / 1.079 |

### rAF

| Scene | Base Wasm | Task Wasm | Task JS | Base Wasm/JS | Task Wasm/JS |
| --- | ---: | ---: | ---: | ---: | ---: |
| Animometer 20K | 5.910 / 6.720 | 5.950 / 6.770 | 5.990 / 6.835 | 0.956 / 0.960 | 0.993 / 0.990 |
| Attrib-256 | 0.370 / 1.540 | 0.370 / 1.525 | 0.295 / 1.450 | 1.298 / 1.088 | 1.254 / 1.052 |
| Aquarium 500 | 3.250 / 5.795 | 3.480 / 6.065 | 2.915 / 5.595 | 1.144 / 1.040 | 1.194 / 1.084 |
| Aquarium 20K | 8.455 / 9.965 | 8.395 / 10.120 | 7.250 / 8.775 | 1.169 / 1.136 | 1.158 / 1.153 |
| Dynamic Cubemap | 2.685 / 5.025 | 2.760 / 4.920 | 2.325 / 4.660 | 1.131 / 1.039 | 1.187 / 1.056 |
| Suzanne 3000 | 4.885 / 8.215 | 4.835 / 8.155 | 4.945 / 8.230 | 1.015 / 1.019 | 0.978 / 0.991 |
| Interactive Cubes | 4.520 / 6.950 | 4.185 / 6.630 | 3.915 / 6.860 | 1.205 / 1.044 | 1.069 / 0.966 |
| Shapes Four | 3.325 / 5.960 | 3.425 / 6.065 | 3.130 / 5.815 | 1.110 / 1.052 | 1.094 / 1.043 |

### Interactive Cubes policy

| Pacing | Base `auto` → `auto-two-stage` | Task `auto` → `auto-two-stage` |
| --- | ---: | ---: |
| Unpaced | 2.105 / 3.680 → 1.720 / 2.275 | 2.065 / 3.645 → 1.740 / 2.295 |
| rAF | 4.520 / 6.950 → 4.835 / 5.830 | 4.185 / 6.630 → 5.310 / 6.320 |

The transport and pixel targets passed. **The unpaced CPU parity target
did not.** Across the six target scenes, Task Wasm p50 CPU ranged from
1.116× to 1.377× Task JS. The clearest unpaced CPU improvements were
Suzanne (1.430 to 1.395 ms) and Interactive Cubes (2.105 to 2.065 ms).
Aquarium 20K CPU dipped from 8.425 to 8.390 ms while completed p50
rose from 9.965 to 10.145 ms. Interactive Cubes improved at rAF under
the default policy. On both revisions, `auto-two-stage` reduced its
unpaced CPU and completed latency, but increased rAF CPU. The Task did
not make `auto-two-stage` faster than Base at either pacing setting.
No default policy change is justified by these measurements.

A separate instrumented unpaced audit confirmed that the direct hook
accepted 1,955 of 1,999 exact-repeat attempts on Interactive Cubes under
`auto` and appended 1,996 of 1,999 under `auto-two-stage`. It accepted
58 of 71 attempts in each Aquarium scene, and saw no kind-1 exact
repeats in the Shapes Four or Suzanne audit. These hook counters are
off-clock (`repeat-audit/summary.json`) and do not attribute CPU time.
A follow-up should isolate facade writes, Wasm planning/encoding and
host execution before targeting the remaining gap.
