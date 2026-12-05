# Task 174 — Two-stage draw runs

Implement an optional compiler-certified V+F draw-run executable in the shared compiler and BrowserHost, with independent V-only readiness and mode selection. Evaluate a validated Rust bulk bypass and a lower JS submission-window threshold independently before changing either default.

## Scope and order

1. Shared contract and compiler proof in `packages/core-api/src/compiler.ts` and `packages/compiler/src/{vertex-run,index,vertex-run.test}.ts`.
2. Host mode selection, pipeline readiness and bounded storage in `packages/browser-host/src/{index,draw-runs,uniform-arena,hotpath.test,draw-runs.test,uniform-arena.test}.ts`.
3. Real Chrome regression in `tests/chrome/draw-run-fusion.spec.ts`, decision in ADR 016 and its index in `docs/README.md`, and verification receipts here.

The integrating implementation owns the listed files. Base is `b1214ba`; use the pinned existing compiler and semantic Wasm binaries. No Rust, wire, kind-6 or ANGLE source changes.

The optimization starts after existing WebGL validation and snapshotting. The pinned [specification map](../spec-map.md) still governs drawElements/drawArrays, uniform values at the draw, per-fragment depth/color tests, compile/link results and ordered framebuffer visibility. The run must encode those same rows in order or replay each unencoded row exactly once. ADR 015 kind 6 keeps its existing identical-fragment contract.

## Acceptance

Run doctor, compiler corpus, deterministic checks, CI selection, actual Wasm, focused and full one-worker Chrome, and compare affected original CTS on all three routes. Compare clean A1 and A2 with candidate B1 and B2 using the frozen 24-cell benchmark and reviewed noise. Record completed-frame high/low overdraw, off-clock counts/bytes, retention and exact policy selections. Evidence goes under ignored `artifacts/perf-investigation/task-174/`. Open a PR and wait for its required check without merging.

## Implementation and default policy

V-only remains the default for stable fragment data. V+F is a private, independently memoized executable exercised through the per-canvas test/experiment options. It is off by default: eliminating almost all Cubes draw calls did not produce a repeatable submission CPU win. The validated bulk bypass and lower JS window are also separately switchable experiments. The default remains 1,024 preceding-submission draws on both cores. Rust kind 6 still represents V-only rows with a shared F block.

The actual linked Three r162 Lambert capture at 2.5 s certified V stride 176 B, F stride 96 B, and free location 2. The original selected entries use locations 0 and 1. Their linked WGSL hashes are `fed4b2cd2ccaf1d48f112171f393dbb6ea9ffc48bc44f263472ade4e52ddccaa` (V) and `da9a00881192f160cc9033a3e40add2d73a8b56797650678661a48158ac64330` (F), preserved with their reflection in `lambert-program.json`. The location 8 coordinate is confined to the unselected point entry. The fragment shader contains the three generated function-pointer lighting helpers. The compiler checks selected IO, static uniform projections and physical byte coverage, and WGSL still validates both transformed modules and the explicit pipeline. The proof does not accept unrestricted uniform indexing or general pointer expressions.

The host retains one 256 KiB staging slab and at most 16 GPU storage pages. A full Lambert chunk is 962 rows at 256 B alignment. A partial chunk writes only the active ranges. The structural seed is an already encoded ordinary draw. Pending rows own both stages until the optional chunk commits or the host replays those same rows. The ordinary path, wire versions, program status and diagnostics are unchanged.

## Deterministic checks and browser coverage

Mini uses Apple M6 (Mac18,5), Darwin 27.2.0, Chrome 158.0.8127.108, Playwright 1.65.0, Node 24.14.0, pnpm 10.12.3 and Rust 1.94.1. The real GPU adapter is Apple Metal 3 without fallback. It granted 16 interstage variables, eight storage slots in each stage, a 128 MiB storage binding cap, a 256 MiB buffer cap and 256 B storage alignment, without a legacy component property. The release binaries stayed unchanged:

- Compiler Wasm `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14`.
- Semantic Wasm `cc341bfef014e525e2d0766da3f24eb142f1a793cfb2b282fcb861ab836214c0`.

