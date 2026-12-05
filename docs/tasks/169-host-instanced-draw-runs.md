# 169 Compiler-certified vertex-uniform records and shared host draw runs

Advance the shared compiler and BrowserHost for both JS and actual Rust/Wasm on base `555ac23`. Depends on the stage streams from Task 166, the drawing contract in [ADR 005](../adr/005-drawing-core-boundary.md), the ordered host in [ADR 006](../adr/006-resource-execution.md), and the synchronous resize barrier from [Task 168](168-synchronous-canvas-resize-guard.md). No Rust, wire, compiler Wasm or C++ changes.

The [specification map](../spec-map.md) governs uniform snapshots and validation, primitive assembly and range checking, raster and framebuffer ordering, drops on resize, and synchronous readback. This is an execution-only optimization after successful ordinary WebGL1 draws. It neither adds public instancing nor changes errors, uniform packing, link status or shader queries.

1. Own `packages/compiler/src` and optional metadata in `core-api`. Lazily tokenize finalized WGSL, certify its storage row against per-stage reflection, and rewrite only the vertex entry and resolved uniform reads.
2. Own `packages/browser-host/src`. Predict repeated operations, compile optional pipelines asynchronously, pack bounded host-owned rows, encode in arrival order, and drain at ordered host barriers. Add a portable optional notification at the core/adapter only where a mutation is otherwise invisible.
3. Add deterministic compiler/host tests and `tests/chrome/draw-run-fusion.spec.ts` comparing native, forced ordinary and ready fusion on both cores.
4. Run doctor, compiler:test, check, ci:check, rust:test:wasm, targeted and full headless single-worker Chrome, and compare affected original CTS against clean main on all backends.
5. Audit physical draws, bindings, uploads, cold latency and retention off-clock. Measure full 24-cell A1/B1/B2/A2 Chrome .108 crossover under the shared Mini GPU lock against the reviewed noise thresholds. Save receipts under `artifacts/perf-investigation/task-169/`.
6. Push `p/luchengxuan/host-instanced-draw-runs`, open the PR, verify current-head `ci/required`, and hand off without merging.

## Implementation

- A successful WebGL1 link carries a lazy private builder. Its weak cache is per linked executable. The certifier recognizes declarations, resources, function scopes, pure expressions and the ordinary entry's transitive call graph. It rejects uncertified names, builtins, bindings, pointers and effects. The separate point entry can still use its corner index. The physical types are copied unchanged. The proof matches named stage offsets and typed leaves, array and matrix strides, recursively computed alignments and sizes, and the final rounded row stride. Neither shader queries nor fragment WGSL are rewritten.
- BrowserHost admits only consecutive default-target triangle operations with equivalent resolved state. It uses the original linked object as executable/link-generation identity. Geometry, version, constant, start/count and texture comparisons are exact. A copied fragment row is compared at boundaries unless the preceding emitted-and-admitted draw supplies the unchanged anchor. A lowered uint draw with no enabled active input is indistinguishable from a constant-input array draw after core validation. No admitted vertex code can observe a vertex ID, and without varying geometry every triangle in that draw has identical vertices.
- The first resolved ordinary draw supplies the template. Automatic prediction requires a preceding submission window of at least 1,024 logical draws. The default same-key streak and cutoff are 16. Re-anchor equivalent snapshots at Rust reply boundaries and retain the ordinary pass shortcut for changing starts and counts. A useful streak starts an optional, error-scoped asynchronous pipeline request. Pending and failed variants keep ordinary dispatch. Ready chunks share one 256 KiB CPU slab and at most 16 tracked 256 KiB GPU pages, including pages awaiting retirement. Binding starts are aligned, rows are dense, and queue submission orders reuse after earlier reads. Short or uncommitted failed chunks replay ordinary rows exactly once. Different slot-0 layouts force explicit restoration of slots 1 and 2 and of the pass shadow.
- Host publication, mutation and capture barriers encode against already-resolved attachments. The Rust surface replays before resize draining; it does not change the wire. Validated JS buffer/attachment mutations and Rust adapter resource commands without host callbacks close the prefix. Where Rust's locked ABI offers no successful-mutation acknowledgement, the barrier is conservative and does not consume GL errors. Loss discards unencoded work and suppresses stale async results.

## Verification

