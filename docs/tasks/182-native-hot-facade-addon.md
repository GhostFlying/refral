# Task 182 — Native hot facade and addon

Base `0282800`. [Task 181](181-native-angle-metal-comparison.md) supplies the
frozen scenes, Metal comparator, and profile motivation. This task changes
dispatch, not the WebGL profile, compiler, semantic cores, or Rust/Wasm ABI.

The integration owner covers the shared typed contract and interfaces
(`packages/core-api`, `packages/webgl`), the JS and Rust/Wasm adapters
(`packages/core-js`, `packages/core-wasm`), and the Node adapter and addon
(`packages/node`, `native/node-addon`). Implement fixed operands first,
preserve generic fallback for external cores, then verify the shared facade,
native receiver/view lifetimes, and surface resize behavior. Compare the
clean base, candidate, and direct ANGLE/Metal under the GPU lock.

[Specification map](../spec-map.md) covers receiver branding and WebIDL
conversion, uniform validation and link generations, buffer and VAO binding,
raster validation, and resize semantics. The hot calls must preserve arity,
left-to-right conversions, reentrancy, null locations, foreign objects,
loss/restoration, and draw-time snapshots. Keep original CTS tests unchanged.

Acceptance uses the pinned Mini toolchain and existing entry points
`cargo fmt --all -- --check`, `cargo test -p refral-native`, `node tools/rust.mjs abi`,
`pnpm doctor`, `pnpm check`, `pnpm ci:check`, `pnpm rust:test:wasm`,
`pnpm native:build`, the locked parity probe, targeted original Node CTS and
single-worker Chrome tests. Pair all eight frozen hardware scenes in three
rotating rounds (30 warmup, 120 timed frames). Off-clock pixels and profiles
are checked separately. Receipts go under `artifacts/node-dawn/task-182/`.

## Implementation

- Program, texture, buffer, VAO and raster calls use typed dispatch on all
  three backends. The facade still owns arity, left-to-right WebIDL conversion
  and wrapper identity. A core can omit typed methods and use the existing
  generic contract. Browser Rust writes the same FIFO wire records and keeps
  the existing immediate transport for unbatchable calls or older modules.
  A borrowed matrix is copied before capacity replay can mutate its source.
- Contexts with no hidden keys are plain objects. Their dispatch and program
  wrapper handles use JS private fields, so reflection and freezing do not
  expose or invalidate a brand. Browser contexts that hide keys retain the
  original Proxy and a WeakMap receiver lookup. The first candidate used
  private fields for proxied receivers and regressed browser timings. A saved
  operation still accepts an authentic receiver using either representation.
- Built-in NodeCanvas setters update a revision and still resize
  synchronously. Draws and clears skip the two dimension getters when the
  revision is unchanged. Structural canvases and subclasses keep polling.
- Node's typed calls go directly to the addon, including explicit
  flush/finish. The native instance slot count is unchanged. Signed V8
  callbacks load one internal External; the environment's set is used only
  to manage teardown. A constructor-created but uninitialized receiver is
  rejected, and a disposed receiver still reaches the existing disposed
  check. Fixed callbacks read an attached nonshared ArrayBuffer's V8
  `Data()` directly after checking length and offset. The generic argument
  reader still owns a backing store across potentially reentrant property
  access. No Rust, Wasm or addon C ABI changed.

## Paired Apple M6 latency

The clean base is `0282800`. Chrome 158.0.8127.108, Node 24.14.0 ABI 137
and V8 13.6.233.17-node.41 ran on Apple M6, macOS 27.2.1 (26B131). Node
used Dawn/Metal and direct ANGLE/Metal from the pinned arm64 build
(Chromium `77a6c69`, Dawn `922930e`, ANGLE `d1c0f87`). Chrome WebGPU
reported Apple metal-3 without fallback. The release Wasm and compiler
binaries were identical to base. No Fast API or experimental two-stage
executable was enabled.

Three rotating rounds used a fresh process per cell, with 30 warmup and
120 timed frames per round. Each cell pools 360 observations with
nearest-rank p50/p95. CPU includes fixture work, input preparation/copies
and render through `gl.flush()`. Completed includes the covering
`gl.finish()`/GPU wait on the same frame. Browser cells start after real
rAF, outside the measured interval. Startup, presentation, readback,
pixel audits and profiling are off-clock. These are frame wall latencies,
not GPU timestamps or display FPS. Observed timer steps were
0.000041–0.000541 ms for Node and approximately 0.005 ms for Chrome.

