# Task 177 · Ordered native offscreen rendering and Dynamic Cubemap

Base `dd5f1f9`. Depends on [Task 175](175-native-dawn-foundation.md),
[Task 176](176-native-textures-aquarium.md), [ADR 017](../adr/017-native-dawn-backend.md),
the shared core and compiler, and the pinned Chromium and WebGLSamples builds.

## Scope and ownership

1. Integration owns the private ABI header and portable ABI assertions, Rust
   bridge and recording tests, shared semantic changes if needed, and delivery.
2. Dawn host owns target/view resolution, clear parameters, copies, sampled
   invalidation, readback, retirement, and host audit counters.
3. Node addon owns V8 adaptation and the independent ANGLE/Dawn FBO route.
   Keep the existing fast callback slots on the instance template.
4. Node fixture owns the frozen Cubemap page, five reference lanes, the native
   GPU correctness suite and the pixel and performance reporting commands.

## Specification map

Use the [pinned WebGL/IDL and GLES assertions](../spec-map.md), in particular
GLES 2.0.25 §§3.7.2, 3.7.11, 4.2, 4.3 and 4.4. Rust retains validation order,
framebuffer completeness and feedback checks, attachment retention, and
framebuffer clipping. Clears honor scissor and write masks independently of
tests. Copies and readback use lower-left source coordinates, and readback
leaves clipped bytes and pack padding untouched. Each successful texture write
advances only the attached image version. An earlier draw observes its own
version, and later sampling and mip generation see intervening writes without
a submission boundary. See [ADR 009](../adr/009-texture-image-subresources.md),
[ADR 012](../adr/012-ordered-texture-mipmaps.md) and
[ADR 013](../adr/013-framebuffer-color-copies.md).

## Implementation

ABI 3 carries the texture face, mip, storage and content versions, independent
color and depth/stencil renderbuffer generations, and stencil state. Rust
publishes resource operations before their consumer and writes after host
acceptance. Attachment deletion and storage replacement retain the shared core's
object rules. Rejected clears roll back their speculative version. If publishing
a committed resource fails, Rust loses the context rather than continuing with
divergent storage. The required ABI check links no Dawn or Node symbols.

Dawn resolves canonical images and renderbuffer views and caches target
combinations. Each logical face and mip renders to its canonical one-layer,
one-level texture. The six-layer sampled view is separate. When an offscreen
write invalidates a sampled chain, the host copies only changed subresources
into matching live aggregate storage, after the writing pass and before the
sampling pass on the same encoder. Storage replacement retires the prior
aggregate and its views. A covering fence accounts for retired textures, views,
renderbuffers and spill pages. Full clears use attachment load operations.
Masked and scissored clears stage independent aligned parameter records, including
depth and stencil, until submission. Copies clip against the source framebuffer
and convert channels on the GPU. Synchronous reads wait for compact RGBA rows
and use the shared facade to preserve padding and clipped destination bytes.

The V8 instance template retains its Task 176 callback slots. New framebuffer,
renderbuffer, copy and query callbacks are on the shared prototype. The ANGLE
control uses independent GLES FBOs and renderbuffers. Binding null selects its
logical default FBO, which is hidden from public queries. Default capture
restores the prior binding and pack alignment.

## Acceptance

- `cargo fmt --all -- --check`, `cargo test -p refral-native`,
  `node tools/rust.mjs abi`, `pnpm run doctor`, `pnpm check`,
  `pnpm ci:check`, and `pnpm rust:test:wasm`.
- `pnpm exec playwright test cubemap.spec.ts rtt.spec.ts read-pixels.spec.ts`
  with one worker, then `pnpm native:build` and
  `python3 tools/native-gpu-lock.py packages/node/rtt-correctness.mjs`.
- `pnpm native:verify --scenes animometer,animometer-attrib-256,aquarium,aquarium-20k,cubemap --routes rust-dawn,angle-dawn --measure --output artifacts/node-dawn/task-177/delivery`.
- Report exact raw and presented pixel deltas separately from tolerances,
  asymmetric face and draw evidence, warm cache and post-fence audits, and
  three rotating 30+120-frame hardware rounds. Leave the PR unmerged after
  required CI on its final head.

## Verification receipts

All evidence below lives under `artifacts/node-dawn/task-177/`.

| Verification | Result | Evidence |
| --- | --- | --- |
| Rust formatting, native bridge, C++/Rust layout | 16 native tests passed, ABI linked without Dawn/V8 | `rust-native.log`, `abi.log` |
| Doctor, deterministic workspace, support and local CI policy | Passed | `doctor.log`, `check.log`, `ci-local.log` |
| Actual Rust/Wasm | 109 passed | `wasm.log` |
| Chrome Cubemap, RTT and readPixels | 51 passed, one installed Chrome worker | `chrome.log` |
| Pinned native component build | Rust and independent ANGLE addons built on Apple M6 Metal | `build.log` |
| Locked native RTT differential | 332 exact comparisons across Node and three Chrome routes, with four exact Chrome observations recorded separately | `rtt-correctness/results.json` |
| Focused native host | Three ordered cube writes and samples in one submission, clipped copy, stencil-only masked clear stream and post-fence retirement | `host-smoke/order.log` |
| Focused ANGLE control | All six real cube FBOs, pack clipping and default binding preservation passed | `angle-probe/smoke.log` |