Both arms used release core Wasm `8ceedf72d36458454e40ca3931bf175c26833324ade8c29e006c4021a9354ab3` and compiler Wasm `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14`. No Rust crates, Wasm wire records, C++ translator sources, dependencies or toolchain revisions changed. Receipts and reproduction scripts are under `artifacts/perf-investigation/task-169/`.

| Check | Result | Receipt |
| --- | --- | --- |
| `pnpm run doctor` | Locked Mini toolchain and installed Chrome verified. | `doctor.log`, `build-sha256.log`, `os.log` |
| `pnpm compiler:test` | 74 pinned compiler/link cases passed. | `compiler.log` |
| `pnpm check` | 345 TypeScript, 79 Node, 9 Python and 88 native Rust tests passed. Support metadata passed. | `check.log` |
| `pnpm ci:check` | CI selection, links, commit convention and support metadata passed. | `ci-check.log` |
| `pnpm rust:test:wasm` | 93 passed against the existing release binary. | `wasm.log` |
| Targeted headless Chrome, one worker | 41 passed, including all five Task 169 differential fixtures. | `chrome-targeted.log`, `chrome-targeted-results.json` |
| Full headless Chrome, one worker | 255 passed. | `chrome-full.log`, `chrome-full-results.json` |

The real-GPU tests compare forced-ordinary and ready JS/Rust bytes and independently assert native WebGL results. They cover padded and nested fields, dynamic indices, matrix layouts, nonzero array and u8/u16/u32 starts, overlapping blend and equal-depth order, stencil operations, masks, clipping, storage limits, fragment changes, buffer updates and deletion, texture uploads and mip generation, sampler feedback, copy/RTT, resize, readPixels, finish and microtask publication. Recording tests additionally cover paired scopes, late loss, aligned nonzero ranges, the submission-window predictor, page rollover and cleanup, subsequent-chunk allocation failure and one-time ordinary replay. Existing point, primitive-expansion, VAO, relink, offscreen and context-loss correctness suites ran unchanged in the full Chrome suite.

The Section 169 selector ran 75 pinned Khronos originals per route on clean main and the candidate. Each route passed all 75 files, with 9,426 native assertions and 6,996 assertions each on JS and Rust. The comparison matched IDs, completion, individual failure payloads, counts, contexts, and adapter/browser diagnostics exactly after removing wall time. Original 41 `canvas/render-after-resize-test.html` passed all 11 assertions on each route. The source revision is `39443210f7f81db4773eb104facadfb85d05dfa4`. See `run-chrome-cts.sh`, `cts-{a,b}/` and `cts-comparison.json`.


## Frozen Chrome crossover

The unchanged eight-scene harness ran all three routes on hardware in A1/B1/B2/A2 order under the shared Mini GPU lock. A is clean main `555ac2375cec58cb4776c03e61e73790f2b49f4e`. B is the measured runtime `6b5e0fbc5a2dce56f02dab6831fc55bd682d95f9`. Each arm used one worker, isolated headless Chrome profiles, three fresh-page rounds of 30 warmup and 120 timed frames per scene and route, for 34,560 timed frames across the four arms. The nearest-rank p50 / p95 below are pooled **CPU ms/frame**. They include original scene and input preparation, copies, semantic processing, WebGPU encoding and queue submission through flush. They exclude GPU completion, rAF pacing, startup, screenshots, and the extra audit frame. No diagnostic wrappers or profiler were active in the timed windows.

The Mini was Mac18,5 on macOS 27.2.1 (26B131, Darwin 27.2.0), Node 24.14.0, pnpm 10.12.3, Rust 1.94.1, Playwright 1.65.0, and Chrome 158.0.8127.108. The GPU routes were native ANGLE Metal and WebGPU Apple `metal-3`, neither a fallback. The artifact reports retain adapter descriptions, timer steps, frozen inputs, sample poses, raw frames, screenshot comparisons and the reviewed Chrome .108 noise control.

Two exploratory arms preceded the final candidate. `initial-b/` exposed an avoidable Rust boundary cost: after the first FIFO reply, equivalent state was compared structurally on every row. `anchored-b/` moved that proof to the first draw of each new reply and restored the ordinary cache for changing geometry starts. The final candidate also skips prediction after small submission windows, which keeps Aquarium 500, Cubemap, and Animometer attrib-256 on the existing ordinary path.

