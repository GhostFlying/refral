# Task 187 · Three-backend draw policy and uniform parity

Based on `5f8f038`. Follow [ADR 016](../adr/016-two-stage-draw-runs.md),
[ADR 017](../adr/017-native-dawn-backend.md), and the pinned
[WebGL/GLES uniform and shader rules](../spec-map.md).

## Scope and acceptance

- Compiler owns one conservative linked fragment admission guard. BrowserHost
  and DawnHost consume it for both V-only and V+F, leaving ordinary shaders
  and sampling behavior intact. The Node addon passes only the linked metadata
  to its executor. No Rust or Wasm ABI change.
- The shared execution contract names four policies. BrowserHost and the Node
  route expose them with `auto` as default and gate guarded V+F on compatible
  adjacent default-target triangles with varying fragment data.
- JS owns mapped float stage storage and reconstructs uniform queries from
  that storage using the linked strides. Integer, boolean and sampler
  validation/storage and non-current program queries remain unchanged.
- Reproduce the locked frozen Aquarium diagnostic first. Run the portable
  checks, actual-Wasm adapter suite, native build and probes, targeted Chrome
  specs and original CTS. Run the locked, rotated eight-scene comparison and
  preserve receipts under `artifacts/browser-sync/task-187/`.

## Aquarium 20K guard decision

The first capture ran on clean `5f8f038` before implementation. Every
route rendered the same 1,024² pose, with assets and ranged draws
held fixed. The raw comparison decodes PNGs to RGBA and counts changed
pixels, pixels with any RGB channel delta over 2, and maximum RGBA
channel delta, in that order.

| Frozen pose | Chrome JS auto / ordinary | Chrome Wasm auto / ordinary | Dawn auto / ordinary | Dawn guard-disabled / ordinary |
| --- | ---: | ---: | ---: | ---: |
| Tick 31, seed state 4272635467 | 23 / 2 / 4 | 23 / 2 / 4 | 0 / 0 / 0 | — |
| Tick 151, seed state 1999224375 (Task 180 pose) | 25 / 0 / 2 | 25 / 0 / 2 | 0 / 0 / 0 | 41 / 7 / 5 |

Both Chrome ordinary images matched Dawn ordinary exactly at each
pose. Thus the historical Chrome-vs-Dawn-ordinary delta was in Chrome
fusion, not ordinary execution. The historical control rebuilt the base
Dawn addon with only its gradient veto disabled. It reproduced the
`3c987f33…` fused image, and the ordinary lanes reproduced Task 180's
`0f36e095…` image. [Task 180](180-native-fast-bindings-release.md) already
localized 40 of the 41 Node pixels to the last MediumFishB 384-index
chunk. Keeping its packed storage rows but issuing one instance per
command removed those 40 pixels. Constant level-zero sampling removed
the remaining difference, but changes GLSL sampling semantics.

The Chrome encoder trace shows different grouping for the same fish.
Dawn fused draws 19,909–20,068 in one command. Chrome JS drew 19,909
ordinarily and fused 19,910–20,068. Chrome Wasm split the full interval
into 32 and 128 instances. JS and Wasm still produced identical fused
RGBA at both poses despite those differences. The receipts establish
draw-grouping sensitivity with implicit sampling on both Metal routes.
They do not isolate which Dawn/Metal code generation detail explains
the different pixel sets or establish a safe chunk size.

