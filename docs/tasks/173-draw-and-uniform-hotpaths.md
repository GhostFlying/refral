# Task 173 · Reuse successful JS draws and reduce hot uniform submission cost

Started from main `2c806f8` after [Task 172](172-ordinary-draw-reuse.md). This task owns the JS semantic context and draw tests, the facade interfaces/program submission and tests, and a reversible Rust core plus batch-writer experiment. The host, ABI, opcodes, kind-6 replies and surface getter contract stay unchanged.

## Plan and semantic constraints

1. Preserve the release Wasm before a build. Trial per-location Rust descriptors against same-binary controls on six alternating scalars and alternating vec3/scalar; promote only with both isolated and browser evidence.
2. Capture one successful emitting default-target triangle validation proof per JS context. Match arguments, validation state and versioned descriptors. Observe both live dimensions in order, and guard reentry before using or publishing a proof. Capture uniform bytes anew for each draw.
3. Remove escaping arguments objects and bound core calls from the facade's fixed signatures. Check a little-endian direct scalar write while preserving bit and snapshot behavior.
4. Run deterministic checks, actual Wasm, targeted and full Chrome, pinned original CTS on main and candidate, off-clock mechanism audit, and the frozen A1/B1/B2/A2 Chrome hardware crossover. Repeat crossed flags. Deliver an unmerged PR with current-head `ci/required`.

The [specification map](../spec-map.md) anchors the WebGL1 draw operations, GLES 2.0.25 §§2.7 and 2.10.4, pinned WebIDL conversions, and original buffer, uniform and resize assertions. Preserve existing error precedence: mode, first/count, index type/offset/buffer, current link, all enabled slots, sampler conflicts, target completeness, stencil restrictions, index/vertex bounds, feedback, and non-emitting work. Null location does not suppress conversion of later arguments. Preserve signed zero, quiet NaN payload behavior, uniform array stride, and same-value fragment writes. See [drawing ownership](../adr/005-drawing-core-boundary.md), [resource versions](../adr/006-resource-execution.md), [triangle/vertex rules](../adr/011-vertex-input-and-topology.md) and [validated Rust replies](../adr/015-validated-rust-draw-runs.md).

## Acceptance

`pnpm run doctor`, `pnpm check`, `pnpm ci:check`, `pnpm rust:test:wasm` (and separate candidate and control runs if Rust changes), followed by the six targeted Chrome specs, one-worker full Chrome, affected original CTS, and the frozen benchmark with the reviewed Chrome .108 noise calibration. Receipts live under ignored `artifacts/perf-investigation/task-173/`.

## Implementation

- The JS core admits only default-target canonical TRIANGLES with at least one complete primitive and proven drawable area. A single proof keeps the exact array/index operands and versioned geometry and sampling descriptors. It certifies program/executable/link generation, VAO and geometry revision, EBO object and execution version, index extension state, raster snapshot, texture revision, and semantic default target identity and stencil applicability. A cached element offset/count/type defines the exact validated byte range. Saturated revisions cannot arm a proof or reuse the older geometry/texture plans.
- Both surface getters still run, once and in order, at the original boundary between prefix and suffix validation. If either getter reenters or changes validation state, reuse of the suffix is disallowed. The fallback preserves the prefix observed before the getters, so it neither reads them twice nor moves a later error ahead of them. Nested draws and errors cannot arm a proof on behalf of the outer draw. The core still calls the host at the normal draw boundary, including for host-clipped viewport draws, and takes fresh V and versioned F snapshots. Physical equal-size republish or default attachment replacement remains a host observation, not something inferred from the semantic target ID.
- The facade's generic dispatch alone collects excess arguments. Branded fixed methods keep their public identity, length, descriptors, receiver checks, arity, and result adaptation, and invoke the typed method on the core instead of a bound function. Left-to-right WebIDL conversion and the intrinsic vec3 view checks are unchanged. The little-endian JS scalar path writes query values and a single aligned reflected stage via Float32Array, including array stride. Other layouts fall back to the prior writer.
- Rust locations carry optional validated float write offsets into the current executable's query data and reflected stages. No reference into a relocatable buffer is retained. The exact typed scalar and three-word FIFO shapes use them only after checking loss, context, slot generation, program and link generation. The old writer remains authoritative for all other shapes. Fixed writes keep little-endian words, signed zero, quiet NaN payloads, stride, padding, and same-value fragment version advances. No Wasm exports, opcodes, decoder framing or kind-6 replies change.

