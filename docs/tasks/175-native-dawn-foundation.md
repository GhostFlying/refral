# Task 175 · Native Rust/Dawn foundation

Implemented on base `7a85a52`. The two Animometer scenes and the portable
gate are exercised independently. Literal equality to every fresh Chrome
route is not met for Animometer 20K because those references disagree at the
same frozen pose. The PR stays open for coordinator review.

## Scope and ownership

[ADR 017](../adr/017-native-dawn-backend.md) records the new Node execution
route. This task owns the narrow prepared-facade seam, portable Rust bridge and
ABI header, Dawn executor, V8 binding and Node package, separate dynamic ANGLE
control, fixture driver, and affected-module CI configuration. Browser factories,
the browser Rust Wasm artifact, and the historical Task 138 sources are unchanged.

The locked Node compiler bundle and local native build are explicit commands.
The Node entry can be imported without the bundle or addon. It loads them on
factory preparation, reports the actual Metal adapter, then returns a synchronous
factory. It has no fake GPUDevice, native fallback, or public V8 Fast API overlay.

```js
import { NodeCanvas, prepareNodeContextFactory } from './packages/node/index.mjs';

const factory = await prepareNodeContextFactory();
const canvas = new NodeCanvas(factory, 800, 600);
const gl = canvas.getContext('webgl');
// Use the ordinary WebGL methods, then await factory.dispose() when done.
```

## Specification and state

The pinned [specification map](../spec-map.md) remains authoritative. The new
path reuses these existing validations and asserts the following outcomes.

| Contract | What Task 175 exercises |
| --- | --- |
| WebGL buffer ownership and attribute range checking | Wrong context produces `INVALID_OPERATION`; mismatched wrapper kinds throw at the facade. Upload views are consumed before returning. Ordered draws use exact versions, including storage replacement, changing first/count and an indexed byte offset. A FLOAT index type is rejected before encoding. |
| GLES 2.10.1–4 and WebGL program invalidation | Synchronous compile/link diagnostics, two independent contexts and programs, a successful relink that invalidates old locations, and a failed current-program relink that rejects a subsequent draw without undoing earlier pixels. |
| GLES raster state, clear and readback | Ordinary and streamed masked/scissored clears, no stale pass bindings, bottom-left RGBA/UNSIGNED_BYTE reads, exact clipping and PACK_ALIGNMENT with a destination byte offset and untouched unrelated bytes. |
| GLES 5.1 completion | `flush` submits and `finish` waits for completion. The synchronous read waits for a covering aligned copy. Geometry eviction retains queued versions until a successful covering fence. |

The C ABI borrows call-time spans. The executor owns pending V rows and concrete
geometry references and flushes runs before intervening ordered operations.
The validated repeat scope is closed on queries, errors, resize, and state or
resource barriers. Certification uses the shared compiler's V-only variant.
Auto admission uses the preceding submission's draw count, a 16-row cutoff,
and miss backoff. Ready, pending, rejected and forced ordinary controls share the
same logical core. The inactive fragment placeholder never adds a dynamic
binding. The executor publishes default targets only. Sampled textures,
offscreen targets, stencil, point sprites, wider DOM inputs, and browser-equivalent
loss/restoration and surface presentation remain subsequent work.

## Verification and reproducibility

- `pnpm run doctor`, `cargo fmt --all -- --check`, `cargo test -p refral-native`,
  `pnpm check`, and `pnpm ci:check` exercise the CPU path, including Rust
  recording callbacks, TypeScript injection tests, and Linux check selection.
- `pnpm rust:test:wasm` and `pnpm exec playwright test program-spec.spec.ts dual-core-drawing.spec.ts draw-run-fusion.spec.ts`
  verify 109 actual-Wasm and 42 Chrome regressions. The shared semantic Wasm
  remains SHA-256 `cc341bfef014e525e2d0766da3f24eb142f1a793cfb2b282fcb861ab836214c0`.
- `pnpm native:build` uses the pinned local Chromium component build, Node
  24.14.0 (V8 13.6.233.17-node.41, ABI 137), Rust 1.94.1, and the existing
  compiler Wasm. It checks C/Rust field offsets, sizes and alignment before
  creating the device. It does not run from install or Linux required CI.
  The unmodified Task 138 comparator also rebuilt and ran a short Rust/Dawn
  Animometer smoke test, recorded separately in the legacy receipts.
- `pnpm native:verify --scenes animometer,animometer-attrib-256 --routes rust-dawn,angle-dawn --measure --repeat-audit`
  runs under the shared Mini GPU lock. It runs native assertions, strict
  decoded-pixel comparisons, off-clock counts and the full 30+120 frame
  measurement. It returns a nonzero status for any strict mismatch, including
  a mismatch between the fresh Chrome routes themselves.

Hardware is the Apple M6 Metal adapter, macOS 27.2.1 build 26B131. The Chrome
control is the freshly launched installed 158.0.8127.108. Chrome native uses ANGLE
Metal, the two Chrome Refral routes use WebGPU/Metal, and the dynamic Node ANGLE
control reports ANGLE WebGPU on the Dawn Metal device. Chromium/ANGLE/Dawn pins,
artifact SHA-256 hashes, and route metadata are in the environment receipt.
Animometer is pinned at `86355610e801bceb0b4f4da465c29699690b5b6f`. The only
scene modification is the existing Attrib-256 tune reduction and query parameter.

## Pixel and allocation results

