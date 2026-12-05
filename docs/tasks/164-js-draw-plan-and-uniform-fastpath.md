# 164 JS draw plans and hot uniform setters

Reduce JS semantic draw preparation and uniform dispatch on main `e6bc550`. The post-162 symbolized Mini profiles put semantic `draw` at 19.65% of Aquarium 20K JS leaf samples and 12.42% of original Animometer JS. Logical dispatch took another 3.49% and 10.05%, respectively. [Task 163](163-host-pass-and-prefix-reuse.md) already allows the host to take a reference-identity shortcut for compatible streams.

## Scope and plan

Own `packages/core-js/src/{context,drawing,resources}.ts`, JS core unit regressions and this record. Use the existing compiler, fixtures and release Rust Wasm. No changes to Rust/Wasm, BrowserHost, the facade or the shared API.

1. Publish detached, reusable index, vertex, default-target and sampled texture descriptors. Use context-local revision keys for the vertex and sampled texture plans. Keep current FBO completeness and feedback checks.
2. Resolve hot uniform handles by canonical identity, with the existing structural fallback. Preserve uniform liveness/type checks, query storage and ordered packed-stage bytes.
3. Verify invalidation and publication lifetime, including queued draws, delete/relink/loss, and errors before no-op draws. Run `pnpm check`, `pnpm ci:check`, `pnpm rust:test:wasm`, single-worker headless Chrome, and the selected original CTS on all routes.
4. Measure the complete [frozen v1 suite](139-browser-performance-baseline.md) in A1/B1/B2/A2 order using the [reviewed Chrome .108 bounds](158-chrome-108-baseline.md#capture-review). Record work, images and timing in both orders. Push an atomic PR, verify its current-head `ci/required`, and leave it open for review.

## Semantic mapping

Check context loss first, followed by mode, values and index binding, linked program, any enabled slot without a buffer, sampler target conflict, framebuffer/stencil, index byte bounds/range maximum, active vertex byte bounds, texture feedback, then no-op filtering and host dispatch. The [specification map](../spec-map.md) covers array addressing, VAO retention, uniform types and location invalidation, sampling completeness, mip levels and feedback. The pinned WebGL/IDL and GLES 2.0 rules are unchanged. The new plans implement the same assertions through [ADR 005](../adr/005-drawing-core-boundary.md), [ADR 006](../adr/006-resource-execution.md), [ADR 011](../adr/011-vertex-input-and-topology.md), and [ADR 012](../adr/012-ordered-texture-mipmaps.md). Existing CTS identities and assertions remain unchanged.

## Implementation and invariants

- Index arguments stay scalar. Successful indexed draws can share the descriptor when the globally unique buffer identity, storage generation and content version in `executionVersion`, type and offset match. Count is not in the descriptor. The validated byte end and the existing version/range maximum still depend on count, and uint indices with no enabled active input still take the array-draw equivalent after the byte check.
- One context-local vertex plan keys on the current VAO, linked executable and geometry revision. It checks every slot for a missing enabled buffer, then captures the active streams and their smallest addressable vertex count, including stride and offset. The bounds decision still occurs after index validation. Generic constants are context state and become write-once tuples on publication. Attribute descriptors, buffer bytes and earlier tuples are never edited when versions change. ARRAY_BUFFER bindings select future uploads/pointers, and a VAO's element binding is checked separately per draw.
- The core reads both surface dimensions when resolving a default target and only publishes a new snapshot when they differ. A single empty list serves untextured draws. One sampled list keys on the executable and texture/sampler revision for default-target draws. Binding, sampler writes, image and parameter changes, float-linear enablement, deletion and color-target writes invalidate it. FBO completeness and feedback still run per draw, including zero-count or culled draws, and GPU writes invalidate sampling even when they advance the resource version without replacing its storage. The texture image chain is readonly once published.
- Frozen, canonical drawing handles use a context-local WeakMap, with an internal location-class check on the two setters. Noncanonical handles still go through structural kind, context, slot and generation validation. Relink and program retirement drop location entries, disposal clears the index, and loss returns before inspecting a handle. A validated single-stage scalar float writes canonical Float32 query storage and the little-endian stage slot directly. Boolean, integer, sampler and multistage rules stay on the existing paths. The vector setter changes dispatch only.
- The context caches only the last plan/descriptor for each kind. Once a cached entry is replaced or the context is lost it no longer holds that snapshot. The host's ordered resource retirement and uniform arena are unchanged.

## Correctness receipts

| Gate | Result |
| --- | --- |
| `pnpm check` | Passed strict TypeScript, 304 unit tests, 79 Node and 9 Python tooling tests, Rust formatting and Clippy, 83 native Rust tests, and support validation for 58 entries. |
| `pnpm ci:check` | Passed all six CI policy tests, commit and Markdown checks, and support validation. |
| `pnpm rust:test:wasm` | 85/85 on the identical release Wasm. |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1` | 241/241, no skips, flakes or unexpected outcomes. |
| Selected original CTS on native, JS and Rust | 74/74 original files per route, with 9,415 passing assertions on native and 6,985 on each Refral core. No failed or skipped assertions. |

The JS unit fixtures hold older draw operations while changing buffer bytes, array state, executable and sampled images. They check exact index range/count on descriptor hits, texture feedback before zero-count dispatch, default resize, active vs inactive bounds, retained deletion, and draw suppression on loss. Uniform tests distinguish identity hits from structural fallback and exercise old and foreign handles, null, signed zero, NaN, array stride, stage layout, type mismatch and readback.

The original CTS selection is reproducible with the following command.

```sh
MINI=/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-164
SELECT='^conformance/(uniforms|attribs|buffers|state|textures/misc/(texture-mips|cube-map|tex-input)|rendering/(framebuffer-texture-switch|rendering-sampling-feedback-loop)|renderbuffers/feedback-loop)'
REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm conformance:run --backend all --include "$SELECT" --output "$MINI/cts"
```

## Frozen v1 crossover

Clean main `e6bc5508459439aa3afa6c7eeebf15b6effbebbf` (A) and clean candidate runtime `ff5464eec8ed996063d57282d40fcfc80bd9ded6` (B) ran A1/B1/B2/A2 with the shared Mini GPU lock. The delivery amendment changes only this document. Both used release Rust 1.94.1 Wasm SHA-256 `24c856a13f49707f59ae9285445af8f1f2985edcba958af4955e55e016b40d76` (ABI 7, resource protocol 8, batch protocol 1) and compiler Wasm SHA-256 `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14`.

The Apple M6 Mini ran macOS 27.2.1 (26B131, Darwin 27.2.0), Node 24.14.0, pnpm 10.12.3, Playwright 1.65.0, and Chrome 158.0.8127.108 headless through the installed `chrome` channel with isolated profiles and one worker. Native used ANGLE Metal on Apple M6. Both Refral routes used hardware Apple `metal-3` WebGPU with `isFallbackAdapter: false`.

Each `pnpm bench:baseline` pass used three fresh-page rounds with 30 warmup and 120 timed frames per round. The nearest-rank p50/p95 pool 360 frames per cell. CPU ms/frame includes scene work, input preparation and copies, GL processing, and shared host encoding and submission through `gl.flush()`. It excludes startup, rAF wait, GPU completion, audit and capture. It is not GPU time or FPS. External timer steps ranged from 0.005 to 0.015 ms, and Three.js measured 0.005 ms. No profiler or retention instrumentation ran during the crossover.

The stock comparator used `node tools/browser-baseline-report.mjs "$B1" "$A1" "$NOISE"` for AB, then `"$B2" "$A2" "$NOISE"` for BA. `NOISE` was the [reviewed Task 158 comparison](158-chrome-108-baseline.md#capture-review). The table shows CPU ms/frame, with Δ always candidate minus its paired control.

| Scene | Route | AB A1 → B1 p50 / p95 | AB Δ | BA A2 → B2 p50 / p95 | BA Δ |
| --- | --- | ---: | ---: | ---: | ---: |
| Animometer 20K | Native | 2.910 / 3.580 → 2.830 / 3.330 | -0.080 / -0.250 | 2.850 / 3.125 → 2.855 / 3.610 | +0.005 / +0.485 |
| Animometer 20K | JS | 11.215 / 11.775 → 9.195 / 9.445 | -2.020 / -2.330 | 11.140 / 11.440 → 9.095 / 9.260 | -2.045 / -2.180 |
| Animometer 20K | Rust | 16.310 / 17.485 → 16.330 / 17.375 | +0.020 / -0.110 | 16.375 / 17.245 → 16.370 / 17.440 | -0.005 / +0.195 |
| Animometer attrs 256 | Native | 0.060 / 0.080 → 0.060 / 0.080 | 0.000 / 0.000 | 0.060 / 0.080 → 0.065 / 0.085 | +0.005 / +0.005 |
| Animometer attrs 256 | JS | 1.210 / 1.420 → 0.915 / 1.090 | -0.295 / -0.330 | 1.200 / 1.370 → 0.865 / 0.990 | -0.335 / -0.380 |
| Animometer attrs 256 | Rust | 1.350 / 1.875 → 1.305 / 1.830 | -0.045 / -0.045 | 1.380 / 1.950 → 1.280 / 1.845 | -0.100 / -0.105 |
| Aquarium 500 | Native | 1.395 / 1.585 → 1.460 / 1.680 | +0.065 / +0.095 | 1.355 / 1.570 → 1.450 / 1.670 | +0.095 / +0.100 |
| Aquarium 500 | JS | 3.725 / 4.455 → 3.465 / 4.090 | -0.260 / -0.365 | 3.710 / 4.360 → 3.480 / 4.255 | -0.230 / -0.105 |
| Aquarium 500 | Rust | 3.960 / 4.870 → 3.935 / 4.550 | -0.025 / -0.320 | 4.135 / 4.930 → 3.850 / 4.850 | -0.285 / -0.080 |
| Aquarium 20K | Native | 3.675 / 3.930 → 3.695 / 3.935 | +0.020 / +0.005 | 3.695 / 3.920 → 3.660 / 3.745 | -0.035 / -0.175 |
| Aquarium 20K | JS | 19.325 / 21.230 → 14.815 / 18.645 | -4.510 / -2.585 | 19.430 / 21.155 → 14.870 / 18.695 | -4.560 / -2.460 |
| Aquarium 20K | Rust | 22.150 / 24.075 → 22.185 / 23.810 | +0.035 / -0.265 | 22.065 / 23.665 → 22.100 / 23.615 | +0.035 / -0.050 |
| Dynamic Cube Map | Native | 0.655 / 0.830 → 0.665 / 0.895 | +0.010 / +0.065 | 0.655 / 0.765 → 0.675 / 0.840 | +0.020 / +0.075 |
| Dynamic Cube Map | JS | 2.745 / 3.810 → 2.555 / 3.330 | -0.190 / -0.480 | 2.580 / 3.645 → 2.620 / 3.655 | +0.040 / +0.010 |
| Dynamic Cube Map | Rust | 3.185 / 4.090 → 3.020 / 4.035 | -0.165 / -0.055 | 3.040 / 3.625 → 3.020 / 3.645 | -0.020 / +0.020 |
| Suzanne 3000 | Native | 2.230 / 2.975 → 2.180 / 3.530 | -0.050 / +0.555 | 2.450 / 3.460 → 2.175 / 2.540 | -0.275 / -0.920 |
| Suzanne 3000 | JS | 4.275 / 4.735 → 3.845 / 4.265 | -0.430 / -0.470 | 4.290 / 4.760 → 3.735 / 4.500 | -0.555 / -0.260 |
| Suzanne 3000 | Rust | 4.555 / 5.060 → 4.590 / 5.035 | +0.035 / -0.025 | 4.645 / 5.205 → 4.650 / 5.065 | +0.005 / -0.140 |
| Cubes 2000 | Native | 2.770 / 5.875 → 2.800 / 5.585 | +0.030 / -0.290 | 2.830 / 5.660 → 2.845 / 5.670 | +0.015 / +0.010 |
| Cubes 2000 | JS | 4.370 / 5.040 → 4.620 / 4.955 | +0.250 / -0.085 | 4.560 / 5.155 → 4.500 / 5.185 | -0.060 / +0.030 |
| Cubes 2000 | Rust | 4.710 / 5.195 → 5.060 / 5.660 | +0.350 / +0.465 | 4.720 / 5.240 → 4.730 / 5.250 | +0.010 / +0.010 |
| Shapes four | Native | 0.650 / 1.135 → 0.665 / 1.185 | +0.015 / +0.050 | 0.675 / 1.110 → 0.635 / 1.010 | -0.040 / -0.100 |
| Shapes four | JS | 1.800 / 2.080 → 1.800 / 2.010 | 0.000 / -0.070 | 1.785 / 2.005 → 1.795 / 2.030 | +0.010 / +0.025 |
| Shapes four | Rust | 1.840 / 2.115 → 1.810 / 2.130 | -0.030 / +0.015 | 1.790 / 2.045 → 1.815 / 2.105 | +0.025 / +0.060 |

JS Aquarium 20K p50 improved by 4.510 / 4.560 ms/frame (23.3% / 23.5%) in AB / BA, with p95 lower by 2.585 / 2.460 ms/frame. Original Animometer JS p50 improved by 2.020 / 2.045 ms/frame (18.0% / 18.4%). JS attrib-256, Aquarium 500 and Suzanne also had lower p50 and p95 in both orders. No native timing alert exceeded the reviewed bounds.

Cubes 2000 JS p50 flagged in AB (+0.250 ms/frame vs a 0.195 ms bound), then improved in BA (−0.060). One focused, JS-only A1/B1/B2/A2 rerun used the same three rounds and 120 timed frames. Pooled p50/p95 deltas were −0.070/−0.230 ms/frame in AB and −0.395/−0.110 in BA, with matched work and no GL, GPU or page errors. The AB slowdown did not reproduce. Rust Cubes p50 also flagged in AB (+0.350 against 0.125 ms) but moved only +0.010 in BA. Rust was unchanged, and no extra Rust or native recalibration was run.

### Work and captures

All four passes verified 24/24 cells, totaling 288 scene/route/round runs and 34,560 timed frames. Every paired route and round had identical work and no GL, GPU or page errors. Refral host draw, pass, submit, copy, uploaded-byte, bind-group and pipeline counters matched, as did Rust batch counters. Work counts below apply to all routes. The exact Three.js pose and primitive sequences matched frame by frame in both orders.

| Scene | Observed work |
| --- | --- |
| Animometer 20K | 20,000 audited draws and 120,000 audited uniform setters per frame |
| Animometer attrs 256 | 256 audited draws per frame |
| Aquarium 500 | 610 audited draws per frame |
| Aquarium 20K | 20,110 audited draws per frame |
| Dynamic Cube Map | 176 audited draws per frame |
| Suzanne 3000 | 2,581–2,625 calls and 2,495,827–2,538,375 triangles per timed frame |
| Cubes 2000 | 2,000 calls and 24,000 triangles per timed frame |
| Shapes four | 369–370 calls, 34,592 triangles, 5,236 lines and 5,200–5,252 points per timed frame |

138 of 144 paired captures were exact decoded RGBA matches. The three JS Cube Map AB pairs switched between the two known values at (35,27), with maximum RGB delta 7. One native Aquarium 20K pair in AB differed by one pixel, and two in BA differed by two pixels, at most one RGB level. Alpha was unchanged in all pairs. Every changed candidate capture exactly matched a historical same-route capture, including the five flagged for inspection by the stock comparator. The Aquarium native differences remain the [known visual failures](134-webkit-aquarium-mips.md) of 9,098 and 7,760 pixels over RGB delta 2. Both Refral cores were RGBA-exact in both Aquarium scenes across all builds and rounds. Every other scene stayed inside the original native tolerance.

### Snapshot retention

The separate [Task 130 probes](130-draw-snapshot-reuse.md#mini-js-memory) used clean A/B archives and verified intact uniform bytes in dense and 16-frame sparse retained samples. Dense retained backing was unchanged at 589,824 bytes for Suzanne and Cubes and 131,072 for Shapes. Sparse backing remained 1,048,576 bytes in each scene. Across three live runs per build, sampled backing peaks in MiB were 16.13–16.39 → 16.09–16.96 for Suzanne, 15.67–18.61 → 17.25–22.06 for Cubes, and 11.85–11.99 → 11.90–11.92 for Shapes. Cubes had a higher sampled peak, and the post-GC backing was 15,512 bytes higher on B in each scene. These are renderer-isolate backing measurements, not process or GPU memory and not a memory reduction claim.

## Mini evidence and delivery

The evidence root is `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-164/`.

| Evidence | Path relative to evidence root |
| --- | --- |
| Four frozen campaigns including raw frames, captures, build records and summaries | `campaigns/A1/`, `campaigns/B1/`, `campaigns/B2/`, `campaigns/A2/`. Original locations are preserved in `A1.path`, `B1.path`, `B2.path`, and `A2.path`. |
| Reproduction, pooled/per-round timings and review flags | `env.sh`, `run-baselines.sh`, `baselines.log`, `AB-comparison.json`, `BA-comparison.json`. Noise file is `../chrome-108-baseline/noise-reviewed.json`. |
| Work counters, GL errors and exact RGBA review | `host-work.json`, `image-work-review.json`, `historical-image-matches.json`, `evidence-summary.log`. |
| Focused JS Cubes check | `repeat-cubes-js.py` and `timing-repeat-cubes-js/comparison.json` alongside all four focused campaign arms. |
| Uniform retention and measured isolate backing | `run-retention.py`, `memory.log`, `memory-2026-12-05T03-03-55.728Z/memory.json`. |
| Correctness | `check.log`, `ci-check.log`, `rust-test-wasm.log`, `chrome.log`, `chrome-results.json`, `cts/`, `cts.log`. |
| PR handoff and required check | `delivery.json`, `current-head-checks.json`, `required-check.log`. Leave the PR open for review, without merge or auto-merge. |
