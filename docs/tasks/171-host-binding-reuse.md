# Task 171 — Reuse host GPU bindings

Base is `fbbab2a` (Task 170). This advances the shared browser host and execution registry for both the JS and actual Rust/Wasm routes. The compiler, Rust crates and Wasm protocol/artifacts stay unchanged.

## Scope and plan

- The host owner changes `packages/browser-host/src/index.ts`, optional clear-stream helper, mock hot-path tests and the Chrome CubeMap regression. Share compatible layouts, bound the immutable driver and sampled caches, append clear snapshots until submission, and keep concrete retirement ownership until a fence covers it.
- The registry owner changes `packages/core-api/src/resources.ts` and its fixtures. Index numeric texture identities without dropping retained object generations. The optional JS change is limited to avoiding reacquisition of unchanged canonical storage after an ordered color write.
- Keep GL state, masks and error order in the selected core. The shared behavior references are [the specification map](../spec-map.md), [resource versions](../adr/006-resource-execution.md), [image subresources](../adr/009-texture-image-subresources.md), [ordered mipmaps](../adr/012-ordered-texture-mipmaps.md), [framebuffer copies](../adr/013-framebuffer-color-copies.md) and [validated draw runs](../adr/015-validated-rust-draw-runs.md). This task adds no GL entry points, validation profile or wire capability.
- Compare the GPU cache change separately from the registry where possible. Verify ordered snapshots, exact refreshed CubeMap pixels/copies, bounded live and pending bytes, resource invalidation, rejected fences and shared-device isolation.

## Acceptance and delivery

Run `pnpm run doctor`, `pnpm check`, `pnpm ci:check`, and `pnpm rust:test:wasm`. Run targeted and full one-worker headless Chrome, then compare original affected CTS outcomes on native/JS/Rust against clean main. Audit off-clock allocations and Task 130 retention. Run all 24 uninstrumented Chrome .108 cells in A1/B1/B2/A2 order under the shared Mini GPU lock and compare to the reviewed noise envelopes, repeating crossed flags. Store receipts under ignored `artifacts/perf-investigation/task-171/`.

Push the task branch and wait for `ci/required` on its PR. The coordinator owns rebase-merge.

## Implementation

- Ordinary pipelines and vertex-run variants share one explicit driver group-2 layout per host. The last binding compares exact encoded f32/u32 words and the binding size. The LRU retains 32 immutable pairs at most, with a separate 64 KiB budget. An eviction removes the lookup immediately and transfers buffer ownership to fenced retirement, even if earlier encodes used the old binding.
- Shader clears share an explicit dynamic-offset layout, pipeline layout, and module. The current clear snapshots RGBA and depth into its own 32-byte range. On the Mini, 16 records at a 256-byte stride occupy 3,872 bytes on the retained GPU page and the same number in CPU staging. Every encoded submit writes the used prefixes before submission. Queue ordering permits page zero to rewind immediately after submit, and overflow stays owned until completion. Scissor, masks, stencil reference, opaque alpha and draw binding invalidation retain their original order.
- Group 1 has a 64-entry cross-layout LRU after the allocation-free one-entry hit. Layout identity fixes each ordered binding's sample type and dimension. Cache matching uses current concrete texture and sampler identities after resolution, including black fallbacks. Separate 2D and cube view WeakMaps preserve view reuse without changing attachment or presentation views. RTT writes reuse a group only when the concrete image stays live. Refreshing a CubeMap still creates a new six-layer aggregate.
- All texture retirement goes through the same invalidation path. Retirement invalidates group and view lookup immediately, including for replaced aggregates and targets. Submitted retirement batches stay owned until any covering fence succeeds or the device is lost. Shared-device disposal does not treat rejection as completion. Destruction is idempotent and counters stay live until release.
- The texture registry uses numeric slot, object generation, face and safe-integer level. It compares exact previous storage and content versions at the current record and drops empty texture indices. Independent retained generations coexist. GPU-write events remain ordered and advance the same canonical storage reference, so JS no longer looks it up again. Renderbuffer keys and the Rust protocol stay unchanged.

## Correctness and build evidence