| Scene / route | A1 | B1 | B2 | A2 | B1 − A1 | B2 − A2 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| animometer/native | 2.920 / 3.645 | 2.890 / 3.595 | 2.885 / 3.505 | 2.910 / 3.320 | -0.030 / -0.050 | -0.025 / 0.185 |
| animometer/js | 6.645 / 6.920 | 6.190 / 6.540 | 6.080 / 6.450 | 6.660 / 6.840 | -0.455 / -0.380 | -0.580 / -0.390 |
| animometer/rust | 10.610 / 12.595 | 7.955 / 8.065 | 7.955 / 8.045 | 10.665 / 12.605 | -2.655 / -4.530 | -2.710 / -4.560 |
| animometer-attrib-256/native | 0.065 / 0.080 | 0.060 / 0.080 | 0.065 / 0.085 | 0.065 / 0.085 | -0.005 / 0.000 | -0.000 / -0.000 |
| animometer-attrib-256/js | 0.770 / 0.895 | 0.770 / 0.920 | 0.790 / 0.925 | 0.760 / 0.885 | 0.000 / 0.025 | 0.030 / 0.040 |
| animometer-attrib-256/rust | 1.025 / 1.270 | 1.065 / 1.285 | 1.125 / 1.410 | 1.050 / 1.400 | 0.040 / 0.015 | 0.075 / 0.010 |
| aquarium/native | 1.390 / 1.580 | 1.370 / 1.555 | 1.440 / 1.640 | 1.405 / 1.625 | -0.020 / -0.025 | 0.035 / 0.015 |
| aquarium/js | 3.365 / 4.105 | 3.545 / 4.435 | 3.445 / 4.300 | 3.395 / 4.105 | 0.180 / 0.330 | 0.050 / 0.195 |
| aquarium/rust | 3.660 / 4.265 | 3.930 / 4.765 | 3.775 / 4.480 | 3.660 / 4.455 | 0.270 / 0.500 | 0.115 / 0.025 |
| aquarium-20k/native | 3.680 / 3.855 | 3.715 / 3.950 | 3.685 / 3.955 | 3.710 / 3.935 | 0.035 / 0.095 | -0.025 / 0.020 |
| aquarium-20k/js | 9.520 / 10.015 | 7.710 / 7.895 | 7.640 / 7.825 | 9.545 / 9.985 | -1.810 / -2.120 | -1.905 / -2.160 |
| aquarium-20k/rust | 14.295 / 15.555 | 12.355 / 12.600 | 12.390 / 12.670 | 14.255 / 15.590 | -1.940 / -2.955 | -1.865 / -2.920 |
| cubemap/native | 0.675 / 0.815 | 0.635 / 0.770 | 0.645 / 0.770 | 0.645 / 0.770 | -0.040 / -0.045 | 0.000 / -0.000 |
| cubemap/js | 2.625 / 3.695 | 2.825 / 3.845 | 2.515 / 3.590 | 2.735 / 3.765 | 0.200 / 0.150 | -0.220 / -0.175 |
| cubemap/rust | 3.050 / 3.900 | 3.170 / 4.240 | 2.900 / 3.715 | 3.020 / 3.975 | 0.120 / 0.340 | -0.120 / -0.260 |
| suzanne-3000/native | 2.125 / 2.175 | 2.180 / 2.520 | 2.125 / 2.425 | 2.265 / 3.560 | 0.055 / 0.345 | -0.140 / -1.135 |
| suzanne-3000/js | 2.770 / 3.015 | 2.930 / 3.260 | 2.920 / 3.340 | 2.820 / 3.625 | 0.160 / 0.245 | 0.100 / -0.285 |
| suzanne-3000/rust | 3.775 / 4.375 | 3.760 / 4.170 | 3.535 / 4.250 | 3.835 / 4.370 | -0.015 / -0.205 | -0.300 / -0.120 |
| interactive-cubes/native | 2.685 / 5.495 | 2.915 / 5.730 | 4.260 / 5.860 | 3.335 / 5.550 | 0.230 / 0.235 | 0.925 / 0.310 |
| interactive-cubes/js | 4.300 / 4.930 | 4.605 / 5.160 | 4.720 / 5.220 | 4.350 / 5.035 | 0.305 / 0.230 | 0.370 / 0.185 |
| interactive-cubes/rust | 4.675 / 5.250 | 4.835 / 5.435 | 4.820 / 5.380 | 4.635 / 5.295 | 0.160 / 0.185 | 0.185 / 0.085 |
| shapes-four/native | 0.655 / 1.020 | 0.665 / 1.110 | 0.630 / 1.085 | 0.655 / 1.105 | 0.010 / 0.090 | -0.025 / -0.020 |
| shapes-four/js | 1.755 / 2.060 | 1.730 / 2.040 | 1.745 / 2.005 | 1.765 / 2.085 | -0.025 / -0.020 | -0.020 / -0.080 |
| shapes-four/rust | 1.760 / 2.045 | 1.760 / 2.065 | 1.735 / 2.025 | 1.790 / 2.085 | 0.000 / 0.020 | -0.055 / -0.060 |