Each cell is **CPU p50/p95 · completed p50/p95** in ms.

| Scene | Base auto | Task 182 auto | Base ordinary | Task 182 ordinary | ANGLE/Metal |
| --- | ---: | ---: | ---: | ---: | ---: |
| Animometer | 5.386/5.521 · 6.089/6.226 | 4.174/4.474 · 4.845/5.120 | 9.094/9.287 · 10.891/11.490 | 7.814/7.921 · 9.390/10.121 | 6.306/6.550 · 7.863/8.262 |
| Attrib-256 | 0.109/0.116 · 0.321/0.331 | 0.105/0.113 · 0.319/0.337 | 0.108/0.117 · 0.322/0.340 | 0.104/0.116 · 0.317/0.339 | 0.036/0.038 · 0.210/0.251 |
| Aquarium 500 | 0.884/0.961 · 1.281/1.422 | 0.743/0.831 · 1.127/1.267 | 0.887/0.967 · 1.282/1.469 | 0.768/0.858 · 1.144/1.312 | 0.486/0.545 · 0.851/0.909 |
| Aquarium 20K | 15.746/16.111 · 19.088/20.641 | 14.197/14.671 · 17.591/18.480 | 15.565/15.970 · 18.907/20.918 | 14.209/14.485 · 17.466/18.321 | 13.055/13.372 · 16.343/17.195 |
| Dynamic Cubemap | 0.473/0.572 · 0.860/0.950 | 0.387/0.487 · 0.791/0.881 | 0.469/0.565 · 0.867/0.949 | 0.384/0.495 · 0.789/0.878 | 0.197/0.217 · 0.476/0.502 |
| Suzanne 3000 | 1.885/1.943 · 2.953/3.016 | 1.396/1.453 · 2.244/2.513 | 2.538/2.724 · 3.765/3.945 | 2.054/2.127 · 3.254/3.333 | 1.779/1.847 · 2.935/2.995 |
| Interactive Cubes | 3.576/4.175 · 4.307/4.833 | 2.969/3.089 · 3.628/3.828 | 3.514/3.667 · 4.266/4.413 | 2.970/3.129 · 3.624/3.801 | 1.885/2.248 · 2.426/2.861 |
| Shapes Four | 1.162/1.272 · 1.563/1.928 | 0.983/1.054 · 1.352/1.763 | 1.171/1.286 · 1.595/1.949 | 0.998/1.072 · 1.371/1.761 | 0.651/0.722 · 0.989/1.128 |

Differences are task minus reference (ms). Ratios are task divided by
reference. Values below 1 are faster. Deltas and ratios use the unrounded
quantiles.

