# Task 176 · Native textures and Aquarium

Base `cde9364`. Depends on [Task 175](175-native-dawn-foundation.md), the
private native executor boundary in [ADR 017](../adr/017-native-dawn-backend.md),
the existing compiler artifacts and Rust texture/raster semantics, and the pinned
WebGLSamples sources. The browser reference lanes use the existing Wasm artifact.

## Scope and plan

1. The facade adds a per-runtime image-source adapter. The Node package owns
   image brand, origin, readiness, PNG and platform JPEG decoding, and the
   fixture DOM, asset loader, deterministic scheduler and scene entry points.
2. The Rust native bridge owns explicit C resource records, sampled bindings,
   call-time spans, resource publication order and recording-host coverage.
   The integrating changes own the ABI header, V8 adaptation and compiler
   layout metadata. No Dawn symbols are required for native Rust unit tests.
3. The Dawn host owns exact versions, sampled views, mip passes and fenced
   resources, default framebuffer raster and depth state, uniform arenas,
   index buffers and V-only execution. Offscreen render passes are Task 177.
4. The independent ANGLE control uses its own EGL context and GLES APIs with
   the same platform source inputs. Verification joins five routes and records
   exact pixel status separately from deltas and completed-frame timings.

## Specification mapping

The [pinned specification map](../spec-map.md) applies to both Rust transports.

| Operation | Required assertion |
| --- | --- |
| DOM image input and pixel storage | Check genuine source identity, origin and readiness, then validate the upload. Return-time consumption of straight, top-left RGBA does not apply typed row alignment. Apply flip/PMA once, before channel reduction. |
| Image definitions, subimages, mip generation and sampling | Validate exact face/level, format, type, extents and the current binding. POT mip generation reads the predecessor at the point of the command. NPOT restrictions and missing/incompatible cube faces or levels sample opaque black. Preserve earlier draw versions through redefinition, updates and retirement. |
| Buffer and indexed draws | Honor view offsets, alignment and exact version and range checks. Updates consume input synchronously. Queued draws retain the previous geometry version. |
| Uniform, raster and clear state | Rust validates locations/link generations and normalized values. A draw observes its own V row, F row, textures and raster state. Indexed draw runs preserve primitive and draw order. |

## Implementation

The Node runtime supplies a narrow branded image source to the existing facade.
PNG uses pngjs. JPEG uses the pinned Chromium libjpeg-turbo decoder with the
same accurate DCT and upsampling settings as Blink. skcms converts tagged RGB
when needed, and ImageIO reads EXIF orientation. The service retains straight,
top-left RGBA8, including transparent RGB for PNG. The Rust texture operation
owns the normalized data before the JavaScript call returns. The browser source
brands, extraction pipeline and Wasm wire protocol are unchanged.

Private native ABI v2 carries exact texture versions and ordered resource
operations, reflected sampled slots, index type/offset, V/F slices and F
adjacency. The host resolves immutable images into 2D or six-layer mip chains,
generates each mip from its predecessor in a box-reduction render pass, and
uses opaque-black fallbacks for incomplete samplers. Texture replacement
invalidates dependent sampled views and groups and retirement uses a covering
GPU fence. Sampled bindings use a last hit and a 64-entry LRU across layouts.
Float filtering is enabled only when the device enabled the Dawn feature.

The default target has depth/stencil storage using
`Depth24PlusStencil8`, with depth and raster state applied on draw or clear.
Index caching widens u8 to u16, preserves u16 and u32, and keys on exact buffer
versions. V and F rows stream into separate 256 KiB arenas. F uses adjacent
version reuse, small V rows can reuse unchanged bytes, and pass bindings shadow
slot 0. V-only indexed runs use compiler certification and a 1,024-draw prior
submission window. Short-run backoff can no longer suppress all rows of a
subsequent compatible fish run. Aligned storage regions share the bounded page
budget.