All receipts are relative to ignored `artifacts/perf-investigation/task-171/`. The browser runtime revision is `a362946b6f7356161d5b552e5f732e32c38f00a2`; report-only edits after sampling do not change runtime or fixtures. Both revisions used core Wasm SHA-256 `b843ee3788c0c5fc83f593b16e99d4964f845b35d6becdb239c7a9da35e31ab2` and compiler Wasm SHA-256 `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14`. No Wasm was rebuilt.

| Command | Result | Receipt |
| --- | --- | --- |
| `pnpm run doctor` | Locked Mini environment and Chrome 158.0.8127.108 found. Reused the pinned compiler already installed. | `doctor.log` |
| `pnpm check` | Passed TypeScript, 357 unit tests, tool tests, Rust formatting/Clippy, 77 semantic and 14 Wasm transport native tests, and support metadata. | `check.log` |
| `pnpm ci:check` | Passed commit, documentation and metadata checks. | `ci-check.log` |
| `pnpm rust:test:wasm` | 109 passed using the unchanged release module. | `wasm.log` |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1 cubemap.spec.ts fresh-canvas-texture.spec.ts read-pixels.spec.ts lifecycle.spec.ts` | 24 passed, including exact native/JS/Rust pixels across distinct masked scissor clears, page overflow and a subsequent readback. | `chrome-targeted.log` |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1` | 256 passed. Includes existing exact CubeMap, mip/RTT, resize, upload and lifecycle fixtures. | `chrome-full.log`, `chrome-full-results.json` |

Mock coverage includes driver A/B/A, layout sharing across executable and run variants, signed zero and NaN words, size variance, count and byte caps, internal submit, overflow, two pending submits, failed fences, retry and loss, shared-device disposal, sampled order and fallback identity, relink churn, RTT write/replacement and final byte balance. Registry fixtures preserve old snapshot identity on failure and exercise face/level separation, sparse full-width levels, handle reuse and stale or foreign operations.

### Original CTS

Ran pinned WebGL 1.0.4 originals from revision `39443210f7f81db4773eb104facadfb85d05dfa4` with `pnpm conformance:run --backend all`. The selection covers canvas, renderbuffers/framebuffers, rendering and miscellaneous texture cases, including original clears, framebuffer attachment changes, level/face definitions, copying and sampling. See the exact selector in `run-cts.py`.

| Route | Originals | File outcomes (both) | Passing / failing assertions A → B |
| --- | ---: | --- | --- |
| Native | 129 | 129 pass | 15,305 / 0 → 15,305 / 0 |
| JS | 129 | 121 pass, 8 pre-existing fail | 14,960 / 174 → 14,961 / 173 |
| Rust | 129 | 121 pass, 8 pre-existing fail | 14,960 / 174 → 14,958 / 176 |

All file identities and statuses match. All other result fields after removing wall duration match on 129/129 native and 128/129 on each Refral route. The exception is pre-existing failing original 43, `conformance/canvas/to-data-url-test.html`. Its source reads asynchronous serialized snapshots of a resized, non-preserved canvas. Clean main already varied from 5 to 8 passing assertions per Refral core across broad runs. Four focused A/B/B/A repeats reproduced file-level failure on both Refral routes (JS 7/5/9/4, Rust 7/5/6/5 passing out of 49), with all native assertions passing each time. The exact comparison retains this exception instead of declaring equality or changing the original. See `cts-{a-expanded,b}/`, `cts-comparison.json` and `cts-canvas-repeat.json`.

## Frozen Chrome performance

The same uninstrumented `pnpm bench:baseline` captured all eight workloads × three routes in A1/B1/B2/A2 order under the shared Mini GPU lock. A is clean main `fbbab2a33086ef2e7378b1679948d422bea53c40`. B is the runtime revision above. Start times (UTC, December 5, 2026) were 15:54:35, 16:04:01, 16:07:53 and 16:11:44. See `run-crossover.sh`, `{a1,b1,b2,a2}/summary.json`, the per-arm environment/scene files and the paired `b1-vs-a1.json`, `b2-vs-a2.json` from `node tools/browser-baseline-report.mjs` against the reviewed Chrome .108 noise file.

