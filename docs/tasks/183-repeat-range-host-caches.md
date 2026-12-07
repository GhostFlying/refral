# Task 183 · Repeat draw ranges and native host caches

Base is `cc52918`. Tasks [181](181-native-angle-metal-comparison.md) and
[182](182-native-hot-facade-addon.md) isolate range validation, host lookups,
geometry ownership and duplicate uniform writes in the eight frozen scenes.

## Scope and acceptance

This task owns Rust semantic draw and uniform state, the portable native
executor ABI, Dawn host caches, and focused native/browser regression
fixtures. No JS semantic change or WebGL support expansion is intended.
Follow the [specification map](../spec-map.md) for WebGL1 draw validation and
GLES 2.0 uniform updates and queries. Only bypass validation when the full
planner has proved the same state and the nonempty canonical range fits its
cached vertex bound. Otherwise preserve the original error order, including
zero-count handling. Keep identical-operand run fusion independent of range
repetition.

1. Reuse validated draw state and native geometry descriptors. Keep the
   browser Wasm wire contract unchanged.
2. Write mapped float uniforms directly into stage storage and read back
   using the reflected stage layout. Validate current program and link
   generation before any write.
3. Reuse Dawn groups, geometry and pipeline state with bounded caches and
   fence-protected ownership. Validate covering-prefix size on each repeat.
4. Verify with `cargo fmt --all -- --check`, `cargo test --workspace --locked`,
   `node tools/rust.mjs abi`, `pnpm rust:build`, `pnpm rust:test:wasm`,
   `pnpm doctor`, `pnpm check`, `pnpm ci:check`, and `pnpm native:build`.
   Run the locked parity and geometry probes, original Node CTS and
   single-worker Chrome tests. Pair all eight hardware scenes with the base
   and ANGLE/Metal in three rotating rounds (30 warmup, 120 timed frames).
   Keep receipts in `artifacts/node-dawn/task-183/`.

## Implementation

- Rust arms a repeat only after publishing a nonempty default-target draw.
  A non-indexed hit checks the canonical mode and exclusive end against
  the cached minimum across consumed enabled streams. A miss goes back
  through the full validation order. VAO, buffer, executable and state
  mutations, errors, and reply boundaries clear the proof. Sampler writes
  clear it, fragment writes change its version, and vertex writes mark
  the row dirty. Indexed repeats and browser fused runs still require
  identical operands. Browser range draws keep the existing RFD8 geometry
  reference path, with no Wasm wire or capability change.
- Native ABI 6 forwards a range and vertex row directly. Dawn checks the
  actual packed prefix separately from the logical bound, and declines an
  uncovered range before consuming it. The full planner reuses its
  previous geometry descriptors and Dawn can extend the prefix from the
  exact source version. A covered repeat keeps the bound pass, pipeline,
  driver, and geometry. An unchanged row does not touch the uniform arena
  or slot 0. Changed ranges never extend an identical draw run.
- The current program index is set by validated selection. The retained
  current program keeps that index across deletion and relink, and link
  status and location generation are still checked. Mapped float values
  live only in the reflected stage block or blocks. Queries read one
  mapped block with its element and column strides. Unmapped floats,
  integers, booleans, and sampler units retain query storage.
- The host uses last hits for uniform groups, ordinary pipelines and
  adjacent geometry, and hash lookups for the underlying hot caches.
  Geometry and driver entries keep their bounded LRU budgets. Draws
  borrow buffer handles without buffer AddRef/Release pairs. Evicted
  owners stay with any pending template that still borrows them, even
  across an arena rewind. The rest move to the covering submission fence.

## Paired Apple M6 latency

Apple M6 ran macOS 27.2.1 (26B131), Node 24.14.0 (ABI 137, V8
13.6.233.17-node.41), Rust 1.94.1 and Chrome 158.0.8127.108. Node used
the pinned arm64 component build (Chromium `77a6c69`, Dawn `922930e`,
ANGLE `d1c0f87`). Dawn and direct ANGLE ran on Metal. Chrome's WebGPU
adapter was Apple metal-3 with no fallback. Fast API and two-stage fusion
were off. Exact build hashes are in `environment.json`.

Three rotating rounds used a fresh process per cell, 30 warmup frames
and 120 timed frames per round. Each cell pools 360 samples using
nearest-rank quantiles. CPU covers fixture work, input preparation and
copies, semantic validation, encoding and `gl.flush()`. Completed adds the
covering `gl.finish()` or browser GPU completion wait. Browser rAF is
outside the interval. Setup, presentation, readback and pixel audits
were off-clock. These are wall latencies, not GPU timestamps or FPS.
Observed timer steps were 0.000041–0.000583 ms in Node and about 0.005 ms
in Chrome. Warm caches are included in the measured paths.

Cells show **CPU p50/p95 · completed p50/p95** in ms.

