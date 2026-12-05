# 166 Independent vertex and fragment uniform streams

Advance both semantic cores, the ABI7 batch transport, and BrowserHost together from main `7fd4a6d`. [Task 148](148-fragment-no-write.md) measured the cost of sharing the two-page retirement budget. [Task 158](158-chrome-108-baseline.md) supplies the reviewed Chrome .108 timing envelope for the [frozen suite](139-browser-performance-baseline.md).

1. Own the draw contract, JS and Rust uniform writers and draw planning, Wasm batch reply writer/adapter, BrowserHost and arena, and corresponding tests. Keep compiler metadata, fixtures, and GL-visible behavior unchanged.
2. Track fragment numeric writes after existing validation. Publish full immutable snapshots across the core/host boundary and negotiate optional ABI7 reply compaction within a drain. This extends the [draw boundary](../adr/005-drawing-core-boundary.md) without changing the ABI or required protocol versions.
3. Stage the two bindings in independent streams with one retained page each. Invalidate host reuse on upload or loss. Verify split bind groups, page retirement, old/new transport compatibility, and pixels across draws and submits.
4. Run `pnpm check`, `pnpm ci:check`, `cargo fmt --check`, `pnpm rust:build`, `pnpm rust:test:wasm` on both releases, the one-worker headless Chrome suite, and the scoped original CTS on all routes.
5. Run v1 `pnpm bench:baseline` in A1/B1/B2/A2 order under the Mini GPU lock, paired Task 130 retention probes on both cores, and an untimed GPU upload audit. Keep evidence under `artifacts/perf-investigation/task-166`. Deliver one lowercase commit and a passing current-head `ci/required`; leave the PR open for review.

The [pinned specification map](../spec-map.md) maps setters to WebGL uniform rules and GLES 2.0.25 §2.10.4. Null locations, rejected type/length/transpose/location and sampler writes follow the existing validation order and errors. Successful numeric fragment writes invalidate reuse even for identical values and include shared-stage uniforms. Link resets uniforms and changes executable identity. Draws continue to observe the values valid at the draw, including after mutation, relink and flush. Existing original CTS cases and assertions remain unchanged.

## Design and invariants

- The JS core caches the last emitted draw's program/executable, link generation, numeric fragment write version and immutable fragment snapshot. A hit skips the snapshot copy but still emits the full byte view. The Rust core puts its version in the draw plan. Both versions advance on validated writes, even identical ones. Exhaustion is a permanent reuse miss for that link. Vertex-only setters, sampler selection, rejected setters and null locations do not affect the version.
- ABI7 compact draw flag 3 is negotiated through the existing supported mask. When the preceding emitted draw in the same drain matches a nonempty, unexhausted program/link/version, the Rust encoder omits the length word and fragment payload. Each drain starts with a full draw. Mask 7 retains exact old RFD8 bytes. During resumed outer playback the adapter can decode the outer reference, but does not tell the host to reuse a nested draw's offset. Direct replies remain full.
- BrowserHost stages binding 0 in the vertex stream and binding 1 in the fragment stream. It caches bind groups per vertex page, fragment page and layout, and never moves the fragment cursor on a valid hit. Both draw paths pass the hint, including the adjacent active-pass path. Skipped/clipped draws, inactive layouts and uploads break host adjacency. The first draw after a submission re-stages its full bytes even if the JS hint still matches.
- Each stream retains at most one 256 KiB CPU staging array and its paired GPU buffer, for a 512 KiB retained cap on each side, equivalent to the previous two-page policy. Extra and oversized pages use the existing in-flight retirement path. This is a post-upload retention bound, not a peak in-flight allocation claim. Dynamic offsets are still set for each draw. Arena tests verify buffer pairing, actual uploaded ranges, padding, and separate vertex/fragment retirement.

## Build and deterministic verification

The control checkout remained on `7fd4a6d2fe7b386af3a4d5e674884854e8207e0a`. The release Wasm was built in the candidate worktree with locked Rust 1.94.1 and retained ABI7/resource8/readback1/DOM upload2. Compiler SHA-256 `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14`. Control release SHA-256 `e9a578bc6099f629833aafe21d2610f0b268b921a05ad8cc073cb71064eb97f3`. Candidate release SHA-256 `8ceedf72d36458454e40ca3931bf175c26833324ade8c29e006c4021a9354ab3`.

