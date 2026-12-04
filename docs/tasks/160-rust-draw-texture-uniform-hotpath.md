# 160 Rust draw, texture reuse, and uniform batching

Reduce native Rust semantic planning and ABI7 Wasm/TypeScript adapter costs on Aquarium and Animometer using the [Task 158 profiles](158-chrome-108-baseline.md) and clean post-159 main `8b06445`. Own the draw, uniform and texture paths in `crates/core` and `crates/wasm`, the batch decoder in `packages/core-wasm`, focused tests, and this record. Keep the ABI7 input and reply bytes, JS core, BrowserHost, compiler and frozen workloads unchanged.

1. Provision the locked Mini tools and existing compiler/fixture artifacts, with the candidate release Wasm built in its own worktree.
2. Cache linked sampler-unit validation, version sampling changes, and reuse compact texture bindings only after checking the current framebuffer. Stream uniform bytes and calculated reply groups into reserved output. Route batch draw and uniform opcodes through typed semantic entry points and give each JS drain its own bounded reader and references.
3. Cover the cache, validation, wire format and reentrancy in native and actual-Wasm tests. Run `pnpm check`, `pnpm ci:check`, `pnpm rust:test:wasm`, `cargo fmt --check`, full single-worker headless Chrome, and original texture/uniform/framebuffer CTS on all three routes.
4. Run the unchanged [v1 suite](139-browser-performance-baseline.md) in A1/B1/B2/A2 order using the reviewed Chrome .108 noise file. Review all 24 cells, work, errors and captures in both orders. Open the PR, verify current-head `ci/required`, and leave it open.

No new WebGL capabilities. Preserve the pinned [specification map](../spec-map.md) rules for sampler types, sampler arrays and unit range, uniform setters/locations and matrix transpose, texture completeness and writes, and draw-time feedback from reachable complete 2D/cube images and mip levels. Preserve the ordered resource and draw boundaries in [ADR 005](../adr/005-drawing-core-boundary.md), [ADR 006](../adr/006-resource-execution.md), [ADR 009](../adr/009-texture-image-subresources.md), [ADR 011](../adr/011-vertex-input-and-topology.md), [ADR 012](../adr/012-ordered-texture-mipmaps.md) and [ADR 013](../adr/013-framebuffer-color-copies.md).

## Design and invariants

- The linked executable memoizes both valid and invalid sampler-unit layouts. A validated sampler write clears that result and advances its epoch even if it reassigns the same unit. Rejected setters leave the cache intact. Relinking installs a fresh executable with default sampler units and a new link generation.
- The encoder keeps one texture signature and the corresponding wire bindings per drain. The signature contains the complete program handle and link generation, sampler epoch, float-linear enable state, and each sampler element's bound generational texture handle and sampling-state version. A signature hit skips completeness scans, mip/face version construction and deep equality. On a miss, ordinary planning and equality still select the same compact-reference bit as before, including equal groups across different signatures. Cache allocation failure falls back to ordinary planning. A saturated epoch never matches.
- First target assignment, changed texture parameters and deletion bump the texture version. All image definitions and commits go through `image_mut`, including DOM uploads, subimages, framebuffer copies, mip generation, ordered GPU writes and rollback. Slot creation starts a new version under a different generational handle. Binding changes appear in the per-element handle, not the object's sampling state. Attachment reference counts and reserved empty mip slots do not change sampled state. Float-linear enablement is a separate context key.
- Feedback is checked against **this** draw's target, at the same point in validation whether the texture group was reused or rebuilt. Cached complete bindings carry the sampled handle and reachable levels, including all six faces of a complete cube level. An incomplete sampler reads no attachment. The native regression switches from a legal level-1 cube attachment to an illegal level-0 attachment with the same signature and checks the corresponding mip-filter case.
- Batch draws call the same planner as direct draws. The encoder reuses attribute scratch storage, determines the reference flags once and reserves packet space for groups that will actually be emitted. It copies executable uniform slices directly into the reserved output before the next command can update them. Draw and resource-owner capacity are reserved before an FBO color write advances the image version. The direct path still owns its uniform snapshots, and the existing rollback covers unencoded writes in the other reply paths.
- Scalar and borrowed little-endian list setters share the same validation and packing code. The batch parser checks the full input range before borrowing words, without alignment requirements, intermediate typed vectors, or operation-string dispatch. It preserves the previous scalar opcodes as well as the narrow scalar record. The JS decoder retains one owned reply copy per drain and bounds one cursor to each record. Nested drains have independent cursors, compact references and acknowledgments. Returned uniform views still keep their owning reply alive.