## Rust promotion trial

The ignored experiment used one locked release trial Wasm with a runtime on/off switch. The production Wasm has no switch. The Node replay timed 20,000 draws per trace, with 30 warmup and 100 sampled cycles, two on and off measurements each cycle and one preserved-release measurement. It included copies of pre-normalized packets into the Wasm input arena, FIFO processing, and owned reply copies. Input construction, descriptor setup, hashing, facade, browser and GPU work were excluded. Same-packet reply digests and getUniform words matched on, off and the preserved release. See `rust-write-trial.patch`, `rust-write-trial.mjs` and `rust-write-trial.json`.

| Pre-normalized trace | Trial off p50 / p95 ms | Trial on p50 / p95 ms | Preserved release p50 / p95 ms | Input / reply bytes | Drains |
| --- | ---: | ---: | ---: | ---: | ---: |
| Six alternating scalar locations | 2.250 / 2.425 | 1.018 / 1.035 | 2.126 / 2.218 | 3,600,000 / 1,928,960 | 28 |
| Two vec3 and two scalar locations, alternating | 4.316 / 4.623 | 3.068 / 3.127 | 4.193 / 4.590 | 3,120,000 / 3,364,896 | 24 |

The separate Chrome isolation used the same trial binary in off1/on1/on2/off2 order and the two original steady scenes on the actual Rust route. It used three fresh pages per arm and scene, 30 warmup and 120 timed frames each. Only the switch changed. Common wrapper hooks collect nothing during the timed frames. Pooled nearest-rank CPU ms/frame, through explicit flush:

| Scene | Off1 p50 / p95 | On1 p50 / p95 | On2 p50 / p95 | Off2 p50 / p95 |
| --- | ---: | ---: | ---: | ---: |
| Animometer 20K | 6.255 / 7.090 | 6.175 / 6.910 | 6.110 / 6.580 | 6.245 / 7.435 |
| Aquarium 20K | 8.575 / 9.110 | 7.430 / 7.955 | 7.495 / 8.495 | 8.665 / 9.185 |

Both pairs improved, most clearly in Aquarium. Animometer's real-input and reply hashes were also exact across all trial arms. Aquarium's independent page starts varied actual input words before they reached Wasm in both on and off modes. Compare byte counts, operation counts and pixels there, and use the identical-input mixed Node trace for exact replies. Trial and final acceptance stay distinct. See `trial-off1/`, `trial-on1/`, `trial-on2/`, `trial-off2/`.

## Correctness receipts

All receipt paths are relative to ignored `artifacts/perf-investigation/task-173/`. Clean main is `2c806f8da97433559c1548045edccb622160b0d0`. The measured runtime and tests are `db4adaea3d68ec90242163a487ddca367d6d2d9c`. Final delivery appends the evidence without changing runtime or fixtures. The control binary was copied and hashed before building in the experiment or task tree. The primary checkout's release Wasm is unmodified.

| Artifact | SHA-256 |
| --- | --- |
| Control and untouched primary release | `b843ee3788c0c5fc83f593b16e99d4964f845b35d6becdb239c7a9da35e31ab2` |
| Production candidate | `cc341bfef014e525e2d0766da3f24eb142f1a793cfb2b282fcb861ab836214c0` |
| Same-binary Rust trial, not shipped | `ec2d596791b031a43e19dbb587f5ae95ee800a56aa394d30aeda7903d17ade1a` |
| Pinned compiler, both arms | `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14` |

