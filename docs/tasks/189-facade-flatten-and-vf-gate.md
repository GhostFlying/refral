# Task 189 · Flatten the facade and gate guarded V+F

Based on `a9385a7`. Depends on [Tasks 182–188](../README.md),
[ADR 015](../adr/015-validated-rust-draw-runs.md),
[ADR 016](../adr/016-two-stage-draw-runs.md), and
[ADR 017](../adr/017-native-dawn-backend.md).

## Scope and acceptance

- WebGL facade and interface tests own receiver branding, prototype visibility,
  fixed-argument dispatch, wrapper identity, and fixed float views. Keep the
  [pinned WebGL IDL and GLES semantics](../spec-map.md#webgl-object-interfaces):
  check the receiver before conversion, preserve required arity and conversion
  order, keep authentic foreign handles for core validation, and synchronously
  consume input views. Float scalar delivery remains unrestricted binary32.
- BrowserHost, DawnHost and draw-run probes own symmetric guarded V+F workload
  admission and short-run backoff. Leave explicit `two-stage` and default
  V-only `auto` in place. Do not change draw validation or replay order.
- Node batch encoder and portable Rust decoder/tests own compact local scalar
  records and inline fixed vector writes. Keep the full-handle path for foreign
  inputs and retain FIFO barriers and error behavior.
- Run portable formatting, workspace tests, standalone ABI, doctor, check and
  ci:check, actual Wasm, the pinned native build, locked parity/two-stage/Chrome
  tests, and the targeted original Node CTS subset. Run paired frozen eight-scene
  Apple M6 measurements and off-clock RGBA audits against the base. Keep all
  receipts under `artifacts/browser-sync/task-189/`.

## Facade and ordering

The public context is an ordinary object branded by a private slot. Its
shared prototype owns the supported methods, constants and attributes.
On Chrome, an extra prototype-layer Proxy handles the presence test for
browser-only keys. Its target owns configurable, nonenumerable, undefined
shadows, so property reads and `for…in` also hide those keys while the
native prototype stays in the chain. The filter honors Proxy invariants
if its own target properties become nonconfigurable or nonextensible.

Unit and Chrome tests prove that the public object is a native-interface
instance with no reflective own keys, the filter does not conceal a key
defined directly on the context, and a frozen context still dispatches.
Plain objects, descendants and Proxy wrappers are invalid receivers.
Buffer, texture, framebuffer, renderbuffer and VAO handle slots are
private too. A forged wrapper throws during conversion, while a genuine
foreign wrapper reaches GL ownership validation. Frozen authentic wrappers
retain their identity and usability.

All 26 fixed public entries use declared parameters and select typed
calls and result adaptation at generation setup. The generic-only path
materializes `Array.from(arguments)` on demand, preserving missing and
excess arguments. Shared prototype methods always consult the authentic
receiver's current dispatch, so borrowing and saved methods still work
after restoration. A conversion that triggers restoration does not
move the in-progress call to the replacement core. The typed vec4 leaf
borrows only attached, fixed, nonshared four-element Float32Array views
and consumes their values before any possible callback or drain. Other
lists retain owned conversion, intrinsic typed-array checks, and the
same GL validation.

## Guard and Node FIFO

Guarded V+F now needs a previous window of at least 1,024 draws and
no active backoff in both hosts. The 176-, 256-, 369- and 610-draw
scenes stay outside the window. The hosts share their existing V-only
miss/backoff logic with short V+F bursts. The fragment-change proof,
minimum run length of 16, V-only default, and forced `two-stage` policy
are unchanged. A short staged suffix still replays in order. The native
probe measured zero cold V+F rows and zero cold fallbacks. After a busy
window it replayed 24 rows across 40 short bursts and fused no rows
during cooldown. The browser host unit also verifies that a later busy
window reopens admission.

ABI 8 adds the 16-byte local/null scalar record (was 24 bytes). The
location slot and generation are still explicit. Rust supplies the
context ID for local records and reads the old full owner for foreign
records, preserving FIFO `INVALID_OPERATION`, even when two contexts
allocate identical slots and generations. The normalized f32 preserves
signed zero, infinity, and the GL-visible float semantics. Node writes
three or four scalar words directly from validated views before a
possible slab drain. Wasm keeps its existing wire format and consumes
the borrowed view's raw words before any capacity-triggered replay.

The off-clock Node audit measured these per-frame transport counts
at the same frozen pose. The guarded lane had identical byte/drain
counts to the default lane on each revision.

| Scene | FIFO bytes, base → task | Drains, base → task |
| --- | ---: | ---: |
| Animometer 20K | 3,200,008 → 2,240,008 | 25 → 18 |
| Attrib-256 | 4,128 → 4,120 | 1 → 1 |
| Aquarium 500 | 127,024 → 117,256 | 2 → 2 |
| Aquarium 20K | 2,779,024 → 2,457,256 | 23 → 20 |
| Dynamic Cubemap | 69,240 → 68,792 | 2 → 2 |
| Suzanne 3000 | 433,616 → 433,616 | 4 → 4 |
| Interactive Cubes | 416,088 → 416,088 | 4 → 4 |
| Shapes Four | 63,672 → 63,672 | 1 → 1 |

The four short Dynamic Cubemap bursts no longer stage any V+F rows
(base replayed 20, task replayed zero). Interactive Cubes still stages
and fuses 1,999 of 2,000 draws under guarded policy. All 115 expected
exact image comparisons passed, including all 24 same-route raw
Base/Task scene pairs and all six Dynamic Cubemap faces per route.
The decoded RGBA metric was 0 changed pixels / 0 pixels with RGB delta
over 2 / 0 maximum channel delta on every exact pair. Cross-renderer
reference deltas are reported separately in `pixel-comparison.json`.

## Hardware protocol

The Apple M6 Mini ran macOS 27.2.1 (26B131), Chrome 158.0.8127.108
on the Apple metal-3 WebGPU adapter, Node 24.14.0 and Rust 1.94.1.
The native build used pinned Chromium `77a6c69`, Dawn `922930e` and
ANGLE `d1c0f87` arm64 components, with the V8 Fast API disabled.
The Chrome WebGL and Node ANGLE references both used Metal. The trial
ran under the shared GPU lock, one process/cell at a time, with three
rotations of 30 warmup and 120 timed frames per scene and lane. Reported
p50/p95 values pool the 360 samples using nearest ranks.

CPU wall latency includes deterministic scene work, input preparation
and copies, validation, encoding and explicit flush. Completed latency
extends to a covering Chrome WebGPU queue fence or to `gl.finish()`
elsewhere. Chrome native finish can return in the same clock quantum
as flush. Setup, presentation pacing, readback and diagnostic counts
are off-clock. Neither number is GPU duration or FPS.

The campaign recorded 31,680 timed frames in 264 cells. Observed
minimum timer steps per cell ranged from 0.005 to 0.010 ms on Chrome
and from 0.000041 to 0.000542 ms on Node.

## Paired timings

All latencies are ms, p50/p95. Reference ratios are Task divided by the
same-campaign reference, **CPU p50/p95 · completed p50/p95**. Below
1.00 is faster. Full per-round results and Base-to-reference ratios
are in the raw campaign receipts.

| Scene | Chrome native CPU · completed | Node ANGLE CPU · completed |
| --- | ---: | ---: |
| Animometer 20K | 2.900/3.500 · 2.905/3.500 | 6.316/6.498 · 7.857/8.180 |
| Attrib-256 | 0.065/0.090 · 0.070/0.095 | 0.031/0.035 · 0.246/0.274 |
| Aquarium 500 | 1.450/1.715 · 1.460/1.725 | 0.462/0.503 · 0.832/0.883 |
| Aquarium 20K | 3.725/4.270 · 3.725/4.270 | 12.955/13.405 · 16.315/17.191 |
| Dynamic Cubemap | 0.660/0.845 · 0.665/0.850 | 0.200/0.223 · 0.491/0.669 |
| Suzanne 3000 | 4.800/5.405 · 4.805/5.405 | 1.744/1.789 · 2.896/2.969 |
| Interactive Cubes | 5.040/6.420 · 5.050/6.425 | 1.820/1.895 · 2.359/2.473 |
| Shapes Four | 2.025/2.350 · 2.040/2.365 | 0.640/0.715 · 0.975/1.129 |

### Browser JS

| Scene | CPU base → task | Completed base → task | Task / Chrome | Task / ANGLE |
| --- | ---: | ---: | ---: | ---: |
| Animometer 20K | 6.010/6.285 → 6.130/6.765 | 6.810/7.115 → 6.935/7.600 | 2.11/1.93 · 2.39/2.17 | 0.97/1.04 · 0.88/0.93 |
| Attrib-256 | 0.370/0.525 → 0.375/0.555 | 1.645/2.075 → 1.660/2.200 | 5.77/6.17 · 23.71/23.16 | 11.97/15.78 · 6.76/8.04 |
| Aquarium 500 | 3.270/4.245 → 3.170/4.155 | 5.905/7.240 → 5.850/7.075 | 2.19/2.42 · 4.01/4.10 | 6.86/8.26 · 7.03/8.01 |
| Aquarium 20K | 9.215/9.440 → 8.610/8.840 | 17.300/19.115 → 16.520/17.960 | 2.31/2.07 · 4.43/4.21 | 0.66/0.66 · 1.01/1.04 |
| Dynamic Cubemap | 2.315/3.300 → 2.245/3.185 | 4.680/6.125 → 4.595/5.965 | 3.40/3.77 · 6.91/7.02 | 11.24/14.28 · 9.36/8.91 |
| Suzanne 3000 | 5.175/6.005 → 5.220/5.900 | 8.455/9.330 → 8.490/9.260 | 1.09/1.09 · 1.77/1.71 | 2.99/3.30 · 2.93/3.12 |
| Interactive Cubes | 4.295/4.855 → 4.160/6.415 | 7.115/7.940 → 7.145/9.450 | 0.83/1.00 · 1.41/1.47 | 2.29/3.38 · 3.03/3.82 |
| Shapes Four | 3.430/4.300 → 3.415/4.370 | 5.965/7.180 → 6.035/7.145 | 1.69/1.86 · 2.96/3.02 | 5.33/6.12 · 6.19/6.33 |

### Browser Rust/Wasm

| Scene | CPU base → task | Completed base → task | Task / Chrome | Task / ANGLE |
| --- | ---: | ---: | ---: | ---: |
| Animometer 20K | 6.175/6.745 → 6.075/6.460 | 7.005/7.675 → 6.895/7.315 | 2.09/1.85 · 2.37/2.09 | 0.96/0.99 · 0.88/0.89 |
| Attrib-256 | 0.450/0.670 → 0.420/0.545 | 1.740/2.265 → 1.685/1.990 | 6.46/6.06 · 24.07/20.95 | 13.40/15.50 · 6.86/7.27 |
| Aquarium 500 | 3.515/4.485 → 3.535/4.280 | 6.035/7.390 → 6.095/7.095 | 2.44/2.50 · 4.17/4.11 | 7.65/8.51 · 7.32/8.04 |
| Aquarium 20K | 10.365/11.040 → 9.550/10.500 | 18.795/20.965 → 17.920/20.020 | 2.56/2.46 · 4.81/4.69 | 0.74/0.78 · 1.10/1.16 |
| Dynamic Cubemap | 2.825/3.665 → 2.740/3.550 | 5.110/6.255 → 4.920/6.190 | 4.15/4.20 · 7.40/7.28 | 13.71/15.91 · 10.02/9.25 |
| Suzanne 3000 | 5.080/5.980 → 5.175/6.125 | 8.345/9.285 → 8.455/9.565 | 1.08/1.13 · 1.76/1.77 | 2.97/3.42 · 2.92/3.22 |
| Interactive Cubes | 4.595/5.220 → 4.375/5.020 | 7.085/7.865 → 6.855/7.850 | 0.87/0.78 · 1.36/1.22 | 2.40/2.65 · 2.91/3.17 |
| Shapes Four | 3.340/4.115 → 3.535/4.240 | 5.765/6.795 → 6.000/7.030 | 1.75/1.80 · 2.94/2.97 | 5.52/5.93 · 6.15/6.23 |

### Node Rust/Dawn

| Scene | CPU base → task | Completed base → task | Task / Chrome | Task / ANGLE |
| --- | ---: | ---: | ---: | ---: |
| Animometer 20K | 3.045/3.124 → 2.812/2.867 | 3.700/3.802 → 3.436/3.525 | 0.97/0.82 · 1.18/1.01 | 0.45/0.44 · 0.44/0.43 |
| Attrib-256 | 0.045/0.054 → 0.046/0.058 | 0.264/0.280 → 0.260/0.279 | 0.71/0.64 · 3.71/2.94 | 1.48/1.65 · 1.06/1.02 |
| Aquarium 500 | 0.495/0.578 → 0.472/0.557 | 0.825/0.962 → 0.795/1.034 | 0.33/0.33 · 0.54/0.60 | 1.02/1.11 · 0.96/1.17 |
| Aquarium 20K | 11.834/12.133 → 11.275/11.637 | 14.881/15.947 → 14.202/15.141 | 3.03/2.73 · 3.81/3.55 | 0.87/0.87 · 0.87/0.88 |
| Dynamic Cubemap | 0.306/0.389 → 0.296/0.371 | 0.707/0.780 → 0.701/0.763 | 0.45/0.44 · 1.05/0.90 | 1.48/1.66 · 1.43/1.14 |
| Suzanne 3000 | 1.341/1.399 → 1.315/1.363 | 2.323/2.470 → 2.325/2.438 | 0.27/0.25 · 0.48/0.45 | 0.75/0.76 · 0.80/0.82 |
| Interactive Cubes | 2.324/2.412 → 2.295/2.523 | 2.896/3.004 → 2.870/3.149 | 0.46/0.39 · 0.57/0.49 | 1.26/1.33 · 1.22/1.27 |
| Shapes Four | 0.627/0.724 → 0.619/0.724 | 0.949/1.381 → 0.939/1.349 | 0.31/0.31 · 0.46/0.57 | 0.97/1.01 · 0.96/1.20 |

### Node Rust/Dawn guarded

| Scene | CPU base → task | Completed base → task | Task / Chrome | Task / ANGLE |
| --- | ---: | ---: | ---: | ---: |
| Animometer 20K | 3.071/3.148 → 2.813/2.885 | 3.718/3.834 → 3.433/3.550 | 0.97/0.82 · 1.18/1.01 | 0.45/0.44 · 0.44/0.43 |
| Attrib-256 | 0.045/0.053 → 0.046/0.055 | 0.264/0.273 → 0.259/0.274 | 0.71/0.61 · 3.69/2.88 | 1.48/1.56 · 1.05/1.00 |
| Aquarium 500 | 0.493/0.608 → 0.473/0.554 | 0.828/0.987 → 0.797/0.981 | 0.33/0.32 · 0.55/0.57 | 1.02/1.10 · 0.96/1.11 |
| Aquarium 20K | 11.724/12.058 → 11.290/11.581 | 14.769/15.666 → 14.249/15.243 | 3.03/2.71 · 3.83/3.57 | 0.87/0.86 · 0.87/0.89 |
| Dynamic Cubemap | 0.302/0.393 → 0.298/0.378 | 0.705/0.777 → 0.699/0.769 | 0.45/0.45 · 1.05/0.90 | 1.49/1.70 · 1.42/1.15 |
| Suzanne 3000 | 1.345/1.397 → 1.330/1.388 | 2.295/2.472 → 2.179/2.418 | 0.28/0.26 · 0.45/0.45 | 0.76/0.78 · 0.75/0.81 |
| Interactive Cubes | 1.616/1.689 → 1.575/1.672 | 2.016/2.108 → 1.977/2.091 | 0.31/0.26 · 0.39/0.33 | 0.87/0.88 · 0.84/0.85 |
| Shapes Four | 0.630/0.731 → 0.625/0.727 | 0.946/1.370 → 0.936/1.364 | 0.31/0.31 · 0.46/0.58 | 0.98/1.02 · 0.96/1.21 |

## Node guarded A/A noise check

Compare Task guarded against Task auto, with an independently rotated
second Task auto lane. Use Task 185’s rule. For each metric, the A/A
envelope is the largest absolute auto/auto delta across pooled and
per-round results. Flag a slowdown only when the pooled guarded delta
exceeds that envelope and at least two rounds are slower. Each cell
is **CPU p50/p95 · completed p50/p95** in ms.

| Scene | Guarded minus auto | A/A envelope | Outside guard |
| --- | ---: | ---: | --- |
| Animometer 20K | 0.001/0.018 · -0.003/0.025 | 0.039/0.064 · 0.062/0.101 | — |
| Attrib-256 | 0.000/-0.003 · -0.001/-0.006 | 0.001/0.009 · 0.012/0.020 | — |
| Aquarium 500 | 0.001/-0.004 · 0.001/-0.053 | 0.005/0.019 · 0.011/0.119 | — |
| Aquarium 20K | 0.015/-0.056 · 0.046/0.102 | 0.147/0.124 · 0.172/0.338 | — |
| Dynamic Cubemap | 0.002/0.008 · -0.002/0.006 | 0.003/0.089 · 0.005/0.061 | — |
| Suzanne 3000 | 0.015/0.024 · -0.146/-0.021 | 0.007/0.020 · 0.203/0.235 | CPU p50, CPU p95 |
| Interactive Cubes | -0.721/-0.851 · -0.893/-1.058 | 0.180/0.330 · 0.204/0.311 | — |
| Shapes Four | 0.006/0.004 · -0.002/0.015 | 0.019/0.023 · 0.018/0.025 | — |

The historical Cubemap +0.067 ms CPU median slowdown did not
reproduce. Guarded CPU p50 was 0.298 ms versus 0.296 ms on auto
(+0.002 ms, within a 0.003 ms envelope). No Cubemap metric tripped
the guard. Its staged/replayed row count independently fell from
20 to zero. This campaign’s Base guarded median was already within
0.005 ms of Base auto, so the historical timing difference is not a
same-campaign estimate of time saved. Interactive Cubes gained 0.721 ms CPU and 0.893 ms
completed at p50 versus this build’s auto lane. Suzanne’s CPU median
and tail tripped the guard despite faster completed results, so the
full eight-scene policy did not pass. Keep default auto V-only.
The A/A envelope is an observed noise bound, not a confidence interval.

The largest default-policy CPU gains were on Aquarium 20K in Chrome
(6.6% JS and 7.9% Wasm) and Animometer 20K on Node (7.6%).
The changes were not universal. Shapes Four Wasm CPU p50 was 5.8%
slower and Attrib-256 Node CPU p50 was 3.3% slower. The campaign
includes only one paired sweep for the facade change, so small
movements are descriptive and are not attributed to individual edits.

## Verification and reproduction

- Portable checks passed. `cargo fmt --all -- --check`,
  `cargo test --workspace --locked`, `node tools/rust.mjs abi`,
  `pnpm run doctor`, `pnpm check`, and `pnpm ci:check` cover 562
  TypeScript unit tests, 124 Rust workspace tests and the standalone
  Rust/C++ ABI layout check. No Dawn, V8 or new platform library is
  required by `crates/native` or the required workflow.
  `pnpm rust:test:wasm` passed all 111 actual-Wasm tests against
  the pinned binary. No new compiler or Wasm binary was needed.
- The pinned native build, parity probe, forced two-stage probe and
  guarded two-stage probe passed. The probes exercised byte ordering,
  optional-pipeline rejection, storage fallback, and loss. The
  post-format rebuild reproduced the measured addon and bundle
  byte for byte. The native
  parity probe additionally checks the foreign setter against a real
  Dawn-backed peer.
- All 46 named Chrome tests passed with one worker, including 21
  unmodified Khronos files (2,433 assertions on each of the three
  routes), plus the isolated original Buffer case (74 per route).
  Original CTS revision is `39443210f7f81db4773eb104facadfb85d05dfa4`.
- Targeted Node CTS matched Base, Task auto and Task guarded on all
  130 original files. Each lane had 121 passes, nine unchanged
  platform gaps, and no new failures, timeout statuses or harness
  errors. All 5,454 passing and seven platform-gap failing assertions
  matched per file. See `cts-comparison.json` and `cts-{base,task,guarded}/`.

Use the locked Mini toolchain and the pinned dependencies in the
Task and detached Base checkouts. Build both Node addons using
`pnpm native:build`. Run the frozen campaign and targeted checks as
follows. Node CTS also runs on Base, and on Task with both host policies,
using the same filter and separate output paths.

```sh
out=artifacts/browser-sync/task-189
python3 tools/native-gpu-lock.py packages/node/parity-probe.mjs "$out/parity.json"
python3 tools/native-gpu-lock.py packages/node/two-stage-probe.mjs
python3 tools/native-gpu-lock.py packages/node/two-stage-probe.mjs --guarded-auto
python3 tools/native-gpu-lock.py node_modules/@playwright/test/cli.js test \
  webgl-interface-identity.spec.ts program-spec.spec.ts ordered-uniforms.spec.ts \
  uniform-batching.spec.ts buffers.spec.ts buffer-sources.spec.ts vertex-arrays.spec.ts \
  draw-run-fusion.spec.ts cts.spec.ts --workers=1
include='/(buffers|uniforms|programs|context|extensions)/|webgl-specific|webgl-object|webgl-interface|interface-objects|wrapper'
pnpm native:cts --include "$include" --timeout-ms 10000 \
  --hard-timeout-ms 90000 --allow-nonpass --output "$out/cts-task"
python3 tools/native-gpu-lock.py benchmarks/browser-sync/three-backend.mjs \
  "$BASE_WORKTREE" "$out/paired" --strict-base-parity
```

Receipts in `artifacts/browser-sync/task-189/` include `checks/`,
`parity.json`, Playwright/Chrome CTS JSON, and the per-file Node CTS
logs. `paired/` holds environment/fixture hashes, raw frames, decoded
pixel comparisons, batch/draw counters, pooled quantiles, both
reference ratios, and the A/A guard by metric and round.
