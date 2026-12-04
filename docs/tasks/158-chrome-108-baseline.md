# 158 Chrome 158.0.8127.108 baseline and hot-path profiles

Calibrate the unchanged [frozen v1 suite](139-browser-performance-baseline.md) on clean Mini main `deb3a01` after tasks 154–157. Own only this task record, its documentation index entry, and ignored Mini evidence. No renderer, fixture, harness, or image threshold changes.

1. Verify clean main, the locked Mini toolchain, Chrome 158.0.8127.108 and release Wasm. Run two sequential `pnpm bench:baseline` passes with the shared Mini GPU lock and save the `node tools/browser-baseline-report.mjs "$A2" "$A1"` comparison and pointer manifest.
2. Inspect all cells and image differences. Compare current CPU percentiles with the [initial control](139-browser-performance-baseline.md#initial-mini-reference-2026-11-28) and current native WebGL.
3. Only after both frozen passes, collect independent CDP profiles and out-of-clock GL/WebGPU call audits for Aquarium 20K and Animometer on both cores, and Cube Map on Rust. Keep the raw evidence and reproduce attribution from the captured profiles.
4. Run `pnpm ci:check` in the documentation worktree. Push the task branch and verify current-head `ci/required`. Leave the PR open for supervisor review.

## Frozen A/A protocol

Clean Mini main was `deb3a0157abc0dba8a7ebe5f87cedfdd49c1dde3`. The Apple M6 Mini ran macOS 27.2.1 (26B131), locked Node 24.14.0 and pnpm 10.12.3, and headless Chrome 158.0.8127.108 through Playwright's `chrome` channel. The locked Rust 1.94.1 `pnpm rust:build` reproduced release ABI 7 Wasm SHA-256 `d436d76c4c09ae592a2b89bf69cf760bf61db2643c610ea72442be4c1d3afeec`. The pinned compiler Wasm SHA-256 was `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14`.

Two sequential `pnpm bench:baseline` invocations took the shared Mini GPU lock and used one browser test worker. Each pass used three fresh-page rounds per cell, with 30 warmup frames and 120 measured frames, or 360 pooled observations per cell. Nearest-rank CPU ms/frame covers the scene callbacks or Three.js render work, input preparation and copying, GL processing, and shared host CPU encoding and submission through `gl.flush()`. It excludes startup, animation pacing, GPU completion, the audit frame, and image capture. This is not GPU duration, frame time, or FPS.

Both passes verified all 24 cells, including 144 successful scene/route/round runs and 17,280 timed frames in total. Native Chrome used ANGLE Metal on the Apple M6. Both Refral routes used Apple `metal-3` WebGPU with `isFallbackAdapter: false`. External timer steps were typically 0.005 ms and ranged up to 0.015 ms. Three.js reported 0.005 ms. Draw counts or Three.js pose and primitive counts matched across routes and passes. There were no GL, host, or page errors.

## CPU baseline and noise

All values are **CPU ms/frame**. The A/A bound is the maximum absolute A2−A1 delta across the pooled percentile and the three paired-round percentiles for that cell. It is an empirical envelope from this pair, not a confidence interval.

| Scene | Route | A1 p50 / p95 | A2 p50 / p95 | A/A bound p50 / p95 |
| --- | --- | ---: | ---: | ---: |
| Animometer original | Native | 2.915 / 3.685 | 2.795 / 3.525 | 0.230 / 1.120 |
| Animometer original | JS | 21.765 / 22.815 | 21.970 / 23.130 | 0.345 / 0.490 |
| Animometer original | Rust/Wasm | 23.855 / 25.150 | 24.025 / 25.215 | 0.390 / 0.430 |
| Animometer attributes 256 | Native | 0.060 / 0.080 | 0.065 / 0.085 | 0.005 / 0.010 |
| Animometer attributes 256 | JS | 2.515 / 4.465 | 3.790 / 4.535 | 1.495 / 0.815 |
| Animometer attributes 256 | Rust/Wasm | 3.830 / 4.920 | 3.690 / 4.605 | 0.650 / 0.315 |
| Aquarium 500 | Native | 1.355 / 1.610 | 1.455 / 1.735 | 0.140 / 0.205 |
| Aquarium 500 | JS | 4.260 / 5.775 | 4.040 / 5.525 | 0.780 / 0.310 |
| Aquarium 500 | Rust/Wasm | 4.585 / 5.220 | 4.525 / 5.100 | 0.515 / 0.295 |
| Aquarium 20K | Native | 3.525 / 3.975 | 3.515 / 3.710 | 0.175 / 0.590 |
| Aquarium 20K | JS | 41.360 / 44.185 | 40.735 / 42.325 | 0.730 / 2.080 |
| Aquarium 20K | Rust/Wasm | 48.465 / 51.475 | 48.100 / 49.290 | 0.980 / 5.040 |
| Dynamic Cube Map | Native | 0.690 / 0.895 | 0.670 / 0.810 | 0.030 / 0.115 |
| Dynamic Cube Map | JS | 2.515 / 3.535 | 2.710 / 3.665 | 0.315 / 0.565 |
| Dynamic Cube Map | Rust/Wasm | 4.205 / 4.985 | 4.055 / 4.930 | 0.415 / 0.105 |
| Suzanne 3000 | Native | 2.465 / 4.040 | 1.940 / 2.475 | 1.355 / 2.290 |
| Suzanne 3000 | JS | 4.780 / 5.370 | 4.975 / 5.225 | 0.460 / 0.190 |
| Suzanne 3000 | Rust/Wasm | 4.885 / 5.840 | 4.855 / 5.295 | 0.060 / 0.595 |
| Cubes 2000 | Native | 3.610 / 5.675 | 2.430 / 4.970 | 2.055 / 1.330 |
| Cubes 2000 | JS | 5.065 / 5.695 | 4.995 / 5.460 | 0.195 / 0.590 |
| Cubes 2000 | Rust/Wasm | 4.925 / 5.895 | 4.985 / 5.400 | 0.125 / 0.725 |
| Shapes four | Native | 0.625 / 1.010 | 0.605 / 0.775 | 0.260 / 0.265 |
| Shapes four | JS | 1.850 / 3.300 | 1.865 / 2.135 | 0.215 / 1.395 |
| Shapes four | Rust/Wasm | 1.830 / 3.390 | 1.855 / 2.150 | 0.240 / 1.365 |

Aquarium 20K Rust p95 had a 5.040 ms paired-round bound even though the pooled p95 moved by 2.185 ms. JS attrib-256 p50 differed by 1.275 ms between pooled passes, and the two Shapes p95s moved by more than 1 ms. Native Suzanne and Cubes also moved materially. Keep the per-cell bounds and a contemporaneous control. Repeat timing alerts in reverse order as specified by [Task 139](139-browser-performance-baseline.md).

## Capture review

- The unmodified comparator verified all 24 cells and returned one review flag for native Aquarium 20K in A2 round 3. It differed from the common decoded capture (A1 round 2, A2 rounds 1–2, and historical .37 captures) at two pixels out of 480,000. Green changed 51→52 at (648,269), and blue changed 122→121 at (265,325), the same site and direction as the historical single-pixel variation. Against paired A1 round 3, which has a different two-pixel variant, A2 round 3 differed in four pixels with maximum RGB delta 1. Across all six current native captures, the maximum RGB delta was 2 and alpha did not change.
- On both Refral Cube Map routes, the two decoded variants were exact matches for historical captures. They differ only at (35,27), from RGBA (45,46,45,255) to (38,40,39,255), with maximum RGB delta 7. Both variants occurred in A1 and A2 on each core. No new Cube Map capture appeared.
- The two Aquarium scenes still fail the native visual comparison as documented in [Task 134](134-webkit-aquarium-mips.md), with 9,098 and 7,760 pixels over RGB delta 2 in the 500- and 20K-fish scenes. The Refral cores remained pixel-exact there. No tolerance changed, and no image difference invalidated CPU calibration.

The original A2 `comparison.json` preserves the warning. The stock comparator requires an empty `review` array for its noise input, so the manifest's `noiseComparison` points to `noise-reviewed.json`. This copy records the original warning and exact-capture review as separate metadata. Every timing bound, sample summary, and capture hash is unchanged. Use it as the third argument to `node tools/browser-baseline-report.mjs "$CANDIDATE" "$CONTROL" "$NOISE"`. An A1-vs-itself dry run verified all 24 cells with the reviewed file and zero review items. Future AB/BA image differences still require their own review.

## Change since the November 28 baseline

Current A1 minus [initial A1](139-browser-performance-baseline.md#initial-mini-reference-2026-11-28) at `38fbc45`, in ms/frame and percent. Negative means less CPU time. This is the cumulative **observed** difference across rounds 140–157. Chrome changed from 158.0.8127.37 to .108 and native changed too, so this comparison does not isolate renderer effects and must not set noise thresholds.

| Scene | Native Δ p50 / p95 | JS Δ p50 / p95 | Rust/Wasm Δ p50 / p95 |
| --- | ---: | ---: | ---: |
| Animometer original | -0.045 / +0.040 (-1.5% / +1.1%) | -7.920 / -8.005 (-26.7% / -26.0%) | -4.665 / -4.375 (-16.4% / -14.8%) |
| Animometer attributes 256 | +0.005 / +0.005 (+9.1% / +6.7%) | -3.015 / -1.465 (-54.5% / -24.7%) | -1.840 / -1.120 (-32.5% / -18.5%) |
| Aquarium 500 | +0.000 / +0.060 (+0.0% / +3.9%) | -0.970 / +0.110 (-18.5% / +1.9%) | -0.385 / -0.335 (-7.7% / -6.0%) |
| Aquarium 20K | -0.235 / +0.005 (-6.3% / +0.1%) | -29.885 / -28.845 (-41.9% / -39.5%) | -9.805 / -8.210 (-16.8% / -13.8%) |
| Dynamic Cube Map | +0.115 / +0.190 (+20.0% / +27.0%) | -0.765 / -0.885 (-23.3% / -20.0%) | -0.260 / -0.150 (-5.8% / -2.9%) |
| Suzanne 3000 | +0.030 / +0.755 (+1.2% / +23.0%) | -0.525 / -0.255 (-9.9% / -4.5%) | -0.275 / +0.220 (-5.3% / +3.9%) |
| Cubes 2000 | -0.830 / -0.355 (-18.7% / -5.9%) | -0.140 / +0.055 (-2.7% / +1.0%) | -0.275 / +0.280 (-5.3% / +5.0%) |
| Shapes four | -0.090 / -0.170 (-12.6% / -14.4%) | -0.100 / +0.945 (-5.1% / +40.1%) | -0.155 / +1.160 (-7.8% / +52.0%) |

The largest absolute gains are Aquarium 20K, down 29.885 ms JS and 9.805 ms Rust at p50, followed by original Animometer, down 7.920 and 4.665 ms. The [candidate archive](153-mini-candidate-archive.md) and paired tasks [154](154-js-uniform-dispatch.md), [155](155-js-raster-snapshots.md), [156](156-adaptive-vertex-prefix.md), and [157](157-inactive-fragment-uniform.md) document which changes shipped and how each was measured. Do not add gains across different controls. Shapes p95 is above the historical reference in A1 but below it on both Refral routes in A2. This pair does not establish a persistent tail regression there.

## Current headroom vs native

A1 same-pass Refral minus native for p50/p95 in CPU ms/frame, with the p50 ratio. This is the observed gap, not a projection of attainable speedup. The attrib-256 ratios are large in part because native takes only 0.060 ms at p50. Aquarium 20K and original Animometer have the largest absolute gaps.

| Scene | JS excess p50 / p95 | JS p50 ratio | Rust/Wasm excess p50 / p95 | Rust/Wasm p50 ratio |
| --- | ---: | ---: | ---: | ---: |
| Animometer original | +18.850 / +19.130 | 7.47× | +20.940 / +21.465 | 8.18× |
| Animometer attributes 256 | +2.455 / +4.385 | 41.92× | +3.770 / +4.840 | 63.83× |
| Aquarium 500 | +2.905 / +4.165 | 3.14× | +3.230 / +3.610 | 3.38× |
| Aquarium 20K | +37.835 / +40.210 | 11.73× | +44.940 / +47.500 | 13.75× |
| Dynamic Cube Map | +1.825 / +2.640 | 3.64× | +3.515 / +4.090 | 6.09× |
| Suzanne 3000 | +2.315 / +1.330 | 1.94× | +2.420 / +1.800 | 1.98× |
| Cubes 2000 | +1.455 / +0.020 | 1.40× | +1.315 / +0.220 | 1.36× |
| Shapes four | +1.225 / +2.290 | 2.96× | +1.205 / +2.380 | 2.93× |

## CDP CPU attribution

After A1 and A2 finished, `profile-run.sh` ran the same pinned external scenes under the Mini GPU lock. Each of the five scene/core cells used two fresh-page repetitions of 30 warmup frames and 120 profiled frames. An ignored Node hook starts CDP just before the first measured scene callback and stops it after the last `gl.flush()`, before the queue drain and audit. CDP requested a 500 µs sampling interval. No profiler or call wrappers ran during the frozen A/A passes.

Percentages below are exclusive leaf-sample shares pooled across the two repetitions, with `(idle)` removed. Source paths identify module owners. The WebGPU API column contains visible native leaves that match method names observed in the call audit. Unidentified browser work and unlabeled built-ins remain in Other, so this is not full Chrome, Dawn, or driver attribution. `timeDeltas`-weighted self shares agreed to within 0.6 percentage points per category in the four heavy-scene cells. Cube Map had only 1,092 non-idle samples and more rAF gaps. Its weighted Wasm / adapter / Other shares were 23.9% / 27.5% / 19.9%, versus 26.3% / 30.2% / 12.0% by sample count. Native `(program)` alone went from 5.9% by count to 14.3% by duration. Neither measure is unprofiled stage timing or GPU execution time.

| Workload | Non-idle samples | Facade | JS semantic core | Wasm | Wasm adapter JS | BrowserHost | WebGPU API | GC | Scene | Shared / compiler | Other |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Aquarium 20K JS | 13,656 | 15.9% | 30.5% | — | — | 30.3% | 9.6% | 1.0% | 8.3% | 0.1% | 4.3% |
| Aquarium 20K Rust | 15,989 | 8.9% | — | 33.6% | 12.0% | 24.1% | 8.5% | 0.9% | 6.9% | 0.8% | 4.5% |
| Animometer JS | 7,345 | 22.5% | 28.8% | — | — | 21.0% | 11.5% | 1.8% | 8.7% | — | 5.7% |
| Animometer Rust | 7,993 | 12.8% | — | 25.3% | 19.2% | 18.4% | 10.1% | 1.6% | 6.5% | 0.1% | 6.1% |
| Cube Map Rust | 1,092 | 4.2% | — | 26.3% | 30.2% | 7.5% | 5.0% | 4.6% | 5.9% | 4.3% | 12.0% |

The hottest individual leaves below give sample count and share of non-idle samples. Names with the same spelling are distinguished by their owner. The complete rankings include counts and time-delta weights.

| Workload | Top exclusive leaves |
| --- | --- |
| Aquarium 20K JS | JS core `draw` 2,831 (20.7%); host `materializeSampledImages` anonymous cache-check callback 1,218 (8.9%); host `draw` 1,211 (8.9%); facade uniform `methods.<computed>` 805 (5.9%); WebGPU `writeBuffer` 724 (5.3%). |
| Aquarium 20K Rust | Wasm `sampled_textures` [284] 1,566 (9.8%); `encode_draw` [37] 1,220 (7.6%); host sampled-image callback 1,001 (6.3%); host `draw` 991 (6.2%); WebGPU `writeBuffer` 726 (4.5%). |
| Animometer JS | Host `draw` 969 (13.2%); facade uniform `methods.<computed>` 830 (11.3%); JS core `draw` 804 (10.9%); scene `cb` 626 (8.5%); facade `invoke` 587 (8.0%); JS core dispatch `invoke` 578 (7.9%). |
| Animometer Rust | Host `draw` 878 (11.0%); Wasm `rf_batch_run_compact` [95] 550 (6.9%); facade `invoke` 532 (6.7%); adapter `enqueue` 513 (6.4%); scene `cb` 431 (5.4%); Wasm `set_uniform` [312] 401 (5.0%). |
| Cube Map Rust | Adapter `command` 91 (8.3%); `(program)` 64 (5.9%); anonymous adapter command-path callback 53 (4.9%); adapter `enqueue` 51 (4.7%); GC 50 (4.6%); unlabeled runtime `encode` 44 (4.0%). The top Wasm leaves tie at 22 samples (2.0% each), `rf_batch_run_compact` [95], allocator `malloc` [360], and `set_uniform` [312]. |

The actual release Wasm was stripped and Chrome recorded `wasm-function[N]`. A separate build after profiling used Rust 1.94.1 with the release settings and added `-C link-arg=--keep-section=name`. Every standard section, including the function table and code, was byte-identical to the sampled module. Its name section maps 495 functions and resolves all indexed Wasm leaves in the observed semantic module. The symbol copy never ran in Chrome. Non-indexed Wasm stubs retain Chrome's labels.

## Stop-clock WebGL and WebGPU audit

After both clocks stopped and the queue drained, the harness counted callable facade and WebGPU methods for one additional deterministic frame per repetition. Wrappers were removed after `gl.flush()`, before the harness's completion wait or capture. The API and presentation calls made inside the flush are included. This is call and byte accounting, not API timing or GPU memory accounting. The two audit frames agreed for each cell, and the JS/Rust call totals matched on Aquarium and Animometer.

| Per audit frame | Aquarium 20K JS and Rust | Animometer JS and Rust | Cube Map Rust |
| --- | ---: | ---: | ---: |
| WebGL calls / draws | 101,862 / 20,110 | 140,002 / 20,000 | 1,435 / 176 |
| Uniform setters | 80,786 | 120,000 | 831 |
| WebGPU method calls | 40,838 | 40,088 | 576 |
| `setBindGroup` total (slots 0 / 1 / 2) | 20,169 (20,113 / 44 / 12) | 20,004 (20,002 / 1 / 1) | 215 (185 / 15 / 15) |
| `writeBuffer` calls / bytes | 51 / 10,310,672 | 22 / 5,115,584 | 14 / 133,072 |
| `createBuffer` / `createBindGroup` | 49 / 101 | 20 / 20 | 13 / 15 |
| WebGPU render passes / texture copies / submits | 2 / 0 / 1 | 2 / 0 / 1 | 9 / 6 / 1 |
| Rust batches / command input bytes / reply bytes | 161 / 3,170,232 / 7,636,952 | 28 / 3,600,036 / 2,730,424 | 60 / 65,920 / 126,232 |

Aquarium 20K has the same GPU-facing traffic on both cores, but the Rust texture snapshot and draw-packet encoder alone account for 17.4% of all Rust samples. JS core draw processing and the shared sampled-image cache check stand out on JS. Animometer spends substantial time on setter dispatch and draw/host work on both cores. Its 22 writes are much less frequent than its 20,002 group-0 updates, so the write count alone understates the binding workload. Cube Map Rust's adapter and Wasm account for 56.5% of the observed non-idle samples combined, while BrowserHost and recognized WebGPU API leaves account for 12.5%. The 60 batches over 176 GL draws and the multipass call audit make the bridge a useful place to measure further, but the small CDP sample does not isolate a single root cause.

## Mini evidence and delivery

| Evidence | Exact Mini path |
| --- | --- |
| Frozen A1 | `/Volumes/ExternalData/WORKSPACE/refral/artifacts/browser-baseline-v1/20261204T180135.332979Z` |
| Frozen A2 | `/Volumes/ExternalData/WORKSPACE/refral/artifacts/browser-baseline-v1/20261204T180559.516753Z` |
| Unmodified A2 comparison | `/Volumes/ExternalData/WORKSPACE/refral/artifacts/browser-baseline-v1/20261204T180559.516753Z/comparison.json` |
| Pointer manifest | `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/chrome-108-baseline/baseline.json` |
| Reviewed noise argument | `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/chrome-108-baseline/noise-reviewed.json` |
| Exact image review | `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/chrome-108-baseline/images.json` |
| Raw profiles and audits | `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/chrome-108-baseline/profiles/20261204T181027Z/` |
| Symbolized profile summary | `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/chrome-108-baseline/profiles/20261204T181027Z/summary-symbolized.json` |
| Wasm section verification and function names | `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/chrome-108-baseline/profiles/20261204T181027Z/symbols/mapping.json` |

The profile folder keeps paired `.cpuprofile`, `.json` call-audit receipts and PNGs in `aquarium-animometer/` and `cubemap/`. The evidence root keeps both frozen logs, the comparison and smoke logs, the locked Wasm build receipt, and the comparison, profiling and audit scripts. Main remained clean at the measured revision. Only this document and the documentation index changed in the task worktree. Local `pnpm ci:check` and the current-head required PR check are recorded in `ci-check.log` and `delivery.json` in the evidence root. Leave the PR open for supervisor review without merging or enabling auto-merge.
