# Task 181 · Native ANGLE/Metal comparison

Base: `5095c80`. Depends on [ADR 017](../adr/017-native-dawn-backend.md),
[Tasks 175](175-native-dawn-foundation.md), [176](176-native-textures-aquarium.md),
[177](177-native-rtt-cubemap.md), [178](178-native-three-scenes.md),
[179](179-native-webgl1-parity-cts.md), and [180](180-native-fast-bindings-release.md).

## Scope and acceptance

1. Own `native/node-addon/angle.cc` and the Node comparator loader and harness.
   Add a vendor-selected WebGL-compatible EGL context, using real ANGLE GLES
   capabilities. Leave the default ANGLE/Dawn entry and Rust ABI unchanged.
   Reuse the frozen fixtures and the existing WebGL/GLES mapping in
   [spec-map.md](../spec-map.md). Record new comparator capabilities separately
   from the supported Refral profile.
2. Run the complete eight-scene audit against Chrome Native and the Node lanes
   with the locked toolchain, pinned Chromium build, and shared Mini GPU lock.
   Keep raw and presented comparisons, GL diagnostics, and draw/work receipts.
3. Measure three rotated rounds of 30 warmup and 120 timed frames per scene
   and valid lane. Profile the five diagnostic scenes off-clock under the same
   lock using V8 and native stacks, including isolated Rust boundary attribution.
4. Run `cargo fmt --all -- --check`, `cargo test -p refral-native`,
   `node tools/rust.mjs abi`, `pnpm run doctor`, `pnpm check`,
   `pnpm ci:check`, and `pnpm rust:test:wasm`. Build with `pnpm native:build`.
   Save evidence under `artifacts/node-dawn/task-181/`, push the task branch,
   and leave the PR unmerged after required CI.

## Comparator and environment

`createAngleContext(width, height, { backend })` selects the pinned ANGLE
`EGL_PLATFORM_ANGLE_TYPE_METAL_ANGLE` (`0x3489`) or the existing ANGLE/WebGPU
display. Only the Dawn selector creates a Dawn instance/device or passes its
proc table to EGL. The Apple build shares the addon and its linked dylibs
between the two selectors. Both use an EGL WebGL-compatibility context, a
surfaceless offscreen framebuffer, and the same ANGLE GLES dispatch and
fixture adapters. The Metal route needed no fixture, shader or GLES-operation
substitutions. The extension objects are backed by `glRequestExtensionANGLE`,
real OES VAO calls where applicable, and live `GL_EXTENSIONS` checks.
The Rust static archive, its stdlib-only C++ ABI check, and portable package
imports still require neither Dawn nor V8 linking.

All native lanes used arm64 Node 24.14.0, ABI 137, V8
`13.6.233.17-node.41`, and Apple M6 hardware on macOS 27.2.1 (26B131).
The pinned Chromium/Dawn/ANGLE revisions are `77a6c69`, `922930e`, and
`d1c0f87`. Chrome 158.0.8127.108's independent WebGL control also reported
`ANGLE Metal Renderer: Apple M6`. The addon reported:

| GL query | ANGLE/Metal value |
| --- | --- |
| Renderer | `ANGLE (Apple, ANGLE Metal Renderer: Apple M6, Unspecified Version)` |
| Version | `OpenGL ES 2.0 (ANGLE 2.1.1 git hash: d1c0f87e4626)` |
| Vendor | `Google Inc. (Apple)` |

The comparator maps 11 WebGL extension names on this renderer.
`EXT_sRGB`, `OES_vertex_array_object`, `OES_texture_float`, and
`OES_texture_float_linear` were requestable at startup and really enabled
in the Three.js contexts that requested them. Shapes Four enabled sRGB.
The two Suzanne/Interactive audits ended with 35 enabled and 68 requestable
GLES extensions, Shapes with 36 and 67, and the first five scenes with
27 and 76. Lists include comparator-internal features and are not a claim
that every raw GLES extension is exposed as WebGL. Full sorted
`GL_EXTENSIONS` and `GL_REQUESTABLE_EXTENSIONS_ANGLE` lists are in
`compare/environment.json` and per-scene audit receipts.

