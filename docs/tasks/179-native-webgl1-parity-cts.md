# Task 179 · Native WebGL1 parity and original CTS

Base revision: `06e087a`. Depends on Tasks 175–178, ADR 017, the locked
compiler and Chromium/Dawn/ANGLE build, and Khronos WebGL1 CTS 1.0.4 at
`39443210f7f81db4773eb104facadfb85d05dfa4`.

## Scope and plan

1. Audit the shared WebGL interface against Rust and the native bridge. Keep
   validation in the core and preserve numeric hot callback slots. Own native
   ABI, executor and bindings in `crates/native` and `native/`.
2. Map native raster and texture execution to the requirements in
   [the specification map](../spec-map.md) and
   [the extension inventory](../validation/webgl1-extensions.md). Keep device
   feature discovery separate from per-context extension enablement.
3. Own Node realm, platform inputs and CTS execution in `packages/node`.
   Execute unmodified pinned cases and record assertions and exact gaps.
4. Verify the portable ABI and CPU checks, run actual Wasm and native builds,
   and collect targeted, full-inventory, retention and frozen-scene receipts.
   Update the version 2 support matrix and its validators for three routes.

## Acceptance commands

`cargo fmt --all -- --check`, `cargo test -p refral-native`, `node tools/rust.mjs abi`,
`pnpm run doctor`, `pnpm check`, `pnpm ci:check`, `pnpm rust:test:wasm`,
`pnpm native:build`, `pnpm native:cts`, and native parity and scene verification
under the Mini GPU lock. Save evidence in `artifacts/node-dawn/task-179/`.
Push the task branch and leave the PR open for coordinator review.

## API audit

The shared facade owns normalization, overloads, identity, and wrapper realm.
Core operations remain in the shared Rust `ContextCore`. The native bridge
uses logical handles and borrowed numeric/data records. Added cold callbacks
live on the V8 prototype. The existing instance slots are unchanged.

| Surface | Node native audit | Evidence |
| --- | --- | --- |
| Canvas, attributes, size and color-space getters, context creation | Shared facade. Lazy Node preparation, synchronous acquisition, size synchronization and realm-local wrappers. No compositor or WebGL2. | Context-type, context-attributes, zero-sized-canvas, rapid-resizing, render-after-resize |
| Errors, discovery, context loss, flush and finish | Core error queue, per-context extension objects, Dawn submission or covering fence. Simulated loss and canceled real loss use fresh generations. | Context-lost-restored, extension enumeration, parity probe |
| Buffer create/bind/upload/subupdate/query/delete/is | Shared Rust stores, exact versions and cross-context handle checks. Fixed buffer subupdate keeps caller byte consumption synchronous. | Buffer originals and recording host |
| Vertex pointer/enables, generic 1–4f/fv and queries, VAO | Core-owned array and generic state. Dawn packs exact versions and expands primitives that need it. | Attribute and VAO originals, recording host |
| Shader/program create/source/compile/link/attach/detach/bind/validate/use/delete/is | Shared compiler translation and Rust logical lifecycle. Cold reflection and translated-source queries return actual artifacts. | Program handling, debug-shaders, parity probe |
| Uniform scalar/vector/matrix/sampler setters and queries | Shared Rust locations, per-link generations and row staging. Invalid and null locations retain the shared validation. | Null location, mat4, bool, array and program originals |
| Texture create/bind/is/delete, levels, parameters, uploads/subuploads, copies and mipmaps | Typed/packed and recognized Node image sources enter one ordered storage protocol. Compressed calls validate and reject unavailable formats. | Texture originals, recording host, Node image and framebuffer probes |
| Renderbuffer and framebuffer create/bind/store/attach/status/query/delete/is | Shared typed attachment validation. Exact texture subresources survive target switches. | Feedback-loop, framebuffer and packed-read originals |
| Raster and draw | Clear/viewport/scissor, masks, blend factors/equations/color, depth range, polygon bias, stencil operations, hints and sample state. Dawn executes single-sample rendering. | Raster originals and ordered recording host |
| ReadPixels and canvas snapshots | Validated intersection, packed GL rows and a binding-independent default-target snapshot. | Pack alignment, image/canvas originals and parity probe |
| Explicit profile gaps | No MSAA, compressed format extension, drawingBufferStorage, MRT, or browser compositor and transferred surfaces. | CTS gap ledger and support limits |

## Extension audit

On the pinned Apple M6 adapter, Dawn enabled float32-filterable and
depth-clip-control. Three GLSL extensions require the compiler's bits.
GL enablement is per context and reset on restoration.

| Extension | Verification |
| --- | --- |
| EXT_blend_minmax | Original 70 |
| EXT_depth_clamp | Original 73, actual Dawn unclipped depth |
| EXT_frag_depth | Original 78 |
| EXT_polygon_offset_clamp | Original 79, actual signed Dawn depth bias clamp |
| EXT_shader_texture_lod | Original 80 |
| EXT_sRGB | Original 81 |
| OES_element_index_uint | Original 101 |
| OES_fbo_render_mipmap | Original 102 |
| OES_standard_derivatives | Original 86 |
| OES_texture_float | Originals 87, 88 and 91, with image/video results tracked separately |
| OES_texture_float_linear | Original 95 on float32-filterable |
| OES_vertex_array_object | Originals 92 and 93 |
| WEBGL_debug_shaders | Original 105 |
| WEBGL_lose_context | Original 59 and the Dawn device-loss probe |