The frozen audit uses tick 151, LCG seed 123456, virtual epoch 100000 ms and
800×600 at DPR 1. Each route has independent bottom-left raw and top-left
presented captures. Chrome presented is the actual canvas screenshot. Node
presented is the executor's own orientation-adjusted capture of the offscreen
target. The two scenes are fully opaque, so no compositor alpha policy is
inferred from this comparison.

- **Attrib-256** is byte-exact across the Node and Chrome routes, both raw and
  presented. There are 256 distinct ranges and 256 physical draws, 16 B of
  scene V data, one slot-0 bind, seven vertex binds, and zero fused draws.
- **Animometer 20K** auto and forced ready match both Chrome Refral routes
  byte-for-byte. Forced ordinary, pending, rejected and dynamic ANGLE/Dawn
  match Chrome native byte-for-byte. The two groups differ in three of
  480,000 pixels, by at most one channel value in RGB and zero in alpha.
  This is a strict mismatch, not a tolerance-based pass. All 24 A/A captures
  match independently. Overall, 104 of 144 pairwise raw and presented comparisons
  are byte-exact, including all 72 Attrib-256 comparisons.
- **20K execution** auto and ready encode four physical draws with 640,000 B
  of V storage data. Forced ordinary encodes 20,000 physical draws and writes
  5,115,520 B of aligned uniform upload data, including alignment gaps.
  Ordinary V payload is 640,000 B. Pending and rejected keep ordinary
  execution. The separate asymmetric-color/position correctness case
  compares all four modes exactly and verifies ordered replay.
- **Allocation and fencing** both warm native scenes create no new Dawn
  buffers, bind groups, or pipelines in the audit frame. The 530-version
  eviction test observes 432 B retained before and after flush and 0 B
  after the covering fence. The ANGLE control records off-clock live
  buffer/texture counts and bytes from the same Dawn diagnostic API. Chrome
  Refral records host counters. Chrome native does not expose Dawn allocations
  or retired-resource bytes. The warm 20K Dawn memory dump counts 29 live Buffers
  (14,680,200 B) for auto, 26 (17,825,928 B) for ordinary, and 4 (392 B) for
  ANGLE/Dawn. Attrib-256 counts 10 (4,536,380 B) for each Rust policy and 5
  (80,172 B) for ANGLE/Dawn. Counts are unchanged after the fence and include
  tracked internal staging where Dawn exposes it. No warm route reports a GL
  or Dawn validation error.

## Hardware timings

The raw timing receipts contain separate callback-through-flush CPU and
completed-frame wall measurements in milliseconds. Each cell has three
isolated Node or Chrome processes, 30 warmup and 120 timed frames per process,
with the routes rotated between rounds. The GPU lock is held across the run.
The timer starts before collecting and executing the scheduled callback,
including scene-side input preparation, facade conversion, core/host work and
submission. The completion clock adds `gl.finish()` for native WebGL and both
Node routes, or a covering WebGPU queue promise for the browser Refral routes.
It does not include display pacing or establish GPU-only time. Chrome Refral
includes its canvas presentation work through flush. Node measures headless
offscreen submission and captures images off-clock. Allocation snapshots and
GL-call census are separate from timed processes.

Nearest-rank percentiles pool the 360 samples per cell. The observed timer
step was about 0.005 ms in Chrome and below 0.001 ms in Node.

| Scene | Route | CPU p50 / p95 (ms) | Completed p50 / p95 (ms) |
| --- | --- | ---: | ---: |
| 20K | `node-rust-dawn auto` | 5.535 / 5.630 | 6.232 / 6.411 |
| 20K | `node-rust-dawn ordinary` | 9.112 / 9.215 | 10.933 / 11.491 |
| 20K | `node-angle-dawn` | 85.238 / 86.113 | 90.848 / 91.865 |
| 20K | `chrome-webgl` | 2.905 / 3.615 | 2.910 / 3.615 |
| 20K | `chrome-refral-js` | 6.235 / 6.835 | 7.020 / 7.625 |
| 20K | `chrome-refral-rust-wasm` | 6.160 / 6.685 | 6.970 / 7.525 |
| Attrib-256 | `node-rust-dawn auto` | 0.115 / 0.125 | 0.336 / 0.352 |
| Attrib-256 | `node-rust-dawn ordinary` | 0.112 / 0.123 | 0.326 / 0.347 |
| Attrib-256 | `node-angle-dawn` | 0.048 / 0.053 | 0.256 / 0.292 |
| Attrib-256 | `chrome-webgl` | 0.065 / 0.090 | 0.070 / 0.095 |
| Attrib-256 | `chrome-refral-js` | 0.555 / 0.710 | 1.835 / 2.330 |
| Attrib-256 | `chrome-refral-rust-wasm` | 0.815 / 1.000 | 2.100 / 2.495 |

Auto cuts 20K CPU p50 by 39% and completion p50 by 43% relative to the same
Node ordinary path. Chrome native remains faster on the two measured scenes.
Attrib-256 does not benefit from run admission. Its auto/ordinary difference
is small and neither admits a fused draw. See `delivery/pooled-timing.json`,
per-round `delivery/timing.json` and the individual `delivery/measure/` receipts.

## Delivery

Branch `p/luchengxuan/native-dawn-foundation` targets `main` and remains
unmerged for coordinator review. The delivery receipt records the current head
and required CI result. [PR #157](https://github.com/GhostFlying/refral/pull/157) Raw receipts are under `artifacts/node-dawn/task-175/`,
including `delivery/` for the final images, differences, timing arrays and
environment, plus the build, correctness, browser and CI handoff logs.