The JS table checks repeat hits and falls through around inactive enabled slots, exact array/index bounds, missing and replaced storage, VAO and extension switches, stale/failed links, stencil, sampler conflict, framebuffer feedback, lost context, no-op and clipping, NaN/fractional inputs and saturated revisions. Getter and host reentry tests distinguish the validation prefix, live reads, equal-size target replacement, synchronous exception propagation, and retained draw/uniform snapshots. Facade cases cover receiver, true arity, generic excess arguments, null/throwing conversion, borrowing/restoration, foreign wrappers, reentry and exact detachment checks. Rust alternates six scalar locations and two strided vec3 elements, cross-checks generic reads and bytes, and asserts error and fragment-version changes through loss and relink.

| Command | Result | Receipt |
| --- | --- | --- |
| `pnpm run doctor` | Locked Mini toolchain and Chrome 158.0.8127.108. Shared pinned compiler reused. | `doctor.log` |
| `cargo fmt --check`, `pnpm rust:build` | Passed. Candidate release Wasm is 394,079 bytes. | `rust-fmt.log`, `rust-build.log`, `wasm-sha256.txt` |
| `pnpm rust:test:wasm` with the candidate and with `REFRAL_WASM_TEST_PATH` targeting preserved `CONTROL_WASM` | 109 passed on each binary. | `wasm-candidate.log`, `wasm-control.log` |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1 ordered-uniforms.spec.ts uniform-batching.spec.ts canvas-resize.spec.ts canvas-publication.spec.ts lifecycle.spec.ts draw-run-fusion.spec.ts` | 31 passed. | `chrome-targeted.log`, `chrome-targeted-results.json` |
| `pnpm check` | Passed TypeScript, 429 CPU tests, tooling, Rust formatting/Clippy, 78 native core tests, 14 native transport tests and support metadata. | `check-final.log` |
| `pnpm ci:check` | Passed repository policy, link and support checks. | `ci-check-final.log` |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1` | 262 passed. | `chrome-full.log`, `chrome-full-results.json` |
| Wasm export/protocol comparison | Exact exports, ABI 7, resource 8, batch 1, existing numeric opcodes and validated-run capability. | `wasm-exports.json` |

### Original CTS

Ran the unchanged WebGL 1.0.4 source at `39443210f7f81db4773eb104facadfb85d05dfa4` via `pnpm conformance:run --backend all` with the original buffers, uniforms, rendering/draw, explicit drawArrays/drawElements error and render-after-resize selectors recorded in `run-cts.py`. Clean main and candidate have the same results and individual assertions in all 318 route-file comparisons. Only wall duration is omitted.

| Route | Files passing / failing in both | Assertions passing / failing in both |
| --- | ---: | ---: |
| Native | 106 / 0 | 9,562 / 0 |
| JS | 105 / 1 | 7,213 / 1 |
| Rust | 105 / 1 | 7,213 / 1 |

The identical existing failure on both Refral routes is the original `conformance/rendering/clear-default-framebuffer-with-scissor-test.html`. The explicit original `conformance/canvas/render-after-resize-test.html` passed on all three routes. Receipts: `cts-{a,b}/`, `cts-comparison.json`. An initial control launch lacked the ignored `third_party/cts` link and did not initialize. It was stopped and rerun with the pinned source before comparing results.

## Frozen 24-cell hardware crossover

Ran `pnpm bench:baseline` under the shared Mini GPU lock in A1/B1/B2/A2 order. Each arm used Mac18,5 Apple M6, Darwin 27.2.0, Chrome 158.0.8127.108, Playwright 1.65.0, Node 24.14.0, pnpm 10.12.3, and Rust 1.94.1. Refral ran on the hardware Apple Metal 3 WebGPU adapter. Native Chrome used ANGLE Metal. The suite used one worker, isolated headless Chrome profiles, three fresh pages per cell, 30 warmup and 120 timed frames per page. External logical draw counts per frame were 20,000 Animometer, 256 Attrib, 610 Aquarium 500, 20,110 Aquarium 20K, and 176 Cubemap. Three.js per-pose draw and primitive signatures are retained in the raw rows. Driver caches were unmanaged.