The native RTT suite also checks feedback rejection, all pack alignments,
clipped and empty reads, opaque alpha, three texture copies, and attachment
redefinition and deletion. It retains 192 texture bytes and two views
before and after the explicit submit, then retires both after the fence.
Twenty scissored clears and a real alpha-only clear use the dynamic stream.

Chrome .108 Native applies mipmap completeness to a mutable non-base
attachment in ANGLE's `Texture.cpp:2634–2672`. With only one level-1 cube face
defined, it reports `FRAMEBUFFER_INCOMPLETE_ATTACHMENT`, rejects clear and
read with `INVALID_FRAMEBUFFER_OPERATION`, and leaves the destination
untouched. All three Refral routes render the defined level with a complete
base cube. The comparison preserves both exact outcomes and separately
checks the common complete-chain render and copy. The
[WebGL extension](https://registry.khronos.org/webgl/extensions/OES_fbo_render_mipmap/)
and [GLES extension](https://registry.khronos.org/OpenGL/extensions/OES/OES_fbo_render_mipmap.txt)
remove the restriction to level zero.

## Known comparator limits

The pinned ANGLE/Dawn build passes a focused six-face FBO probe, including
distinct RGBA values, a scissored alpha write, PACK_ALIGNMENT=8 clipping,
and restoring the user FBO after default capture. The original Dynamic
Cubemap page encodes 176 GLES draws and its six real FBOs report complete.
The skybox draw nevertheless produces Dawn's
`Vertex buffer slot 2 required by [RenderPipeline (unlabeled)] was not set`
on `DrawIndexed(6, 1, 0, 0, 0)`, followed by an invalid command buffer.
GLES reports `GL_NO_ERROR`. In pinned ANGLE,
`wgpu_pipeline_state.cpp:368–391` builds slots for all enabled arrays, but
`ContextWgpu.cpp:1363–1364,1504,1512–1523` restores only active program slots
on a fresh pass. A two-FBO probe without cube textures or mips reproduces
the same failure. The scene is unchanged and there is no fallback.

The two Aquarium ANGLE/Dawn cells retain [Task 176's cube mip blit
failure](176-native-textures-aquarium.md). Dawn rejects a six-layer
`e2DArray` cube view where the blit layout expects `e2D`. The verification
command returns nonzero for invalid controls, publishes their unmodified
captures and exact diagnostics, and continues gathering all valid timings.

## Cubemap pixels and execution audit

The frozen WebGLSamples page at `6d56695888ec72b1ef2674498e307f1ab4310226`
loads all six original lobby JPEGs. At audit tick 151, each 256×256 face
receives 25 draws and the 1024×1024 default target receives 26. The six
captures have distinct hashes and asymmetry on both axes. Each native policy
matches both Chrome Refral cores byte-for-byte on all six faces and the raw
frame. The presented comparison separates 800×600 canvas resampling from
Chrome's full screenshot, which includes DOM overlays.

Pixel cells report **different RGBA pixels / RGB delta > 2 / maximum
channel delta**. Alpha is exact in each final-frame pair, including the
invalid ANGLE capture.

| Node Rust/Dawn auto or ordinary vs | Raw 1024² | Node presented vs Chrome canvas only | Node presented vs full screenshot or Node output |
| --- | ---: | ---: | ---: |
| Other Rust/Dawn policy | 0 / 0 / 0 | — | 0 / 0 / 0 |
| Chrome Refral JS and Rust/Wasm | 0 / 0 / 0 | 23,146 / 0 / 1 | 28,047 / 5,127 / 236 |
| Chrome Native | 14,279 / 14 / 82 | 29,062 / 12 / 48 | 33,963 / 5,139 / 236 |
| Node ANGLE/Dawn, invalid control | 944,007 / 943,968 / 255 | — | 432,967 / 432,859 / 255 |

Chrome Native raw face differences in +X, −X, +Y, −Y, +Z, −Z order are
4,729/1/155, 2,721/0/1, 3,922/0/1, 388/0/1, 2,757/0/1, and
4,147/3/86. The Node canvas-only comparison to Chrome Native has 12 of
480,000 pixels above RGB delta two, below the unchanged 0.2% tolerance.
Chrome full screenshot pairs also meet the frozen tolerance. At (35,27),
Chrome .108 Refral full screenshots both report (45,46,45,255). The known
(38,40,39,255) alternate did not occur in this campaign. See
[Task 158](158-chrome-108-baseline.md) and the decoded pairs in
`delivery/pixels.json` and `delivery/face-pixels.json`.

| Warm Cubemap counter | Auto | Ordinary |
| --- | ---: | ---: |
| Logical / physical draws | 176 / 176 | 176 / 176 |
| Passes / offscreen passes / submissions | 8 / 6 / 1 | 8 / 6 / 1 |
| Texture write advances / ordered cube layer copies | 156 / 6 | 156 / 6 |
| Offscreen target hits / evictions | 156 / 0 | 156 / 0 |
| Attachment view hits / evictions | 16 / 0 | 16 / 0 |
| Sampled group last / LRU hits / evictions | 6 / 2 / 0 | 6 / 2 / 0 |
| Sampled chain hits / invalidations / refreshes | 7 / 1 / 1 | 7 / 1 / 1 |
| Load-op clears / quad clears / alpha-only requests | 7 / 0 / 1 | 7 / 0 / 1 |
| Resident buffers / bytes after fence | 16 / 8,926,240 | 16 / 8,926,240 |
| Resident textures / bytes after fence | 71 / 29,622,256 | 71 / 29,622,256 |

The seven color/depth/stencil clear requests write color and depth. The
targets have no stencil, and the last default-frame alpha-only request has
no effective write on the opaque buffer. Neither warm policy allocates a
texture, buffer, view, group, or pipeline. After the fence, both have zero
retired texture and buffer bytes and zero retired views. Off-clock totals,
mask sequences and per-face histograms are in `delivery/audit.json`.

The other scenes retain Task 176's draw signatures. Attrib-256 is exact in
all routes, and Aquarium 500 raw is exact to both Chrome Refral cores.
Aquarium 20K retains the previously recorded strict pixel failure. Auto vs
ordinary differs in 41 raw pixels, seven above two, with a maximum delta of
five. Auto vs either Chrome Refral core differs in 44 / 7 / 5, with no
alpha difference. This is still an unexpected mismatch, not an accepted
tolerance. Chrome Native's independent Aquarium mip differences remain
visible. No image threshold changed.

## Hardware timings

Apple M6 Metal on macOS 27.2.1 (26B131), Node 24.14.0, V8
13.6.233.17-node.41 (ABI 137), Rust 1.94.1, and installed Chrome
158.0.8127.108. Chrome Refral used Apple `metal-3` without a fallback
adapter. The Chromium, Dawn and ANGLE revisions, linked libraries, binary
and fixture hashes, including the actual compiler and browser Wasm artifacts,
are in `delivery/environment.json`.

The Mini lock covered three isolated process rounds with rotating route
order. Each process ran 30 warmup and 120 measured frames. Percentiles in
milliseconds use nearest rank on 360 samples per valid lane. CPU wall
time includes callback collection, app input preparation, staging, encoding
and explicit flush. Completed time adds the covering finish or WebGPU queue
completion. Browser rAF wait and setup, capture and audit are off-clock.
These are not GPU timestamps or display frame rates. Chrome's timer step was
about 0.005 ms and Node's was below 0.001 ms. Raw samples and full
percentiles for all 27 valid lanes are in `delivery/measure/`,
`delivery/timing.json`, and `delivery/pooled-timing.json`.

| Scene | Rust/Dawn auto CPU p50 / p95 | Rust/Dawn ordinary CPU p50 / p95 | Rust/Dawn auto completed p50 / p95 | ANGLE/Dawn CPU p50 / p95 | Chrome Native / JS / Rust CPU p50 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Animometer 20K | 5.553 / 5.792 | 9.118 / 9.317 | 6.261 / 6.510 | 85.658 / 87.427 | 2.860 / 6.055 / 6.005 |
| Attrib-256 | 0.120 / 0.132 | 0.121 / 0.132 | 0.335 / 0.356 | 0.048 / 0.054 | 0.070 / 0.550 / 0.815 |
| Aquarium 500 | 0.895 / 0.966 | 0.905 / 0.973 | 1.289 / 1.548 | — | 1.445 / 3.115 / 3.415 |
| Aquarium 20K | 10.279 / 10.659 | 15.693 / 16.022 | 13.032 / 14.109 | — | 3.720 / 7.195 / 7.895 |
| Dynamic Cubemap | 0.490 / 0.590 | 0.492 / 0.595 | 0.886 / 0.984 | — | 0.665 / 2.350 / 2.680 |

Animometer still collapses 20,000 rows into four physical draws. Aquarium
20K still fuses 19,981 rows and emits 146 physical draws. Cubemap has no
eligible fused run. Its auto and ordinary timings measure the same workload,
with caching enabled and equal hit counts in both.

A separate paired control rebuilt `dd5f1f9` on the same Mini and alternated
base/task order for three more 30+120 runs per scene. Animometer auto CPU p50
was 5.513 → 5.455 ms and Aquarium 20K was 10.352 → 10.347 ms. Attrib-256 was
0.117 → 0.120 ms with unchanged completed p50 (0.334 ms), and Aquarium 500
was 0.889 → 0.896 ms. These small CPU increases are reported as measured.
The paired script, raw arrays and pooled numbers are in `paired-native.mjs`
and `paired-native/`.

## Delivery

Branch `p/luchengxuan/native-rtt-cubemap` targets `main`. The PR is left
unmerged for coordinator review. The exact final head and required Actions
result are recorded in `delivery/ci.json`.