The timer step was 0.005–0.015 ms in external scenes and 0.005 ms in Three.js. The B1/B2 logical work, inputs, build hashes, and route adapters match the corresponding controls. The same-route image review found three changed pixels per Animometer Refral capture and eleven per Aquarium 20K Refral capture, with maximum channel delta 1 in both. The native Aquarium 20K control also varied by at most 1 in at most three pixels. Suzanne images were exact. There were no same-route pixels above delta 2 in these comparisons. The forced-ordinary/ready deterministic Chrome fixtures require exact Refral results. See `images-b{1,2}-vs-a{1,2}.json`, `b1-vs-a1.log`, and `b2-vs-a2.log`.

### Timing review

Repeat arms B3/A3 reran every flagged scene, all routes, and the same 3 × 30 warmup + 120-sample settings. The table lists the originally flagged routes, with pooled p50 / p95 in CPU ms/frame. The reviewed thresholds and round-level repeat decisions are in `repeat-comparison.json`.

| Scene / route | A3 | B3 | B3 − A3 | Review |
| --- | ---: | ---: | ---: | --- |
| aquarium/js | 3.320 / 4.130 | 3.195 / 4.005 | -0.125 / -0.125 | Not confirmed |
| aquarium/rust | 3.655 / 4.380 | 3.835 / 4.510 | +0.180 / +0.130 | Below repeat threshold |
| cubemap/native | 0.675 / 0.875 | 0.645 / 0.800 | -0.030 / -0.075 | Not confirmed |
| cubemap/rust | 2.900 / 4.035 | 3.015 / 3.860 | +0.115 / -0.175 | Not confirmed |
| suzanne-3000/js | 2.745 / 2.955 | 3.020 / 3.305 | +0.275 / +0.350 | p95 crossed again |
| interactive-cubes/js | 4.300 / 5.015 | 4.660 / 5.210 | +0.360 / +0.195 | p50 crossed again |
| interactive-cubes/rust | 4.440 / 5.150 | 4.885 / 5.415 | +0.445 / +0.265 | p50 crossed again |

Animometer and Aquarium 20K improved p50 and p95 in both primary directions on both cores. JS Suzanne did not meet the CPU improvement hypothesis despite its draw reduction. Interactive Cubes fused zero draws. The off-clock trace found 2,000 speculative templates and 192,000 copied fragment bytes per frame on each core, all absent in the forced-ordinary control. Each mesh uses a separate diffuse color. The ordinary-run predictor is therefore a concrete cost to address on this workload. These review items remain open for the coordinator. A short miss-budget trial for fragment-heavy windows and a separate Suzanne CPU/GPU attribution run are follow-up work. Do not infer economic acceptance from draw counts alone.

## Off-clock execution and retention

A and B in the audit below are **same-build forced-ordinary and automatic** routes. Each audit uses the same poses and scene work, 30 warmup and 120 steady frames, and a separate counted frame after the clocks stop. The queue and render-pass wrappers verify uploads, bound offsets and sizes, first/last sample bytes, physical draws and instances. Workload bind counts remove internal clear and presentation calls. Both routes used one submission and two passes in the counted frame. All three scenes passed the 95% physical draw and slot-0 reduction target on both cores.

| Scene / core | Logical | Physical draws / slot-0 binds A → B | Reduction | Fused rows / chunks | Queue write bytes A → B | Storage B | First fused frame | Async pipeline ms (min–max) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| animometer/js | 20000 | 20000 / 20000 → 4 / 4 | 99.98% | 19999 / 3 | 5115584 → 640064 | 639968 | 3 | 42.700–42.700 |
| animometer/rust | 20000 | 20000 / 20000 → 4 / 4 | 99.98% | 19999 / 3 | 5115584 → 640064 | 639968 | 3 | 53.850–53.850 |
| aquarium-20k/js | 20110 | 20110 / 20110 → 134 / 134 | 99.33% | 19993 / 17 | 5179680 → 3908768 | 3838656 | 5 | 24.030–42.555 |
| aquarium-20k/rust | 20110 | 20110 / 20110 → 134 / 134 | 99.33% | 19993 / 17 | 5185824 → 3908768 | 3838656 | 4 | 20.050–38.620 |
| suzanne-3000/js | 2621 | 2621 / 2621 → 3 / 3 | 99.89% | 2620 / 2 | 670816 → 461888 | 461120 | 2 | 5.180–5.180 |
| suzanne-3000/rust | 2621 | 2621 / 2621 → 3 / 3 | 99.89% | 2620 / 2 | 671584 → 461888 | 461120 | 3 | 9.015–9.015 |