The Node fixture loads the pinned original HTML, TDL, jQuery/UI, JSON models,
and image assets in one realm. It handles parser-inserted scripts and asynchronous
load events and applies the existing deterministic clock/seed and VR-disable
adaptation without altering the upstream checkout. The DOM is scoped to this
fixture and does not implement a browser compositor, general CORS fetching, or
Canvas2D sources. User-created offscreen framebuffer execution, stencil
operations and broader DOM/media parity remain subsequent work.

## Acceptance commands

- `cargo fmt --all -- --check`, `cargo test -p refral-native`,
  `pnpm run doctor`, `pnpm check`, `pnpm ci:check`, `pnpm rust:test:wasm`.
- `pnpm exec playwright test dom-imagedata.spec.ts host-sampled-images.spec.ts ordered-uniforms.spec.ts draw-run-fusion.spec.ts`.
- `pnpm native:build`, native pixel and mip probes, and
  `pnpm native:verify --scenes animometer,animometer-attrib-256,aquarium,aquarium-20k --routes rust-dawn,angle-dawn --measure --output artifacts/node-dawn/task-176/delivery`.
- Record independent raw and presented comparisons, required draw counts,
  errors, allocation and retention audits, and three 30+120 frame rounds
  under the Mini lock in `artifacts/node-dawn/task-176/`.

## Correctness and environment

The Mini used Apple M6 Metal, macOS 27.2.1 build 26B131, Node 24.14.0, V8
13.6.233.17-node.41 (ABI 137), Rust 1.94.1, and fresh installed Chrome
158.0.8127.108. The native Chromium, Dawn and ANGLE pins are
`77a6c69fa3d914688d149bfa4f427f9be4bcc1cb`,
`922930e3193753e58591f14a96ab116e5d630964`, and
`d1c0f87e4626e19a4803cda526afa7eeffbe109a`. The shared browser Wasm
remained SHA-256 `cc341bfef014e525e2d0766da3f24eb142f1a793cfb2b282fcb861ab836214c0`.
The recorder lists build, linked-library and fixture hashes in
`delivery/environment.json`. The measurement revision is `8328d66`, before
this report's evidence was added.

- The portable suite passed 486 TS tests, including 14 Node tests. Rust
  formatting, workspace Clippy/tests, 11 native bridge tests, and the metadata
  gate passed. `node tools/rust.mjs abi` linked only the Rust static archive
  and the C++ standard library for the cross-language layout check.
- Actual-Wasm passed 109 tests without rebuilding the shared binary. The
  Playwright command ran the four selected specs with one locked Chrome worker
  and passed 30 tests.
- `python3 tools/native-gpu-lock.py packages/node/textures-correctness.mjs`
  passed native assertions and fresh comparisons against Chrome Native, Chrome
  Refral JS, and Chrome Refral Rust/Wasm. The checks include indexed draws
  across subupdates, ordered uniforms, depth/blend/cull/mask, explicit mip and
  cube sampling, NPOT fallback, texture copies, and PNG flip/PMA with an
  8-byte alignment setting. The cache probe forced eviction and observed a
  cross-switch LRU hit, a last hit, and no new views when revisiting an evicted
  group. A texture replacement retained 756 B before and after submit and 0 B
  after the covering read/finish. See `texture-probes/results.json`.

The platform decoder reproduced both real Aquarium base textures exactly in
all four routes. GPU-generated level 1 matched both Chrome Refral cores
exactly. Native Chrome differed at rounding ties.

| Asset | Level | Chrome Refral JS and Wasm, differing texels | Chrome Native, differing texels / alpha / max channel |
| --- | ---: | ---: | ---: |
| `GlobeInner_NM.png` | 0 | 0 | 0 / 0 / 0 |
| `GlobeInner_NM.png` | 1 | 0 | 36,803 / 3,233 / 1 |
| `SmallFishA_DM.jpg` | 0 | 0 | 0 / 0 / 0 |
| `SmallFishA_DM.jpg` | 1 | 0 | 79 / 0 / 1 |

## Frozen scenes and comparator limitation

