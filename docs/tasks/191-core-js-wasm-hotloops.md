# Task 191 · Browser JS and Wasm core hot loops

Base is `4df86ec`. Depends on the
[stage-local browser path](186-browser-sync-split-range.md),
[draw policy parity](187-three-backend-policy-parity.md),
[gradient guard](188-implicit-gradient-run-switch.md),
[facade and Node FIFO](189-facade-flatten-and-vf-gate.md), the
[BrowserHost IPC work](190-browser-host-ipc-overhaul.md), and
[ADR 015](../adr/015-validated-rust-draw-runs.md). No public GL feature or
Node/Dawn build dependency changes.

## Scope and acceptance

- JS owns generational slots, typed uniform writes, raster snapshot reuse
  and a guarded surface observation. The [specification map](../spec-map.md)
  governs program/link ownership, uniform validation/readback, and drawing
  buffer resize. Preserve column order and padding, synchronous input
  consumption, errors, and the state visible at every draw.
- Wasm owns the aligned batch input writer, optional local 16-byte scalar
  record, and guarded surface observation. Keep the full handle for foreign
  records and the existing ABI for old modules and clients.
- BrowserHost and core-api own synchronous repeat append and compatible
  V-only run accumulation across reply drains. Preserve execution order
  and flush before a state, resource, pass, or observation boundary.
- Run formatting, workspace tests, standalone ABI, rebuilt actual Wasm,
  doctor, check, ci:check, the pinned native build and locked native
  parity and complete Chrome Playwright runs.
- Measure Base against Task for three rotations of 30 warmup and 120
  timed frames in all eight frozen scenes, with Chrome WebGL and Node
  ANGLE/Metal references. Record off-clock draw counts and byte-exact
  Base/Task RGBA including all six cubemap faces. Keep logs and raw receipts
  under `artifacts/browser-sync/task-191/`.
- Push `p/luchengxuan/core-js-wasm-hotloops`, open a PR to main, and
  leave it unmerged after `ci/required` passes.

## Implementation invariants

- JS drawing handles index an array at `slot - 1`. The lookup checks
  owner, kind and generation before handing the semantic location to
  the setter. The setter still checks the current program and link
  generation. Relink/final retirement clears the entries, and reuse
  increments the generation. Deleting a still-current program retains
  its locations until the current binding is released. Facade wrapper
  branding and the core's reverse wrapper-handle mapping are unchanged.
- Link installs native float views over each eligible stage at its own
  byte offset. Layout guards cover alignment, array and matrix strides
  and the last occupied word. Writes touch values and not column
  padding. Both stages advance their existing versions, and
  `getUniform` reads the same storage in GL order. Integer, boolean,
  sampler and unusual layout paths are unchanged. Raster no-ops keep the
  prior snapshot only when the normalized state is unchanged.