## Original CTS method

`pnpm native:cts` starts the pinned upstream inventory parser at WebGL 1.0.4
and loads each original HTML in a fresh jsdom document. Scripts, includes,
and assertion callbacks are upstream. The same-window message adapter
preserves task ordering and Closure's import hook loads unchanged dEQP
dependencies. Skia supplies real Canvas2D rasterization for inputs that need
it. Every WebGL context is the Node Rust/Dawn backend. The runner does not
invoke Chrome and does not intercept assertions. Capability-dependent
upstream branches can still complete without exercising an absent GL
extension. The suite separately identifies unavailable browser platform
paths and does not accept those files as passes.

Every original index and assertion count, including partial assertions on
non-passes, is retained in `artifacts/node-dawn/task-179/cts/node-rust-dawn.json`.
The per-file log and exact non-pass ledger are under `cts/logs/` and
`cts/gaps.json`. `results.jsonl` records progress after each case.

## Native GPU checks

The native build uses Node 24.14.0, ABI 5, Dawn
`922930e3193753e58591f14a96ab116e5d630964` and the pinned ANGLE compiler on
Apple M6 Metal, macOS 27.2.1. The portable build and tests do not link Dawn or
V8. The C++ ABI checker links the Rust static archive and standard library.
Actual-Wasm tests ran separately and passed 109 tests.

The locked `packages/node/parity-probe.mjs` verified all fourteen extension
names, raster and query state, foreign handles across factories, conversion
that re-enters another context, loss and restoration, and 40 canvas
resizes. Dawn's force-loss test procedure exercised the actual native
device-loss callback and fresh-device recovery on a canceled event. The
other context on the lost device did not cancel its event and stayed lost.

| Stress arm | Frames | Storage replacements | Covering fences | Post-fence retired bytes, texture bytes and views |
| --- | ---: | ---: | ---: | --- |
| Dense | 256 | 256 | 16 | 0 / 0 / 0 at every fence |
| Sparse, every 16 frames | 256 | 16 | 16 | 0 / 0 / 0 at every fence |

Dawn's live device buffer and texture object counts and bytes returned to
the same pre-arm values after each context was disposed. The exact memory
counters, loss callback message and environment are in `parity.json`.

## Frozen scene non-regression

| Scene | Logical / physical / fused on Node auto | Raw comparison |
| --- | --- | --- |
| Animometer | 20,000 / 4 / 20,000 | Exact to Chrome Refral. Three max-1 channel differences to the ordinary path |
| Animometer Attrib-256 | 256 / 256 / 0 | Exact |
| Aquarium | 610 / 610 / 0 | Exact to both Chrome Refral routes |
| Aquarium 20K | 20,110 / 146 / 19,981 | Existing 41 auto/ordinary differing pixels, 7 above 2. Existing 44 auto/Chrome Refral differences |
| Dynamic Cubemap | 176 / 176 / 0 | Exact to both Chrome Refral routes. Six-face receipts retained |
| Suzanne 3000 | 2,621 / 2 / 2,621 | Exact |
| Interactive Cubes | 2,000 / 2,000 / 0 | Exact |
| Shapes Four | 369 / 369 / 0 | Exact to Chrome Refral. Existing 1,177 native line/point pixels within tolerance |