## Frozen work and pixels

ANGLE/Metal had zero GL or backend errors and matched Chrome WebGL's
logical draw/work signatures and raw RGBA bytes in **all eight scenes**.
All six Cubemap face captures also matched Chrome exactly. ANGLE draw
counts are API counts. Only Refral's audit reports physical scene draws.

Entries below are **raw/presented different RGBA pixels**. The
Chrome presented capture includes browser CSS and overlays. For the three
resized scenes, the separate canvas-only comparison isolates resampling
and never differs by more than one RGB value. Alpha matched in every
valid comparison. Full per-channel maxima, counts above RGB delta 2,
checksums, and heatmaps are in `compare/pixels.json`, `face-pixels.json`,
and `audit/`.

| Scene | Logical draws | Rust physical auto/ordinary | Metal vs Chrome | Rust auto vs Metal | Rust ordinary vs Metal | Rust auto vs ANGLE/Dawn | Rust ordinary vs ANGLE/Dawn |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Animometer | 20,000 | 4/20,000 | 0/0 | 3/3 | 0/0 | 3/3 | 0/0 |
| Attrib-256 | 256 | 256/256 | 0/0 | 0/0 | 0/0 | 0/0 | 0/0 |
| Aquarium 500 | 610 | 610/610 | 0/102,916 | 131,161/65,624 | 131,161/65,624 | invalid | invalid |
| Aquarium 20K | 20,110 | 20,110/20,110 | 0/103,843 | 141,409/69,288 | 141,409/69,288 | invalid | invalid |
| Dynamic Cubemap | 176 | 176/176 | 0/27,985 | 14,279/6,749 | 14,279/6,749 | invalid | invalid |
| Suzanne 3000 | 2,621 | 2/2,621 | 0/0 | 0/0 | 0/0 | 589,298/589,298 | 589,298/589,298 |
| Interactive Cubes | 2,000 | 2,000/2,000 | 0/0 | 0/0 | 0/0 | 181,851/181,851 | 181,851/181,851 |
| Shapes Four | 369 | 369/369 | 0/0 | 1,177/1,177 | 1,177/1,177 | unavailable | unavailable |

- Chrome canvas-only differed in 42,649 / 44,611 / 23,084 pixels for
  Aquarium 500 / 20K / Cubemap, respectively. All differences were at most
  1 per RGB channel. This is separate from the full screenshot deltas.
- Rust auto and ordinary were byte-exact with each other except for
  Animometer's three pixels at max channel delta 1. Aquarium's raw Rust
  vs Metal comparison has 22,263 / 18,754 pixels above RGB delta 2 for
  500 / 20K, with raw max RGBA delta `77/78/65/0` in both. In Cubemap
  only 14 raw and 12 presented pixels exceed RGB delta 2, but the raw
  channel maxima are `75/70/82/0`. This is not pixel equality. Shapes
  passes the frozen Three tolerance (1,177 / 1,920,000 = 0.0613% above
  RGB delta 2, threshold 0.2%).
- The pinned ANGLE/Dawn baseline repeats Task 180's invalid cube texture
  view on both Aquarium fixtures, unset skybox vertex-buffer slot in
  Cubemap, and absent `EXT_sRGB` in Shapes. Those cells have no valid
  pixel or timing comparison. Suzanne and Interactive complete with
  zero GL errors but differ visually, so their timings are throughput
  controls, not pixel-equivalent substitutes.
- The focused Metal audit exits 0. The combined verification exits 1 for
  the invalid ANGLE/Dawn audits and still flags the non-exact Node
  Rust vs Metal Cubemap presentation. Neither condition is hidden by
  changing a tolerance or substituting a route.

