# Task 178 · Native Three.js r162 scenes

Base fce3763. Extend the first-class Node Rust/Dawn route from Tasks
[175](175-native-dawn-foundation.md), [176](176-native-textures-aquarium.md),
and [177](177-native-rtt-cubemap.md) to all eight frozen scenes, following
[ADR 017](../adr/017-native-dawn-backend.md).

## Scope and ownership

1. Native bridge and portable recording tests own the private ABI and route
   the existing Rust core's VAO, uniform, shader extension and draw semantics.
2. Dawn host owns GPU packing, primitive expansion, point variants, raster
   execution, caching and fence retirement.
3. Native addon owns compact V8 hot slots and extended prototype callbacks.
   The independent ANGLE addon owns real extension and GLES capability checks.
4. Node verification owns shared r162 scene inputs, deterministic frame work,
   differential fixtures, timing, pixel capture and off-clock audits.

## Specification mapping

Use the pinned [specification map](../spec-map.md) for WebIDL conversion,
shader precision and limits, matrix transpose validation and std140 packing,
vertex-input component conversion, generic values and matrix locations, VAO
element buffer lifetime, and draw validation before execution. Follow GLES
2.0.25 §2.10.4 for uniform types and columns, §§2.7–2.8 for element selection,
and §§3.3–3.5 for point coordinates, lines and polygons. A rejected transpose
must not change the previous uniform, and unsigned-int elements are an
INVALID_ENUM before the extension is enabled. Enable uint
indices, min/max blend, sRGB, derivatives, fragment depth, shader texture LOD,
and float textures through the existing core gates. Expose linear float
filtering only when the device enabled float32-filterable. Use the compiler's
point variant and the browser executor's bounded primitive expansion as
execution references, without changing GL primitive counts or validation.
[Vertex and topology assertions](../spec-map.md#webgl1-interface-and-vertex-input) ·
[VAO assertions](../spec-map.md#oes-vertex-array-object-state) ·
[Point assertions](073-point-rendering.md) ·
[Shader extension assertions](../spec-map.md#glsl-extensions-backed-by-wgsl)

## Acceptance

- Run Rust formatting, native tests, stdlib-only ABI smoke, doctor, check,
  ci:check and actual-Wasm tests with the locked Mini toolchain.
- Run geometry-cache, vertex-arrays and draw-run-fusion Chrome specs with one
  worker. Browser plugin not available. The flow is fixture setup → draw and
  mutate state → compare the resulting pixels and execution counters.
- Build both pinned native addons and run the geometry and Three differential
  checks under the shared GPU lock.
- Measure three rotating rounds of 30 warmup and 120 timed frames for the
  Three scenes and smoke/audit all eight scenes. Record outputs under
  `artifacts/node-dawn/task-178/`. Push the task branch and leave its PR open.

## Execution and reference routes

ABI 4 adds a fixed mat3 span entry without changing record layouts. The
facade normalizes a Boolean transpose and integer uniform, consumes typed
subviews synchronously, and converts sequences before calling the typed
leaf. Rust validates VAO ownership, references and deletion, sequential
matrix attribute locations, index type and ranges, and pack offsets. It
publishes ordered raster and uniform snapshots. The addon adds callbacks
to the shared prototype, leaving the original instance slots unchanged.

Dawn uses stride-zero streams for generic values, a versioned packed
geometry cache, and the compiler's point vertex and fragment entry points
with viewport dimensions in the driver row. Indexed points gather the
same per-vertex values in element order. Expanded loops and fans issue
list draws in batches of at most 8,192 primitives. Raster state applies to
the logical draw, with culling and bias affecting triangles, and opaque
default presentation retains alpha 255. The host reuses the bounded run slab and scratch storage
for adjacent fragment rows and fixed pipeline keys on warm draws.

Both Three adapters use the locked r162 bundle, the same scene definitions
and renderer work, the pinned Suzanne JSON and the checked-in Shapes JPEG.
The Node image realm decodes the original JPEG. Cubes retains the original
Three raycaster and material mutations. Timed work records
`[seconds, calls, triangles, lines, points]` for every frame and is checked
against Chrome. Shapes uses four 800×600 viewport/scissor pairs on a
1600×1200 opaque surface.

## Verification receipts

All receipt paths in this report are beneath `artifacts/node-dawn/task-178/`.

| Check | Result | Receipt |
| --- | --- | --- |
| Rust formatting, native tests, stdlib-only C++/Rust ABI | 20 native tests passed, ABI linked without Dawn or V8 | `rustfmt.log`, `rust-native.log`, `abi.log` |
| Doctor, workspace check, local CI policy | Passed | `doctor.log`, `check.log`, `ci-check.log` |
| Actual Wasm rebuild and tests | 109 passed | `wasm-build.log`, `wasm.log` |
| Chrome geometry cache, VAOs, draw-run fusion | 20 passed with one worker | `chrome-targeted.log` |
| Pinned native build | Both addons built | `build.log` |
| Locked native GPU differential | 145 assertions passed on Node ordinary/ready and Chrome Native/JS/Wasm | `geometry/results.json` |
| Three hardware verification | 151 matching work rows per cell and round, zero GL/Dawn diagnostics on both Rust policies | `delivery/audit.json`, `delivery/measure/` |
| Eight-scene audit | Both Rust policies rendered all eight with zero GL/Dawn diagnostics. Strict Aquarium 20K comparisons retain the previous mismatch. | `all-eight/audit.json`, `all-eight/pixels.json` |

The GPU probes cover a strided normalized covering prefix and its replacement,
VAO binding/deletion, matrix attributes and uniform subviews, iterable float
uniforms, Boolean integers, u16/u32 elements, all seven topologies, all four
indexed/array combinations of >8,192-primitive loop/fan draws, and indexed
point size and coordinates. They also check ordered fragment changes across
40 logical triangle draws (40 ordinary draws or two ready V-only draws),
stencil, depth, culling, and repeated viewport, scissor and clear state.

Reproduce with `cargo fmt --all -- --check`, `cargo test -p refral-native`,
`node tools/rust.mjs abi`, `pnpm run doctor`, `pnpm check`, `pnpm ci:check`,
`pnpm rust:build`, and `pnpm rust:test:wasm`. Run
`pnpm exec playwright test geometry-cache.spec.ts vertex-arrays.spec.ts draw-run-fusion.spec.ts --workers=1`,
`pnpm native:build`, and
`python3 tools/native-gpu-lock.py packages/node/geometry-correctness.mjs`.
The Three measurement command is
`pnpm native:verify --scenes suzanne-3000,interactive-cubes,shapes-four --routes rust-dawn,angle-dawn --measure --output artifacts/node-dawn/task-178/delivery`.
The eight-scene audit uses
`pnpm native:verify --routes rust-dawn --output artifacts/node-dawn/task-178/all-eight`.

## Work and pixels

The tables use the repeated audit pose at 2.5 seconds. Both Rust policies
are byte-exact with each other and both Chrome Refral cores in all three
scenes. Raw and presented PNGs and decoded per-pair diffs are in
`delivery/audit/` and `delivery/pixels.json`.

| Scene | Calls / triangles / lines / points | Node auto / ordinary physical draws | Auto fused rows | Chrome JS / Wasm physical draws |
| --- | ---: | ---: | ---: | ---: |
| Suzanne 3000 | 2,621 / 2,534,507 / 0 / 0 | 2 / 2,621 | 2,621 | 3 / 5 |
| Interactive Cubes | 2,000 / 24,000 / 0 / 0 | 2,000 / 2,000 | 0 | 2,000 / 2,000 |
| Shapes Four | 369 / 34,592 / 5,236 / 5,200 | 369 / 369 | 0 | 369 / 369 |

All three warm Rust/Dawn cells allocate zero Dawn buffers, textures,
pipelines or bind groups in either policy, upload zero geometry bytes, and
report zero retired bytes or views after the fence. Suzanne auto uploads
461,296 B of V-only storage rows and one 16 B fragment row. No two-stage
fusion is enabled for Cubes. Shapes records four scissored clears.

| Node Rust/Dawn auto vs reference | Suzanne 3000 | Interactive Cubes | Shapes Four |
| --- | ---: | ---: | ---: |
| Chrome Refral JS and Rust/Wasm | Exact | Exact | Exact |
| Chrome Native | Exact | Exact | 1,177 / 1,177 / 240 |
| Node ANGLE/Dawn | 589,298 / 586,972 / 255 | 181,851 / 181,486 / 248 | Unavailable, no EXT_sRGB |

Non-exact cells show different pixels / RGB delta above two / maximum
channel delta. Alpha agrees in every listed capture. Raw and presented
comparisons yield the same numbers. Chrome Native Shapes differs in
line/point rasterization, with 0.0613% of pixels over two at a frozen
threshold of 0.2%. This is not byte-exact parity.

The ANGLE Suzanne and Cubes cells produce the exact workload with no
GL or Dawn validation errors, but are not pixel-equivalent. The isolated
CCW triangle probe reports green then red for CCW/CW with culling off, and
black then red with back culling on. Rust/Dawn and all three Chrome routes
give red/green and red/black respectively. This reproduces the reversed
front-facing behavior independently of Three without compensating for it
in the control. The Shapes cell records the actual available extensions
in `delivery/unavailable-controls.json`. It has no capture or timing.
The prior Aquarium mip and Cubemap vertex-slot failures remain independent
ANGLE/Dawn limitations.

## Eight-scene non-regression

| Frozen scene | Node auto logical / physical / fused | Audit |
| --- | ---: | --- |
| Animometer | 20,000 / 4 / 20,000 | Preserves Task 177 output |
| Animometer Attrib-256 | 256 / 256 / 0 | Preserves Task 177 output |
| Aquarium | 610 / 610 / 0 | Preserves Task 177 output |
| Aquarium 20K | 20,110 / 146 / 19,981 | Preserves Task 177 output, including existing strict differences |
| Dynamic Cubemap | 176 / 176 / 0 | Preserves Task 177 output, six ordered faces |
| Suzanne 3000 | 2,621 / 2 / 2,621 | Exact to Chrome Refral |
| Interactive Cubes | 2,000 / 2,000 / 0 | Exact to Chrome Refral |
| Shapes Four | 369 / 369 / 0 | Exact to Chrome Refral |

Both candidate policies reproduce baseline `fce3763` raw and presented
hashes and execution counters for all five earlier scenes. Aquarium 20K
auto vs ordinary still differs in 41 raw pixels, exactly as in
[Task 176](176-native-textures-aquarium.md#pixel-results). The full audit
retains a nonzero strict comparison status for those known differences.
It does not change the pixel thresholds or record a successful strict
comparison.

## Hardware timings

Apple M6 Metal, macOS 27.2.1 (26B131), Node 24.14.0, V8
13.6.233.17-node.41 (ABI 137), Rust 1.94.1, Chrome 158.0.8127.108, and
Apple `metal-3` in Chrome Refral. Pinned Chromium/Dawn/ANGLE revisions,
fixture and build digests, and linked libraries are in
`delivery/environment.json`. Measurements held the Mini GPU lock for
three rotating rounds of 30 warmup and 120 timed frames per route. CPU
time includes scene updates, raycasts, caller input copies, render and
explicit flush. Completed time adds the route's finish or queue-completion
call. Browser rAF pacing, startup and readbacks are off-clock. The
values are nearest-rank p50/p95 wall milliseconds over 360 samples,
not GPU timers or display FPS. Chrome timer steps were 0.005 ms and Node
was below 0.001 ms.

| Scene | Route | CPU p50 / p95 | Completed p50 / p95 |
| --- | --- | ---: | ---: |
| Suzanne | Node Rust auto | 1.861 / 1.920 | 2.935 / 3.013 |
| Suzanne | Node Rust ordinary | 2.601 / 2.657 | 3.823 / 3.902 |
| Suzanne | Node ANGLE control | 11.221 / 11.612 | 13.863 / 14.888 |
| Suzanne | Chrome Native | 4.815 / 5.510 | 4.820 / 5.510 |
| Suzanne | Chrome Refral JS | 5.290 / 6.085 | 8.530 / 9.345 |
| Suzanne | Chrome Refral Wasm | 5.540 / 6.630 | 8.695 / 9.855 |
| Cubes | Node Rust auto | 3.654 / 3.815 | 4.408 / 4.576 |
| Cubes | Node Rust ordinary | 3.686 / 3.862 | 4.431 / 4.612 |
| Cubes | Node ANGLE control | 9.360 / 9.537 | 10.392 / 10.734 |
| Cubes | Chrome Native | 4.915 / 5.635 | 4.920 / 5.645 |
| Cubes | Chrome Refral JS | 4.570 / 5.130 | 6.960 / 7.750 |
| Cubes | Chrome Refral Wasm | 4.910 / 5.625 | 6.980 / 7.900 |
| Shapes | Node Rust auto | 1.179 / 1.293 | 1.579 / 1.939 |
| Shapes | Node Rust ordinary | 1.177 / 1.265 | 1.559 / 1.921 |
| Shapes | Chrome Native | 2.005 / 2.330 | 2.020 / 2.345 |
| Shapes | Chrome Refral JS | 3.390 / 4.280 | 5.715 / 6.810 |
| Shapes | Chrome Refral Wasm | 3.540 / 4.440 | 5.920 / 7.070 |

See `delivery/pooled-timing.json` and `delivery/timing.json` for samples and
round ordering. ANGLE timings are for the independently rasterized output.

The five-scene paired control rebuilt `fce3763` in a detached worktree and
alternated binaries under the same lock for three 30+120-frame rounds.
Both policies matched baseline raw and presented hashes and audit counters
in all ten cells. The script and samples are in `paired-native.mjs` and
`regression/`. The locked ANGLE rechecks are in `legacy-angle/`.

| Earlier scene | Policy | Base CPU p50 / p95 | Task CPU p50 / p95 | Base completed p50 / p95 | Task completed p50 / p95 |
| --- | --- | ---: | ---: | ---: | ---: |
| animometer | auto | 5.522 / 5.595 | 5.354 / 5.675 | 6.221 / 6.313 | 6.058 / 6.401 |
| animometer | ordinary | 9.105 / 9.189 | 9.094 / 9.230 | 10.926 / 11.465 | 10.918 / 11.506 |
| animometer-attrib-256 | auto | 0.123 / 0.132 | 0.111 / 0.120 | 0.343 / 0.355 | 0.334 / 0.344 |
| animometer-attrib-256 | ordinary | 0.123 / 0.133 | 0.112 / 0.118 | 0.345 / 0.359 | 0.333 / 0.342 |
| aquarium | auto | 0.903 / 0.984 | 0.934 / 1.004 | 1.303 / 1.452 | 1.330 / 1.446 |
| aquarium | ordinary | 0.905 / 0.974 | 0.921 / 0.996 | 1.300 / 1.455 | 1.321 / 1.462 |
| aquarium-20k | auto | 10.289 / 10.575 | 10.388 / 10.629 | 13.121 / 13.982 | 13.204 / 14.208 |
| aquarium-20k | ordinary | 15.822 / 16.174 | 16.146 / 17.184 | 19.216 / 20.732 | 19.695 / 21.973 |
| cubemap | auto | 0.490 / 0.595 | 0.489 / 0.596 | 0.898 / 0.992 | 0.858 / 0.988 |
| cubemap | ordinary | 0.490 / 0.591 | 0.490 / 0.582 | 0.897 / 0.983 | 0.884 / 0.976 |

In a separate four-block alternating Animometer auto retest, CPU p50 went
from 5.493 to 5.398 ms and completed p50 from 6.188 to 6.099 ms. The native
instance callback layout is unchanged. Fused rows copy into the preallocated
slab with the capacity computed once per admitted run.

The larger Aquarium timing deltas in the three-scene-order rounds did not
persist in focused alternating retests. Aquarium auto CPU p50 was
0.887 → 0.892 ms. Aquarium 20K ordinary was 15.594 → 15.628 ms, with p95
16.834 → 16.105 ms. These are measured differences, not a claim of
numerically identical timings. Exact baseline images and execution counters
did not change. Raw retest samples are in `regression/*-retest/`.

## Delivery

Branch `p/luchengxuan/native-three-scenes` targets `main` from `fce3763`.
The PR is left unmerged for coordinator review. The final head, PR URL and
required check result are recorded in `delivery/ci.json`.