The two Aquarium fixtures use WebGLSamples revision
`6d56695888ec72b1ef2674498e307f1ab4310226` with all 28 original models, the
original six JPEG faces and texture sets. Animometer uses
`86355610e801bceb0b4f4da465c29699690b5b6f`. Audits use tick 151, LCG seed
123456 and virtual epoch 100000 ms. The two Aquarium targets are opaque
1024×1024 buffers shown at 800×600 CSS pixels at DPR 1. Raw files carry
bottom-left rows. Node flips rows and independently bilinear-resizes its
canvas. A full Chrome page screenshot includes the HUD. A separate real
Chrome canvas-only capture isolates resampling, without substituting browser
pixels for Node presented output.

Both Aquarium ANGLE/Dawn controls take the same fixture through the expected
610/20,110 draws and return `GL_NO_ERROR`, but the pinned ANGLE WebGPU backend
passes a six-layer cube mip view to a blit whose sampled layout expects 2D.
Dawn rejects the bind group with `e2DArray` versus `e2D`. Both audits record
333 Dawn diagnostics, including downstream validation errors. The original
captures remain in the receipt as invalid controls. There is no replacement mip path
and no scored performance number for these two cells. The full verification
command exits nonzero for these validation errors. ANGLE/Dawn continues to
run the two Animometers.

## Pixel results

Each table cell is **different pixels / RGB delta greater than two / maximum
channel delta**. Alpha agrees in every listed comparison. Native Chrome
remains distinct from the Refral mip path. The two Chrome Refral routes are
byte-exact to each other in both Aquarium captures.

| Node Rust/Dawn | Chrome .108 reference | Raw 1024² | Node presented vs Chrome canvas only | Node presented vs full Chrome screenshot |
| --- | --- | ---: | ---: | ---: |
| Aquarium 500 auto or ordinary | Refral JS and Wasm | 0 / 0 / 0 | 42,819 / 0 / 1 | 103,036 / 66,249 / 236 |
| Aquarium 500 auto or ordinary | Native | 131,161 / 22,263 / 78 | 100,303 / 9,157 / 36 | 157,568 / 75,325 / 236 |
| Aquarium 20K auto | Refral JS and Wasm | 44 / 7 / 5 | 44,739 / 2 / 4 | 103,965 / 66,252 / 248 |
| Aquarium 20K ordinary | Refral JS and Wasm | 25 / 0 / 2 | 44,723 / 0 / 1 | 103,949 / 66,250 / 248 |
| Aquarium 20K auto | Native | 141,437 / 18,760 / 78 | 104,557 / 7,793 / 36 | 158,792 / 74,001 / 248 |
| Aquarium 20K ordinary | Native | 141,407 / 18,754 / 78 | 104,542 / 7,791 / 36 | 158,777 / 73,999 / 248 |

- Aquarium 20K auto and forced ordinary differ in 41 raw pixels, seven by
  more than two, with a maximum RGB delta of five. The Node presented
  crossover differs in 22 pixels, two by more than two, with a maximum of
  four. These are strict pixel failures and remain labeled unexpected. The
  proof that the base uploads and Refral first mips match narrows the issue,
  but it does not identify the first divergent shading operation.
- The known Chrome Native difference is visible even without Node. Native
  versus either Chrome Refral full screenshot differs in 63,932 / 9,098 / 36
  pixels on 500 and 66,485 / 7,760 / 36 on 20K. The isolated mip probe confirms
  one source of the delta. This is not an exact reference match.
- Animometer 20K auto and ready are exact to both Chrome Refral routes. Its
  ordinary, pending and rejected paths and Node ANGLE/Dawn are exact to
  Chrome Native. The two groups differ by one RGB value in three pixels.
  Attrib-256 is byte-exact in both raw and presented images across all routes.

The raw, presented, canvas-only, invalid-control and same-build policy pairs
are in `delivery/pixels.json`, with decoded hashes, per-channel statistics,
first difference, bounds and PNG heatmaps. The strict pixel flag also rejects
the known deltas. A separate five-lane Aquarium 20K repeat audit had 10/10
exact same-route raw and presented comparisons. Its flags were
`--scenes aquarium-20k --routes rust-dawn --no-correctness --repeat-audit --output artifacts/node-dawn/task-176/aquarium-20k-repeat`.