## Matched Node hardware latency

Fresh process per scene/lane/round, three rotating rounds, 30 warmup and
120 timed frames per round. All 28 eligible cells completed 360 observations
each (10,080 timed frames). Chrome is an off-clock correctness control in
this campaign. CPU covers fixture simulation, facade and input processing,
encoding and explicit `gl.flush()`. Completed extends that clock through
the same frame's `gl.finish()`, including the covering GPU wait. No
presentation, readback, audit, profiler, or startup and asset preparation
enters those clocks. Hot input preparation and copies are in scope.
The warmed allocation counters and GPU memory/retirement receipts are
separate from timing. Node clock steps ranged from 0.000041 to 0.000542 ms.
These are per-frame wall latencies, not GPU timestamps or display FPS.

Each cell is **CPU p50/p95 · completed p50/p95**, pooled nearest-rank ms.

| Scene | Rust/Dawn auto | Rust/Dawn ordinary | ANGLE/Metal | ANGLE/Dawn |
| --- | ---: | ---: | ---: | ---: |
| Animometer | 5.445/5.724 · 6.134/6.365 | 9.084/9.161 · 10.891/11.438 | 6.251/6.644 · 7.795/8.205 | 86.353/87.119 · 92.044/92.877 |
| Attrib-256 | 0.111/0.119 · 0.334/0.344 | 0.112/0.121 · 0.335/0.346 | 0.031/0.033 · 0.204/0.268 | 0.048/0.054 · 0.252/0.298 |
| Aquarium 500 | 0.870/0.935 · 1.261/1.398 | 0.877/0.945 · 1.271/1.391 | 0.474/0.514 · 0.838/0.902 | — |
| Aquarium 20K | 15.563/15.913 · 18.944/20.376 | 15.654/15.979 · 18.978/20.552 | 12.927/13.341 · 16.197/17.284 | — |
| Dynamic Cubemap | 0.468/0.553 · 0.859/0.946 | 0.466/0.575 · 0.873/0.970 | 0.194/0.220 · 0.469/0.503 | — |
| Suzanne 3000 | 1.890/1.943 · 2.953/3.026 | 2.594/2.679 · 3.816/3.912 | 1.788/1.845 · 2.944/3.006 | 11.685/12.008 · 14.319/15.376 |
| Interactive Cubes | 3.578/3.766 · 4.324/4.522 | 3.478/3.627 · 4.209/4.383 | 1.871/1.967 · 2.412/2.521 | 9.975/10.278 · 11.059/11.420 |
| Shapes Four | 1.170/1.313 · 1.577/1.977 | 1.162/1.280 · 1.552/1.950 | 0.653/0.727 · 0.986/1.187 | — |

Each ratio divides the corresponding Rust quantile by the ANGLE quantile,
so less than one is faster. Ratios use unrounded quantiles. The
machine-readable ratios are in `compare/ratios.json`.

| Scene | Auto / Metal | Ordinary / Metal | Auto / ANGLE Dawn | Ordinary / ANGLE Dawn |
| --- | ---: | ---: | ---: | ---: |
| Animometer | 0.871/0.862 · 0.787/0.776 | 1.453/1.379 · 1.397/1.394 | 0.063/0.066 · 0.067/0.069 | 0.105/0.105 · 0.118/0.123 |
| Attrib-256 | 3.593/3.638 · 1.633/1.284 | 3.628/3.687 · 1.641/1.289 | 2.310/2.209 · 1.325/1.157 | 2.333/2.238 · 1.332/1.162 |
| Aquarium 500 | 1.838/1.820 · 1.505/1.550 | 1.851/1.839 · 1.517/1.542 | — | — |
| Aquarium 20K | 1.204/1.193 · 1.170/1.179 | 1.211/1.198 · 1.172/1.189 | — | — |
| Dynamic Cubemap | 2.416/2.514 · 1.831/1.881 | 2.407/2.616 · 1.859/1.928 | — | — |
| Suzanne 3000 | 1.057/1.053 · 1.003/1.007 | 1.451/1.452 · 1.296/1.301 | 0.162/0.162 · 0.206/0.197 | 0.222/0.223 · 0.267/0.254 |
| Interactive Cubes | 1.913/1.915 · 1.792/1.794 | 1.860/1.844 · 1.745/1.738 | 0.359/0.366 · 0.391/0.396 | 0.349/0.353 · 0.381/0.384 |
| Shapes Four | 1.792/1.806 · 1.599/1.666 | 1.779/1.761 · 1.573/1.643 | — | — |