## Correctness and release Wasm

| Command | Result |
| --- | --- |
| `pnpm run doctor` | Locked Mini toolchain and installed Chrome .108 verified |
| `cargo fmt --check` | Passed |
| `pnpm check` | TypeScript, 275 CPU unit tests, 79 Node tooling tests, 9 Python tooling tests, 83 native Rust tests and 58 support entries passed |
| `pnpm ci:check` | Six policy tests, Markdown, commit and support validation passed |
| `pnpm rust:build` | Built a 376,428-byte release module in the candidate worktree with Rust 1.94.1, ABI7/resource8, no imports |
| `pnpm rust:test:wasm` | 79 actual-Wasm tests passed against the new module; the same 79 passed with main's ABI7 module as a decoder compatibility check |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1` | 241 passed with no skipped, flaky or failed tests |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm conformance:run --backend all --include "$SELECT" --output "$MINI/cts"` | All 48 original WebGL1 files passed on each route, with no failures, skips, timeouts or runner errors |

The registry source is Khronos WebGL `39443210f7f81db4773eb104facadfb85d05dfa4`. The selector is the Task 159 set plus the framebuffer switch and both rendering/renderbuffer feedback cases.

```sh
SELECT='^conformance/(uniforms/|textures/misc/(texture-mips|cube-map|cube-incomplete|tex-input|texture-size|texture-(cube-as|draw-with|sub-image-cube|upload-cube|copying-and|copying-feedback)|mipmap-fbo|tex-image-and-uniform)|rendering/(framebuffer-texture-switch|rendering-sampling-feedback-loop)|renderbuffers/feedback-loop)'
```

Native passed 3,225 assertions. JS and Rust each passed 3,139. The two texture-size originals choose assertions from the reported limits, and native enables the extra `WEBGL_draw_buffers` branch of the rendering feedback original as in [Task 063](063-incomplete-sampler-feedback.md). No original assertions were altered.

| Release binary | SHA-256 |
| --- | --- |
| Main Rust/Wasm | `d436d76c4c09ae592a2b89bf69cf760bf61db2643c610ea72442be4c1d3afeec` |
| Candidate Rust/Wasm | `00634b3697e5d4a96d532868bc1fad9b6aaad10e1a9095928bed4029c0adbe95` |
| Compiler Wasm on both | `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14` |

## Chrome .108 frozen v1 crossover

Four complete `pnpm bench:baseline` passes ran in A1/B1/B2/A2 order under the Mini GPU lock with one headless worker. A1/A2 used clean main `8b06445be74e5dab0546724e6a09e1435b421999`. B1/B2 used clean `1e1d35fc1cf4a25340c337a69b4b51b0aec8afab`; the later amendment only adds evidence to this record. The candidate release artifact was built in its own worktree. The campaigns used the exact Wasm hashes above.

Apple M6 Mini, macOS 27.2.1 (26B131, Darwin 27.2.0), headless Chrome 158.0.8127.108, Playwright 1.65.0, Node 24.14.0 and pnpm 10.12.3. Native used ANGLE Metal on the Apple M6. Both core routes used Apple `metal-3` WebGPU with `isFallbackAdapter: false`.

The table is nearest-rank p50/p95 CPU ms/frame across 360 samples per cell and pass. Each of three fresh-page rounds had 30 warmup and 120 timed frames. CPU time includes scene logic, input preparation and copying, core and host CPU work through `gl.flush()`. It excludes startup, pacing, the audit frame, capture and GPU completion. External timer steps were 0.005–0.015 ms. Three.js reported 0.005 ms. Delta is candidate minus paired main, including BA. This is not GPU duration or FPS.