Pipeline latency is the diagnostic promise wall time from `createRenderPipelineAsync`, not link latency. The initial qualifying work ran ordinary while the optional pipeline and storage were unready. Timestamp queries were not granted on the audited devices. The single completed-frame wall measurements, including CPU, queue work and instrumentation, were ordinary → auto 15.35 → 6.80 ms (JS) and 20.66 → 11.30 ms (Rust) on Animometer, 23.23 → 13.50 ms and 25.97 → 19.96 ms on Aquarium 20K, and 7.64 → 6.44 ms and 7.98 → 6.57 ms on Suzanne. These are not isolated GPU timings or a substitute for steady-frame CPU distributions.

The Task 130 probe intercepted the actual stage views for a dense frame and the first draw of each of 16 sparse frames. View bytes remained intact and backing totals were identical in both modes. The GPU totals below are all host-allocated buffer bytes after the queue fence. The pool column identifies the storage subset, not an additional GPU total. No submitted frame retained a run template or pending rows. The 256 KiB slab and the bounded, reusable GPU pages are intentional host backing, separate from GL snapshots.

| Scene / core | Dense backing A → B | 16-frame sparse backing A → B | Post-fence GPU buffer bytes A → B | CPU slab / GPU storage pool B |
| --- | ---: | ---: | ---: | ---: |
| suzanne-3000/js | 528384 → 528384 | 1052672 → 1052672 | 1066564 → 1066564 | 262144 / 524288 |
| suzanne-3000/rust | 683388 → 683388 | 2972416 → 2972416 | 1066564 → 1066564 | 262144 / 524288 |
| interactive-cubes/js | 589824 → 589824 | 1048576 → 1048576 | 1049288 → 1049288 | 0 / 0 |
| interactive-cubes/rust | 721848 → 721848 | 3258816 → 3258816 | 1049288 → 1049288 | 0 / 0 |
| shapes-four/js | 131072 → 131072 | 1114112 → 1114112 | 1131724 → 1131724 | 0 / 0 |
| shapes-four/rust | 185800 → 185800 | 2972800 → 2972800 | 1131724 → 1131724 | 0 / 0 |

Reproduce the uninstrumented crossover with `pnpm bench:baseline` in the two clean worktrees and evaluate each pair using `node tools/browser-baseline-report.mjs B A artifacts/perf-investigation/chrome-108-baseline/noise-reviewed.json`. The task evidence directory contains the four campaign pointers, `run-repeat.sh`, and the separated diagnostic `run-audit.sh` loader and receipts. The branch is for coordinator review and rebase merge. The author leaves it unmerged.

## PR review follow-up

This follow-up owns BrowserHost admission and its recording tests. Keep the compiler, immutable draw snapshots, Rust ABI, and Wasm binaries unchanged. First profile the previous PR head with CDP for forced-ordinary and automatic JS on Animometer and Suzanne. Then bound failed speculation and give a live run a reference-only continuation, with the same synchronous resize and presentation barriers. Recheck deterministic and actual-Wasm tests, targeted installed Chrome, the locked A1/B1/B2/A2 crossover, crossed timing flags, and off-clock Interactive Cubes and warm fusion counters. Review receipts go under `artifacts/perf-investigation/task-169/review/`. Update the existing atomic PR and verify its required check without merging.

### Predictor and continuation

A live pending run now tries an identity continuation first. It checks the immutable snapshot and geometry inputs, current pass and texture epoch, draw kind and range, and the anchored fragment-unchanged proof. A different Rust batch snapshot or any other failed identity check uses full matching. Synchronous canvas observation still runs, and an outstanding presentation texture or OffscreenCanvas discard still goes through the regular target check. If observation drains the run, the current draw re-enters ordinary validation. Recording tests exercise a resize-away-and-back with the same snapshot object while rows are pending.