## Draws and off-clock counts

| Native Rust/Dawn | Logical / physical / fused rows | V/F slot-0 binds | Sampled slot-1 binds | F row reuse | Uniform / storage upload B |
| --- | ---: | ---: | ---: | ---: | ---: |
| Animometer 20K auto | 20,000 / 4 / 20,000 | 4 | 1 | 0 | 0 / 640,000 |
| Animometer 20K ordinary | 20,000 / 20,000 / 0 | 20,000 | 1 | 0 | 5,115,520 / 0 |
| Attrib-256 auto or ordinary | 256 / 256 / 0 | 1 | 1 | 0 | 16 / 0 |
| Aquarium 500 auto or ordinary | 610 / 610 / 0 | 610 | 44 | 562 | 188,448 / 0 |
| Aquarium 20K auto | 20,110 / 146 / 19,981 | 146 | 44 | 98 | 65,312 / 3,836,544 |
| Aquarium 20K ordinary | 20,110 / 20,110 / 0 | 20,110 | 44 | 20,062 | 5,179,232 / 0 |

All Rust scene audits reported zero GL/Dawn errors and allocated no new
buffers, textures, views, bind groups or pipelines in the warm frame. Each
Aquarium mode recorded 71 sampled last hits and 44 cross-layout LRU hits,
with 44 slot-1 changes and no warm evictions. The startup receipt records
79,517,332 B of texture uploads and 26,505,572 B of mip data from the same
assets. The initialization snapshot includes 963 texture allocations across
base/mip images and replacements. Warm resident counts include the sampled
aggregates and default attachments.

| Native Rust/Dawn | Live Dawn buffers / B after fence | Live Dawn textures / B after fence |
| --- | ---: | ---: |
| Animometer 20K auto | 27 / 10,223,752 | 2 / 4,320,000 |
| Animometer 20K ordinary | 26 / 17,825,928 | 2 / 4,320,000 |
| Attrib-256 auto or ordinary | 10 / 4,536,380 | 2 / 4,320,000 |
| Aquarium 500 auto or ordinary | 197 / 10,285,572 | 934 / 191,202,944 |
| Aquarium 20K auto | 232 / 23,392,772 | 934 / 191,202,944 |
| Aquarium 20K ordinary | 217 / 19,460,612 | 934 / 191,202,944 |

Aquarium's host-tracked retired texture bytes peak at 372 B during this
campaign and reach zero after fencing. Active textures, including individual
mip images and their materialized sampled chains, are not retirement bytes.
The receipt `delivery/audit.json` preserves concrete view/sampler counts,
all route counters that were available, and the before, after flush and
after fence snapshots. The separate synthetic eviction probe supplies the
more stressful sampled-group and fence retention assertions.

## Hardware timings

Each valid cell uses three isolated processes with rotating route order under
the shared Mini GPU lock. Each process takes 30 warmup and 120 timed samples.
The pooled p50 and p95 use nearest rank on 360 samples per cell. CPU time
starts before callback collection and includes the application and host work
through explicit flush. Completed-frame wall time adds the covering completion
step using `gl.finish()` on Node and Chrome Native, or
`GPUQueue.onSubmittedWorkDone()` for Chrome Refral. Browser cells wait on real
rAF before starting the sample, which is outside the recorded interval.
Node uses the fixture's virtual ticks. Setup and image decodes precede the
warm frames. Audits, pixel reads and counter collection are separate.
Geometry/uniform preparation and staging costs are included in the CPU
boundary. These are frame wall intervals, not GPU timestamps or display FPS.
Chrome's timer step is about 0.005 ms and Node's is below 0.001 ms in most
cells. Raw arrays and per-process percentiles are in `delivery/measure/` and
`delivery/timing.json`.