Relative to direct Metal, Rust auto was faster on Animometer, close on
Suzanne completion, and slower on the other six scenes. Interactive
Cubes was not a near tie on this matched Node runtime. The median CPU ratio
was 1.91× versus Metal despite Rust's 2.79× advantage over ANGLE/Dawn.
Animometer auto was 15.86× faster than ANGLE/Dawn on the CPU clock, and
0.87× Metal's CPU latency. Attrib-256 exposes a very different result
once per-draw updates and fusion are absent (3.59× Metal and 2.31×
ANGLE/Dawn). These are observed directions for this build and machine,
not a general significance or cross-platform claim.

## Off-clock hot paths

Separate fresh processes ran V8 `--cpu-prof` and macOS `sample` at
requested 1 ms intervals under the same GPU lock. Each warmed up the
same fixture before sampling. The V8 report filters to the named
warm-loop render-through-flush phase, and native sampling starts
after the ready marker (three seconds). Three.js cycles the same 120
timed poses during profiling. The render/finish split is the same as the
campaign. V8 leaf names can include time in native callees, so the
native call graph resolves ownership. Main-thread samples are counted
exclusively by stack, with `gl.finish` excluded from the CPU breakdown.
Profiler perturbation, optimized/inlined symbols, and uneven wall
sampling limit the precision, especially at a fraction of a millisecond.
These are no-plugin CPU profiles, not GPU measurements.

### Isolated boundary probe

A separate 10-second `sample` pass on each Rust policy and each of the
two diagnostic scenes uses the unmodified production addon. A is fixture
JS, facade, Proxy and other V8 self work. B is the V8 API trampoline and
C++ addon work including receiver, handle and typed-view extraction.
C is Rust FFI and core validation, uniform staging and draw planning,
exclusive of the host callback. D is the Dawn host and its descendants,
including Metal driver work on the CPU. Each cell gives **exact sample
count / percent of non-finish samples / estimated ms at the campaign
CPU p50**. The ms allocation is the sample fraction times that lane's
unrounded CPU p50. It is not a direct per-layer wall timer.

| Scene and policy | Non-finish samples | CPU p50 (ms) | A · JS/facade | B · V8 → C++ | C · Rust | D · Dawn host |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Aquarium 20K auto | 5,732 | 15.563 | 2,633 / 45.9% / 7.149 | 736 / 12.8% / 1.998 | 232 / 4.0% / 0.630 | 2,131 / 37.2% / 5.786 |
| Aquarium 20K ordinary | 5,847 | 15.654 | 2,688 / 46.0% / 7.197 | 691 / 11.8% / 1.850 | 220 / 3.8% / 0.589 | 2,248 / 38.4% / 6.019 |
| Attrib-256 auto | 2,389 | 0.111 | 65 / 2.7% / 0.003 | 50 / 2.1% / 0.002 | 342 / 14.3% / 0.016 | 1,932 / 80.9% / 0.090 |
| Attrib-256 ordinary | 2,939 | 0.112 | 74 / 2.5% / 0.003 | 38 / 1.3% / 0.001 | 302 / 10.3% / 0.012 | 2,525 / 85.9% / 0.097 |

