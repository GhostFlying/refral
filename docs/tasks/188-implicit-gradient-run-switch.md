# Task 188 · Opt-in implicit-gradient draw runs

Base `3aacbba`. Follow [Tasks 180–187](../README.md),
[ADR 016](../adr/016-two-stage-draw-runs.md) and
[ADR 017](../adr/017-native-dawn-backend.md).

## Scope and acceptance

- The shared options, WebGL facade, BrowserHost, Node facade, addon and
  DawnHost own propagation of one opt-in admission switch. The linked
  fragment classifier, certification rules, GL validation and draw order
  stay unchanged. No semantic core or ABI changes.
- Cover ordinary, certified vertex-only and unaffected non-gradient paths
  in portable BrowserHost and Node tests. Verify real Chrome and Dawn
  execution with compiler-classified implicit sampling. The underlying
  ESSL and texture rules remain those in the [specification map](../spec-map.md).
- Run portable checks (`cargo fmt --all -- --check`,
  `cargo test --workspace --locked`, `node tools/rust.mjs abi`,
  `pnpm run doctor`, `pnpm check`, `pnpm ci:check`), actual Wasm
  (`pnpm rust:test:wasm`), and the locked native build, parity and guarded
  two-stage probes and single-worker Chrome fusion, uniform and CTS specs.
- Use the Node and Chrome cells for a locked three-round, 30-warmup,
  120-sample Aquarium 20K switch crossover with both native controls.
  Audit draw counts and decode pixels outside the timing interval.
  Check default Animometer 20K and Interactive Cubes, and keep logs and
  raw evidence under `artifacts/browser-sync/task-188/`.

## API contract

`allowImplicitGradientDrawRuns?: boolean` is a context preparation option
on `createWebGLOnWebGPU`, `prepareWebGLOnWebGPU` (also exported as
`prepareContextFactory`), `BrowserHost`, and `prepareNodeContextFactory`.
Both browser cores use BrowserHost. The Node facade forwards the same
option through `binding.create` into Dawn `Host::Config`.

Omission and `false` keep the Task 187 boundary for shaders marked
`fragmentUsesImplicitGradients`, including implicit texture sampling
and derivatives such as `dpdx`, `dpdy` and `fwidth`. Only explicit
`true` admits those shaders to the existing certification and
draw-run policy checks. Drivers can round the resulting derivatives or
implicit LOD differently when these draws are grouped. `ordinary`
disables all fusion with either setting. Missing classification still
denies fusion and non-gradient shaders are unaffected. The switch does
not change the V+F certificate, which still rejects derivatives and
implicit LOD. There is no Rust semantic core, Wasm protocol or native
executor ABI change.

## Aquarium 20K on Metal

The eight lanes ran in fresh processes, rotating the order each round
under the shared GPU lock. Each lane ran 30 warmups and 120 timed frames
per round. Values in the scorecard are nearest-rank p50/p95 in ms,
pooled from 360 samples. The frozen scene issued 20,110 indexed draws
per frame. The off-clock 1,024 × 1,024 RGBA audit advanced the same
workload to tick 151 (seed state `1999224375`) and verified matching
asset digests and draw ranges.

CPU wall time includes scene work, input preparation/copies, validation,
encoding and explicit flush. Completed wall time adds a covering WebGPU
queue fence in Refral Chrome or `gl.finish()` elsewhere. Setup, browser
rAF pacing, draw instrumentation and screenshots/readback were outside
the timers. Browser clock steps were 5 µs. Native clock steps are in
the raw receipts. Chrome WebGL's finish can return in the same clock
step as flush, so its completed column is not comparable to a hardware
GPU duration. Neither timer measures GPU duration or FPS.

Apple M6 ran macOS 27.2.1 (26B131), Chrome 158.0.8127.108 with
the `apple/metal-3` non-fallback adapter, Node 24.14.0 / V8
13.6.233.17-node.41, and Rust 1.94.1. Node used the native arm64
component build (Chromium `77a6c69`, Dawn `922930e`, ANGLE `d1c0f87`).
Both references reported ANGLE Metal Renderer on Apple M6. Native timer
steps observed in this run were 0.167–0.583 µs. Binary and fixture
digests and dylib paths are in `paired/environment.json`.

Pixel deltas below are changed pixels / pixels with any RGB channel
delta > 2 / maximum RGBA channel delta, from decoded framebuffer PNGs.
Physical draw and fused row counters are off-clock. The reference counts
are GL draw calls, not low-level driver command counts.