| Scene | Policy | Δ base | Task/base | Δ Metal | Task/Metal |
| --- | --- | ---: | ---: | ---: | ---: |
| Animometer | auto | -1.212/-1.046 · -1.245/-1.106 | 0.775/0.810 · 0.796/0.822 | -2.131/-2.075 · -3.018/-3.142 | 0.662/0.683 · 0.616/0.620 |
| Animometer | ordinary | -1.280/-1.366 · -1.501/-1.369 | 0.859/0.853 · 0.862/0.881 | +1.508/+1.371 · +1.527/+1.859 | 1.239/1.209 · 1.194/1.225 |
| Attrib-256 | auto | -0.004/-0.004 · -0.003/+0.006 | 0.961/0.970 · 0.992/1.017 | +0.069/+0.075 · +0.108/+0.086 | 2.939/3.000 · 1.513/1.343 |
| Attrib-256 | ordinary | -0.004/-0.001 · -0.005/-0.001 | 0.964/0.991 · 0.986/0.997 | +0.068/+0.079 · +0.107/+0.088 | 2.913/3.102 · 1.507/1.351 |
| Aquarium 500 | auto | -0.140/-0.130 · -0.154/-0.155 | 0.841/0.865 · 0.880/0.891 | +0.258/+0.286 · +0.276/+0.358 | 1.531/1.524 · 1.325/1.394 |
| Aquarium 500 | ordinary | -0.120/-0.109 · -0.138/-0.157 | 0.865/0.887 · 0.892/0.893 | +0.282/+0.312 · +0.294/+0.403 | 1.581/1.572 · 1.345/1.444 |
| Aquarium 20K | auto | -1.549/-1.440 · -1.496/-2.161 | 0.902/0.911 · 0.922/0.895 | +1.142/+1.300 · +1.248/+1.285 | 1.088/1.097 · 1.076/1.075 |
| Aquarium 20K | ordinary | -1.356/-1.486 · -1.441/-2.597 | 0.913/0.907 · 0.924/0.876 | +1.155/+1.113 · +1.123/+1.125 | 1.088/1.083 · 1.069/1.065 |
| Dynamic Cubemap | auto | -0.086/-0.085 · -0.069/-0.069 | 0.818/0.852 · 0.920/0.927 | +0.190/+0.270 · +0.315/+0.379 | 1.963/2.243 · 1.661/1.756 |
| Dynamic Cubemap | ordinary | -0.085/-0.070 · -0.078/-0.071 | 0.818/0.875 · 0.910/0.925 | +0.187/+0.277 · +0.313/+0.377 | 1.948/2.276 · 1.657/1.751 |
| Suzanne 3000 | auto | -0.489/-0.490 · -0.708/-0.503 | 0.741/0.748 · 0.760/0.833 | -0.383/-0.393 · -0.691/-0.481 | 0.785/0.787 · 0.765/0.839 |
| Suzanne 3000 | ordinary | -0.485/-0.598 · -0.512/-0.612 | 0.809/0.781 · 0.864/0.845 | +0.275/+0.280 · +0.318/+0.339 | 1.155/1.152 · 1.108/1.113 |
| Interactive Cubes | auto | -0.607/-1.086 · -0.679/-1.004 | 0.830/0.740 · 0.842/0.792 | +1.083/+0.841 · +1.202/+0.967 | 1.574/1.374 · 1.495/1.338 |
| Interactive Cubes | ordinary | -0.544/-0.538 · -0.643/-0.612 | 0.845/0.853 · 0.849/0.861 | +1.084/+0.881 · +1.197/+0.940 | 1.575/1.392 · 1.493/1.329 |
| Shapes Four | auto | -0.179/-0.218 · -0.211/-0.166 | 0.846/0.829 · 0.865/0.914 | +0.332/+0.332 · +0.363/+0.635 | 1.509/1.460 · 1.367/1.563 |
| Shapes Four | ordinary | -0.174/-0.214 · -0.225/-0.188 | 0.852/0.833 · 0.859/0.903 | +0.346/+0.350 · +0.382/+0.634 | 1.532/1.484 · 1.386/1.562 |

Both Node policies lowered CPU p50 on every scene. Auto is faster than
Metal on Animometer and Suzanne, but still takes 1.57× Metal's CPU p50 on
Interactive Cubes and 1.09× on Aquarium 20K. Attrib-256 auto completed
p95 was 0.006 ms higher than base despite a lower CPU median.

### Chrome controls

| Scene | Core | Base | Task 182 | Δ base |
| --- | --- | ---: | ---: | ---: |
| Interactive Cubes | JS | 4.555/5.360 · 6.890/7.980 | 4.395/6.195 · 6.845/8.640 | -0.160/+0.835 · -0.045/+0.660 |
| Interactive Cubes | Rust/Wasm | 4.910/5.585 · 6.970/7.820 | 4.820/5.535 · 6.910/8.020 | -0.090/-0.050 · -0.060/+0.200 |
| Aquarium 20K | JS | 7.240/7.400 · 11.240/11.485 | 7.160/7.360 · 11.180/11.440 | -0.080/-0.040 · -0.060/-0.045 |
| Aquarium 20K | Rust/Wasm | 7.935/8.320 · 11.940/12.305 | 7.885/8.350 · 11.915/12.340 | -0.050/+0.030 · -0.025/+0.035 |
| Animometer | JS | 6.195/6.590 · 6.980/7.360 | 6.130/6.375 · 6.915/7.200 | -0.065/-0.215 · -0.065/-0.160 |
| Animometer | Rust/Wasm | 6.065/6.440 · 6.905/7.230 | 6.125/6.580 · 6.950/7.415 | +0.060/+0.140 · +0.045/+0.185 |

The browser result is mixed. CPU medians moved by at most 0.160 ms.
The JS Interactive Cubes p95 rose by 0.835 ms CPU and 0.660 ms completed.
Rust/Wasm Animometer rose by 0.060 ms CPU p50. These controls do not establish
a universal browser speedup.