The Mini used Apple M6, Darwin 27.2.0, Chrome 158.0.8127.108, Playwright 1.65.0, Node 24.14.0, pnpm 10.12.3 and Rust 1.94.1. Refral selected hardware `apple/metal-3` (not fallback), and native used ANGLE Metal. Each arm used one worker and three fresh isolated pages per cell, each with 30 warmup and 120 measured frames. The 34,560 timed frames measure pooled nearest-rank **CPU ms/frame p50 / p95**. The clock includes scene and input preparation, any validation and transport copies, and host encoding and submission through `flush()`. It excludes cold requests, screenshot, rAF pacing, GPU execution completion and the off-clock audit. Neither GPU time nor FPS is inferred. The external clock step was 0.005–0.015 ms and the Three.js clock step was 0.005 ms. Browser-side GPU timestamp queries were unavailable on the audited device. Draw counts are in each raw cell.

| Scene / route | A1 | B1 | B2 | A2 | B1 − A1 | B2 − A2 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| animometer/native | 2.835 / 3.175 | 2.900 / 3.630 | 2.880 / 3.615 | 2.880 / 3.270 | 0.065 / 0.455 | 0.000 / 0.345 |
| animometer/js | 6.020 / 6.415 | 6.205 / 6.485 | 6.165 / 6.590 | 6.090 / 6.370 | 0.185 / 0.070 | 0.075 / 0.220 |
| animometer/rust | 6.065 / 6.410 | 6.095 / 6.450 | 6.150 / 6.965 | 6.200 / 7.170 | 0.030 / 0.040 | -0.050 / -0.205 |
| animometer-attrib-256/native | 0.065 / 0.085 | 0.060 / 0.080 | 0.065 / 0.090 | 0.065 / 0.085 | -0.005 / -0.005 | 0.000 / 0.005 |
| animometer-attrib-256/js | 0.755 / 0.950 | 0.730 / 0.885 | 0.740 / 0.910 | 0.765 / 0.930 | -0.025 / -0.065 | -0.025 / -0.020 |
| animometer-attrib-256/rust | 1.045 / 1.305 | 1.045 / 1.285 | 1.050 / 1.335 | 1.065 / 1.325 | 0.000 / -0.020 | -0.015 / 0.010 |
| aquarium/native | 1.435 / 1.705 | 1.415 / 1.605 | 1.445 / 1.635 | 1.415 / 1.615 | -0.020 / -0.100 | 0.030 / 0.020 |
| aquarium/js | 3.295 / 4.085 | 3.320 / 4.190 | 3.410 / 4.445 | 3.390 / 4.170 | 0.025 / 0.105 | 0.020 / 0.275 |
| aquarium/rust | 3.725 / 4.465 | 3.730 / 4.405 | 3.590 / 4.375 | 3.940 / 4.800 | 0.005 / -0.060 | -0.350 / -0.425 |
| aquarium-20k/native | 3.705 / 3.950 | 3.715 / 3.980 | 3.710 / 3.940 | 3.780 / 4.000 | 0.010 / 0.030 | -0.070 / -0.060 |
| aquarium-20k/js | 7.460 / 7.685 | 7.425 / 7.640 | 7.375 / 7.510 | 7.530 / 7.790 | -0.035 / -0.045 | -0.155 / -0.280 |
| aquarium-20k/rust | 8.650 / 9.270 | 8.565 / 8.900 | 8.505 / 9.050 | 8.765 / 9.310 | -0.085 / -0.370 | -0.260 / -0.260 |
| cubemap/native | 0.655 / 0.800 | 0.655 / 0.790 | 0.660 / 0.800 | 0.640 / 0.785 | -0.000 / -0.010 | 0.020 / 0.015 |
| cubemap/js | 2.535 / 3.530 | 2.495 / 3.590 | 2.725 / 3.655 | 2.610 / 3.650 | -0.040 / 0.060 | 0.115 / 0.005 |
| cubemap/rust | 3.005 / 3.795 | 2.925 / 3.860 | 3.050 / 3.950 | 3.075 / 4.130 | -0.080 / 0.065 | -0.025 / -0.180 |
| suzanne-3000/native | 2.130 / 2.215 | 2.165 / 2.480 | 2.140 / 2.480 | 2.150 / 3.270 | 0.035 / 0.265 | -0.010 / -0.790 |
| suzanne-3000/js | 2.885 / 3.380 | 3.150 / 3.865 | 3.170 / 3.570 | 2.905 / 3.245 | 0.265 / 0.485 | 0.265 / 0.325 |
| suzanne-3000/rust | 3.035 / 3.420 | 3.035 / 3.425 | 3.195 / 3.775 | 3.035 / 3.430 | 0.000 / 0.005 | 0.160 / 0.345 |
| interactive-cubes/native | 2.720 / 5.495 | 2.830 / 5.510 | 3.105 / 5.625 | 2.905 / 5.375 | 0.110 / 0.015 | 0.200 / 0.250 |
| interactive-cubes/js | 4.345 / 4.950 | 4.280 / 4.975 | 4.565 / 5.070 | 4.840 / 5.620 | -0.065 / 0.025 | -0.275 / -0.550 |
| interactive-cubes/rust | 4.640 / 5.165 | 4.775 / 5.285 | 4.745 / 5.315 | 4.850 / 5.525 | 0.135 / 0.120 | -0.105 / -0.210 |
| shapes-four/native | 0.640 / 1.110 | 0.635 / 1.110 | 0.685 / 1.165 | 0.690 / 1.160 | -0.005 / 0.000 | -0.005 / 0.005 |
| shapes-four/js | 1.745 / 2.000 | 1.595 / 1.970 | 1.595 / 1.935 | 1.810 / 2.060 | -0.150 / -0.030 | -0.215 / -0.125 |
| shapes-four/rust | 1.745 / 2.085 | 1.680 / 1.970 | 1.680 / 1.990 | 1.750 / 2.040 | -0.065 / -0.115 | -0.070 / -0.050 |