A one-round Animometer control rebuilt Task 175 in a detached checkout and
measured 5.520 / 5.589 ms CPU. The expanded V8 instance template measured
7.968 / 8.000 ms even after caching the fixture canvas dimensions. Keeping the
original hot callback slots compact and moving new operations to the shared
prototype recovered 5.639 / 5.772 ms in the same 30+120 test. These controls
are retained separately under `probes/` and excluded from the scored table.

| Scene | Route | CPU p50 / p95 (ms) | Completed p50 / p95 (ms) |
| --- | --- | ---: | ---: |
| Animometer 20K | Node Rust/Dawn auto | 5.520 / 5.703 | 6.227 / 6.380 |
| Animometer 20K | Node Rust/Dawn ordinary | 9.109 / 9.439 | 10.992 / 11.563 |
| Animometer 20K | Node ANGLE/Dawn | 85.624 / 86.880 | 91.348 / 92.664 |
| Animometer 20K | Chrome Native | 2.895 / 3.490 | 2.895 / 3.490 |
| Animometer 20K | Chrome Refral JS | 6.260 / 6.630 | 7.035 / 7.400 |
| Animometer 20K | Chrome Refral Rust/Wasm | 6.135 / 6.665 | 6.970 / 7.525 |
| Attrib-256 | Node Rust/Dawn auto | 0.119 / 0.127 | 0.340 / 0.353 |
| Attrib-256 | Node Rust/Dawn ordinary | 0.119 / 0.129 | 0.340 / 0.352 |
| Attrib-256 | Node ANGLE/Dawn | 0.048 / 0.053 | 0.253 / 0.294 |
| Attrib-256 | Chrome Native | 0.070 / 0.095 | 0.075 / 0.100 |
| Attrib-256 | Chrome Refral JS | 0.540 / 0.685 | 1.820 / 2.195 |
| Attrib-256 | Chrome Refral Rust/Wasm | 0.780 / 0.995 | 2.060 / 2.420 |
| Aquarium 500 | Node Rust/Dawn auto | 0.894 / 0.962 | 1.298 / 1.429 |
| Aquarium 500 | Node Rust/Dawn ordinary | 0.898 / 0.966 | 1.296 / 1.444 |
| Aquarium 500 | Node ANGLE/Dawn | Unavailable | Unavailable |
| Aquarium 500 | Chrome Native | 1.430 / 1.655 | 1.435 / 1.660 |
| Aquarium 500 | Chrome Refral JS | 3.355 / 4.590 | 6.100 / 7.660 |
| Aquarium 500 | Chrome Refral Rust/Wasm | 3.510 / 4.185 | 6.095 / 6.945 |
| Aquarium 20K | Node Rust/Dawn auto | 10.380 / 10.627 | 13.189 / 14.118 |
| Aquarium 20K | Node Rust/Dawn ordinary | 15.432 / 15.853 | 18.769 / 20.208 |
| Aquarium 20K | Node ANGLE/Dawn | Unavailable | Unavailable |
| Aquarium 20K | Chrome Native | 3.685 / 3.930 | 3.685 / 3.930 |
| Aquarium 20K | Chrome Refral JS | 7.215 / 7.370 | 11.235 / 11.455 |
| Aquarium 20K | Chrome Refral Rust/Wasm | 7.835 / 8.145 | 11.865 / 12.175 |

On Aquarium 20K, auto reduces CPU p50 by 33% and completed
p50 by 30% relative to the same Node ordinary path. Even with
fusion, this cell remains slower than both Chrome Refral cores. The
500-fish auto path measures 0.894 ms CPU p50 versus
3.510 ms for Chrome Refral Rust/Wasm. The Animometer auto
lane measures 5.520 ms CPU p50 in the final campaign
and retains its four physical draws.

## Evidence and delivery

Branch `p/luchengxuan/native-textures-aquarium` targets `main`. The PR is left
unmerged. Raw receipts, logs and verification artifacts are under ignored
`artifacts/node-dawn/task-176/`. `delivery/ci.json` records the PR and required
check on its final head.