The corresponding observed **profiled** render means were 17.467/17.455
ms for Aquarium and 0.132/0.141 ms for Attrib. Those measured means are
kept separate from the p50-normalized estimates above.

- **Aquarium 20K host.** Auto/ordinary samples in encoder finalization and
  submit were 1,318/1,302 (estimated 3.58/3.49 ms), primarily
  `Queue::SubmitImpl → CommandBuffer::RecordRenderPass` and AGX render-state
  emission. Binding/pipeline-state paths took 533/612 (1.45/1.64 ms),
  and host draw planning and encoding 194/209 (0.53/0.56 ms).
  Identifiable uniform staging-copy plus stream-upload accounted for
  43/63 (0.12/0.17 ms); inlined copies without a staging frame can land
  in encoding. Rust uniform validation/staging was 159/151 samples
  (0.43/0.40 ms). The auto audit records 115 derivative denials, 20,110
  physical draws and slot-0 binds, 20,062 fragment-row reuses, 5,179,232
  uniform upload bytes, and no warmed pipeline or bind-group allocations.
- **Attrib-256 host.** Auto/ordinary encoder finalization and submit were
  1,059/1,628 samples (49/62 μs). Draw preparation and encoding took
  672/610 (31/23 μs), including `PrepareGeometry`, `FindGeometry`, and
  Dawn draw-buffer validation. Stream upload was 161/248 (8/9 μs).
  Rust draw validation/planning accounted for 341/301 samples (16/11 μs).
  This scene updates no uniforms per draw. The fixture makes one
  frame-level setter, and the warm audit sees one 16-byte uniform row,
  one uniform bind, and seven vertex binds across 256 physical draws.
  The short and long profiles disagree on exact shares but agree that
  host and Rust draw work, not uniform setters or the JS bridge, dominate.

### Cross-route profile results

Exclusive **native render-through-flush sample counts** below are
A / B / C / D for Rust and A / B / ANGLE GLES plus its driver for the
comparators. These are different process samples, so compare fractions
or use the separately measured latencies. Non-render samples and V8
self hits are retained separately in `profiles/summary.json`.

| Scene | Rust auto | Rust ordinary | ANGLE/Metal | ANGLE/Dawn |
| --- | ---: | ---: | ---: | ---: |
| Aquarium 20K | 828 / 216 / 61 / 643 | 835 / 217 / 48 / 646 | 562 / 118 / 590 | — |
| Animometer 20K | 826 / 636 / 202 / 31 | 502 / 380 / 135 / 792 | 170 / 353 / 1,181 | — |
| Attrib-256 | 36 / 32 / 209 / 618 | 28 / 24 / 143 / 693 | 40 / 68 / 857 | 52 / 62 / 654 |
| Interactive Cubes | 762 / 267 / 172 / 352 | 793 / 244 / 187 / 385 | 927 / 82 / 263 | — |
| Suzanne 3000 | 828 / 129 / 109 / 57 | 440 / 85 / 61 / 716 | 559 / 87 / 378 | — |

- **Aquarium 20K.** The Rust auto V8 render profile had 2,741 samples.
  Generic `invoke` led with 661, then TDL `pseudoRandom` (509),
  `drawElements` (476) and `uniform3fv` (221). Direct Metal shows
  `drawFunc` (765) and `pseudoRandom` (630) out of 2,679, with 398 of
  590 native ANGLE GLES samples under Metal. Both run the same
  simulation. The Rust profile additionally shows Proxy/receiver
  checks and Dawn command recording/replay. Auto cannot collapse the
  derivative-sensitive workload, so the 2.64 ms CPU median gap remains.
