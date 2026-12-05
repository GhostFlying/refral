# Task 172 · Ordinary draw reuse

## Scope and acceptance

Use clean main `94461e9` (Task 171) as the control. This is a shared browser-host change for JS and Rust/Wasm, including legacy Rust draw replies. It does not change semantic validation, the public facade, compiler output, Rust crates, or the Wasm wire format. The shared host owns `uniform-arena.ts`, `geometry-cache.ts`, `index.ts` and their focused unit tests. Browser coverage lives in `tests/chrome/geometry-cache.spec.ts` and `tests/chrome/ordered-uniforms.spec.ts`.

The [specification map](../spec-map.md) and [resource execution](../adr/006-resource-execution.md), [vertex input](../adr/011-vertex-input-and-topology.md), and [validated draw runs](../adr/015-validated-rust-draw-runs.md) decisions apply unchanged. Uniform setters and vertex buffer uploads are consumed before returning, and each draw sees its own uniform bytes, executable and versioned buffer contents. Clear modifies the selected attachments, not vertex buffer state. Draw-array validation and exact first/count stay in the existing core path, including disabled attributes, bad ranges and errors.

1. Reuse the last staged ordinary vertex block only for identical small data in the same layout and upload generation. Keep fragment adjacency and storage-run staging independent.
2. Shadow scene group 0 per encoder and layout epoch. Standalone pass writers and same-pass clear cannot establish a scene binding.
3. Recover one previously admitted covering array set using non-owning keys and LRU lookup. Preserve the 32 MiB / 512-entry budget, addressable range, and sparse growth policy.
4. Verify byte-level and ordering edge cases with unit tests, real pixels on both cores, and unchanged original CTS comparisons.

Run `pnpm run doctor`, `pnpm check`, `pnpm ci:check`, `pnpm rust:test:wasm`, targeted and full headless Chrome with one worker, and affected original CTS on clean and candidate revisions. Run off-clock JS/Rust Attrib-256 attribution, then the frozen 24-cell `pnpm bench:baseline` A1/B1/B2/A2 crossover under the Mini GPU lock with the reviewed .108 noise file. Repeat crossed timing flags and keep raw receipts under ignored `artifacts/perf-investigation/task-172/`. Deliver an unmerged PR after `ci/required` passes.

## Implementation

- The arena remembers the last actually staged ordinary vertex row when its logical size is at most 32 bytes. Matching uses the layout, byte length, upload generation and all source bytes against the host page. An equal row leaves the page cursor and used prefix unchanged. Upload/rewind, storage-run staging and disposal invalidate the anchor. Only fragment staging depends on the core's adjacency hint. A clipped draw invalidates that hint without invalidating an unchanged vertex row.
- The pass owns the scene group-0 shadow. Ordinary slow and fast draws, prepared run draws and ordinary replay share one binding helper. It compares the group, layout, offset count and up to two scalar offsets. Pass end, shader clear, ordinary/run transition and pipeline changes invalidate the shadow. Presentation, mip generation and framebuffer copy bind group 0 only in separate passes.
- One array working-set hint stores ordered metadata, exact LRU keys and the shortest actual packed capacity. A match checks every slot and its source range, then reacquires the entire set through the existing LRU. An evicted key makes the whole hint miss. The hint holds no source views or GPU buffers and cannot keep an eviction alive. It neither expands storage nor promotes sparse, constant, unversioned, point or index-expansion draws.

## Correctness

The measured runtime and test revision was `9f83e9cb0ff2c1999ef765f842bad65df6f6ddbf`. The final report changes no runtime or fixtures. All receipts below are under ignored `artifacts/perf-investigation/task-172/`. Both revisions used release Wasm SHA-256 `b843ee3788c0c5fc83f593b16e99d4964f845b35d6becdb239c7a9da35e31ab2` and compiler Wasm SHA-256 `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14`. No Wasm rebuild was necessary.

| Command | Result | Receipt |
| --- | --- | --- |
| `pnpm run doctor` | Locked Mini toolchain and Chrome 158.0.8127.108. Reused the pinned compiler binaries. | `doctor.log`, `wasm-sha256.txt` |
| `pnpm check` | Passed TypeScript, 365 CPU unit tests, test tools, Rust formatting/Clippy, 77 native core and 14 native transport tests, and metadata. | `check.log` |
| `pnpm ci:check` | Passed policy and support checks. | `ci-check.log` |
| `pnpm rust:test:wasm` | 109 passed using the unchanged release module. | `wasm.log` |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1 geometry-cache.spec.ts ordered-uniforms.spec.ts inactive-fragment-uniform.spec.ts draw-run-fusion.spec.ts` | 31 passed. Native, JS and Rust produced exact expected pixels. Both Refral routes used one 16-byte scene upload and one scene binding for 256 draws. | `chrome-targeted.log`, `chrome-targeted-results.json` |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1` | 262 passed on the full retry. | `chrome-full.log`, `chrome-full-results.json` |