| Scene | Route | AB A1 → B1 p50 / p95 | AB Δ | BA A2 → B2 p50 / p95 | BA Δ |
| --- | --- | ---: | ---: | ---: | ---: |
| Animometer 20K | Native | 2.915 / 3.530 → 2.900 / 3.260 | -0.015 / -0.270 | 2.845 / 3.475 → 2.875 / 3.240 | +0.030 / -0.235 |
| Animometer 20K | JS | 20.180 / 21.500 → 20.270 / 21.315 | +0.090 / -0.185 | 20.005 / 21.160 → 20.135 / 21.335 | +0.130 / +0.175 |
| Animometer 20K | Rust | 22.410 / 23.370 → 19.175 / 20.230 | -3.235 / -3.140 | 22.445 / 23.480 → 19.175 / 20.205 | -3.270 / -3.275 |
| Animometer attrs 256 | Native | 0.065 / 0.080 → 0.065 / 0.085 | 0.000 / +0.005 | 0.065 / 0.090 → 0.065 / 0.085 | 0.000 / -0.005 |
| Animometer attrs 256 | JS | 3.935 / 4.570 → 4.010 / 4.550 | +0.075 / -0.020 | 3.985 / 4.590 → 3.855 / 4.555 | -0.130 / -0.035 |
| Animometer attrs 256 | Rust | 4.120 / 4.830 → 3.935 / 4.570 | -0.185 / -0.260 | 3.590 / 4.670 → 3.860 / 4.570 | +0.270 / -0.100 |
| Aquarium 500 | Native | 1.405 / 1.615 → 1.455 / 1.700 | +0.050 / +0.085 | 1.430 / 1.575 → 1.455 / 1.635 | +0.025 / +0.060 |
| Aquarium 500 | JS | 4.175 / 5.025 → 4.305 / 5.060 | +0.130 / +0.035 | 4.290 / 5.000 → 4.350 / 5.140 | +0.060 / +0.140 |
| Aquarium 500 | Rust | 4.715 / 5.415 → 4.740 / 5.520 | +0.025 / +0.105 | 4.740 / 5.440 → 4.685 / 5.555 | -0.055 / +0.115 |
| Aquarium 20K | Native | 3.590 / 3.755 → 3.670 / 3.905 | +0.080 / +0.150 | 3.665 / 3.840 → 3.670 / 3.750 | +0.005 / -0.090 |
| Aquarium 20K | JS | 33.745 / 35.370 → 33.690 / 35.255 | -0.055 / -0.115 | 33.545 / 35.145 → 34.085 / 35.620 | +0.540 / +0.475 |
| Aquarium 20K | Rust | 41.900 / 43.060 → 30.290 / 31.540 | -11.610 / -11.520 | 41.895 / 43.120 → 30.315 / 31.585 | -11.580 / -11.535 |
| Dynamic Cube Map | Native | 0.650 / 0.770 → 0.655 / 0.870 | +0.005 / +0.100 | 0.655 / 0.795 → 0.660 / 0.775 | +0.005 / -0.020 |
| Dynamic Cube Map | JS | 2.880 / 3.790 → 2.800 / 3.680 | -0.080 / -0.110 | 2.860 / 3.830 → 2.825 / 3.850 | -0.035 / +0.020 |
| Dynamic Cube Map | Rust | 4.285 / 5.110 → 4.250 / 4.970 | -0.035 / -0.140 | 4.340 / 5.025 → 4.315 / 5.045 | -0.025 / +0.020 |
| Suzanne 3000 | Native | 2.170 / 2.550 → 2.125 / 2.565 | -0.045 / +0.015 | 2.420 / 2.885 → 2.435 / 3.735 | +0.015 / +0.850 |
| Suzanne 3000 | JS | 4.945 / 5.275 → 4.940 / 5.200 | -0.005 / -0.075 | 4.980 / 5.310 → 5.015 / 5.325 | +0.035 / +0.015 |
| Suzanne 3000 | Rust | 5.005 / 5.385 → 4.860 / 5.345 | -0.145 / -0.040 | 4.970 / 5.370 → 4.850 / 5.340 | -0.120 / -0.030 |
| Cubes 2000 | Native | 2.735 / 5.615 → 2.845 / 5.615 | +0.110 / 0.000 | 2.755 / 5.650 → 3.270 / 6.055 | +0.515 / +0.405 |
| Cubes 2000 | JS | 5.065 / 5.495 → 5.130 / 5.465 | +0.065 / -0.030 | 5.180 / 5.500 → 5.180 / 5.555 | 0.000 / +0.055 |
| Cubes 2000 | Rust | 5.075 / 5.465 → 5.065 / 5.420 | -0.010 / -0.045 | 5.160 / 5.490 → 4.955 / 5.495 | -0.205 / +0.005 |
| Shapes four | Native | 0.630 / 1.000 → 0.650 / 1.010 | +0.020 / +0.010 | 0.645 / 1.055 → 0.640 / 1.010 | -0.005 / -0.045 |
| Shapes four | JS | 1.970 / 2.230 → 1.925 / 2.165 | -0.045 / -0.065 | 1.850 / 2.170 → 1.905 / 2.200 | +0.055 / +0.030 |
| Shapes four | Rust | 1.840 / 2.165 → 1.865 / 2.115 | +0.025 / -0.050 | 1.885 / 2.155 → 1.845 / 2.120 | -0.040 / -0.035 |