- **Animometer 20K.** On auto, the fixed `uniform1f` boundary alone
  has 1,357 of 2,936 V8 render hits, and the native sampling attributes
  37.5% to the addon/trampoline. Fusion cuts 20,000 physical draws to
  four and the host share drops from 43.8% ordinary to 1.8% auto.
  The direct Metal comparator spends 1,181 of 1,704 render samples
  inside ANGLE/driver code (583 in the Metal sub-bin). That is where
  avoiding physical draw work helps, even though Rust still processes
  120,000 scalar setters. ANGLE/Dawn's 86.353 ms is a measured baseline,
  not a profiled attribution on this scene.
- **Attrib-256.** V8 Rust auto shows 847 `drawArrays` and 318
  generic `invoke` hits out of 1,153 render samples. Native separates
  those labels into host and core work. ANGLE/Metal shows 789 of its
  857 driver/GLES samples under native Metal, while ANGLE/Dawn shows
  493 of 654 under Dawn. Both comparator CPU medians are lower than
  Rust's. Measuring completion separately makes the relative gap
  smaller, not zero.
- **Interactive Cubes.** Rust auto's generic `invoke` (1,048) and
  `drawElements` (485) lead 2,969 V8 render samples. Native shows
  V8 property loads and UTF-8 conversion, uniform application,
  bind-state updates, and Dawn CPU submit. It encodes all 2,000
  physical draws and uploads 1,023,520 uniform bytes on the audited
  frame. The Metal profile is mostly JS/Three.js (927 of 1,272),
  including scene rendering, traversal and state updates. Rust beats
  ANGLE/Dawn here but does not beat direct Metal.
- **Suzanne 3000.** Fusion shrinks 2,621 scene draws to two. Rust's
  dawn-host sample fraction falls from 55.0% (ordinary) to 5.1% (auto),
  leaving Three.js work such as sorting and matrix multiplication plus
  the remaining uniform and binding work. Direct Metal still uses
  regular draws and has 273 Metal-side samples, but its total
  completion is effectively level with Rust auto in this run
  (2.944 vs 2.953 ms median). The 6.18× CPU speedup is over
  ANGLE/Dawn, not ANGLE/Metal.

The evidence prioritizes command recording/bind-state and the
fixture/facade/bridge boundary for Aquarium, and host draw preparation
plus submission for Attrib. The profiles do not support treating Rust
uniform copies as the main cost in either scene.

## Reproduction and verification

Use the locked Mini Node/Rust toolchain and the pinned Chromium arm64
optimized component build (`is_debug=false`, `symbol_level=1`).
The comparison uses the default ordinary V8 callbacks and no
experimental Fast API or two-stage executable. The artifact root is
`artifacts/node-dawn/task-181/`.

```sh
pnpm native:build
python3 tools/native-gpu-lock.py packages/node/angle-metal-probe.mjs artifacts/node-dawn/task-181/metal-probe.json
pnpm native:verify --routes angle-metal --output artifacts/node-dawn/task-181/smoke-final
pnpm native:verify --scenes animometer,animometer-attrib-256,aquarium,aquarium-20k,cubemap,suzanne-3000,interactive-cubes,shapes-four --routes rust-dawn,angle-metal,angle-dawn --measure --output artifacts/node-dawn/task-181/compare
python3 tools/native-gpu-lock.py packages/node/profile.mjs
python3 tools/native-gpu-lock.py packages/node/profile.mjs --micro --scenes aquarium-20k,animometer-attrib-256
node packages/node/profile-report.mjs
```

The small GPU probe checks genuine sRGB/VAO/float extension enablement,
VAO create/bind/delete, a float texture upload, different clear colors on
two contexts and survival of one context after the other is disposed.
The portable tests validate route selection and lazy addon diagnostics
without loading either GPU binary.

Evidence includes `compare/environment.json` (build, fixture and toolchain
fingerprints), `compare/measure/` (per-round raw frames), `compare/audit/`,
`compare/{pooled-timing,ratios,failures,unavailable-controls}.json`,
`profiles/` (16 V8 and 16 native profiles plus four micro traces),
and `checks/` (local portable and Wasm validation logs).
No CTS coverage or Refral support matrix entries changed.