Numbers are pooled nearest-rank **CPU ms/frame p50 / p95** for 34,560 timed frames. They include original scene preparation, WebIDL conversion, input and transport copies, validation, and the shared host's encoding and submission through explicit flush. They exclude startup, screenshot capture, rAF pacing, GPU completion and off-clock audit work. External clock quanta were 0.005–0.015 ms and Three.js samples used 0.005 ms. Refral timestamp queries were unavailable. No GPU duration or FPS claim is made. Raw measurements and screenshots are in `a1/`, `b1/`, `b2/`, and `a2/`.

| Scene / route | A1 | B1 | B2 | A2 | B1 − A1 | B2 − A2 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| animometer/native | 2.920 / 3.635 | 2.915 / 3.640 | 2.905 / 3.620 | 2.880 / 3.185 | -0.005 / +0.005 | +0.025 / +0.435 |
| animometer/js | 6.155 / 6.560 | 6.070 / 6.380 | 6.100 / 6.470 | 6.190 / 6.545 | -0.085 / -0.180 | -0.090 / -0.075 |
| animometer/rust | 6.100 / 6.400 | 6.135 / 6.510 | 6.155 / 6.710 | 6.165 / 6.485 | +0.035 / +0.110 | -0.010 / +0.225 |
| animometer-attrib-256/native | 0.065 / 0.080 | 0.060 / 0.085 | 0.060 / 0.080 | 0.065 / 0.085 | -0.005 / +0.005 | -0.005 / -0.005 |
| animometer-attrib-256/js | 0.485 / 0.615 | 0.515 / 0.650 | 0.535 / 0.665 | 0.500 / 0.645 | +0.030 / +0.035 | +0.035 / +0.020 |
| animometer-attrib-256/rust | 0.830 / 1.015 | 0.805 / 1.010 | 0.800 / 0.990 | 0.830 / 1.040 | -0.025 / -0.005 | -0.030 / -0.050 |
| aquarium/native | 1.420 / 1.620 | 1.385 / 1.570 | 1.410 / 1.580 | 1.495 / 1.775 | -0.035 / -0.050 | -0.085 / -0.195 |
| aquarium/js | 3.465 / 4.520 | 3.360 / 4.455 | 3.255 / 4.135 | 3.440 / 4.300 | -0.105 / -0.065 | -0.185 / -0.165 |
| aquarium/rust | 3.625 / 4.345 | 3.685 / 4.675 | 3.780 / 4.460 | 3.765 / 4.535 | +0.060 / +0.330 | +0.015 / -0.075 |
| aquarium-20k/native | 3.735 / 3.960 | 3.720 / 3.955 | 3.710 / 3.945 | 3.730 / 3.965 | -0.015 / -0.005 | -0.020 / -0.020 |
| aquarium-20k/js | 7.420 / 7.600 | 7.120 / 7.325 | 7.105 / 7.310 | 7.395 / 7.665 | -0.300 / -0.275 | -0.290 / -0.355 |
| aquarium-20k/rust | 8.450 / 9.015 | 7.790 / 8.235 | 7.715 / 8.290 | 8.505 / 8.910 | -0.660 / -0.780 | -0.790 / -0.620 |
| cubemap/native | 0.655 / 0.780 | 0.635 / 0.765 | 0.640 / 0.775 | 0.670 / 0.810 | -0.020 / -0.015 | -0.030 / -0.035 |
| cubemap/js | 2.780 / 3.665 | 2.745 / 3.725 | 2.320 / 3.555 | 2.480 / 3.635 | -0.035 / +0.060 | -0.160 / -0.080 |
| cubemap/rust | 2.840 / 3.835 | 2.890 / 3.835 | 2.830 / 3.740 | 3.140 / 4.050 | +0.050 / +0.000 | -0.310 / -0.310 |
| suzanne-3000/native | 2.110 / 2.400 | 2.440 / 3.590 | 2.180 / 2.970 | 2.405 / 3.345 | +0.330 / +1.190 | -0.225 / -0.375 |
| suzanne-3000/js | 3.125 / 3.530 | 3.060 / 3.455 | 2.905 / 3.365 | 3.000 / 3.280 | -0.065 / -0.075 | -0.095 / +0.085 |
| suzanne-3000/rust | 3.060 / 3.590 | 3.300 / 3.850 | 3.005 / 3.400 | 3.290 / 3.820 | +0.240 / +0.260 | -0.285 / -0.420 |
| interactive-cubes/native | 3.730 / 5.900 | 2.905 / 5.640 | 3.160 / 5.395 | 4.350 / 5.860 | -0.825 / -0.260 | -1.190 / -0.465 |
| interactive-cubes/js | 3.990 / 4.825 | 4.250 / 4.900 | 4.485 / 5.345 | 4.045 / 4.950 | +0.260 / +0.075 | +0.440 / +0.395 |
| interactive-cubes/rust | 4.745 / 5.250 | 4.735 / 5.320 | 4.710 / 5.180 | 4.750 / 5.330 | -0.010 / +0.070 | -0.040 / -0.150 |
| shapes-four/native | 0.630 / 1.100 | 0.670 / 1.140 | 0.655 / 1.080 | 0.645 / 1.100 | +0.040 / +0.040 | +0.010 / -0.020 |
| shapes-four/js | 1.600 / 1.950 | 1.575 / 1.975 | 1.600 / 1.925 | 1.535 / 1.905 | -0.025 / +0.025 | +0.065 / +0.020 |
| shapes-four/rust | 1.645 / 1.955 | 1.640 / 1.950 | 1.650 / 1.965 | 1.645 / 1.900 | -0.005 / -0.005 | +0.005 / +0.065 |