The first full run passed 261 of 262 tests. Rust's transferred OffscreenCanvas `masked-red` clear returned white instead of cyan once. Three isolated repeats each on clean main and the candidate passed, as did the candidate's full retry. The failure and trace are retained in `chrome-full-first-results.json` and `offscreen-clear-full-first*`, with repeats in `extra-{a,b}-offscreen.log`.

Unit fixtures distinguish A/B/A, signed zero, distinct NaN payloads, the final byte, unaligned views, V-only and V+F layouts, rollover and rewind, mutable offset scratch, and ordinary/run/ordinary replay. Geometry fixtures cover eviction by unrelated streams, duplicate slots, short streams and source range, layout and version changes, sparse ranges and cache limits. Chrome fixtures additionally exercise clears and new passes, VAO switches, constants, deletion, sub-data writes and storage replacement.

### Original CTS

Ran pinned WebGL 1.0.4 source revision `39443210f7f81db4773eb104facadfb85d05dfa4` with `pnpm conformance:run --backend all --include '^conformance/(uniforms|attribs|buffers|state|rendering)/'`. Every original file has the same result on base and candidate, including assertion failures, adapter diagnostics and context observations. Only wall duration is excluded from comparison.

| Route | Files passing / failing in both | Assertions passing / failing in both |
| --- | ---: | ---: |
| Native | 112 / 0 | 10,406 / 0 |
| JS | 111 / 1 | 7,969 / 1 |
| Rust | 111 / 1 | 7,969 / 1 |

The pre-existing failure on both Refral routes is the original `conformance/rendering/clear-default-framebuffer-with-scissor-test.html`. See `run-cts.py`, `cts-{a,b}/` and `cts-comparison.json`.

## Off-clock mechanism audit

The Mini's hardware adapter was Apple Metal 3. Each workload/core/mode used an isolated Chrome .108 page, 30 warmup and 120 sample frames followed by one deterministic audited frame. Instrumentation was installed only for the final frame. No instrumented timings enter the benchmark below. The comparison disables one mechanism at a time in the candidate without touching the production tree. JS and actual Rust gave the same Attrib-256 counts.

| Attrib-256, both cores | Scene V bytes | V records staged | Scene / total slot-0 binds | Vertex-buffer binds | Prepare / prefix plan / stream lookup | Covering hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Clean main | 65,296 | 256 | 256 / 258 | 63 | 9 / 9 / 63 | 0 |
| Candidate, uniform reuse disabled | 65,296 | 256 | 256 / 258 | 7 | 1 / 0 / 7 | 1 |
| Candidate, geometry recovery disabled | 16 | 1 | 1 / 3 | 63 | 9 / 9 / 63 | 0 |
| Candidate | 16 | 1 | 1 / 3 | 7 | 1 / 0 / 7 | 1 |

All four modes retain 256 logical and physical scene draws, no F upload, and 32 clear-upload bytes (65,328 total bytes before vs 48 after). All eight same-pose captures are byte-identical. The warm set covers 1,024 vertices and requires no new geometry create, packed bytes or eviction. All modes retain 106,236 bytes across the same existing 63 geometry entries. See `run-audit.py` and `audit-{a,b,no-uniform,no-geometry}/`.

The separate sparse probe used an 8 MiB source and four noncontiguous starts (0, 64, 512 and 1,024), with one draw and one clear/flush per frame. Both routes and revisions retained exactly four entries totaling 12,896 packed bytes. Across 12 repeats per route after the four first-seen ranges, no extra geometry bytes were packed or retained, no covering hint was created, and the readback was exact red. See `audit-sparse-{a,b}.json`.

The Aquarium 20K hot-storage control did not lose fusion. Both revisions issued 20,110 logical draws with 215 physical scene draws and 19,912 fused rows on JS, and 155 physical scene draws and 19,996 fused rows on Rust. Scene V/F bytes and GPU slot-0 and vertex-binding counts were unchanged on each route. See the Aquarium records in `audit-{a,b}/`.

## Frozen Chrome crossover