## V8 attribution and pixels

The same auto-policy fixtures were profiled separately with a requested
1 ms V8 sampling interval and 5 s warm loop. Counts below include only
render-through-flush samples. The V8 leaf can include time spent in the
native callback, so these counts are not CPU latency measurements.

| Scene | Base generic `invoke` hits / render samples | Task 182 generic `invoke` hits / render samples | Leading Task 182 samples |
| --- | ---: | ---: | --- |
| Interactive Cubes | 1,026 / 2,868 (35.8%) | 0 / 2,817 | `drawElements` 513, `uniform3f` 487, `threeFrame` 249 |
| Aquarium 20K | 633 / 2,747 (23.0%) | 7 / 2,722 (0.26%) | `flush` 686, `pseudoRandom` 578, `drawElements` 421 |

The seven remaining Aquarium samples are from attribute setup through the
cold generic path. The covering host work is still visible in `flush`.
Profiles and stacks are in `v8/` and `v8-summary.json`.

Every base vs candidate RGBA comparison is byte-exact. The 44 comparisons
cover raw and presented output in eight scenes for each policy plus the
six offscreen Cubemap faces for each policy. Audit captures and scene
signatures are in `pixels/` and `pixel-comparison.json`. This is parity
with the same Refral policy at base, so the existing Refral vs Metal pixel
differences in [Task 181](181-native-angle-metal-comparison.md) still apply.

## Verification and reproduction

Use the locked Mini toolchain and the pinned component build from
[Task 181](181-native-angle-metal-comparison.md). The portable checks and ABI
test do not link V8 or Dawn. The actual-Wasm tests use the existing pinned
release binary because the Rust crates did not change.

- Portable checks passed, including 501 TypeScript unit tests, 22 native
  Rust tests, the C ABI layout check, and 109 actual-Wasm tests. Logs are in
  `checks/`. The experimental Fast API callbacks were syntax-checked
  against the locked headers and were not used for timing.
- The native parity probe passed receiver and backing-store checks,
  multi-context identity, reentrant resize, loss/restoration and retirement.
  See `parity.json`. The selected 88 unmodified Khronos WebGL1 originals
  at `39443210f7f81db4773eb104facadfb85d05dfa4` passed all 3,904 assertions.
  The filter and per-file logs are in `cts-include.txt` and `cts-final/`.
- Chrome passed all 54 targeted Playwright tests, including original CTS,
  programs/uniforms, buffer sources, VAOs, wrapper identity, resize,
  completion and draw-run ordering. See `chrome-tests.json`,
  `chrome-cts.json` and `chrome-cts-shared-buffer.json`. No declared
  support or CTS baseline gaps changed.

```sh
cargo fmt --all -- --check
cargo test -p refral-native
node tools/rust.mjs abi
pnpm run doctor
pnpm check
pnpm ci:check
pnpm rust:test:wasm
pnpm native:build
python3 tools/native-gpu-lock.py packages/node/parity-probe.mjs artifacts/node-dawn/task-182/parity.json
pnpm native:cts --include "$(cat artifacts/node-dawn/task-182/cts-include.txt)" --timeout-ms 10000 --hard-timeout-ms 90000 --output artifacts/node-dawn/task-182/cts-final
python3 tools/native-gpu-lock.py node_modules/@playwright/test/cli.js test program-spec.spec.ts ordered-uniforms.spec.ts uniform-batching.spec.ts buffers.spec.ts buffer-sources.spec.ts vertex-arrays.spec.ts draw-run-fusion.spec.ts webgl-interface-identity.spec.ts canvas-resize.spec.ts finish.spec.ts cts.spec.ts --workers=1
```

For paired timing, build both the clean detached base and the task
checkout. Run `packages/node/node-cell.mjs` as
`<scene> <route> <policy> measure <output-stem> 30 120` in the checkout
under test. Run Chrome controls using `packages/node/chrome-cell.mjs`
with `<scene> <route> measure <output-stem> 30 120`. Shift the starting
lane by the zero-based round plus scene index. Keep the whole campaign
under `tools/native-gpu-lock.py` and use `audit`/profile processes
separately. The local `compare.mjs` harness, `environment.json`, raw
`native/` and `chrome/` receipts, pooled summaries and unrounded
`ratios.json` are under `artifacts/node-dawn/task-182/`.
