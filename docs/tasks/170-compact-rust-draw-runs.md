# Task 170 · Compact validated Rust draw runs

Implement optional Rust FIFO reply compression from the validated draw planner through BrowserHost. Depends on Task 169 and its instance pipeline. The integrating owner maintains Rust Wasm/core, the adapter and shared execution contract, BrowserHost, and verification. The JS core continues to issue ordinary snapshots through the same host.

1. Preserve the base 2a2b995 release separately before building. Document format, negotiation, framing, bounds and ownership in an ADR.
2. Plan each GL draw in FIFO order. Compress only repeated validated default-target triangle draws and keep legacy and direct replies intact. Break runs on state, visibility, resource, validation or transport boundaries.
3. Validate the complete run before issuing it, preserve ordinary-only hosts, and copy eligible row slabs directly into the browser host storage stream. Verify fallback, reference resets, memory growth, nesting and retirement.
4. Keep uniform query/stage bits and fragment versions unchanged, use a texture-state revision for local reference matching, and evaluate a repeat proof and compact input packets separately.
5. Verify formatting, builds, doctor, checks, candidate/control Wasm, full one-worker headless Chrome and matching original CTS. Audit reply bytes, draw counters and dense/sparse retention. Run the full .108 benchmark A1/B1/B2/A2 under the Mini lock and compare to reviewed noise. Keep raw evidence in ignored `artifacts/perf-investigation/task-170/`.
6. Push the atomic task branch, open a PR targeting main, and wait for `ci/required` at the current head. Leave the PR unmerged.

This task changes transport and execution, not the supported GL profile. Apply the [specification map](../spec-map.md) for draw/attribute range and zero-count checks, sampler completeness and feedback, executable and location generation, ordered state, scalar/list and matrix bytes, and default framebuffer transitions. Keep validation and draw-time snapshots at their original FIFO positions. Keep original CTS assertion IDs.

## Implementation

[ADR 015](../adr/015-validated-rust-draw-runs.md) specifies the optional kind-6 record and the boundary between Rust, the adapter, and the browser executor. The writer promotes an ordinary record on the second compatible row, reconstructing it with full raster, geometry, texture and fragment groups before appending a dense slab of subsequent V rows. After the run, the next ordinary reply re-anchors the decoder with a full snapshot. Older modules, old masks and the direct path retain RFD8 framing. The adapter copies the reply once, validates the embedded template and the complete slab before issuing the record, and decodes row zero only once. The host consumes ready slabs in storage-sized chunks and replays only the unencoded suffix if it falls back.

Rust now keys sampled texture references on a context-wide monotonic sampling revision plus executable identity and sampler epoch. FBO feedback checks remain in the full path. The one-entry repeat proof is armed only after promotion of a validated default-target triangle run. Mutations, errors, missed arguments, fragment changes, resource operations, and reply boundaries cut the proof or the run. Count-zero, clipped, noncanonical and offscreen draws cannot arm it. The Float list path reads f32 words without widening. Checked scalar, vec3, mat4 and padded mat3 writes retain signed zero, quiet NaN payload bits, and leave matrix padding alone. Fragment versions saturate without ever making a changed fragment block eligible for a reference.

## Correctness and build evidence

All receipts below are relative to ignored `artifacts/perf-investigation/task-170/`. The preserved control is `control-2a2b995.wasm` (SHA-256 `8ceedf72d36458454e40ca3931bf175c26833324ade8c29e006c4021a9354ab3`). The candidate release Wasm SHA-256 is `b843ee3788c0c5fc83f593b16e99d4964f845b35d6becdb239c7a9da35e31ab2`. The primary worktree's control was not rebuilt. Both arms use compiler Wasm `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14`.

| Command | Result | Receipt |
| --- | --- | --- |
| `cargo fmt --check` and `pnpm rust:build` | Passed. Release target `wasm32-unknown-unknown`, ABI 7/resource 8/batch 1. | `fmt.log`, `rust-build.log`, `candidate-sha256.txt` |
| `pnpm run doctor` | Found the locked Node, pnpm, Rust toolchain and Chrome. Used the existing pinned compiler artifact. | `doctor.log` |
| `pnpm check` | Passed, including 348 TypeScript tests, 77 Rust semantic tests, 14 Rust Wasm transport tests and support verification. | `check.log` |
| `pnpm ci:check` | Passed commit, documentation links, scope and support checks. | `ci-check.log` |
| `pnpm rust:test:wasm` | 109 passed. | `wasm-candidate.log` |
| `REFRAL_WASM_TEST_PATH="$CONTROL_WASM" pnpm rust:test:wasm` | 93 passed and 16 optional-capability cases skipped. Includes the fixed legacy wire-byte hash. | `wasm-control.log` |