- `cargo fmt --check`, `pnpm rust:build`, `pnpm check` (307 unit, 79 Node tooling and nine Python tests, 88 native Rust), and `pnpm ci:check` passed.
- `pnpm rust:test:wasm` passed 93 tests against the new release, including mask 7 byte-for-byte compatibility and nested replay. It also passed 93 tests against the byte-identical control module using `REFRAL_WASM_TEST_PATH` and `REFRAL_WASM_TEST_LEGACY_FRAGMENT=1`.
- `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1` passed all 244 tests. The new real-GPU test covers two vertex pages, same-value fragment writes, clipped draws, program switches and flush boundaries. The ordered pixel assertions run on native, JS and Rust. Polyfill uploads for the unchanged workload were less than 60% of the same-value rewrite control.
- The requested original CTS selection passed 73 cases per route, or 219 case executions. Native reported 9,406 passing assertions; JS and Rust each reported 6,976. No failed, skipped or timed-out assertions were recorded in these runs. The fixture selection and raw route results are in `cts/`.

## Full frozen v1 crossover

Four uninstrumented `pnpm bench:baseline` passes ran clean control A1, candidate B1, candidate B2 and clean control A2. The measured source commit was `be9ee295c508e50bab91219abd206eddddb849aa`; the delivery amendment only adds this record. The Apple M6 Mini ran macOS 27.2.1 (26B131), Node 24.14.0, pnpm 10.12.3 and isolated headless Chrome 158.0.8127.108 with one worker. Native used hardware ANGLE Metal. JS and Rust used Apple `metal-3` WebGPU, not fallback.

Each pass used three fresh-page rounds of 30 warmup and 120 measured frames per cell. The table shows nearest-rank p50/p95 pooled over 360 frames per cell, in CPU ms/frame. The clock includes scene work, input preparation and copies, semantic processing, and CPU encoding/submission through `gl.flush()`. It excludes startup, rAF pacing, GPU completion, capture and audit. Timer steps were 0.005–0.020 ms for external scenes and 0.005 ms for Three.js. This is not GPU duration or FPS. Negative deltas favor the candidate.