Eight failed probes start a 128-draw ordinary-only period. Further failed probes double that period up to 1,024 drawable operations, and a match or a submission restores the initial period. Backoff skips eligibility testing and seed creation, including the fragment copy. A probed seed still owns its fragment bytes and does not hold a core snapshot page or a borrowed reply. The recording test verifies recovery and actual resumed fusion in the same submission and reset in the next submission.

### Attribution

CDP sampled 120 warm frames at a requested 250 µs interval on each side of a same-build forced-ordinary/auto comparison. These are diagnostic samples, not the uninstrumented crossover. On the original PR head, Suzanne JS BrowserHost draw and flush stacks fell from roughly 0.59 to 0.37 sampled ms/frame with fusion. The additional non-host samples clustered in Three.js material/program setup, binding setup and object dispatch. The renderBufferDirect sample positions were mostly before the GL draw, not at the indexed render call. This points away from the storage copy alone as the cause of the frame-level loss. Sampling deltas include scheduler gaps and inlining can move attribution to callers.

On Animometer JS the same-build diagnostic removed roughly 2.10 sampled ms/frame in host draw/flush even before the follow-up. The fast continuation lowered the sampled auto host draw/resolve bucket again, from about 0.69 to 0.53 ms/frame, while JavaScript animation, API uniform conversion/dispatch, and core draw preparation remained. The same-build diagnostic and the full main-to-candidate crossover have different absolute timings. Do not treat a diagnostic savings as an additional gain in the frozen harness.

The V8 trace showed one renderBufferDirect bailout in forced ordinary and 324 repeated Maglev bailouts in auto. The bytecode and verbose deopt trace mapped offset 121 to the load of `position` in Three.js's `geometry.attributes.position`, before the indexed draw. Moving that unused indexed-path read into the non-indexed branch in an isolated diagnostic retained the same draws, but moved the repeated bailout to offset 133 (322 events). Thus removing one dead read does not cure the recurrent type-feedback failure. This diagnostic did not edit Three.js, the benchmark, or the production library. An application or engine fix is distinct from the host continuation.

The candidate's paired Animometer profiles recorded about 2.36 sampled host ms/frame saved on JS and about 3.06 on Rust, with inlining caveats. JS still paid sync canvas/target observation per draw, while Rust amortized it across a reply. The JS facade, JS core, and app work remained hot, and Rust still spent time in Wasm and reply decoding. This accounts for part of the differing same-build savings. The profiles do not establish a causal decomposition of the larger JS/Rust gap in the uninstrumented crossover.

### Review crossover

The same frozen Chrome 158.0.8127.108, Apple Metal, one-worker suite and reviewed noise data were used for a fresh A1/B1/B2/A2. A is clean `555ac23`, B is `96ed938e18985c79b6852da30d15dc1c83301c2d`. Each cell is pooled nearest-rank **CPU ms/frame, p50 / p95**, from three 120-sample rounds after 30 warmup frames each. All four arms verified 24 cells. The optimizer tracing and Three diagnostic were run separately, and never instrumented these samples.