`pnpm run doctor`, `pnpm compiler:test` (74 cases), `pnpm check` (472 unit tests plus tooling, native Rust, type checking and support metadata), `pnpm ci:check`, and `pnpm rust:test:wasm` (109 tests) passed. The earlier Task 166 Wasm passed 93 adapter tests with 16 capability-dependent skips. Receipts are `doctor.log`, `compiler-test.log`, `check-final.log`, `ci-check-final.log`, `wasm.log`, `wasm-older.log`, and `wasm-sha256.txt`.

Compiler cases cover independently cached success/failure, rounded V/F layout and reflection, sparse or full location use, builtin accounting, multiple returns, alternate point entries, and typed local pointer call chains. Host cases cover explicit zero fragment slots, low binding and stage IO limits, pending and rejected modules/pipelines, scoped OOM, loss, partial chunks, and fallback after a successfully committed chunk. Chrome exercises native, forced ordinary, ready, and automatic experimental admission for both cores with depth overlap, clipping, index offsets, per-row diffuse and branching, emissive and scissor boundaries, rollover, and injected bind failure. Final focused Chrome passed 30/30 and full Chrome passed 264/264 with one headless worker (`chrome-targeted-verified-results.json` and `chrome-full-verified-results.json`). The pinned Lambert fixture at 0.5, 2.5, and 6.5 s produced the same nonflat pixels as forced ordinary on both cores, with no difference above two RGB levels against native (`lambert-poses-verified.json`). An earlier transferred OffscreenCanvas masked-clear test failed intermittently on both native and JS rows. It passed unchanged in the final full run and in the isolated clean-base rerun.

## Aquarium 500 admission experiment

Same-build isolated pages interleaved the ordinary-window 1,024 control with the Rust-only validated bulk floor of 64 and the JS-only 512-window trial. Four order-reversed rounds per route used 30 warmup and 120 timed frames, including the original simulation, staging/copies, and explicit GL flush. Forced ordinary and ready-biased admission give separate bounds. Counts and writes were measured on the next deterministic frame, outside the clocks. Timings are pooled nearest-rank CPU ms/frame.

| Route / policy | CPU p50 / p95 | Physical / fused rows | Slot-0 binds including auxiliary draws | Queue writes / bytes |
| --- | ---: | ---: | ---: | ---: |
| JS, 1,024 | 3.440 / 4.830 | 610 / 0 | 613 | 3 / 188,736 |
| JS, 512 + streak | 3.575 / 4.825 | 201 / 412 | 204 | 6 / 163,648 |
| JS, forced ordinary | 3.290 / 4.260 | 610 / 0 | 613 | 3 / 188,736 |
| JS, ready | 3.585 / 4.740 | 201 / 412 | 204 | 6 / 165,440 |
| Rust, 1,024 | 3.590 / 4.440 | 610 / 0 | 613 | 3 / 188,992 |
| Rust, bulk ≥64 | 3.735 / 5.015 | 215 / 396 | 218 | 4 / 163,648 |
| Rust, forced ordinary | 3.720 / 4.480 | 610 / 0 | 613 | 3 / 188,992 |
| Rust, ready | 3.765 / 4.925 | 117 / 496 | 120 | 6 / 158,528 |