## Frozen Chrome crossover

All four arms verified all 24 cells in A1/B1/B2/A2 order with the unchanged `pnpm bench:baseline` runner under the Mini's shared GPU lock. A is main `2a2b995293adf5d7b9aa34494a53c7261012a4ef`. B is runtime revision `3d894915fac47ffe3ca26012d24bcad8d42160d8`. The final fixture and report updates do not change its runtime. The campaign timestamps (UTC) are 11:35:40, 11:47:10, 11:51:01 and 11:54:52 on December 5, 2026. An earlier candidate arm is retained separately in `preliminary/` and excluded from the comparison.

The Mini was Mac18,5 with Apple M6 and Darwin 27.2.0, using Chrome 158.0.8127.108, Playwright 1.65.0, Node 24.14.0, pnpm 10.12.3, and Rust 1.94.1. Native ran ANGLE Metal, and the Refral routes used the hardware Apple `metal-3` WebGPU adapter. Each arm used one worker, an isolated headless browser profile and three fresh-page rounds per cell, with 30 warmup and 120 samples per round. The 34,560 timed frames measure pooled nearest-rank **CPU ms/frame p50 / p95**, including original scene and input preparation, transport copies, validation, encoding and submit through `flush()`. They exclude startup, GPU completion, rAF pacing, screenshots and the off-clock audit. Driver caches were unmanaged. External timer steps were 0.005–0.015 ms and Three.js timer steps were 0.005 ms.

| Scene / route | A1 | B1 | B2 | A2 | B1 − A1 | B2 − A2 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| animometer/native | 2.815 / 3.305 | 2.870 / 3.515 | 2.890 / 3.645 | 2.885 / 3.235 | 0.055 / 0.210 | 0.005 / 0.410 |
| animometer/js | 6.130 / 6.460 | 6.170 / 6.435 | 6.120 / 6.510 | 6.310 / 6.725 | 0.040 / -0.025 | -0.190 / -0.215 |
| animometer/rust | 7.710 / 7.810 | 6.030 / 6.505 | 6.080 / 6.345 | 7.735 / 7.805 | -1.680 / -1.305 | -1.655 / -1.460 |
| animometer-attrib-256/native | 0.055 / 0.080 | 0.065 / 0.080 | 0.060 / 0.080 | 0.065 / 0.085 | 0.010 / 0.000 | -0.005 / -0.005 |
| animometer-attrib-256/js | 0.790 / 0.925 | 0.780 / 0.970 | 0.775 / 0.935 | 0.790 / 0.950 | -0.010 / 0.045 | -0.015 / -0.015 |
| animometer-attrib-256/rust | 1.000 / 1.275 | 1.095 / 1.385 | 1.075 / 1.310 | 1.055 / 1.285 | 0.095 / 0.110 | 0.020 / 0.025 |
| aquarium/native | 1.375 / 1.830 | 1.425 / 1.585 | 1.425 / 1.630 | 1.435 / 1.670 | 0.050 / -0.245 | -0.010 / -0.040 |
| aquarium/js | 3.505 / 4.165 | 3.485 / 4.240 | 3.280 / 3.905 | 3.315 / 4.125 | -0.020 / 0.075 | -0.035 / -0.220 |
| aquarium/rust | 3.765 / 4.515 | 3.665 / 4.380 | 3.550 / 4.325 | 3.770 / 4.545 | -0.100 / -0.135 | -0.220 / -0.220 |
| aquarium-20k/native | 3.735 / 3.970 | 3.700 / 3.890 | 3.725 / 3.960 | 3.760 / 4.010 | -0.035 / -0.080 | -0.035 / -0.050 |
| aquarium-20k/js | 7.535 / 8.620 | 7.495 / 7.740 | 7.560 / 7.745 | 7.490 / 7.720 | -0.040 / -0.880 | 0.070 / 0.025 |
| aquarium-20k/rust | 12.120 / 12.425 | 8.755 / 9.210 | 8.770 / 9.145 | 12.200 / 12.440 | -3.365 / -3.215 | -3.430 / -3.295 |
| cubemap/native | 0.655 / 0.805 | 0.650 / 0.785 | 0.650 / 0.775 | 0.655 / 0.800 | -0.005 / -0.020 | -0.005 / -0.025 |
| cubemap/js | 2.715 / 3.750 | 2.780 / 3.920 | 2.655 / 3.745 | 2.645 / 3.630 | 0.065 / 0.170 | 0.010 / 0.115 |
| cubemap/rust | 2.980 / 3.905 | 3.005 / 4.225 | 3.030 / 3.965 | 2.965 / 3.865 | 0.025 / 0.320 | 0.065 / 0.100 |
| suzanne-3000/native | 2.285 / 2.815 | 2.180 / 2.525 | 2.200 / 3.360 | 2.160 / 2.515 | -0.105 / -0.290 | 0.040 / 0.845 |
| suzanne-3000/js | 2.940 / 3.320 | 3.090 / 3.695 | 2.900 / 3.220 | 3.220 / 3.640 | 0.150 / 0.375 | -0.320 / -0.420 |
| suzanne-3000/rust | 3.740 / 4.745 | 3.030 / 3.425 | 3.045 / 3.650 | 3.770 / 4.405 | -0.710 / -1.320 | -0.725 / -0.755 |
| interactive-cubes/native | 4.190 / 5.695 | 2.905 / 5.615 | 2.860 / 5.625 | 2.760 / 5.280 | -1.285 / -0.080 | 0.100 / 0.345 |
| interactive-cubes/js | 4.500 / 5.345 | 3.925 / 4.915 | 4.220 / 5.030 | 4.005 / 4.845 | -0.575 / -0.430 | 0.215 / 0.185 |
| interactive-cubes/rust | 4.545 / 5.125 | 4.790 / 5.385 | 4.740 / 5.345 | 4.695 / 5.220 | 0.245 / 0.260 | 0.045 / 0.125 |
| shapes-four/native | 0.660 / 1.150 | 0.680 / 1.190 | 0.660 / 1.115 | 0.630 / 0.925 | 0.020 / 0.040 | 0.030 / 0.190 |
| shapes-four/js | 1.785 / 2.075 | 1.760 / 2.030 | 1.750 / 2.005 | 1.790 / 2.115 | -0.025 / -0.045 | -0.040 / -0.110 |
| shapes-four/rust | 1.725 / 1.985 | 1.735 / 2.030 | 1.775 / 2.140 | 1.705 / 1.990 | 0.010 / 0.045 | 0.070 / 0.150 |