Ran uninstrumented `pnpm bench:baseline` in A1/B1/B2/A2 order under the shared Mini GPU lock. A is clean `94461e9fb52acf725dfd352aeb8c78594fa87438` and B is the runtime revision above. Arm starts were 16:44:06, 16:47:57, 16:51:48 and 16:55:39 UTC on December 5, 2026. `run-crossover.py` records the commands and `{a1,b1,b2,a2}/` contains every fixture, build hash, environment, sample and capture receipt. Comparisons use the stock `node tools/browser-baseline-report.mjs` with the reviewed Chrome .108 `noise-reviewed.json`, recorded in `b1-vs-a1.json` and `b2-vs-a2.json`.

All four arms ran on Apple M6 (Darwin 27.2.0), Chrome 158.0.8127.108, Playwright 1.65.0, Node 24.14.0, pnpm 10.12.3 and Rust 1.94.1. Refral used the hardware `apple/metal-3` adapter, native used ANGLE Metal, and no route used a fallback adapter. There were three fresh pages per scene/route, one worker, 30 warmup and 120 timed frames per page, totaling 34,560 timed frames. Values are pooled nearest-rank **CPU ms/frame p50 / p95**. They include scene and input preparation, validation, any transport and staging copies, and host encoding/submission through `flush()`. They exclude initial setup, screenshot capture, rAF pacing, GPU completion and off-clock counters. The external timer stepped 0.005–0.015 ms and Three.js sample durations used a 0.005 ms grid. No GPU duration or FPS is inferred.

| Scene / route | A1 | B1 | B2 | A2 | B1 − A1 | B2 − A2 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| animometer/native | 2.840 / 3.320 | 2.890 / 3.350 | 2.870 / 3.350 | 2.900 / 3.560 | +0.050 / +0.030 | -0.030 / -0.210 |
| animometer/js | 6.255 / 6.615 | 6.250 / 6.630 | 6.180 / 6.440 | 6.240 / 6.725 | -0.005 / +0.015 | -0.060 / -0.285 |
| animometer/rust | 6.145 / 6.655 | 6.105 / 6.490 | 6.140 / 6.575 | 6.085 / 6.440 | -0.040 / -0.165 | +0.055 / +0.135 |
| animometer-attrib-256/native | 0.065 / 0.080 | 0.065 / 0.080 | 0.065 / 0.085 | 0.060 / 0.080 | +0.000 / +0.000 | +0.005 / +0.005 |
| animometer-attrib-256/js | 0.735 / 0.880 | 0.440 / 0.580 | 0.470 / 0.570 | 0.735 / 0.890 | -0.295 / -0.300 | -0.265 / -0.320 |
| animometer-attrib-256/rust | 1.070 / 1.345 | 0.805 / 0.995 | 0.790 / 0.990 | 1.070 / 1.345 | -0.265 / -0.350 | -0.280 / -0.355 |
| aquarium/native | 1.415 / 1.595 | 1.440 / 1.715 | 1.385 / 1.550 | 1.435 / 1.640 | +0.025 / +0.120 | -0.050 / -0.090 |
| aquarium/js | 3.230 / 4.010 | 3.440 / 4.535 | 3.420 / 4.520 | 3.365 / 4.420 | +0.210 / +0.525 | +0.055 / +0.100 |
| aquarium/rust | 3.590 / 4.380 | 3.590 / 4.575 | 3.860 / 4.785 | 3.850 / 5.055 | +0.000 / +0.195 | +0.010 / -0.270 |
| aquarium-20k/native | 3.730 / 3.955 | 3.760 / 3.985 | 3.715 / 3.930 | 3.730 / 3.970 | +0.030 / +0.030 | -0.015 / -0.040 |
| aquarium-20k/js | 7.395 / 7.605 | 7.350 / 7.550 | 7.390 / 7.640 | 7.400 / 7.600 | -0.045 / -0.055 | -0.010 / +0.040 |
| aquarium-20k/rust | 8.455 / 9.015 | 8.545 / 8.975 | 8.485 / 9.095 | 8.545 / 9.070 | +0.090 / -0.040 | -0.060 / +0.025 |
| cubemap/native | 0.640 / 0.790 | 0.655 / 0.780 | 0.645 / 0.795 | 0.650 / 0.765 | +0.015 / -0.010 | -0.005 / +0.030 |
| cubemap/js | 2.335 / 3.310 | 2.715 / 3.600 | 2.765 / 3.675 | 2.630 / 3.605 | +0.380 / +0.290 | +0.135 / +0.070 |
| cubemap/rust | 2.935 / 3.915 | 2.880 / 3.900 | 3.025 / 4.040 | 3.105 / 4.045 | -0.055 / -0.015 | -0.080 / -0.005 |
| suzanne-3000/native | 2.150 / 2.840 | 2.405 / 3.105 | 2.180 / 2.530 | 2.440 / 3.520 | +0.255 / +0.265 | -0.260 / -0.990 |
| suzanne-3000/js | 2.970 / 3.535 | 3.030 / 3.560 | 3.130 / 3.695 | 2.885 / 3.220 | +0.060 / +0.025 | +0.245 / +0.475 |
| suzanne-3000/rust | 3.200 / 3.495 | 3.340 / 4.265 | 3.030 / 3.405 | 3.070 / 3.800 | +0.140 / +0.770 | -0.040 / -0.395 |
| interactive-cubes/native | 2.925 / 5.535 | 2.950 / 5.655 | 3.165 / 5.720 | 2.860 / 5.695 | +0.025 / +0.120 | +0.305 / +0.025 |
| interactive-cubes/js | 4.350 / 5.070 | 4.355 / 5.455 | 4.510 / 5.045 | 4.535 / 5.050 | +0.005 / +0.385 | -0.025 / -0.005 |
| interactive-cubes/rust | 4.715 / 5.300 | 4.810 / 5.355 | 4.805 / 5.450 | 4.725 / 5.350 | +0.095 / +0.055 | +0.080 / +0.100 |
| shapes-four/native | 0.640 / 1.115 | 0.645 / 1.185 | 0.660 / 1.140 | 0.645 / 1.045 | +0.005 / +0.070 | +0.015 / +0.095 |
| shapes-four/js | 1.580 / 1.910 | 1.660 / 1.930 | 1.665 / 1.925 | 1.605 / 1.930 | +0.080 / +0.020 | +0.060 / -0.005 |
| shapes-four/rust | 1.670 / 2.000 | 1.615 / 1.945 | 1.650 / 1.970 | 1.670 / 1.970 | -0.055 / -0.055 | -0.020 / +0.000 |