The eight-scene audit had no execution failures. Its strict pixel comparator
returned nonzero for the known Aquarium 20K difference. Raw captures,
expected comparison distinctions and execution counters are in
`all-eight/`. The workload and differences are unchanged from
[Task 178](178-native-three-scenes.md#eight-scene-non-regression).

Quick Animometer paired measurement, on the same Mini GPU slot and with
base `06e087a`, used eight alternating cells (ABBA BAAB), 30 warmups and
45 measured frames per cell. Medians of cell medians were **5.56 → 5.38 ms**
for the CPU render-plus-flush interval and **6.22 → 6.06 ms** through the
covering fence. The frozen 20,000-draw workload includes input preparation
and submission, with no presentation or audit work in those clocks. These
brief paired samples show no regression. Raw samples and the measurement
driver are in `paired/` and `paired.mjs`.

## Browser control and evidence scope

The fresh isolated Chrome control used Chrome 158.0.8127.108 on the same
Mini and ran 85 selected files per route. The JS and Rust/Wasm controls each
passed 84 and failed one, with 18,992 passing and eight failing assertions.
Chrome WebGL passed all 85 with 32,517 assertions. These are focused control
counts. The historical full-run rows below come from the recorded
`e58de3f` Chrome .36 [extension regression](../validation/webgl1-extensions.md#full-headless-regression).
The older full raw receipts were not present in this worktree, so only the
fresh control is paired file by file. Unselected control rows are null in
`cts/browser-comparison.json`.

The method-by-method audit covers 137 facade methods and six attributes.
`api-audit.json` gives their paths and confirms the V8 prototype registration
matches the normalized Node dispatch list. Platform-gated operations and
the explicit unsupported entry point are distinct there.

`docs/support.json` remains on version 2. Each of its 58 entries now lists
`node-rust-dawn` alongside JS and Rust/Wasm, without changing the browser
default or relabeling browser evidence as native evidence. The native
entries record the supported subprofile, source and execution limits, and
only claim verification for listed tests and receipts.

## Full 971-file disposition

| Route and run | Pass | Fail | Platform unavailable | Unsupported | Timeout | Harness error | Passing assertions | Failing assertions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Node Rust/Dawn, Task 179 | 864 | 3 | 104 | 0 | 0 | 0 | 232,663 | 33 |
| Chrome Refral JS, historical full baseline | 965 | 4 | 0 | 1 | 1 | 0 | Not available | Not available |
| Chrome Refral Rust/Wasm, historical full baseline | 965 | 4 | 0 | 1 | 1 | 0 | Not available | Not available |

All 971 Node entries have records. Totals include partial assertions from
platform-unavailable files. There were no skipped or timed-out assertions.
All 31 dEQP originals completed. The full invocation used a 10 s idle limit
and 90 s hard limit. Once a platform capability is observed missing, the
runner permits pending assertions and records an idle termination separately
from ordinary test timeouts.

| Fresh control original | Node assertions | Chrome Refral JS / Rust assertions |
| --- | ---: | ---: |
| 16 buffer-bind-test | 8 | 8 / 8 |
| 59 context-lost-restored | 57 | 57 / 57 |
| 84 get-extension | 99 | 99 / 99 |
| 95 oes-texture-float-linear | 129 | 129 / 129 |
| 619 program-handling | 13 | 13 / 13 |
| 624 read-pixels-pack-alignment | 165 | 165 / 165 |
| 626 feedback-loop | 9 | 9 / 9 |
| 705 typed array texture uploads | 8,090 | 8,082 / 8,082 |
| 748 Canvas2D RGBA upload | 1,122 | 1,570 / 1,570 |
| 764 PNG Image RGBA upload | 122 | 122 / 122 |
| 772 ImageData RGBA upload | 226 | 226 / 226 |
| 796 WebGL canvas RGBA upload | 2,114 | 2,818 / 2,818 |
| 861 gl-uniformmatrix4fv | 25 | 22 / 22 |
| 881 null-uniform-location | 41 | 41 / 41 |

Node passed 71 of the 85 focused controls, with 66 matching passing
assertion counts across all three Refral routes, 13 platform gaps and one
failing original. Canvas originals that complete on HTML canvases can
legally take fewer branches when OffscreenCanvas is absent. No original
assertions were changed. Browser-only originals are not deemed passed
because an absent capability takes a legal early branch.

### Non-pass ledger and independent diagnostics

The complete per-file ledger is `cts/gaps.json`. Each row includes the
original URL and index, termination reason, assertion counts, and exact log
location. The three failing files are listed here. Nothing was reclassified
as a pass.

| Original index | Remaining difference |
| ---: | --- |
| 332 | The double-underscore fragment shader original requires acceptance where the pinned compiler rejects it. The historical browser run reports the same conflict |
| 371 | The reserved-word original expects identifiers containing double underscores to be rejected. Eight of its checks fail in Node and in both fresh Chrome Refral controls |
| 856 | The original expects six oversized TypedArray constructions to throw. Node's V8 permits these extents. The case does not use WebGL |

The platform-unavailable cases cover browser composition and layout,
cross-origin images and canvas taint, iframe navigation and Worker
reclamation, transferred OffscreenCanvas, HTMLVideoElement and ImageBitmap,
and SVG rasterization. Legacy original 899 calls texImage2D with an
HTMLVideoElement in its random argument generator. The recorded legacy
assertion fails for that Node platform reason.

Original assertion outcomes are separate from Dawn shader-module diagnostics.
The logs retain WGSL parser depth, matrix compound division, swizzle address,
and vector/bool lowering diagnostics in originals 129, 130, 311, 471, 472,
615 and 684. Their assertions complete, but these diagnostics leave GPU
execution of the implicated shaders unverified. They are not additional
advertised capabilities or hidden Chrome substitutions.

## Reproduction and delivery

```sh
pnpm native:cts --timeout-ms 10000 --hard-timeout-ms 90000 --allow-nonpass
python3 tools/native-gpu-lock.py packages/node/parity-probe.mjs
pnpm native:verify --routes rust-dawn --output artifacts/node-dawn/task-179/all-eight
```

`build-final.log`, `doctor.log`, `fmt.log`, `cargo-test.log`, `abi.log`,
`check.log`, `ci-check.log`, `wasm-build.log`, and `wasm-test.log` record
build and verification results under `artifacts/node-dawn/task-179/`.
The branch is left open for coordinator review and rebase-merge.