Shapes Four saved 0.150–0.215 CPU ms/frame at p50 on JS and 0.065–0.070 on Rust. Aquarium 20K improved in both pairs on both routes, with p50 deltas of −0.035/−0.155 ms on JS and −0.085/−0.260 ms on Rust. Aquarium 500 was not a reproducible CPU win across routes. Its allocation savings are measured independently below. Cubemap Rust improved slightly at p50 in both pairs, and its p95 moved in opposite directions (+0.065/−0.180 ms).

The report verified unchanged workload signatures and named native tolerances. Across the 144 paired same-route captures, 133 were byte-exact. Eight CubeMap pairings at 800×600 differ only at (35, 27), where RGBA is either (45, 46, 45, 255) or (38, 40, 39, 255). Both decoded hashes occur on clean main and are the two documented alternates from the original Mini A/A. The report intentionally does not automatically accept that older Chrome .37 allowlist on .108. The remaining three differences are native Aquarium 20K only, in two pixels by one channel level. Refral Aquarium captures were exact. See `image-review.json` and the raw screenshots for the exact hashes and coordinates.

The reversed matched repeat B3/A3 re-ran Cubemap and all three Three.js workloads with the same pages, warmup, samples and noise thresholds. The original Suzanne JS p95 and Interactive Cubes Rust p50 flags did not reproduce. Suzanne Rust p50 remained above its 0.060 ms threshold, and Cubemap Rust p95 crossed its 0.105 ms threshold in this repeat.

| Scene / route | A3 p50 / p95 | B3 p50 / p95 | B3 − A3 | Crossed guard |
| --- | ---: | ---: | ---: | --- |
| cubemap/rust | 2.805 / 3.725 | 3.055 / 3.910 | 0.250 / 0.185 | p95 |
| interactive-cubes/js | 4.315 / 4.935 | 4.485 / 5.005 | 0.170 / 0.070 | none |
| interactive-cubes/rust | 4.720 / 5.240 | 4.500 / 5.270 | -0.220 / 0.030 | none |
| shapes-four/js | 1.780 / 2.075 | 1.595 / 1.905 | -0.185 / -0.170 | none |
| shapes-four/rust | 1.700 / 2.010 | 1.685 / 1.985 | -0.015 / -0.025 | none |
| suzanne-3000/js | 3.060 / 3.525 | 3.120 / 3.515 | 0.060 / -0.010 | none |
| suzanne-3000/rust | 3.060 / 3.415 | 3.200 / 3.705 | 0.140 / 0.290 | p50 |

The focused A4/B4/B5/A5 repeat kept the shared lock across the four arms and included native sentinels. Cubemap Rust p95 did not cross again. Suzanne Rust p50 **reproduced outside the noise limit** in both focused pairs. Its work signatures, physical draw counts and captures stayed unchanged. This remains a review item for the coordinator, even though the allocation and retention targets passed.