Rust p50 improved by 1.655–1.680 ms/frame on Animometer, 3.365–3.430 on Aquarium 20K, and 0.710–0.725 on Suzanne. Rust p95 improved in both comparisons on all three. All same-route Rust and JS screenshots for these three scenes were byte-exact. The Aquarium 20K native capture flags were at most one channel level in a few pixels. Those are observed native-only differences, not Refral image changes. The paired comparisons use `node tools/browser-baseline-report.mjs` with the reviewed Chrome .108 noise file. See `{a1,b1,b2,a2}/summary.json`, `b1-vs-a1.log`, `b2-vs-a2.log`, and `images-b{1,2}-vs-a{1,2}.json`.

## Browser correctness

The final `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1` run passed all 255 tests. The first attempt exposed a missing task-local core-selection experiment binary and two old physical-count expectations. The test now distinguishes the Rust bulk path's already-owned row zero (5 instead of 4 fused draws in the no-attribute burst, 4 instead of 3 in each depth/stencil burst), verifies the exact logical count, and retains the original colors and error assertions. The separate experiment binary was built with `REFRAL_RUSTUP="$TOOLS/cargo/bin/rustup" pnpm core:build`. See `chrome-full.log`, `chrome-full-results.json`, and the preserved `chrome-initial*` diagnostics.

The blueprint's affected `conformance:run --backend all` subset passed all 75 original files on each route on both clean main and the candidate. The original IDs, assertion counts, outcomes, contexts, and browser diagnostics match after removing durations. Both runs have 9,426 passing native assertions and 6,996 each on JS and Rust. Original 41, `canvas/render-after-resize-test.html`, has 11 passing assertions per route. The pinned CTS source is `39443210f7f81db4773eb104facadfb85d05dfa4`. See `run-verification.sh`, `cts-{a,b}/`, and `cts-comparison.json`.

## Isolated FIFO trials