Aquarium 20K Rust improved by 11.610/11.580 ms/frame at p50 in AB/BA (about 27.7%) and by 11.520/11.535 ms/frame at p95. Animometer 20K Rust improved by 3.235/3.270 ms/frame at p50 (14.4–14.6%) and by 3.140/3.275 at p95. Rust was faster than the same-pass JS route at both percentiles in both orders for these two scenes. No cell triggered a timing review item against the Task 158 noise bounds. Aquarium 500 Rust p95 rose by 0.105/0.115 ms/frame, below its 0.295 ms bound. There were no extra sentinel or recalibration runs.

### Work and capture review

- All 288 scene/route/round runs succeeded, with 34,560 timed frames and no GL, page, or GPU errors. The external audit matched draw/uniform work in both pairs (20,000 and 256 Animometer draws, 610 and 20,110 Aquarium draws, and 176 Cube Map draws). Full Animometer also recorded 120,000 uniform calls. Three.js pose and primitive counts matched, including 2,000 calls and 24,000 triangles per Cubes frame.
- All paired host draw, pass, submit, copy, upload-byte, bind-group and pipeline counts matched. The Three.js Rust batch command, input/output-byte and buffer copy counts also matched where the harness reports them. No threshold or workload changed.
- Of the 144 paired same-route captures, 135 were RGBA exact. The six native Aquarium 20K differences changed one or two of 480,000 pixels each, at most one RGB level and no alpha. AB round 3 and BA rounds 1–2 were not in their paired main's round set, but both flagged candidate hashes exactly match Task 159 native captures. Both Refral Aquarium workloads stayed pixel-exact across routes and builds. Their known native visual mismatches remain 9,098 and 7,760 pixels over RGB delta 2 for 500 and 20K respectively, as in [Task 134](134-webkit-aquarium-mips.md). Every other scene stayed within the unchanged native limit.
- Cube Map JS differed in one AB pair and Rust in two BA pairs. Both are the known one-pixel alternates at (35,27), RGBA (45,46,45,255) versus (38,40,39,255). The BA Rust alternate was absent in A2 but exactly matched A1's Rust capture in all three rounds and the .108 Task 158/159 evidence. The stock comparator exited 1 in both orders for one AB and four BA image review items. The pixel and historical-hash checks resolve all five without changing the comparator, its noise input, or its capture thresholds.

### Mini receipts

`MINI=/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-160` contains the correctness and build logs, `candidate-wasm-build.json`, `wasm-sha256.txt`, `chrome-results.json`, and original per-file outcomes in `cts/` with a `cts-summary.json` rollup. The campaign logs, pass pointers, `AB-comparison.json`, `BA-comparison.json`, `host-work.json`, `image-work-review.json` and `historical-image-matches.json` retain the full timings and checks. `delivery.json` records the open PR, final head and its required check. Do not merge or enable auto-merge before supervisor review.

| Pass | Raw Mini path |
| --- | --- |
| A1 | `/Volumes/ExternalData/WORKSPACE/refral/artifacts/browser-baseline-v1/20261204T190454.900443Z` |
| B1 | `/Volumes/ExternalData/orca/workspaces/refral/task-160-rust-draw-hotpath/artifacts/browser-baseline-v1/20261204T190909.675944Z` |
| B2 | `/Volumes/ExternalData/orca/workspaces/refral/task-160-rust-draw-hotpath/artifacts/browser-baseline-v1/20261204T191318.232177Z` |
| A2 | `/Volumes/ExternalData/WORKSPACE/refral/artifacts/browser-baseline-v1/20261204T191726.706202Z` |

To reproduce the comparisons on the recorded runs:

```sh
NOISE=/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/chrome-108-baseline/noise-reviewed.json
node tools/browser-baseline-report.mjs "$(cat "$MINI/B1.path")" "$(cat "$MINI/A1.path")" "$NOISE"
node tools/browser-baseline-report.mjs "$(cat "$MINI/B2.path")" "$(cat "$MINI/A2.path")" "$NOISE"
```