Attrib-256 JS saved 0.295 / 0.265 ms per frame at p50 (40% / 36%) in the two pairs. Rust saved 0.265 / 0.280 ms (25% / 26%). The p95 values improved on both routes in both pairs. These are observed paired deltas, not statistical confidence bounds. Aquarium 20K did not cross a regression guard on either route and the separate off-clock control confirmed unchanged storage-run work.

The initial timing guards flagged Aquarium JS p95, CubeMap JS p50, Suzanne Rust p50/p95, and Suzanne JS p95. The B3/A3 repeat used the same scene definitions, three routes, rounds, samples, hardware and noise thresholds, under the same GPU lock. It included native sentinels for every repeated scene. No timing flag reproduced.

| Repeated scene / route | A3 p50 / p95 | B3 p50 / p95 | B3 − A3 |
| --- | ---: | ---: | ---: |
| aquarium/native | 1.435 / 1.650 | 1.410 / 1.625 | -0.025 / -0.025 |
| aquarium/js | 3.380 / 4.275 | 3.375 / 4.450 | -0.005 / +0.175 |
| aquarium/rust | 3.680 / 4.530 | 3.695 / 4.625 | +0.015 / +0.095 |
| cubemap/native | 0.655 / 0.815 | 0.655 / 0.855 | -0.000 / +0.040 |
| cubemap/js | 2.855 / 3.775 | 2.475 / 3.520 | -0.380 / -0.255 |
| cubemap/rust | 2.810 / 3.865 | 2.970 / 3.845 | +0.160 / -0.020 |
| suzanne-3000/native | 2.205 / 2.850 | 2.140 / 2.450 | -0.065 / -0.400 |
| suzanne-3000/js | 2.980 / 3.390 | 2.935 / 3.235 | -0.045 / -0.155 |
| suzanne-3000/rust | 3.065 / 3.455 | 3.055 / 3.410 | -0.010 / -0.045 |

Work signatures and native tolerances passed throughout. Of 144 same-route capture pairs in the full crossover, 138 were byte-exact. Two native Aquarium 20K pairs differ by one channel level in at most two pixels. All four remaining differences isolate CubeMap pixel (35, 27) at 800×600, alternating between RGBA (38, 40, 39, 255) and (45, 46, 45, 255). These are the same two decoded hashes as the previously tracked CubeMap alternates. The stock report flags two as unseen within that particular arm. Both hashes also occur independently on clean main for both JS and Rust across A1/A2/A3. No other image variation appeared in the B3/A3 repeat. Attrib-256 and both Refral Aquarium 20K routes were byte-exact. See `image-review.json`, `run-repeat.py`, `repeat-comparison.json` and the raw captures.

## Handoff

The coordinator owns rebase-merge. The unmerged PR, final head and required-check conclusion are recorded in `delivery.json` alongside the evidence.