The link adapter now classifies the finalized whole fragment WGSL
module once. Implicit texture sample, bias and comparison calls and
derivative builtins veto both storage variants. Generated helpers count,
even if unused. Comments, identifier substrings, explicit-level
sampling and explicit gradients do not trigger the guard. A missing flag
cannot authorize a run. The browser and addon consume this same
metadata, leaving the ordinary shader/LOD rules unchanged. The
WebGL draw validation, compiler binary, native ABI and Wasm protocols
are unchanged. [WGSL derivative and texture builtin rules](https://www.w3.org/TR/WGSL/#derivative-builtin-functions)

## Policy and float uniform behavior

| Policy | Constant F | Changing F in adjacent compatible default-framebuffer triangles |
| --- | --- | --- |
| `ordinary` | Ordinary | Ordinary |
| `auto` (default) | Certified V-only when admitted | Ordinary until a separately eligible constant-F run |
| `two-stage` | Certified V+F when available | Certified V+F when available |
| `auto-two-stage` | Same V-only path as `auto`, no V+F pipeline request | Promotes to certified V+F, preserving the earlier prefix |

The public policy names apply to both browser cores and Node Rust/Dawn.
Adjacent draws must agree on program, geometry, raster state and
sampled resources. The V+F path leaves blending, stencil, nontriangle
and offscreen draws ordinary. Equal-byte fragment rewrites do not
trigger guarded promotion. Certification, limits, pipeline readiness
and storage are still optional. Failure leaves the uncommitted rows on
ordinary draws. Browser and Dawn keep their existing backend-specific
pipeline readiness, storage limits and chunking.

Mapped floats now have no query mirror in the JS semantic core. A
uniform used by both stages still writes both shader destinations.
Queries read float32 from the linked V stage, or F if there is no V
mapping, excluding array or matrix padding and returning independent
vector/matrix values. Unmapped floats, integer, bool and sampler state,
error ordering and relink resets retain the existing semantics.

## Verification

- Portable checks passed, including `cargo fmt --all -- --check`,
  `cargo test --workspace --locked`, `node tools/rust.mjs abi`,
  `pnpm run doctor`, `pnpm check` and `pnpm ci:check`. The receipts
  cover 543 TypeScript unit tests and 123 native Rust tests. No required
  workflow change. All 111 actual-Wasm tests passed against the existing
  module. No Rust/Wasm or Emscripten rebuild was needed.
- The pinned native build, parity/retention probe and both two-stage
  probes passed. The guarded constant-F probe fused 1,600 V-only rows
  and requested no extra pipeline. The stress probes exercised
  storage exhaustion, unresolved suffix replay, limit/pipeline denial
  and device loss. A final locked rebuild after C++ formatting was
  byte-identical to the measured native binaries.
- All 44 named Chrome tests passed with one GPU worker, including the
  21 original Khronos files (2,433 assertions each on Chrome WebGL,
  JS and Wasm) and the isolated Buffer case (74 per route). The
  sampled-texture ordering regression now exercises both explicit LOD
  (fuses) and implicit LOD (ordinary), preserving the same pixel,
  error and publication assertions.
- The complete 971-file Node original WebGL1 CTS inventory matched
  per-file status and assertion counts on Base, Task `auto` and Task
  `auto-two-stage`. Each recorded 864 passes, 104 platform gaps and
  the same three known failures. There were 232,663 passing and 33
  failing assertions per run, with no timeouts or harness errors.
  The three failures remain `shader-with-double-underscore.html`,
  `shader-with-reserved-words.html` and `array-large-array-tests.html`.

## Hardware protocol

The Mini ran macOS 27.2.1 (26B131), Chrome 158.0.8127.108,
Node 24.14.0 and Rust 1.94.1 on Apple M6. Browser Refral used the
Apple metal-3 WebGPU adapter. Chrome Native WebGL and Node ANGLE used
ANGLE Metal. The pinned local Chromium, Dawn and ANGLE revisions were
`77a6c69`, `922930e`, and `d1c0f87`. Build and fixture identities
and per-cell adapter details are in `paired/`.

Under the Mini GPU lock, each route ran three rotating rounds, each
with 30 warmup and 120 timed frames. Nearest-rank medians pool 360
samples per lane. CPU wall time includes deterministic scene updates,
input preparation/copy, validation, encoding and explicit flush.
Completed wall time includes the covering Chrome WebGPU queue fence
or each other route's `gl.finish()`. Neither timer includes setup,
rAF pacing, screenshots, readbacks or instrumentation. Chrome native
`gl.finish()` can return in the same timer quantum as flush. These
are API/fence latencies, not timestamped GPU duration or FPS.

## Pixel and draw audit

All three Refral routes produced byte-identical raw RGBA for all eight
scenes, including all six Dynamic Cubemap faces. All 151 expected
exact pairs passed, including a comparison to base ordinary for the
guarded Aquarium change. The only nonzero same-route Base-auto/Task-auto
differences were expected Aquarium 20K browser corrections, 23/2/4
raw and 13/1/3 canvas-only on each core. Auto went from 215 to 20,110
physical draws on JS and from 155 to 20,110 on Wasm. Node was already
guarded, and all four policies now produce the same raw image on all
three routes at that pose.

Interactive Cubes was byte-exact across policies and against Chrome
Native WebGL. On both browser cores and Dawn, guarded mode issued
one ordinary draw and three V+F chunks (1,999 fused rows) instead of
2,000 ordinary draws. Forced `two-stage` issued four draws in Chrome
and three in Node. The extra Chrome draw is the ordinary anchor.

Chrome Native WebGL and Node ANGLE/Metal had identical raw images in
all eight scenes. Their ordinary reference images are not pixel
goldens interchangeable with Refral. For transparency, the raw
Refral-vs-Chrome-WebGL differences below use the same pixel metric as
the Aquarium diagnostic. These are cross-renderer differences, not
same-core regressions.

| Scene | Each Refral route vs Chrome Native WebGL |
| --- | ---: |
| Animometer 20K | 6 / 0 / 1 |
| Attrib-256 | 0 / 0 / 0 |
| Aquarium 500 | 129,514 / 21,294 / 65 |
| Aquarium 20K | 95,705 / 3,435 / 84 |
| Dynamic Cubemap | 14,377 / 2 / 5 |
| Suzanne 3000 | 0 / 0 / 0 |
| Interactive Cubes | 0 / 0 / 0 |
| Shapes Four | 1,153 / 1,140 / 240 |

## Eight-scene, five-route scorecard

Each default-policy cell is **CPU p50 / completed p50 in ms · physical
draws · CPU / completed ratios to Chrome Native WebGL**. Lower ratios
are faster. For the two WebGL references, draw counts are issued GL
draw calls. Internal driver command counts were not measured.
The campaign collected 29,520 timed frames. Observed clock steps were
0.005–0.010 ms in Chrome and 0.000041–0.000625 ms in Node.

| Scene (logical draws) | Browser JS | Browser Rust/Wasm | Chrome Native WebGL | Node Rust/Dawn | Node ANGLE/Metal |
| --- | ---: | ---: | ---: | ---: | ---: |
| Animometer 20K (20,000) | 6.190/6.975 · 4 · 2.14/2.41× | 6.040/6.875 · 30 · 2.09/2.37× | 2.890/2.895 · 20,000 · 1.00/1.00× | 3.074/3.719 · 4 · 1.06/1.28× | 6.302/7.870 · 20,000 · 2.18/2.72× |
| Attrib-256 (256) | 0.370/1.630 · 256 · 5.29/23.29× | 0.430/1.695 · 256 · 6.14/24.21× | 0.070/0.070 · 256 · 1.00/1.00× | 0.044/0.264 · 256 · 0.63/3.77× | 0.031/0.244 · 256 · 0.44/3.48× |
| Aquarium 500 (610) | 3.040/5.545 · 610 · 2.07/3.76× | 3.655/6.175 · 610 · 2.49/4.19× | 1.470/1.475 · 610 · 1.00/1.00× | 0.494/0.833 · 610 · 0.34/0.56× | 0.460/0.831 · 610 · 0.31/0.56× |
| Aquarium 20K (20,110) | 9.200/17.245 · 20,110 · 2.47/4.63× | 10.305/18.815 · 20,110 · 2.77/5.05× | 3.725/3.725 · 20,110 · 1.00/1.00× | 11.729/14.745 · 20,110 · 3.15/3.96× | 13.154/16.415 · 20,110 · 3.53/4.41× |
| Dynamic Cubemap (176) | 2.410/4.855 · 176 · 3.68/7.30× | 2.610/4.835 · 176 · 3.98/7.27× | 0.655/0.665 · 176 · 1.00/1.00× | 0.308/0.704 · 176 · 0.47/1.06× | 0.197/0.493 · 176 · 0.30/0.74× |
| Suzanne 3000 (2,581) | 5.150/8.415 · 3 · 1.07/1.75× | 5.215/8.480 · 5 · 1.09/1.76× | 4.800/4.810 · 2,581 · 1.00/1.00× | 1.330/2.323 · 2 · 0.28/0.48× | 1.761/2.916 · 2,581 · 0.37/0.61× |
| Interactive Cubes (2,000) | 4.340/7.140 · 2,000 · 0.85/1.40× | 4.520/6.895 · 2,000 · 0.89/1.35× | 5.080/5.100 · 2,000 · 1.00/1.00× | 2.296/2.859 · 2,000 · 0.45/0.56× | 1.848/2.390 · 2,000 · 0.36/0.47× |
| Shapes Four (369) | 3.130/5.580 · 369 · 1.57/2.78× | 3.520/6.015 · 369 · 1.76/2.99× | 1.995/2.010 · 369 · 1.00/1.00× | 0.624/0.943 · 369 · 0.31/0.47× | 0.643/0.977 · 369 · 0.32/0.49× |

### Base-to-Task ratios

These are Task p50 divided by the paired `5f8f038` p50 for the same
route and policy, CPU / completed. The two reference routes use
identical rendering code and serve as fresh controls in each rotation.

| Scene | JS / base JS | Rust/Wasm / base Rust/Wasm | Dawn / base Dawn | Guarded Dawn / base guarded Dawn |
| --- | ---: | ---: | ---: | ---: |
| Animometer 20K | 1.00/1.00× | 0.98/0.99× | 1.02/1.02× | 1.01/1.01× |
| Attrib-256 | 0.97/0.96× | 1.05/1.03× | 0.99/1.02× | 1.00/1.03× |
| Aquarium 500 | 0.97/0.97× | 1.05/1.03× | 1.00/1.01× | 1.00/1.00× |
| Aquarium 20K | 1.28/1.54× | 1.31/1.58× | 1.00/1.00× | 0.99/1.00× |
| Dynamic Cubemap | 1.00/1.02× | 0.99/1.00× | 1.00/0.99× | 1.02/0.99× |
| Suzanne 3000 | 1.02/1.01× | 1.00/1.01× | 1.00/1.08× | 1.00/1.07× |
| Interactive Cubes | 1.00/1.01× | 0.98/0.97× | 1.00/1.00× | 1.00/1.00× |
| Shapes Four | 0.96/0.97× | 0.97/0.99× | 0.99/1.00× | 1.00/1.00× |

Restoring ordinary Aquarium 20K draws costs 28–31% CPU and
54–58% completed latency on the two browser cores at the medians.
Node already preserved those boundaries and did not show that cost.
Dawn Suzanne showed 7–8% higher completed medians at nearly unchanged
CPU medians. There was no task-local A/A run to isolate timing noise
or establish a cause for that movement.

### Interactive Cubes policy crossover

Times are p50 in ms. Guarded mode reduces completed latency on all
three Refral routes at this pose. Chrome pays more CPU time for the
V+F path even though it emits only four physical draws. That is one
reason `auto` remains V-only.

| Route | Default auto CPU / completed | Guarded CPU / completed | Guarded / Chrome Native WebGL | Physical draws, auto → guarded |
| --- | ---: | ---: | ---: | ---: |
| Browser JS | 4.340/7.140 | 5.900/6.975 | 1.16/1.37× | 2,000 → 4 |
| Browser Rust/Wasm | 4.520/6.895 | 5.175/6.155 | 1.02/1.21× | 2,000 → 4 |
| Node Rust/Dawn | 2.296/2.859 | 1.611/2.019 | 0.32/0.40× | 2,000 → 4 |
| Chrome Native WebGL | 5.080/5.100 | — | 1.00/1.00× | 2,000 |

## Receipts and reproduction

Receipts are under `artifacts/browser-sync/task-187/`. The
`diagnostic/` directory contains the initial Base images and decoded
metrics, the historical-pose captures, the one-line Dawn guard-disabled
control and the actual Chrome instancing trace. `paired/` contains
the per-cell measurements, environment hashes and timer steps,
`timing.json`, `ratios.json`, `draw-counts.json`, raw/presented images
and `pixel-comparison.json`. `checks/` has the command logs.
`chrome-cts*.json` records browser CTS outcomes. The three
`cts-{base,task,guarded}/` directories and `cts-comparison.json`
record the full Node comparison.

Use the locked Mini toolchain and original fixture, compiler and Wasm
artifacts in both this worktree and a detached `5f8f038` checkout
(`BASE_WORKTREE`). Build the pinned native addon in each worktree
with `pnpm native:build`.

```sh
out=artifacts/browser-sync/task-187
python3 tools/native-gpu-lock.py packages/node/parity-probe.mjs "$out/parity.json"
python3 tools/native-gpu-lock.py packages/node/two-stage-probe.mjs
python3 tools/native-gpu-lock.py packages/node/two-stage-probe.mjs --guarded-auto
python3 tools/native-gpu-lock.py node_modules/@playwright/test/cli.js test \
  draw-run-fusion.spec.ts ordered-uniforms.spec.ts uniform-batching.spec.ts \
  program-spec.spec.ts geometry-cache.spec.ts cts.spec.ts --workers=1
python3 tools/native-gpu-lock.py benchmarks/browser-sync/three-backend.mjs "$BASE_WORKTREE" "$out/paired"
pnpm native:cts --timeout-ms 10000 --hard-timeout-ms 90000 --allow-nonpass --output "$out/cts-task"
pnpm native:cts --timeout-ms 10000 --hard-timeout-ms 90000 --allow-nonpass --run-policy auto-two-stage --output "$out/cts-guarded"
```

Run the default Node CTS command in the base worktree as well, with a
separate output path.

To repeat the isolated browser diagnostic from the base checkout, run
the Task 187 `packages/node/chrome-cell.mjs` launcher by absolute
path from that checkout with scene `aquarium-20k`, each
`chrome-refral-js` and `chrome-refral-rust-wasm` route, and
`REFRAL_BROWSER_RUN_POLICY` set to `auto` and `ordinary`.
Pass `audit OUTPUT_STEM 30 0` for tick 31 or
`audit OUTPUT_STEM 30 120` for tick 151. Run
`packages/node/node-cell.mjs aquarium-20k rust-dawn POLICY audit OUTPUT_STEM 30 120`
for the equivalent Dawn capture. These are off-clock captures.