JS 512 p50 deltas vs. 1,024 by round were −0.685, +0.175, +0.280, +0.270 ms. Rust bulk p50 deltas were +0.195, +0.125, +0.525, −0.135 ms, and p95 was higher in all four pairs (+0.250, +0.755, +1.210, +0.185 ms). The Rust records indeed contain 396/50/50/2/2 rows with stride 192. The separate JS structural audit observes runs of 16/396/50/50 rows of length at least 16, but structural matches alone do not prove admission. Neither experiment cleared its target CPU gate. The Cubemap and Attrib-256 guard draws and writes did not change. Shapes Four's JS control and 512 trial were 3.445 / 4.405 and 3.465 / 4.450 ms, respectively, with the same scene work and no newly admitted runs (`shape-trial.json`). The lower JS window changed 11 Aquarium pixels by at most two levels, and Rust bulk matched its baseline exactly. The forced-ready Rust image changed four Aquarium pixels by one level. Attrib was exact. Cubemap produced its two previously recorded hashes, differing at one pixel by at most seven levels, even though its admission and host work did not change. The full per-round guard timings, ready request outcomes, short-tail counters, physical upload records and decoded hashes are in `medium/` and `medium-table.txt`. A separate off-clock prediction audit (`medium-audit/`) recorded 27 JS 512 misses, 32 re-anchors, two backoffs, three run groups and two one-row fallback tails. Rust bulk created one run group with no prediction probes or staged fallback tail. Both experimental policies held one 256 KiB slab and two 256 KiB GPU pages, with no pending rows or template after submission. Warmup resolved four V-only pipelines for JS 512 and two for Rust bulk. Neither arm made a new request in the counted frame.

## Interactive Cubes economy and Task 130 retention

The same-build crossover used stock 1280×720 geometry and poses (2,000 draws, 72,000 vertex indices, 24,000 triangles). The higher-overdraw arm used the same geometry and `ALWAYS` instead of `LEQUAL` to allow more shaded fragments. The harness checked the actual GL depth function (`0x0207` or `0x0203`). It did not count shaded fragments. There were two order-reversed rounds, 30 warmup and 120 paced CPU samples per arm, in a separate headless page per arm with approximately 0.005 ms timer resolution. The CPU boundary was scene preparation through explicit flush. A separate 90-frame unpaced interval per page awaited `onSubmittedWorkDone` after every frame, so queue depth was one submitted frame. This measures CPU + queue + GPU completion, not GPU time or displayed FPS. The hardware profile did not grant timestamp queries.

| Depth / route | CPU p50 / p95 ordinary → V+F | Paired CPU deltas | Completion p50 / p95 ordinary → V+F | Completed elapsed ms/frame ordinary → V+F |
| --- | ---: | --- | ---: | ---: |
| always-depth/js | 4.605 / 5.055 → 5.305 / 7.255 | +0.315 / +2.210, +0.930 / +2.135 | 3.395 / 4.710 → 2.495 / 4.240 | 3.580 → 2.696 |
| always-depth/rust | 4.930 / 5.475 → 5.505 / 7.785 | +0.830 / +2.725, +0.320 / +1.860 | 3.995 / 5.505 → 2.775 / 4.410 | 4.213 → 3.112 |
| depth-tested/js | 4.530 / 5.090 → 5.345 / 7.465 | +0.840 / +2.455, +0.755 / +2.295 | 3.505 / 5.195 → 2.350 / 3.420 | 3.730 → 2.516 |
| depth-tested/rust | 4.740 / 5.265 → 5.370 / 7.560 | +0.605 / +1.760, +0.660 / +2.850 | 4.010 / 5.300 → 2.805 / 4.390 | 4.207 → 3.088 |

The off-clock counters show 2,000 → 4 physical scene draws, with 1,999 rows fused (99.95%) on each core. Uniform/storage and driver queue writes total 1,023,552 → 544,032 B per pose, of which 543,728 B is storage. The seed stays ordinary and the remaining 962 / 962 / 75 rows occupy three instanced draws. Both paths retain one submission and two passes. Slot 0 binds including auxiliary passes fall from 2,002 to 6. Queue writes increase from five to nine because each chunk has two live ranges, but the byte total falls by 46.85%. The faster completion result does not offset the slower paced submission CPU for purposes of the automatic V+F gate. Raw CPU/queue samples and exact command counts are in `cubes-depth-verified.json`. The first internal capture was taken after the non-retained drawing buffer reset and was flat, so it is not image evidence. Separate nonflat screenshots match exactly in ordinary and V+F on both cores for each depth function. The decoded hashes are `e45a3cf7180c26d4cb02815aff57ec2f5d72ff782c9eb728c7c00a4f3a4cb755` for LEQUAL and `15f51cb4b621e8ff4c726c5a8a1b68eebd9de91ef014f119685d6b8ea5ffeac0` for ALWAYS (`cubes-off-clock.json` and PNGs).