Aquarium 20K improved p50 by 0.290–0.300 ms on JS and 0.660–0.790 ms on Rust in the two pairs (about 4% and 8–9%). Animometer JS p50 improved by 0.085–0.090 ms. Animometer Rust was flat at p50 in the full crossover despite the positive isolated Rust trial. Attrib-256 JS p50 was 0.030–0.035 ms slower in the two pairs, below the calibrated timing flag threshold. Its off-clock proof count is reported separately.

`node tools/browser-baseline-report.mjs` compared B1 against A1 and B2 against A2 using `chrome-108-baseline/noise-reviewed.json`. Of the 144 same-route capture pairs, 135 were byte-exact. Five native Aquarium 20K pairs differed at one to four pixels, by at most two channel levels. The other four differences were the known CubeMap one-pixel alternate at (35, 27), switching between RGBA (38, 40, 39, 255) and (45, 46, 45, 255). Both alternates occur independently in the clean controls. Refral routes agreed on Aquarium and retained its existing difference against native. Work signatures, adapter identities, GL errors and native image comparisons passed throughout. See `b{1,2}-vs-a{1,2}.json`, `image-review.json`, and `timer-resolution.json`.

### Crossed timing flags

The B3/A3 repeat included all three flagged scenes and all routes. Aquarium 500/Rust p95 was +0.330 ms in B1/A1 and 0.000 ms in the repeat. Suzanne 3000/Rust p50 was +0.240 ms in B1/A1 and +0.035 ms in the repeat. Neither repeated its flag. Interactive Cubes had a much wider control distribution. The first repeat kept the JS p50 flag and added a Rust p50 flag, while both Refral p95 values improved by more than 1 ms in that pair. Follow-up narrow arms used A4/B4/B5/A5 order and the same stock workload, all routes and calibrated metric.

| Flagged route | B3 − A3 p50 / p95 | B4 − A4 p50 / p95 | B5 − A5 p50 / p95 |
| --- | ---: | ---: | ---: |
| Aquarium 500/Rust | −0.010 / 0.000 | — | — |
| Suzanne 3000/Rust | +0.035 / −1.890 | — | — |
| Interactive Cubes/JS | +0.445 / −1.805 | −0.545 / −0.130 | +0.130 / +0.155 |
| Interactive Cubes/Rust | +0.235 / −1.495 | −0.310 / −0.755 | −0.125 / −0.040 |
| Interactive Cubes/native (drift sentinel) | −0.495 / −0.445 | −0.985 / −0.220 | +0.485 / +0.430 |