| Backend | Switch | CPU p50/p95 (ms) | Completed p50/p95 (ms) | Physical draws | Fused rows | RGBA delta vs. off |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Browser JS | Off | 9.285/9.505 | 17.370/19.150 | 20,110 | 0 | — |
| Browser JS | On | 7.135/7.350 | 11.115/11.425 | 215 | 19,912 | 25/0/2 |
| Browser Rust/Wasm | Off | 10.375/11.300 | 18.960/20.880 | 20,110 | 0 | — |
| Browser Rust/Wasm | On | 7.915/8.190 | 11.930/12.270 | 155 | 19,996 | 25/0/2 |
| Node Rust/Dawn | Off | 11.762/12.120 | 14.761/15.732 | 20,110 | 0 | — |
| Node Rust/Dawn | On | 7.909/8.197 | 9.909/11.260 | 146 | 19,981 | 41/7/5 |
| Chrome Native WebGL | Reference | 3.710/3.935 | 3.715/3.935 | 20,110 | — | — |
| Node ANGLE/Metal | Reference | 13.088/13.446 | 16.346/17.434 | 20,110 | — | — |

Switch-off `auto` matched `ordinary` within each backend and across
all three (0/0/0 for all 15 raw pairs). Switch-on JS and Wasm were
also identical to each other. No switch comparison changed alpha.
The independent native references were byte-exact with each other and
differed from Refral off by 141,409/18,754/78. These reference differences
are separate from the opt-in change. Completed medians fell by 36.0%
(JS), 37.1% (Wasm) and 32.9% (Dawn).

## Verification and receipts

Portable checks passed with 557 TypeScript unit tests, 123 native Rust
tests and a Dawn-free Rust/C++ ABI link. All 111 actual-Wasm tests
passed. The pinned native build, parity probe and guarded two-stage
probe passed. Dawn's implicit texture fixture encoded 64 separate
draws with the switch off, one draw with 64 fused rows when on, and
64 separate draws with `ordinary` plus the switch on. All three lanes
produced the same fixture pixel. All 22 targeted Chrome tests passed,
including the switch on both browser cores, 21 original Khronos CTS
files (2,433 assertions per backend), and the isolated Buffer case
(74 assertions per backend).

The default-switch spot check used one 30-warmup, 30-sample round.
Animometer 20K still encoded 4 / 30 / 4 physical draws on JS, Wasm
and Dawn. Interactive Cubes still encoded 2,000 on each. The fresh
base `3aacbba` audits matched Task 188 in draw counts and raw RGBA
on both scenes and all three routes. The generic verifier returned
nonzero on both revisions for the same Animometer reference/ordinary
delta at this pose (21 pixels, max channel delta 1, no alpha changes).
No tolerance changed. See `default-scenes/`, `default-scenes-base/`,
and `default-base-equivalence.json`.

Receipts are under `artifacts/browser-sync/task-188/`. See `checks/`
for command logs, `parity.json` and the Playwright/CTS JSON reports for
correctness, and `paired/` for the crossover audit, decoded pixel diffs,
per-round samples, and pooled timings. The benchmark is reproducible
with the locked Mini toolchain and pinned compiler/Wasm/native builds.

```sh
out=artifacts/browser-sync/task-188
python3 tools/native-gpu-lock.py packages/node/parity-probe.mjs "$out/parity.json"
python3 tools/native-gpu-lock.py packages/node/two-stage-probe.mjs --guarded-auto
python3 tools/native-gpu-lock.py node_modules/@playwright/test/cli.js test \
  draw-run-fusion.spec.ts ordered-uniforms.spec.ts cts.spec.ts --workers=1
python3 tools/native-gpu-lock.py packages/node/verify.mjs \
  --scenes aquarium-20k --routes rust-dawn,angle-metal --implicit-gradient-crossover \
  --no-correctness --measure --rounds 3 --warmup 30 --samples 120 --output "$out/paired"
```

Pass `--allow-implicit-gradient-runs` to a single Node or Chrome cell
or to `verify.mjs` to opt in without a crossover. The equivalent
environment setting is `REFRAL_ALLOW_IMPLICIT_GRADIENT_RUNS=1`.

For the default spot check, use `verify.mjs --scenes
animometer,interactive-cubes --routes rust-dawn --no-correctness
--measure --rounds 1 --warmup 30 --samples 30` with the same lock.
Repeat just the audit on the base checkout and compare each route's
raw RGBA and counters.