Task 130 used the same actual draw snapshot views as host ingress. It retained all 2,000 rows from one frame and the first row from 16 subsequent frames. Payloads are 544,000 and 4,352 B. Ordinary and V+F use the same backing totals and give byte-identical hashes, including after later frames.

| Core | Dense backing bytes | 16-frame sparse backing bytes | Post-fence host GPU buffer bytes ordinary → V+F |
| --- | ---: | ---: | ---: |
| JS | 589,824 | 1,048,576 | 1,053,128 → 1,577,416 |
| Rust | 721,848 | 3,258,816 | 1,053,128 → 1,577,416 |

The ready V+F working set held one 262,144 B CPU slab and four GPU storage pages (1,048,576 B), not additional GL snapshots. No submitted frame retained a seed or pending rows. After 16 idle submissions and a fence, slab/pages/outstanding/retirements were zero. After disposal both cores reported zero live host buffer and texture bytes. See `retention.json`.

## Original CTS

Ran unchanged WebGL 1.0.4 originals at `39443210f7f81db4773eb104facadfb85d05dfa4` via the selector `conformance/(rendering/|uniforms/|glsl/|canvas/render-after-resize-test\.html)`. The clean control and candidate matched all 1,173 route-file records after excluding only durations, including failing assertion details and context routes.

| Route | Files pass / fail, each arm | Assertions pass / fail, each arm |
| --- | ---: | ---: |
| native | 390 / 1 | 9,933 / 2 |
| js | 388 / 3 | 9,912 / 10 |
| rust | 388 / 3 | 9,912 / 10 |

The original double-underscore GLSL case fails in every route. The reserved-word GLSL case and clear-with-scissor case also fail in both Refral routes on both revisions. Raw outcomes and fingerprints are in `cts-a/`, `cts-b/` and `cts-comparison.json`.

## Uninstrumented frozen 24-cell crossover

`pnpm bench:baseline` ran under the shared Mini GPU lock in A1/B1/B2/A2 order, with both A arms at clean main `b1214ba`. B1 was `4141e4b` and B2 `d57d305`. Their only difference was a Chrome correctness-fixture adjustment, outside the benchmark inputs. `candidate-timing-inputs.diff` is empty. An early B2 attempt interrupted by the fixture amendment was discarded, and the measured B2 restarted from a stable head. Both B arms ran production defaults with the experimental admission switches off.

All four reports verified 24 cells. Each cell uses three fresh isolated Chrome pages, each with 30 warmup and 120 timed frames through GL flush, including simulation/input preparation, core validation and copies, host queue writes, encoding and submission. Images, counters and queue completion were outside the CPU timing. The table is pooled nearest-rank **CPU p50 / p95 ms/frame**, 34,560 timed frames overall. Raw samples, timer steps, device and build receipts, and images are under `a1/`, `b1/`, `b2/`, and `a2/`.