| Scene | Route | AB A1 → B1 p50 / p95 | AB Δ | BA A2 → B2 p50 / p95 | BA Δ |
| --- | --- | ---: | ---: | ---: | ---: |
| Animometer 20K | Native | 2.910 / 3.640 → 2.920 / 3.640 | +0.010 / 0.000 | 2.890 / 3.505 → 2.905 / 3.470 | +0.015 / -0.035 |
| Animometer 20K | JS | 9.125 / 9.290 → 9.140 / 9.305 | +0.015 / +0.015 | 9.095 / 9.275 → 9.130 / 9.335 | +0.035 / +0.060 |
| Animometer 20K | Rust | 12.755 / 14.525 → 12.525 / 14.515 | -0.230 / -0.010 | 12.590 / 14.480 → 12.700 / 14.665 | +0.110 / +0.185 |
| Animometer attrs 256 | Native | 0.060 / 0.080 → 0.060 / 0.080 | 0.000 / 0.000 | 0.065 / 0.080 → 0.060 / 0.080 | -0.005 / 0.000 |
| Animometer attrs 256 | JS | 0.865 / 1.015 → 0.875 / 1.035 | +0.010 / +0.020 | 0.875 / 1.060 → 0.870 / 1.030 | -0.005 / -0.030 |
| Animometer attrs 256 | Rust | 1.115 / 1.280 → 1.135 / 1.325 | +0.020 / +0.045 | 1.130 / 1.290 → 1.145 / 1.345 | +0.015 / +0.055 |
| Aquarium 500 | Native | 1.415 / 1.610 → 1.375 / 1.530 | -0.040 / -0.080 | 1.410 / 1.650 → 1.435 / 1.680 | +0.025 / +0.030 |
| Aquarium 500 | JS | 3.555 / 4.415 → 3.675 / 4.405 | +0.120 / -0.010 | 3.725 / 4.705 → 3.555 / 4.575 | -0.170 / -0.130 |
| Aquarium 500 | Rust | 4.075 / 4.970 → 3.940 / 4.715 | -0.135 / -0.255 | 4.020 / 4.795 → 4.115 / 4.945 | +0.095 / +0.150 |
| Aquarium 20K | Native | 3.700 / 3.955 → 3.725 / 3.955 | +0.025 / 0.000 | 3.700 / 3.930 → 3.740 / 3.965 | +0.040 / +0.035 |
| Aquarium 20K | JS | 14.885 / 18.565 → 12.835 / 13.400 | -2.050 / -5.165 | 14.825 / 16.795 → 12.755 / 13.540 | -2.070 / -3.255 |
| Aquarium 20K | Rust | 19.145 / 20.815 → 17.270 / 18.625 | -1.875 / -2.190 | 19.170 / 20.780 → 17.210 / 18.520 | -1.960 / -2.260 |
| Dynamic Cube Map | Native | 0.670 / 0.850 → 0.640 / 0.765 | -0.030 / -0.085 | 0.675 / 0.810 → 0.640 / 0.755 | -0.035 / -0.055 |
| Dynamic Cube Map | JS | 2.750 / 3.700 → 2.725 / 3.790 | -0.025 / +0.090 | 2.810 / 3.735 → 2.750 / 3.710 | -0.060 / -0.025 |
| Dynamic Cube Map | Rust | 3.085 / 4.130 → 3.140 / 4.090 | +0.055 / -0.040 | 3.110 / 3.975 → 3.010 / 3.705 | -0.100 / -0.270 |
| Suzanne 3000 | Native | 2.385 / 3.030 → 2.450 / 2.935 | +0.065 / -0.095 | 2.145 / 2.635 → 2.155 / 3.465 | +0.010 / +0.830 |
| Suzanne 3000 | JS | 4.085 / 4.535 → 3.265 / 4.210 | -0.820 / -0.325 | 4.000 / 4.575 → 3.515 / 4.255 | -0.485 / -0.320 |
| Suzanne 3000 | Rust | 4.430 / 5.065 → 4.190 / 5.040 | -0.240 / -0.025 | 4.555 / 5.040 → 4.445 / 4.815 | -0.110 / -0.225 |
| Cubes 2000 | Native | 2.945 / 5.950 → 3.895 / 5.885 | +0.950 / -0.065 | 3.090 / 6.005 → 2.915 / 5.720 | -0.175 / -0.285 |
| Cubes 2000 | JS | 4.790 / 5.500 → 4.685 / 5.130 | -0.105 / -0.370 | 4.185 / 4.925 → 4.765 / 5.360 | +0.580 / +0.435 |
| Cubes 2000 | Rust | 4.875 / 5.265 → 4.840 / 5.380 | -0.035 / +0.115 | 4.975 / 5.590 → 4.780 / 5.325 | -0.195 / -0.265 |
| Shapes four | Native | 0.660 / 1.075 → 0.645 / 1.115 | -0.015 / +0.040 | 0.640 / 1.065 → 0.670 / 1.095 | +0.030 / +0.030 |
| Shapes four | JS | 1.835 / 2.135 → 1.860 / 2.155 | +0.025 / +0.020 | 1.890 / 2.155 → 1.835 / 2.110 | -0.055 / -0.045 |
| Shapes four | Rust | 1.825 / 2.120 → 1.775 / 2.105 | -0.050 / -0.015 | 1.865 / 2.165 → 1.790 / 2.100 | -0.075 / -0.065 |