The non-production trial used the pinned Node and otherwise matched release Wasm variants. Each isolated frame writes pre-normalized inputs for 20,000 draws, executes the Rust FIFO and owns one copy of each reply. It does not measure facade conversion, rendering, GPU work, or the browser timer. It rotated four arms per iteration with 30 warmup frames and 80 measured frames per arm. The proof-off arm still encodes kind 6, but runs the full planner for every row. Its reply byte counts match the candidate.

| Synthetic input (20K draws) | Proof on p50 / p95 ms | Proof off p50 / p95 ms | Same trial binary, legacy input p50 / p95 ms | Same trial binary, packed input p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: |
| Six scalar writes per draw | 2.463 / 2.683 | 3.768 / 4.009 | 2.585 / 2.822 | 2.838 / 3.087 |
| Two vec3 and two mat4 writes per draw | 3.851 / 4.102 | 5.228 / 5.415 | 3.878 / 3.961 | 3.825 / 3.872 |

The proof pays for itself even with identical reply bytes. The packed scalar trial saved 480 KB of input and four drains but was slower. The fixed three-word vec3 trial saved 320 KB and three drains, with only about 0.053 ms p50 saved in this isolated test. That does not justify a new input capability. Production keeps the old input opcodes and the unmodified f64 representation of indexed offsets. The trial source, variants and results are under `input-packing-trial.*`, `trial-variants.py`, and `run-trial.sh`.

## Off-clock execution and retention

The audit warms and runs 120 steady frames before intercepting a separate frame. It counts ordinary ingress and bulk rows independently, then pairs planned draw arguments and shader uniform payloads with the original GL calls. Configurations are clean main (auto), candidate auto, candidate forced ordinary, candidate forced ready, and candidate auto with reply negotiation disabled. The Rust WebGL work and effective triangle counts match in every mode. Physical and slot-0 counts exclude clear and presentation. There is one submit and two passes per audited frame. There are no buffer-version byte copies in these steady samples. Reply byte counts include the entire ownership copy of each nonempty reply.

| Scene | Logical draws / triangles | Reply bytes main → candidate | Fewer reply bytes | Physical draws and slot-0 binds main → candidate | Candidate bulk rows / wire records |
| --- | ---: | ---: | ---: | ---: | ---: |
| Animometer | 20,000 / 20,000 | 2,730,424 → 653,672 | 2,076,752 | 4 → 30 | 20,000 / 28 |
| Aquarium 20K | 20,110 / 967,645 | 5,629,972 → 4,033,424 | 1,596,548 | 215 → 155 | 20,000 / 29 |
| Suzanne | 2,621 / 2,534,507 | 683,388 → 463,608 | 219,780 | 3 → 5 | 2,621 / 4 |
| Interactive Cubes | 2,000 / 24,000 | 721,848 → 721,848 | 0 | 2,000 → 2,000 | 0 / 0 |

The two 20K scenes exceed the 1.5 MB target. Forcing ordinary gives exactly 20,000 / 20,110 / 2,621 physical draws. Candidate auto and ready avoid more than 99% of them on each large scene. Animometer and Suzanne issue a few more physical draws than main because the new consumer does not join across wire replies. Candidate auto stages 640,000 / 3,839,232 / 461,296 B of vertex storage for the three scenes. It stages 0 / 7,328 / 80 B of fragment payload (before alignment and upload), versus main's 0 / 5,504 / 48 B. More fragment anchors are the expected cost of separate run chunks. Same-build wire-off reproduces the main input, reply, physical and slot-0 counts in all four audit scenes. The raw receipts contain run-size and physical-instance histograms, first/last upload bytes, queue writes, fragment staging, and pipeline readiness. See `audit-table.md` and `audit-{base,auto,ordinary,ready,wire-off}/`.

The diagnostic devices did not grant timestamp queries. The single completed-frame wall samples include CPU, instrumentation, and queue completion, so they are not GPU durations. Main → candidate auto measured 9.66 → 7.43 ms on Animometer, 19.68 → 16.05 on Aquarium 20K, and 6.41 → 6.26 on Suzanne. The async pipeline promise settled in about 40.35 ms on candidate Animometer, 15.31–40.67 ms across Aquarium variants, and 4.27 ms on Suzanne. Their first fused frames were 3, 4, and 2 respectively.

The Task 130 retention control retains each actual uniform view from one dense frame, then the first draw from each of 16 sparse frames. Both controls are on automatic execution. All retained hashes remain intact across later draws, there are no pending rows or anchored templates after submit and fence, and post-fence allocated GPU buffer bytes match main route by route. Backing totals count each array buffer once. They are retained backing sizes, not renderer/JIT heap peaks.