| Scene / route | A1 | B1 | B2 | A2 | B1 − A1 | B2 − A2 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| animometer/native | 2.895 / 3.485 | 2.920 / 3.540 | 2.900 / 3.630 | 2.880 / 3.450 | 0.025 / 0.055 | 0.020 / 0.180 |
| animometer/js | 6.620 / 6.790 | 6.080 / 6.395 | 6.065 / 6.410 | 6.645 / 6.825 | -0.540 / -0.395 | -0.580 / -0.415 |
| animometer/rust | 10.540 / 12.580 | 7.750 / 7.840 | 7.740 / 7.825 | 10.690 / 12.660 | -2.790 / -4.740 | -2.950 / -4.835 |
| animometer-attrib-256/native | 0.065 / 0.085 | 0.060 / 0.085 | 0.060 / 0.080 | 0.065 / 0.085 | -0.005 / 0.000 | -0.005 / -0.005 |
| animometer-attrib-256/js | 0.775 / 0.910 | 0.805 / 0.970 | 0.795 / 0.935 | 0.775 / 0.905 | 0.030 / 0.060 | 0.020 / 0.030 |
| animometer-attrib-256/rust | 1.020 / 1.285 | 1.055 / 1.320 | 1.060 / 1.275 | 1.065 / 1.260 | 0.035 / 0.035 | -0.005 / 0.015 |
| aquarium/native | 1.445 / 1.700 | 1.405 / 1.580 | 1.410 / 1.565 | 1.400 / 1.535 | -0.040 / -0.120 | 0.010 / 0.030 |
| aquarium/js | 3.335 / 4.180 | 3.400 / 4.150 | 3.345 / 4.095 | 3.350 / 3.960 | 0.065 / -0.030 | -0.005 / 0.135 |
| aquarium/rust | 3.825 / 4.590 | 4.050 / 4.940 | 3.705 / 4.495 | 3.860 / 4.615 | 0.225 / 0.350 | -0.155 / -0.120 |
| aquarium-20k/native | 3.715 / 3.950 | 3.715 / 3.990 | 3.720 / 3.985 | 3.735 / 3.955 | 0.000 / 0.040 | -0.015 / 0.030 |
| aquarium-20k/js | 9.555 / 10.015 | 7.515 / 7.670 | 7.475 / 7.680 | 9.525 / 10.010 | -2.040 / -2.345 | -2.050 / -2.330 |
| aquarium-20k/rust | 14.440 / 16.790 | 12.210 / 12.450 | 12.195 / 12.465 | 14.355 / 15.635 | -2.230 / -4.340 | -2.160 / -3.170 |
| cubemap/native | 0.670 / 0.815 | 0.675 / 0.815 | 0.655 / 0.805 | 0.670 / 0.835 | 0.005 / 0.000 | -0.015 / -0.030 |
| cubemap/js | 2.445 / 3.670 | 2.770 / 3.775 | 2.695 / 3.655 | 2.575 / 3.530 | 0.325 / 0.105 | 0.120 / 0.125 |
| cubemap/rust | 3.060 / 3.930 | 2.750 / 4.095 | 3.005 / 4.085 | 3.070 / 3.890 | -0.310 / 0.165 | -0.065 / 0.195 |
| suzanne-3000/native | 2.155 / 2.455 | 2.380 / 2.710 | 2.180 / 2.695 | 2.195 / 2.845 | 0.225 / 0.255 | -0.015 / -0.150 |
| suzanne-3000/js | 2.740 / 2.960 | 2.905 / 3.260 | 3.125 / 3.360 | 2.760 / 3.025 | 0.165 / 0.300 | 0.365 / 0.335 |
| suzanne-3000/rust | 3.850 / 4.455 | 3.835 / 4.725 | 3.475 / 4.655 | 3.875 / 4.550 | -0.015 / 0.270 | -0.400 / 0.105 |
| interactive-cubes/native | 2.860 / 5.615 | 4.030 / 6.050 | 2.960 / 5.720 | 4.055 / 5.745 | 1.170 / 0.435 | -1.095 / -0.025 |
| interactive-cubes/js | 3.660 / 4.860 | 4.330 / 5.040 | 4.535 / 4.990 | 4.235 / 4.885 | 0.670 / 0.180 | 0.300 / 0.105 |
| interactive-cubes/rust | 4.675 / 5.320 | 4.705 / 5.315 | 4.795 / 5.365 | 4.690 / 5.255 | 0.030 / -0.005 | 0.105 / 0.110 |
| shapes-four/native | 0.655 / 1.145 | 0.655 / 1.135 | 0.660 / 1.120 | 0.650 / 1.035 | 0.000 / -0.010 | 0.010 / 0.085 |
| shapes-four/js | 1.765 / 2.095 | 1.770 / 2.050 | 1.810 / 2.105 | 1.775 / 2.105 | 0.005 / -0.045 | 0.035 / 0.000 |
| shapes-four/rust | 1.735 / 2.095 | 1.700 / 1.960 | 1.720 / 2.020 | 1.760 / 2.060 | -0.035 / -0.135 | -0.040 / -0.040 |

The fresh same-route image comparisons again found at most three pixels of difference in Animometer and eleven in Aquarium 20K for the Refral routes, all with maximum channel delta 1. Native Aquarium 20K differed by at most one pixel and delta 1. Suzanne stayed pixel-exact. See the saved image comparisons and noise reports.

### Repeated timing flags

B3/A3 reran every scene with a timing flag, all routes, at the same 3 × 120-sample settings. Review the round-by-round evidence in `review/repeat-comparison.json`.