| Scene / route | A1 | B1 | B2 | A2 | B1 − A1 | B2 − A2 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| animometer/native | 2.880 / 3.605 | 2.925 / 3.655 | 2.855 / 3.540 | 2.865 / 3.505 | +0.045 / +0.050 | -0.010 / +0.035 |
| animometer/js | 6.130 / 6.535 | 6.175 / 6.575 | 6.085 / 6.445 | 6.075 / 6.500 | +0.045 / +0.040 | +0.010 / -0.055 |
| animometer/rust | 6.140 / 6.405 | 6.140 / 6.620 | 6.060 / 6.380 | 6.325 / 6.945 | +0.000 / +0.215 | -0.265 / -0.565 |
| animometer-attrib-256/native | 0.060 / 0.085 | 0.065 / 0.080 | 0.065 / 0.080 | 0.065 / 0.085 | +0.005 / -0.005 | +0.000 / -0.005 |
| animometer-attrib-256/js | 0.540 / 0.675 | 0.535 / 0.670 | 0.540 / 0.680 | 0.505 / 0.675 | -0.005 / -0.005 | +0.035 / +0.005 |
| animometer-attrib-256/rust | 0.790 / 0.955 | 0.795 / 0.965 | 0.805 / 0.985 | 0.795 / 0.995 | +0.005 / +0.010 | +0.010 / -0.010 |
| aquarium/native | 1.420 / 1.600 | 1.375 / 1.585 | 1.405 / 1.605 | 1.425 / 1.640 | -0.045 / -0.015 | -0.020 / -0.035 |
| aquarium/js | 3.460 / 4.425 | 3.425 / 4.415 | 3.295 / 4.180 | 3.090 / 4.030 | -0.035 / -0.010 | +0.205 / +0.150 |
| aquarium/rust | 3.580 / 4.330 | 3.565 / 4.310 | 3.610 / 4.380 | 3.685 / 4.575 | -0.015 / -0.020 | -0.075 / -0.195 |
| aquarium-20k/native | 3.710 / 3.945 | 3.705 / 3.965 | 3.710 / 3.940 | 3.700 / 3.940 | -0.005 / +0.020 | +0.010 / +0.000 |
| aquarium-20k/js | 7.080 / 7.270 | 7.175 / 7.390 | 7.165 / 7.480 | 7.185 / 7.405 | +0.095 / +0.120 | -0.020 / +0.075 |
| aquarium-20k/rust | 7.660 / 8.210 | 7.750 / 8.335 | 7.805 / 8.230 | 7.755 / 8.245 | +0.090 / +0.125 | +0.050 / -0.015 |
| cubemap/native | 0.665 / 0.825 | 0.670 / 0.820 | 0.645 / 0.775 | 0.640 / 0.785 | +0.005 / -0.005 | +0.005 / -0.010 |
| cubemap/js | 2.720 / 3.715 | 2.535 / 3.530 | 2.770 / 3.600 | 2.515 / 3.520 | -0.185 / -0.185 | +0.255 / +0.080 |
| cubemap/rust | 3.035 / 3.880 | 2.835 / 3.820 | 2.880 / 3.795 | 2.875 / 3.840 | -0.200 / -0.060 | +0.005 / -0.045 |
| suzanne-3000/native | 2.150 / 2.795 | 2.135 / 2.225 | 2.145 / 2.435 | 2.425 / 3.200 | -0.015 / -0.570 | -0.280 / -0.765 |
| suzanne-3000/js | 3.010 / 3.145 | 2.975 / 3.275 | 3.060 / 3.305 | 3.145 / 3.960 | -0.035 / +0.130 | -0.085 / -0.655 |
| suzanne-3000/rust | 3.085 / 3.585 | 3.085 / 3.555 | 3.315 / 3.770 | 3.150 / 3.815 | +0.000 / -0.030 | +0.165 / -0.045 |
| interactive-cubes/native | 3.495 / 5.805 | 2.920 / 5.670 | 2.840 / 5.765 | 2.855 / 5.505 | -0.575 / -0.135 | -0.015 / +0.260 |
| interactive-cubes/js | 4.680 / 4.995 | 4.200 / 4.810 | 4.535 / 4.985 | 4.255 / 4.845 | -0.480 / -0.185 | +0.280 / +0.140 |
| interactive-cubes/rust | 4.715 / 5.305 | 4.650 / 5.255 | 4.855 / 5.825 | 4.670 / 5.305 | -0.065 / -0.050 | +0.185 / +0.520 |
| shapes-four/native | 0.665 / 1.240 | 0.625 / 0.880 | 0.650 / 1.115 | 0.655 / 1.110 | -0.040 / -0.360 | -0.005 / +0.005 |
| shapes-four/js | 1.580 / 1.965 | 1.570 / 1.910 | 1.605 / 1.900 | 1.635 / 1.930 | -0.010 / -0.055 | -0.030 / -0.030 |
| shapes-four/rust | 1.630 / 1.930 | 1.625 / 1.905 | 1.650 / 1.995 | 1.650 / 1.965 | -0.005 / -0.025 | +0.000 / +0.030 |