- A synchronously valid canvas resize token authorizes a cached dimension
  pair. A guard miss drains old Wasm work before reading the new size.
  JS hands its synchronous observation to the host so duplicate clean
  checks do not suppress churn backoff. An intervening encoded range
  invalidates that handoff. Unguarded, offscreen and nested observations
  retain live checks. Equal-size assignment still follows the attachment
  republication path. [Original resize contract](../spec-map.md#equal-size-html-canvas-assignment)
- For an identical validated JS draw, BrowserHost can copy live stage
  bytes straight into a matching pending run instead of making an
  ordinary snapshot and execution record. Anchor, pass and epoch must
  still match. V-only runs require unchanged F. The hook declines if a
  resize or presentation check could reenter the caller before the copy.
- Wasm uses aligned u32/i32/f32/f64 views, rebuilding them on memory
  growth. Word-aligned legacy doubles use an aligned scratch slot;
  fixed float vectors use same-kind typed copies and take a private
  copy before a capacity drain can reenter JS. Prepared Wasm hot calls
  use fixed arities while retaining per-call context selection.
  Opcode 64 carries local/null `uniform1f` in 16 bytes, negotiated
  independently of opcode 29 and batch v1. Older modules and foreign
  owners retain the full-handle encodings.
  [Private protocol](../adr/015-validated-rust-draw-runs.md#task-191-input-records-and-host-accumulation)
- BrowserHost compares the fully decoded default target/pass, executable,
  raster, geometry, textures and F before joining distinct Rust replies.
  It owns the pending V/F bytes and flushes them before an incompatible
  operation, a storage capacity limit, a pass boundary, submission or an
  observation such as `readPixels`. Missing pipelines and short runs
  preserve ordinary execution order. RFD8 references remain drain-local.

## Off-clock audit

Browser Rust/Wasm Animometer 20K went from **30 to 3 physical rendering
draws** (31 to **4** WebGPU calls including presentation). It fused all
20,000 logical draws into three full/partial storage chunks. Browser JS
stayed at four rendering draws (one ordinary anchor and three chunks).
Browser Rust/Wasm Suzanne 3000 went from **5 to 2** indexed rendering
draws for 2,581 logical draws. JS Suzanne stayed at three, and Node
stayed at four Animometer and two Suzanne draws. The other six scenes'
physical rendering counts were unchanged on each route.

All 24 same-route Base/Task raw captures and the six Dynamic Cubemap
faces per route had **0 changed pixels / 0 pixels with RGB delta over
2 / 0 maximum channel delta**. All 71 required exact comparisons
passed, including presentation/canvas-only controls. Native WebGL and
Node ANGLE differential results are separate in the raw comparison.

## Hardware protocol

The Apple M6 Mini ran macOS 27.2.1 (26B131), installed headless Chrome
158.0.8127.108 through Playwright, Node 24.14.0 and Rust 1.94.1. Chrome
WebGPU reported Apple metal-3. Chrome WebGL and Node ANGLE used Metal.
Node Dawn and ANGLE used the pinned arm64 components from Chromium
`77a6c69`, Dawn `922930e` and ANGLE `d1c0f87`, with the V8 Fast API
off. The compiler Wasm is identical on both builds. There were three
rotating rounds of 30 warmup and 120 timed frames per scene and lane
under the shared GPU lock (192 cells, 23,040 timed frames). Browser cells
used fresh processes and isolated profiles. All lanes used the default
policy. The optional gradient opt-in was not part of this campaign.

CPU wall latency covers scene work, input preparation and copies, GL
validation, encoding and submission through explicit `gl.flush()`.
Completed wall latency extends through a covering WebGPU queue fence
or `gl.finish()`. Browser frame pacing, setup, pixel readback and draw
counters are off the clocks. Native WebGL finish can fall in the same
timer quantum as flush. Neither metric is GPU duration or FPS.

## Paired hardware scorecard

Each cell reports CPU p50/p95 · completed p50/p95. Times are in ms.
Ratios divide Task by the named same-campaign lane, where below 1.000
is faster. Tables show three decimals. Unrounded ratios and per-round
quantiles are in `paired/ratios.json` and `paired/timing.json`. Each
reference was sampled once per round and reused for both revisions.

| Scene | Chrome native WebGL | Node ANGLE/Metal |
| --- | ---: | ---: |
| Animometer 20K | 2.885/3.495 · 2.890/3.495 | 6.305/6.418 · 7.850/8.133 |
| Attrib-256 | 0.070/0.095 · 0.075/0.100 | 0.031/0.041 · 0.248/0.273 |
| Aquarium 500 | 1.425/1.625 · 1.425/1.630 | 0.465/0.518 · 0.833/0.889 |
| Aquarium 20K | 3.735/3.965 · 3.740/3.965 | 12.977/13.333 · 16.265/17.131 |
| Dynamic Cubemap | 0.665/0.820 · 0.675/0.830 | 0.195/0.222 · 0.480/0.676 |
| Suzanne 3000 | 4.695/5.260 · 4.700/5.270 | 1.773/1.820 · 2.932/2.992 |
| Interactive Cubes | 5.015/6.095 · 5.025/6.110 | 1.819/1.901 · 2.357/2.466 |
| Shapes Four | 2.020/2.340 · 2.035/2.355 | 0.637/0.715 · 0.974/1.137 |

### Browser JS

| Scene | Base → Task (ms) | Task / Base | Task / Chrome | Task / ANGLE |
| --- | ---: | ---: | ---: | ---: |
| Animometer 20K | 6.095/6.730 · 6.890/7.520 → 6.225/6.755 · 7.060/7.660 | 1.021/1.004 · 1.025/1.019 | 2.158/1.933 · 2.443/2.192 | 0.987/1.053 · 0.899/0.942 |
| Attrib-256 | 0.320/0.480 · 1.475/1.900 → 0.290/0.410 · 1.440/1.830 | 0.906/0.854 · 0.976/0.963 | 4.143/4.316 · 19.200/18.300 | 9.305/9.960 · 5.796/6.699 |
| Aquarium 500 | 2.985/3.940 · 5.595/6.850 → 3.050/3.880 · 5.770/6.940 | 1.022/0.985 · 1.031/1.013 | 2.140/2.388 · 4.049/4.258 | 6.556/7.494 · 6.925/7.808 |
| Aquarium 20K | 8.515/8.700 · 16.250/17.755 → 8.195/8.330 · 15.865/17.265 | 0.962/0.957 · 0.976/0.972 | 2.194/2.101 · 4.242/4.354 | 0.631/0.625 · 0.975/1.008 |
| Dynamic Cubemap | 2.315/3.105 · 4.740/5.690 → 2.325/3.035 · 4.655/5.570 | 1.004/0.977 · 0.982/0.979 | 3.496/3.701 · 6.896/6.711 | 11.898/13.666 · 9.692/8.244 |
| Suzanne 3000 | 5.070/5.985 · 8.365/9.305 → 4.895/5.860 · 8.210/9.225 | 0.965/0.979 · 0.981/0.991 | 1.043/1.114 · 1.747/1.750 | 2.761/3.220 · 2.800/3.083 |
| Interactive Cubes | 4.100/4.510 · 6.985/7.500 → 4.175/6.200 · 7.060/9.045 | 1.018/1.375 · 1.011/1.206 | 0.833/1.017 · 1.405/1.480 | 2.296/3.262 · 2.996/3.668 |
| Shapes Four | 3.090/4.195 · 5.720/7.225 → 2.990/3.985 · 5.635/6.915 | 0.968/0.950 · 0.985/0.957 | 1.480/1.703 · 2.769/2.936 | 4.695/5.576 · 5.786/6.084 |

### Browser Rust/Wasm

| Scene | Base → Task (ms) | Task / Base | Task / Chrome | Task / ANGLE |
| --- | ---: | ---: | ---: | ---: |
| Animometer 20K | 5.910/6.470 · 6.750/7.310 → 6.185/6.535 · 6.970/7.350 | 1.047/1.010 · 1.033/1.005 | 2.144/1.870 · 2.412/2.103 | 0.981/1.018 · 0.888/0.904 |
| Attrib-256 | 0.375/0.500 · 1.530/1.840 → 0.350/0.485 · 1.510/1.870 | 0.933/0.970 · 0.987/1.016 | 5.000/5.105 · 20.133/18.700 | 11.230/11.782 · 6.077/6.846 |
| Aquarium 500 | 3.365/4.300 · 5.910/7.070 → 3.325/4.510 · 5.915/7.605 | 0.988/1.049 · 1.001/1.076 | 2.333/2.775 · 4.151/4.666 | 7.147/8.711 · 7.099/8.557 |
| Aquarium 20K | 9.260/9.420 · 17.190/18.735 → 8.615/8.760 · 16.290/17.695 | 0.930/0.930 · 0.948/0.944 | 2.307/2.209 · 4.356/4.463 | 0.664/0.657 · 1.002/1.033 |
| Dynamic Cubemap | 2.695/3.505 · 4.960/6.000 → 2.815/3.510 · 5.125/6.085 | 1.045/1.001 · 1.033/1.014 | 4.233/4.280 · 7.593/7.331 | 14.405/15.805 · 10.671/9.006 |
| Suzanne 3000 | 4.950/5.870 · 8.235/9.260 → 4.855/5.930 · 8.190/9.280 | 0.981/1.010 · 0.995/1.002 | 1.034/1.127 · 1.743/1.761 | 2.739/3.258 · 2.793/3.102 |
| Interactive Cubes | 4.330/4.915 · 6.750/7.440 → 4.290/4.850 · 6.785/7.520 | 0.991/0.987 · 1.005/1.011 | 0.855/0.796 · 1.350/1.231 | 2.359/2.552 · 2.879/3.049 |
| Shapes Four | 3.420/4.455 · 6.115/7.230 → 3.345/4.260 · 5.985/7.010 | 0.978/0.956 · 0.979/0.970 | 1.656/1.821 · 2.941/2.977 | 5.253/5.961 · 6.145/6.168 |

### Node Rust/Dawn

| Scene | Base → Task (ms) | Task / Base | Task / Chrome | Task / ANGLE |
| --- | ---: | ---: | ---: | ---: |
| Animometer 20K | 2.831/2.893 · 3.454/3.552 → 2.832/2.891 · 3.454/3.552 | 1.001/0.999 · 1.000/1.000 | 0.982/0.827 · 1.195/1.016 | 0.449/0.450 · 0.440/0.437 |
| Attrib-256 | 0.032/0.041 · 0.205/0.220 → 0.032/0.042 · 0.213/0.229 | 1.000/1.035 · 1.037/1.042 | 0.457/0.442 · 2.838/2.295 | 1.025/1.019 · 0.857/0.840 |
| Aquarium 500 | 0.474/0.548 · 0.794/0.912 → 0.472/0.545 · 0.789/1.003 | 0.996/0.995 · 0.995/1.101 | 0.331/0.336 · 0.554/0.616 | 1.014/1.053 · 0.948/1.129 |
| Aquarium 20K | 11.243/11.554 · 14.188/15.504 → 11.301/11.598 · 14.272/15.131 | 1.005/1.004 · 1.006/0.976 | 3.026/2.925 · 3.816/3.816 | 0.871/0.870 · 0.877/0.883 |
| Dynamic Cubemap | 0.294/0.367 · 0.692/0.756 → 0.299/0.364 · 0.706/0.761 | 1.019/0.992 · 1.021/1.006 | 0.450/0.444 · 1.046/0.917 | 1.530/1.639 · 1.471/1.126 |
| Suzanne 3000 | 1.332/1.397 · 2.193/2.419 → 1.326/1.374 · 2.176/2.397 | 0.995/0.983 · 0.992/0.991 | 0.282/0.261 · 0.463/0.455 | 0.748/0.755 · 0.742/0.801 |
| Interactive Cubes | 2.318/2.398 · 2.880/2.997 → 2.309/2.403 · 2.875/2.999 | 0.996/1.002 · 0.998/1.001 | 0.460/0.394 · 0.572/0.491 | 1.270/1.264 · 1.220/1.216 |
| Shapes Four | 0.625/0.726 · 0.934/1.352 → 0.621/0.719 · 0.931/1.363 | 0.994/0.991 · 0.997/1.009 | 0.308/0.307 · 0.457/0.579 | 0.976/1.007 · 0.956/1.200 |

Chrome's timer steps were 0.005–0.010 ms and Node's minimum observed
steps ranged from 0.000041–0.000625 ms. The full sweep had no A/A lane.

Aquarium 20K CPU p50 fell **3.8% on JS** and **7.0% on Wasm**.
Attrib-256 fell 9.4% and 6.7%, respectively. Both default browser
lanes still issue all 20,110 physical Aquarium draws because the
gradient guard is unchanged. Interactive Cubes CPU p50 was 17% below
Chrome on JS and 14% below on Wasm, but the JS CPU p95 was 37.5%
above Base (two of three rounds slowed at p95).

The Animometer draw-count win did not become a CPU win. JS CPU p50
rose 2.1% and Wasm rose 4.7% despite the tenfold physical-draw
reduction on Wasm. Dynamic Cubemap JS CPU p50 was essentially flat
(+0.4%). Wasm rose 4.5%. Node has no runtime implementation change,
and its CPU medians stayed within 2% on all eight scenes. Its
Aquarium 500 completed p95 rose 10.1% in the full sweep. A separate
three-round rotation reversed it (1.009 → 0.943 ms) and the second
Task lane measured 0.977 ms. The A/B delta did not exceed the
0.300 ms maximum per-round A/A difference. This check did not
confirm a repeatable Node regression, but is not proof of zero
change. See `node-aquarium-control/`. These are whole-path
measurements and do not isolate individual edits.

## Verification and reproduction

- Portable `cargo fmt --all -- --check`, `cargo test --workspace
  --locked`, `node tools/rust.mjs abi`, `pnpm run doctor`,
  `pnpm check`, and `pnpm ci:check` passed. There were 586
  TypeScript and 124 native Rust unit tests. No Dawn, V8 or other
  runtime link was added to the Rust/C++ ABI check or required CI.
- `pnpm rust:build` rebuilt the 399,645-byte ABI7 browser core.
  `pnpm rust:test:wasm` passed all 113 tests on the rebuild and
  on the Base module using the legacy encodings. Tests cover
  same-slot foreign locations, signed zero, noncanonical vector
  words, old capabilities, arena growth and ordered replay.
- The pinned `pnpm native:build` and locked Node parity probe passed.
- All 273 Chrome Playwright tests passed with one GPU worker, with
  no skips or retries. The original CTS selection had 21 files and
  2,433 passing assertions per route, plus the isolated buffer case.
  The separate `conformance/canvas/render-after-resize-test.html`
  run passed 11/11 original assertions on each of native, JS and
  Wasm. The source revision was `39443210f7f81db4773eb104facadfb85d05dfa4`.

The receipts are under `artifacts/browser-sync/task-191/`.
`paired/` contains the revision/build hashes, per-round samples,
full-precision ratios, draw and IPC counters and raw pixel audits.
`checks/` contains command logs and exit statuses. The preflight
scorecard and failing Chrome receipt are retained separately. The
final campaign and tests use the resize observation handoff.

With the locked Mini toolchain and the pinned compiler and fixtures
available in both worktrees, reproduce the campaign and GPU checks
from the task checkout. Rebuild the Wasm and Node artifacts in both
the clean detached Base checkout and the Task checkout first.

```sh
out=artifacts/browser-sync/task-191
python3 tools/native-gpu-lock.py benchmarks/browser-sync/three-backend.mjs \
  "$BASE_WORKTREE" "$out/paired" --core-hotloops
python3 tools/native-gpu-lock.py packages/node/parity-probe.mjs "$out/parity.json"
python3 tools/native-gpu-lock.py node_modules/@playwright/test/cli.js test \
  --workers=1 --output "$out/playwright"
python3 tools/native-gpu-lock.py tools/conformance-run.mjs --backend all \
  --include '^conformance/canvas/render-after-resize-test\.html$' \
  --fresh --output "$out/original-resize"
```