| Flagged cell | A3 | B3 | B3 − A3 | Crossed on repeat |
| --- | ---: | ---: | ---: | --- |
| aquarium/rust | 3.680 / 4.445 | 3.865 / 4.830 | 0.185 / 0.385 | p95 |
| cubemap/js | 2.620 / 3.840 | 2.385 / 3.605 | -0.235 / -0.235 | No |
| cubemap/rust | 2.970 / 3.910 | 3.000 / 4.020 | 0.030 / 0.110 | No |
| suzanne-3000/js | 2.760 / 3.585 | 3.050 / 3.530 | 0.290 / -0.055 | No |
| interactive-cubes/js | 4.630 / 5.065 | 4.270 / 4.835 | -0.360 / -0.230 | No |

Interactive Cubes' JS timing flag did not repeat, and the Rust median flag from the original review did not cross on the new crossover. Suzanne JS still gave up 0.165–0.365 ms at the median in the primary crossover and 0.290 ms on the repeat, even though the original p95 threshold crossing did not recur on the fresh repeat. In the separate completion probe it finished in 6.45 ms with fusion versus 7.89 ms ordinary. The host changes remove per-row admission work but do not resolve the external V8 behavior. Read these as separate CPU and completed-frame results, not a full Suzanne CPU fix.

The repeat did cross for Aquarium 500 Rust p95 (+0.385 ms). It was already on the ordinary path, with no fusion activity. The workload counters matched exactly across the primary and repeat arms, including 73,200 logical draws, 240 passes, 120 submissions, 6,960 bind groups and 22,698,240 uploaded bytes per measured round. The timing difference remains unattributed.

### Off-clock admission and emission

The updated off-clock audit compares ordinary and auto at the same candidate. Counts exclude internal clear and presentation draws and their slot-0 bindings. Interactive Cubes has 98% fewer templates and fragment-copy bytes than the original PR trace, with all 2,000 draws still ordinary. Aquarium 20K trades a few small prefixes for backoff and now emits 215 physical draws instead of 134. It still cuts draws and bindings by 98.93% and improves both CPU percentiles in both directions. All audit rows completed without GL or WebGPU errors.

| Scene / core | Logical draws | Physical draws / slot-0 binds, ordinary → auto | Reduction | Auto templates / fragment bytes | Queue-write bytes, ordinary → auto |
| --- | ---: | ---: | ---: | ---: | ---: |
| animometer/js | 20000 | 20000 / 20000 → 4 / 4 | 99.98% | 1 / 0 | 5115584 → 640064 |
| animometer/rust | 20000 | 20000 / 20000 → 4 / 4 | 99.98% | 1 / 0 | 5115584 → 640064 |
| aquarium-20k/js | 20110 | 20110 / 20110 → 215 / 215 | 98.93% | 27 / 2320 | 5179680 → 3911392 |
| aquarium-20k/rust | 20110 | 20110 / 20110 → 215 / 215 | 98.93% | 27 / 2320 | 5185824 → 3911392 |
| suzanne-3000/js | 2621 | 2621 / 2621 → 3 / 3 | 99.89% | 1 / 16 | 670816 → 461888 |
| suzanne-3000/rust | 2621 | 2621 / 2621 → 3 / 3 | 99.89% | 1 / 16 | 671584 → 461888 |
| interactive-cubes/js | 2000 | 2000 / 2000 → 2000 / 2000 | 0.00% | 40 / 3840 | 1023584 → 1023584 |
| interactive-cubes/rust | 2000 | 2000 / 2000 → 2000 / 2000 | 0.00% | 40 / 3840 | 1023584 → 1023584 |

The follow-up receipts are under `artifacts/perf-investigation/task-169/review/`. The uninstrumented campaign and repeat scripts, CDP profiles, V8 trace and bytecode, exact image comparisons, and raw off-clock audits are kept separately. No Rust code, wire records, compiler inputs, dependency revisions, or Wasm binaries changed. Keep PR [#151](https://github.com/GhostFlying/refral/pull/151) open for review of the remaining timing observations.

Follow-up verification passed `pnpm check` (347 TypeScript tests plus the tooling, native Rust, and metadata checks), `pnpm ci:check`, and `pnpm rust:test:wasm` (93 tests). The six targeted Chrome specs passed 41 tests and the full headless Chrome suite passed 255. The 75 original CTS files per backend again matched the original clean-main control with no outcome or assertion differences. See `review/check.log`, `review/ci-check.log`, `review/wasm.log`, `review/chrome-targeted.log`, `review/chrome-full.log`, and `review/cts-comparison.json`.