No narrow pair crossed a timing flag, and all 45 same-route repeat captures were exact. The JS Interactive Cubes p50 effect changed sign and falls below the noise guard on the final pair. No gain or stable regression is attributed to this scene. To check attribution independently, four fresh Chrome JS pages per variant interleaved the candidate, restored draw body, restored facade, both restored, and a no-rest fallback trial. Pooled medians were 4.595, 4.575, 4.655, 4.545 and 4.560 ms respectively. Images and work were exact. Neither isolated mechanism reproduced the large initial crossover gap, and the small no-rest trial was not promoted. See `repeat-comparison.json`, `repeat-{a,b}{3,4,5}.log` and `interactive-isolation/summary.json`.

## Off-clock hit and work audit

Used the same hardware Chrome route and a separate deterministic pose after 30 warmup frames and 120 setup samples. Counters and wire copies were enabled for the final frame only. The audited timings were not used in the baseline. All counts below are per frame. Fractions are hits over logical calls, not time saved.

| Workload | JS arrays hits / calls | JS elements hits / calls | JS physical / fused | Rust physical / fused |
| --- | ---: | ---: | ---: | ---: |
| Animometer 20K | 20,000 / 20,000 | — | 4 / 19,999 | 30 / 20,000 |
| Animometer Attrib-256 | 0 / 256 | — | 256 / 0 | 256 / 0 |
| Aquarium 500 | — | 499 / 610 | 610 / 0 | 610 / 0 |
| Aquarium 20K | — | 19,999 / 20,110 | 215 / 19,912 | 155 / 19,996 |
| Cubemap | — | 20 / 176 | 176 / 0 | 176 / 0 |

Logical, physical and fused draw counts and host V/F staging byte counts were identical to main on each route. The Cubemap JS screenshot changed only at the previously identified alternate pixel. Other same-route audit screenshots were exact. The separate last-pose Three.js probe counted 2,000/2,000 indexed hits for Interactive Cubes, 2,621/2,621 for Suzanne, and 0/369 total for Shapes Four. No proof was instrumented inside the frozen benchmark.

| Rust workload | Drains | Input / reply bytes, both builds | Exact input and reply SHA-256 |
| --- | ---: | ---: | --- |
| Animometer 20K | 28 | 3,600,036 / 653,672 | Yes |
| Animometer Attrib-256 | 1 | 9,276 / 31,716 | Yes |
| Aquarium 500 | 3 | 143,396 / 195,212 | Independent page input words vary |
| Aquarium 20K | 26 | 3,185,396 / 4,033,424 | Independent page input words vary |
| Cubemap | 2 | 73,252 / 113,520 | Yes |

All browser packet lengths and headers matched. In both Aquarium workloads the independent pages already had different input hashes while using the same binary, so those reply hashes are not a byte-for-byte equivalence check. The same-input Node replays above compared exact complete concatenated reply bytes by digest and matched query results and errors. Rerunning those two traces against the shipping candidate and preserved release also matched exactly. Shipping candidate versus release p50 was 1.361 versus 2.139 ms on six scalar locations and 3.361 versus 4.329 ms on the four mixed locations. This replay includes input arena and reply ownership copies, not facade, host or GPU time.

An ignored, separately metered Rust trial counted 120,000 scalar and zero vec3 dispatch hits in Animometer 20K, and 40,221 scalar and 40,042 fixed-vec3 hits in Aquarium 20K, with no GL errors. The meter and trial toggle were not shipped. See `audit-{a,b}/`, `audit-comparison.json`, `audit-three-b/`, `audit-synthetic-final.log`, `trial-meter-on/`, and `rust-trial-sha256.txt`.

## Handoff

The PR is for coordinator review and rebase-merge. Delivery records the PR URL, current head and the required check in `delivery.json` under the ignored receipt directory. No merge or auto-merge is requested.