| Scene / route | B4 − A4 p50 / p95, ms | B5 − A5 p50 / p95, ms |
| --- | ---: | ---: |
| Cubemap / Rust | −0.160 / −0.110 | −0.170 / −0.180 |
| Cubemap / native | −0.010 / +0.090 | −0.005 / +0.010 |
| Suzanne 3000 / Rust | +0.180 / +0.345 | +0.075 / +0.115 |
| Suzanne 3000 / native | −0.020 / −0.390 | +0.025 / +0.105 |

An ignored same-build diagnostic also tried an immutable four-entry parameter cache for stable clears instead of staging a new range. Six interleaved fresh pages per mode, with 30 warmup and 120 samples, held Suzanne Rust's image and draw signatures byte-exact. The trial saved 32 clear-upload bytes per frame. Pooled CPU p50/p95 was 5.690/6.735 ms for the stream and 5.645/6.990 ms for the immutable trial. This alternate in-process harness uses two Vite transports and its absolute timings are not pooled with the frozen suite. The mixed paired results and slower pooled tail do not establish a clear-stream cause or justify shipping the alternative. See `stable-clear/`, `stable-clear-experiment.mjs`, `repeat-b3-vs-a3.json` and `repeat-b{4,5}-vs-a{4,5}.json`.
## Off-clock allocations and retention

The adapted Round 5 audit was separate from the timing campaign. Both cores ran two fresh pages per workload, with 30 warmup and 120 sampled frames before the counted frame. It captured the frozen pose or next deterministic tick with no CDP profiler active. The receipt records logical draws, setter counts, bulk row histograms, physical draws, buffer destinations/offsets, dynamic group offsets, and resource creation callers in `audit-{a,b}/`. The original audit assertion for Suzanne Rust expected zero bulk rows, so its control pages were repeated after correcting that diagnostic to expect all 2,621 rows. The retried control is in `audit-a-suzanne/`; `audit-comparison.json` uses those rows. No production code changed.

| Steady scene / route | Logical draws | Buffer creates A → B | Group creates A → B | Views A → B | Sampled group misses A → B | Slot 2 binds A → B | Clear bytes A → B |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| shapes-four/js | 369 | 256 → 0 | 256 → 0 | 1 → 1 | 0 → 0 | 252 → 120 | 128 → 800 |
| shapes-four/rust | 369 | 256 → 0 | 256 → 0 | 1 → 1 | 0 → 0 | 252 → 120 | 128 → 800 |
| cubemap/js | 176 | 23 → 0 | 25 → 1 | 3 → 2 | 2 → 1 | 15 → 7 | 256 → 1824 |
| cubemap/rust | 176 | 23 → 0 | 25 → 1 | 3 → 2 | 2 → 1 | 15 → 7 | 256 → 1824 |
| aquarium-500/js | 610 | 14 → 0 | 58 → 0 | 85 → 1 | 44 → 0 | 12 → 1 | 64 → 288 |
| aquarium-500/rust | 610 | 14 → 0 | 58 → 0 | 85 → 1 | 44 → 0 | 12 → 1 | 64 → 288 |
| aquarium-20k/js | 20,110 | 14 → 0 | 75 → 17 | 85 → 1 | 44 → 0 | 15 → 7 | 64 → 288 |
| aquarium-20k/rust | 20,110 | 14 → 0 | 99 → 41 | 85 → 1 | 44 → 0 | 12 → 3 | 64 → 288 |
| animometer-attrib-256/js | 256 | 2 → 0 | 2 → 0 | 1 → 1 | 0 → 0 | 1 → 1 | 32 → 32 |
| animometer-attrib-256/rust | 256 | 2 → 0 | 2 → 0 | 1 → 1 | 0 → 0 | 1 → 1 | 32 → 32 |
| animometer/js | 20,000 | 2 → 0 | 5 → 3 | 1 → 1 | 0 → 0 | 2 → 2 | 32 → 32 |
| animometer/rust | 20,000 | 2 → 0 | 32 → 30 | 1 → 1 | 0 → 0 | 1 → 1 | 32 → 32 |
| interactive-cubes/js | 2,000 | 4 → 2 | 3 → 1 | 1 → 1 | 0 → 0 | 1 → 1 | 32 → 32 |
| interactive-cubes/rust | 2,000 | 4 → 2 | 3 → 1 | 1 → 1 | 0 → 0 | 1 → 1 | 32 → 32 |
| suzanne-3000/js | 2,621 | 2 → 0 | 4 → 2 | 1 → 1 | 0 → 0 | 2 → 2 | 32 → 32 |
| suzanne-3000/rust | 2,621 | 2 → 0 | 7 → 5 | 1 → 1 | 0 → 0 | 1 → 1 | 32 → 32 |