- Aquarium 20K p50 improved by 2.050/2.070 ms for JS and 1.875/1.960 ms for Rust in AB/BA. Suzanne 3000 p50 improved by 0.820/0.485 ms for JS and 0.240/0.110 ms for Rust. Suzanne p95 also improved in both orders on both cores. The Task 148 Suzanne Rust slowdown did not recur.
- Animometer p50/p95 and both Refral Cube Map routes stayed within the corresponding reviewed noise envelopes for slowdowns. The v1 comparator asked for a focused timing repeat of Cubes 2000 JS p50 (+0.580 ms in BA versus −0.105 in AB) and the native Cube Map p50 sentinel (−0.035 ms in BA).
- All 24 cells passed work verification in all four campaigns (288 runs and 34,560 timed frames). The external scenes matched audited draw counts (20,000, 256, 610, 20,110 and 176 in table order). Three.js matched pose and primitive counts. All paired Refral rounds matched draws, passes, submits, copies and pipelines and had no GL, GPU or page errors. Bind-group and byte differences were expected consequences of paging.
- The unchanged comparator's capture flags were reviewed from decoded PNGs. Refral Cube Map used only the two historical variants, differing at (35,27) by RGB delta 7. The Rust AB round-2 candidate matched the exact Task 158 A2 round-2 capture though it was absent from that arm's immediate control. Native Aquarium 20K differed by at most three pixels per pair, maximum RGB delta 2 and no alpha change, including one previously unseen native-only variant in AB round 1. Both Refral Aquarium routes stayed exact with each other and their own controls. The known native Aquarium mismatches remain visual failures (9,098/7,760 pixels above delta 2). No threshold changed.

In the focused A1/B1/B2/A2 repeat, Cubes 2000 JS p50 changed −0.295/+0.140 ms and p95 changed −0.240/+0.170 ms. Native Cube Map p50 changed −0.015/−0.015 ms. Neither original flag reproduced. The repeat also showed an isolated Cubes Rust BA p50 of +0.135 ms (noise bound 0.125 ms), opposite its repeat AB of −0.305 ms and both original pairings. Cubes timing is order-sensitive here. No tested route showed a slowdown above its envelope in both orders.

## Stop-clock upload and reply audit

Two independent fresh pages per route ran 30 warmup frames and two ordinary frames before instrumenting one deterministic frame through `gl.flush()`. CPU timings from that session are not used. The per-frame counters below matched across both audit repetitions and the byte counts matched BrowserHost. All audited upload bytes were `GPUQueue.writeBuffer`; GPU-to-GPU copies are excluded. The Three.js audit frame is one fixed pose, so its upload values are not the 120-frame average.

| Scene / core | Draws | writeBuffer calls, A → B | Uploaded bytes, A → B | Wasm reply bytes, A → B |
| --- | ---: | ---: | ---: | ---: |
| animometer / js | 20,000 | 22 → 22 | 5,115,584 → 5,115,584 | – → – |
| animometer / rust | 20,000 | 22 → 22 | 5,115,584 → 5,115,584 | 2,730,424 → 2,730,424 |
| animometer-attrib-256 / js | 256 | 3 → 3 | 65,360 → 65,360 | – → – |
| animometer-attrib-256 / rust | 256 | 3 → 3 | 65,360 → 65,360 | 31,716 → 31,716 |
| aquarium / js | 610 | 16 → 16 | 332,848 → 188,896 | – → – |
| aquarium / rust | 610 | 16 → 16 | 332,848 → 189,152 | 290,068 → 233,968 |
| aquarium-20k / js | 20,110 | 54 → 35 | 10,310,768 → 5,179,680 | – → – |
| aquarium-20k / rust | 20,110 | 54 → 35 | 10,310,768 → 5,185,824 | 7,633,772 → 5,629,972 |
| cubemap / js | 176 | 24 → 25 | 133,392 → 133,152 | – → – |
| cubemap / rust | 176 | 24 → 25 | 133,392 → 133,152 | 113,520 → 113,520 |
| suzanne-3000 / js | 2,583 | 8 → 6 | 1,321,120 → 661,088 | – → – |
| suzanne-3000 / rust | 2,583 | 8 → 6 | 1,321,120 → 661,856 | 725,088 → 673,508 |
| interactive-cubes / js | 2,000 | 6 → 6 | 1,023,424 → 1,023,584 | – → – |
| interactive-cubes / rust | 2,000 | 6 → 6 | 1,023,424 → 1,023,584 | 721,848 → 721,848 |
| shapes-four / js | 369 | 257 → 258 | 196,880 → 166,816 | – → – |
| shapes-four / rust | 369 | 257 → 258 | 196,880 → 166,816 | 188,140 → 185,800 |