| Scene | Base cc52918 auto | Task 183 auto | ANGLE/Metal |
| --- | ---: | ---: | ---: |
| Animometer | 4.120/4.179 · 4.794/4.891 | 4.056/4.118 · 4.738/4.804 | 6.294/6.374 · 7.844/8.156 |
| Attrib-256 | 0.108/0.116 · 0.331/0.344 | 0.046/0.057 · 0.265/0.278 | 0.031/0.062 · 0.207/0.266 |
| Aquarium 500 | 0.735/0.815 · 1.111/1.282 | 0.691/0.783 · 1.065/1.178 | 0.475/0.519 · 0.839/0.893 |
| Aquarium 20K | 14.075/14.377 · 17.325/18.108 | 13.930/14.331 · 17.213/18.393 | 13.089/13.439 · 16.348/17.423 |
| Dynamic Cubemap | 0.387/0.485 · 0.796/0.905 | 0.374/0.495 · 0.784/0.889 | 0.193/0.218 · 0.472/0.549 |
| Suzanne 3000 | 1.376/1.423 · 2.201/2.481 | 1.379/1.430 · 2.244/2.504 | 1.760/1.810 · 2.916/2.990 |
| Interactive Cubes | 2.977/3.257 · 3.645/3.935 | 2.755/2.883 · 3.394/3.549 | 1.885/1.978 · 2.430/2.547 |
| Shapes Four | 0.994/1.081 · 1.373/1.728 | 0.927/1.045 · 1.320/1.673 | 0.650/0.727 · 0.987/1.124 |

Attrib-256 CPU p50 fell 57%. ANGLE/Dawn measured **0.048/0.055 ·
0.253/0.294 ms**, close to Task 183's CPU median, while ANGLE/Metal
kept the lowest median. The warm audit issued 256 physical draws,
with 255 clean range repeats, no fusion, and one slot-0 bind. Aquarium
20K CPU p50 fell 1.0% and remained 6.4% above Metal. Its completed p95
rose 0.285 ms. Interactive Cubes CPU p50 fell 7.5%. Suzanne auto CPU
p50 was nearly unchanged, while ordinary improved from 2.046 to
1.988 ms. Unrounded figures and the full ordinary-policy cells are in
`timing.json` and `ratios.json`.

| Chrome Rust/Wasm control | Base | Task 183 |
| --- | ---: | ---: |
| Attrib-256 | 0.795/1.010 · 2.080/2.580 | 0.785/0.970 · 2.045/2.375 |
| Aquarium 20K | 7.905/8.420 · 11.930/12.380 | 7.840/8.245 · 11.855/12.195 |
| Animometer | 6.015/6.510 · 6.835/7.330 | 6.085/7.085 · 6.930/7.875 |

The Chrome controls are mixed. Attrib-256 and Aquarium 20K were modestly
lower on the median, while Animometer's CPU median and tail rose. No
native-only range path is enabled in those Wasm cells.

All 44 base-vs-task RGBA comparisons are byte-exact (0 changed pixels,
0 changed channels, maximum difference 0). These cover raw and presented
output for eight scenes under both policies, plus six offscreen Cubemap
faces per policy. This is Refral-to-Refral parity. The ANGLE comparison
here measures latency, with cross-route pixel differences documented in
Task 181. See `pixels/` and `pixel-comparison.json`.

To reproduce, build a detached `cc52918` checkout and the task checkout
with the locked Mini tools. The local `compare.mjs` receipt driver uses
`node-cell.mjs` and `chrome-cell.mjs` under `tools/native-gpu-lock.py`.
It rotates by round and scene index and keeps all raw samples in
`native/` and `chrome/`, with the audit in separate processes.

## Verification

- `cargo fmt --all -- --check`, `cargo test --workspace --locked`,
  `node tools/rust.mjs abi`, `pnpm run doctor`, `pnpm check`, and
  `pnpm ci:check` passed. There were 501 TypeScript tests and 117 Rust
  tests. The portable ABI check linked the Rust archive and system
  libraries only. Separate `pnpm rust:build` and `pnpm rust:test:wasm`
  runs verified all 109 actual-Wasm tests. Logs are in `checks/`.
- The pinned Node addon built with `pnpm native:build`. `parity.json`
  records the native parity and retention probe. `geometry/results.json`
  contains 165 assertions on two Node policies and three Chrome routes.
  The ordinary range probe recorded one prefix miss, two covered range
  repeats, one clean row, two slot-0 binds, and no fused rows. The native
  replacement/fence probe recorded 432 bytes retired before flush,
  432 after flush, and zero after finish. See `checks/native-correctness.log`.
- Node ran 109 pinned Khronos originals using `cts-include.txt`. The 105
  passing files and four existing platform gaps match the base per file
  and assertion count. All 30 uniform originals passed (1,059 assertions),
  including the named get-uniform, null-location and matrix tests.
  The full selection recorded 3,306 passing assertions and the same
  one failed assertion in the known CSS/compositor platform gap on both
  builds. See `cts/`, `cts-base/`, and `cts-comparison.json`.
- Chrome passed 43 targeted Playwright tests in one worker with the
  rebuilt Wasm, including geometry, VAOs, fusion, uniform order, program
  semantics, and original CTS. See `chrome-tests.json`,
  `chrome-cts.json`, and `chrome-cts-shared-buffer.json`.

```sh
out=artifacts/node-dawn/task-183
python3 tools/native-gpu-lock.py packages/node/parity-probe.mjs "$out/parity.json"
python3 tools/native-gpu-lock.py packages/node/geometry-correctness.mjs "$out/geometry"
python3 tools/native-gpu-lock.py packages/node/correctness.mjs
pnpm native:cts --include "$(cat "$out/cts-include.txt")" --timeout-ms 10000 --hard-timeout-ms 90000 --allow-nonpass --output "$out/cts"
python3 tools/native-gpu-lock.py node_modules/@playwright/test/cli.js test geometry-cache.spec.ts vertex-arrays.spec.ts draw-run-fusion.spec.ts ordered-uniforms.spec.ts uniform-batching.spec.ts program-spec.spec.ts cts.spec.ts --workers=1
```