No steady driver writes or driver/clear GPU allocations remained. Shapes still needs separate point and non-point driver words, and four clears invalidate the pass shadows. The shared layout eliminates 132 of 252 slot-2 binds on each core, rather than the initial estimate of 251. The unelided binds protect real word changes and clear boundaries. Both Aquariums went from 44 sampled-group misses across their layouts to zero. Aquarium 20K’s remaining 17 JS and 41 Rust groups are run groups, not sampled groups.

CubeMap still draws 176 scene operations, encodes nine passes and one submission, copies the same six 256×256 faces, and allocates a refreshed 1,572,864-byte aggregate. It creates one new sampled group for that aggregate. The old aggregate stays in one pending batch through finish of encoding, then retires after the fence. At steady state the four Shapes clears use one 800-byte page write instead of four 32-byte writes. Eight CubeMap clears use one 1,824-byte upload instead of eight 32-byte uploads. The two Aquarium clears use one 288-byte write instead of two 32-byte writes.

The Task 130 probe retained every uniform view from a dense frame and the first draw from 16 sparse frames. All retained hashes, payload sizes and unique backing sizes matched. Values below are **retained backing bytes** (counting each buffer once) and post-fence **host-tracked GPU buffer bytes**, not process heap or driver memory.

| Scene / route | Dense backing B (both) | Sparse backing B (both) | Live GPU buffer B A → B |
| --- | ---: | ---: | ---: |
| shapes-four/js | 131,072 | 1,114,112 | 1,123,532 → 1,127,468 |
| shapes-four/rust | 185,800 | 2,972,800 | 1,123,532 → 1,127,468 |
| interactive-cubes/js | 655,360 | 1,048,576 | 524,936 → 528,840 |
| interactive-cubes/rust | 721,848 | 3,258,816 | 524,936 → 528,840 |
| suzanne-3000/js | 528,384 | 1,052,672 | 1,066,500 → 1,070,404 |
| suzanne-3000/rust | 463,608 | 2,017,024 | 1,066,500 → 1,070,404 |

The persistent GPU cost in these pages was 3,872 bytes of clear storage and either 32 or 64 bytes of driver storage. Each context retained 3,872 bytes of CPU clear staging. The sampled LRU reached 59 entries in the audited Aquarium pages, below its cap of 64. Across all 64 audited pages, both tracked GPU resource counts and live byte balances reached zero at disposal. No pending retirements or retained sampled groups survived disposal. The overflow and high-entropy bound tests separately distinguish resident allocation from pending-fence bytes.

### Registry-only attribution

A Node 24.14.0 replay on the same Mini imported each revision’s production registry directly, with a no-op host and no GPU work. Each arm used six warmup and 15 measured batches of 240,000 preconstructed, freshly decoded-shaped reads and 120,000 ordered writes across six faces. Descriptor/input preparation is outside the clock. The fixture validates the read checksum and final versions. This isolates registry processing and does not estimate browser frame savings.

| Revision arm | Read batch p50 / p95, ms | Write batch p50 / p95, ms |
| --- | ---: | ---: |
| A1 | 26.196 / 27.560 | 30.668 / 30.983 |
| B1 | 2.107 / 5.009 | 1.555 / 1.860 |
| B2 | 2.104 / 5.151 | 1.548 / 1.850 |
| A2 | 26.786 / 27.760 | 29.607 / 30.141 |

See `registry-replay.json` and `run-registry-replay.py` for raw samples and reproduction.

## Handoff

The PR’s final head, required-check result and unmerged state are recorded separately in `delivery.json`. The reviewer should weigh the confirmed Suzanne Rust p50 guard, the pre-existing canvas serialization variance and the remaining necessary point/clear slot-2 binds. No follow-up requires changing the Wasm capability.