| Scene / core | Dense payload / backing A → B | Sparse-16 payload / backing A → B | Post-fence GPU bytes A → B | Host stage / storage pool B |
| --- | ---: | ---: | ---: | ---: |
| suzanne-3000 / js | 503232 / 528384 → 503232 / 528384 | 3072 / 1052672 → 3072 / 1052672 | 1066564 → 1066564 | 262144 / 524288 |
| suzanne-3000 / rust | 503232 / 683388 → 503232 / 463608 | 3072 / 2972416 → 3072 / 2017024 | 1066564 → 1066564 | 262144 / 524288 |
| interactive-cubes / js | 544000 / 589824 → 544000 / 589824 | 4352 / 1048576 → 4352 / 1048576 | 1049288 → 1049288 | 0 / 0 |
| interactive-cubes / rust | 544000 / 721848 → 544000 / 721848 | 4352 / 3258816 → 4352 / 3258816 | 1049288 → 1049288 | 0 / 0 |
| shapes-four / js | 80352 / 131072 → 80352 / 131072 | 5888 / 1114112 → 5888 / 1114112 | 1131724 → 1131724 | 0 / 0 |
| shapes-four / rust | 80352 / 185800 → 80352 / 185800 | 5888 / 2972800 → 5888 / 2972800 | 1131724 → 1131724 | 0 / 0 |

Suzanne is the only retention workload in this probe with compact Rust reply records. It retains 219,780 fewer dense backing bytes and 955,392 fewer sparse backing bytes without changing the useful uniform payload. Source and checksums for the adapted Task 169 diagnostic are in `draw-audit.mjs` and `audit-loader.mjs`. See `audit-retention-{base,candidate}/` for the receipts.

## Crossed timing flags

The B3/A3 repeat used the same programs and measurement windows for all five flagged cells. Animometer attrib-256 native p50, Aquarium native p95, and Interactive Cubes Rust p50 did not repeat beyond the reviewed thresholds. Cube Map Rust p95 (B3 minus A3 +0.305 ms) and Interactive Cubes JS p50/p95 (+0.620/+0.665 ms) were flagged again. Neither scene is a target for bulk execution. A Cube Map audit found 176 ordinary ingress and physical draws, 113,520 reply bytes, and the same fragment staging on main and on the candidate with negotiation on or off. Interactive Cubes used no runs and had unchanged logical, physical and staging counts.

We ran another ordered, uninstrumented isolation with the same 3 × 120 samples plus 30 warmup frames. All arms used the candidate release Wasm. The variant disables only wire negotiation for Cube Map Rust and restores only the old BrowserHost source for Interactive Cubes JS. The numbers are pooled CPU ms/frame p50 / p95.

| Scene / route | Candidate first | Variant first | Variant second | Candidate last |
| --- | ---: | ---: | ---: | ---: |
| Cube Map / Rust | 3.110 / 3.795 | 2.935 / 3.975 | 2.925 / 3.635 | 2.890 / 3.830 |
| Interactive Cubes / JS | 4.335 / 5.000 | 4.480 / 5.060 | 4.645 / 5.590 | 4.360 / 4.955 |

The Cube Map p95 direction reverses with order, and restoring the old host does not reproduce a JS advantage in either comparison. The range of timings warrants keeping the tail flags visible, but neither test attributes a stable loss to the new path. See `repeat-comparison.json`, `tail-isolation.json`, `trace-*.patch`, and `audit-cubemap-{base,on,off}/`.

A second Cube Map isolation kept the candidate adapter and host but alternated the candidate and preserved control Wasm. In candidate/control/control/candidate order the p50 / p95 values were 2.810 / 3.605, 2.740 / 3.535, 2.925 / 3.640, and 3.040 / 4.215 ms. The candidate p95 differences were +0.070 and +0.575 ms, with the latter dominated by its first round. The Rust Cube Map tail remains a watch item. Wire negotiation alone changes neither its recorded work nor its tail consistently. No gain is claimed for Cube Map or Interactive Cubes. See `cubemap-module-isolation.json` and `module-*/`.

## Delivery

The branch is `p/luchengxuan/compact-rust-draw-runs`. The PR is left open for coordinator review and rebase merge. `delivery.json` records the PR, current head, and required check. The main release rebuild is a coordinator step after integration.