- Aquarium 20K saved 49.76% of upload bytes on JS and 49.70% on Rust, and dropped 19 uploads per frame on both. The audit went from 40 mixed arena pages to 20 vertex pages and one fragment page, with 14 other 32-byte writes unchanged. In the Rust audit, `createBuffer` fell from 52 to 33 and `createBindGroup` from 104 to 84. The 6,144-byte Rust/JS upload gap is consistent with drain boundaries requiring full fragment snapshots and re-staging.
- Rust Aquarium 20K replies saved 2,003,800 bytes/frame (26.25% of the whole reply stream). The full reply did not halve. Other record groups and vertex bytes remain, and every drain starts with a full draw. The audited Rust input stayed at 101,861 commands, 26 batches and 3,185,396 bytes, with no geometry buffer copies.
- Suzanne audited uploads fell by 49.96% (JS) and 49.90% (Rust) and two writes per frame. In the frozen 120-frame windows, mean host uploads were 1,329,670 → 665,363 B/frame on JS and 1,329,670 → 666,131 on Rust. Animometer kept its write count and bytes. Cube Map added one write while dropping 240 bytes. Cubes had unchanged write counts and 160 more bytes on both cores.


## Task 130 retention

Paired controls used clean archives with the corresponding releases. The probe retains both real byte views of every draw in one dense frame and both views of the first draw in each of 16 sparse frames. Every retained view remained intact after subsequent rendering. Backing counts each distinct ArrayBuffer once. The live probe sampled renderer-isolate backing every five frames over 120 frames, with GC outside that window and three fresh pages per build and scene. These are sampled isolate peaks, not process, GPU or total memory.

| Scene / core | Dense retained B, A → B | 16-frame sparse retained B, A → B | Sampled backing peak MiB, A → B |
| --- | ---: | ---: | ---: |
| suzanne-3000 / js | 589,824 → 528,384 | 1,048,576 → 1,052,672 | 15.54–16.22 → 13.99–14.50 |
| interactive-cubes / js | 589,824 → 589,824 | 1,048,576 → 1,048,576 | 19.01–19.51 → 18.90–21.65 |
| shapes-four / js | 131,072 → 131,072 | 1,048,576 → 1,048,576 | 11.90–12.15 → 12.14–12.22 |
| suzanne-3000 / rust | 723,408 → 671,948 | 3,199,936 → 2,972,416 | 16.41–17.43 → 14.36–14.93 |
| interactive-cubes / rust | 721,848 → 721,848 | 3,258,816 → 3,258,816 | 17.57–18.27 → 15.59–18.97 |
| shapes-four / rust | 188,140 → 185,800 | 3,011,284 → 2,973,784 | 12.13–12.48 → 12.38–12.70 |

Suzanne JS dense retention fell by one 64 KiB page minus the initial 4 KiB page. Its sparse probe pinned one additional initial 4 KiB backing. Rust Suzanne reduced both dense and sparse retention. Cubes retained snapshot backing was unchanged. Shapes isolate backing moved upward with split staging, consistent with keeping a vertex and a fragment page for a scene that can fit on one mixed page, while the maximum allowed retained arena backing did not increase.

## Mini receipts and handoff

The root is `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-166/`.

| Evidence | Paths under the receipt root |
| --- | --- |
| Exact runtime assets | `builds/{main,candidate}.json`, `builds/candidate.wasm`, `candidate-wasm.sha256`, `measured-candidate.sha` |
| Correctness | `fmt.log`, `build.log`, `check.log`, `ci-check.log`, `wasm-{new,main}.log`, `chrome-results.json`, `chrome.log`, `cts/` |
| Frozen raw frames, screenshots and environment | `{A1,B1,B2,A2}.path` locate each untouched campaign. `run-baselines.sh`, `AB-comparison.json` and `BA-comparison.json` use the unchanged Task 158 `noise-reviewed.json`. |
| Image/work review and focused guard repeat | `host-work.json`, `image-work-review.json`, `historical-image-matches.json`, `timing-repeat/`, `timing-repeat-comparison.json` |
| Untimed upload and memory probes | `audits/{A,B}/`, `memory-2026-12-05T04-08-59.390Z/memory.json`, `run-audits.py`, `run-retention.py` |
| Delivery | `delivery.json`, `current-head-checks.json`. The PR stays open for supervisor review. |