Used `node tools/browser-baseline-report.mjs B A noise-reviewed.json` against each contemporaneous pair and the two cross-pairs, as well as A2 against A1. Primary timing review flags were native Shapes p95, plus Cubes JS/Rust p50 and Suzanne Rust p50 in B2 versus A2. B1 versus A2 also flagged Aquarium 500 JS p95. A2 versus A1 itself flagged Animometer Rust p95 and both Suzanne routes, showing control variation independent of the candidate. Every same-route image difference was in native Aquarium 20K (one to four pixels, at most two RGB levels, unchanged alpha) or the already observed Cubemap alternate (one pixel, seven levels, unchanged alpha). These patterns occurred in A/A as well. No image or timing thresholds were changed. See all five comparison JSON files and `image-review.json`.

V-only Animometer and Aquarium 20K work matched A1 in B1 exactly in the first round. Animometer averaged four JS and thirty Rust physical draws with 640,032 total uploaded B/frame on either core. Aquarium 20K averaged 215 JS and 155 Rust physical draws with 3,911,232 and 3,910,720 total uploaded B/frame, respectively. Aquarium 500 still used 610 physical draws on both production routes.


### Timing repeats

Repeated the flagged cells plus both cores of Aquarium 500, Interactive Cubes, Shapes Four and Suzanne, and Cubemap Rust, in A3/B3/B4/A4 order under the same lock. Each arm retained the original scene workload and three rounds of 30 warmup plus 120 samples. The table shows pooled p50/p95 deltas in ms/frame. None of these repeats reproduced a timing flag, using the original noise limits and paired-round signs. Tested builds use the same measured runtime inputs as the four-arm crossover.

| Scene / route | B3 − A3 p50 / p95 | B4 − A4 p50 / p95 | Noise flags |
| --- | ---: | ---: | --- |
| aquarium/js | -0.085 / -0.120 | +0.130 / +0.275 | — |
| aquarium/rust | -0.180 / -0.230 | +0.095 / +0.230 | — |
| cubemap/rust | -0.060 / -0.125 | -0.105 / +0.045 | — |
| interactive-cubes/js | +0.030 / -0.035 | -0.270 / -0.275 | — |
| interactive-cubes/rust | +0.115 / +0.085 | -0.060 / -0.010 | — |
| shapes-four/js | -0.000 / -0.020 | +0.035 / +0.015 | — |
| shapes-four/native | +0.010 / +0.000 | +0.015 / +0.085 | — |
| shapes-four/rust | -0.030 / +0.000 | +0.005 / -0.015 | — |
| suzanne-3000/js | -0.030 / +0.135 | +0.015 / +0.040 | — |
| suzanne-3000/rust | +0.000 / -0.040 | -0.285 / -0.735 | — |

Animometer was repeated separately in A5/B5/B6/A6 order because the Rust p95 initially crossed in A/A, not on the candidate. The same native, JS and Rust routes and frame settings were retained.

| Route | B5 − A5 p50 / p95 | B6 − A6 p50 / p95 | Noise flags |
| --- | ---: | ---: | --- |
| native | -0.080 / -0.145 | +0.005 / -0.395 | — |
| js | +0.015 / +0.005 | -0.010 / -0.940 | — |
| rust | +0.045 / +0.160 | +0.205 / -1.460 | — |

The repeat receipts are in `repeat-*/`, `repeat-table.txt`, `animometer-repeat-table.txt`, and `repeat-images.json`. There were 108 same-route image comparisons in those arms. The only six nonidentical captures were the known one-pixel Cubemap alternate, with no alpha variation. This crossover and the repeats verify the shipping defaults. They do not establish a CPU gain for the gated experiments.

## Handoff

The PR is for coordinator review and rebase-merge only. The branch leaves the existing release binaries and default admission policy intact. No new wire negotiation or pending parity work is required for the verified host experiment. Keep the optional V+F path gated until it demonstrates a submission-CPU gain without a guard regression. The PR, exact head and required-check status are in the ignored `delivery.json` receipt.
