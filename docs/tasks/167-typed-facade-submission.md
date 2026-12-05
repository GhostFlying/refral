# 167 Typed submission for common uniform setters and draws

Advance the facade, JS semantic core and Wasm TypeScript adapter together from clean main `61a69f2`. Depends on Tasks 162, 164, 165 and the Task 166 release. Own the four fixed signatures in core-api, the facade's program/interface dispatch and generation wiring, JS uniform packing and the Wasm FIFO writers, plus corresponding tests. No Rust source, ABI, compiler, host or support-profile changes.

1. Bind the selected core entries once per generation. Keep the live receiver lookup, arity checks, existing descriptors and prepared-realm adaptation. Preserve the generic path for callers and test doubles.
2. Borrow only a proven attached, fixed, nonshared three-element Float32Array. Recheck the view every call. JS consumes numeric values synchronously. Wasm reads raw words before reservation can drain or grow memory. All other inputs use the existing list conversion. Retain per-call wrapper branding and fresh uniform location wrappers.
3. Reuse canonical and structural JS handle resolution. Specialize successful single float vec3/mat3/mat4 writes. Keep generic validation, draw planning and same-value fragment versioning. No repeated-draw proof in this change.
4. Compare fixed and generic API calls and byte-for-byte FIFO output, including a full-queue drain with reentry. Run doctor, check, ci:check, actual release Wasm tests, targeted one-worker Chrome, and original uniforms/attribs/buffers/state CTS on both candidate and control. Run frozen A1/B1/B2/A2 on Chrome .108 under the shared GPU lock and compare against Task 158's reviewed noise, repeating timing flags. Keep exact logs and raw evidence under `artifacts/perf-investigation/task-167/`. Push one lowercase change and leave the passing PR open for coordinator review.

The [pinned specification map](../spec-map.md) and [drawing boundary](../adr/005-drawing-core-boundary.md) define the unchanged contract. Receiver branding precedes arity; wrapper validation precedes scalar/list conversion; all arguments convert left to right before checking loss or issuing GL errors. A forged or wrong-kind location throws TypeError; nullable null/undefined still converts the list or number and then does nothing. A genuine foreign or stale location is for the core to validate, including after reentrant relink or loss. WebIDL unsigned/signed 32-bit conversion, signed 64-bit offset conversion and unrestricted f32 conversion are unchanged. Uniform validation retains location/current executable rules, list length, type, transpose and sampler errors under WebGL and GLES 2.0.25 §2.10.4. All successful numeric fragment writes advance the saturation-safe version even if bytes are unchanged. Draw validation, submission order and immutable snapshots are unchanged.

## Implementation

- Prototype methods retain the existing descriptors and observable length, and are shared only by contexts using the same interface prototype. They use the actual argument count and the live receiver's dispatch and prepared-realm adapter. Restoration replaces the selected submission table along with the generic method table. The typed entries are bound once when their generation is built.
- The facade remembers storage eligibility, never values. For an existing fixed view the intrinsic length check detects detachment on every call. The JS core reads three numeric values before handle resolution, then validates the live program/location and writes to reflected stage offsets. The Wasm adapter reads three original words, including NaN payloads, before FIFO reservation can drain. It keeps both legacy and narrow scalar wire formats.
- Single nonarray float vec3, mat3 and mat4 bypass per-component stage dispatch. Mat3 skips the fourth word of each reflected 16-byte column. The existing array, boolean, integer, sampler and error paths remain. No repeated-draw validation proof was added.

## Verification

The Mini used locked Node 24.14.0, pnpm 10.12.3, Rust 1.94.1, Playwright 1.65.0 and headless Chrome 158.0.8127.108. Both arms used the Task 166 release Wasm SHA-256 `8ceedf72d36458454e40ca3931bf175c26833324ade8c29e006c4021a9354ab3` and the compiler Wasm SHA-256 `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14`. No Rust crates or wire formats changed.

| Check | Result | Receipt |
| --- | --- | --- |
| `pnpm run doctor` | Locked versions and installed Chrome verified. Prebuilt compiler reused. | `doctor.log`, `os.log`, `build-sha256.log` |
| `pnpm check` | 316 unit, 79 Node tooling, nine Python and 88 native Rust tests passed. | `check.log` |
| `pnpm ci:check` | Passed. | `ci-check.log` |
| `pnpm rust:test:wasm` | 93 passed against the pinned release. | `wasm.log` |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1 program-spec.spec.ts ordered-uniforms.spec.ts dual-core-drawing.spec.ts uniform-batching.spec.ts` | 46 passed. | `chrome.log`, `chrome-results.json` |
| One-worker headless Chrome suite | 246 passed. | `chrome-full.log`, `chrome-full-results.json` |
| Original CTS on `--backend all` | 68 per route, identical original results on A and B. Native had 9,292 passing assertions and each Refral route had 6,868. No failures, skips or assertion timeouts. | `cts-A/`, `cts-B/`, `cts-comparison.json` |

The exact original resize case passed 11 assertions per route on each arm (`cts-resize-comparison.json`). The directory selector was `^conformance/(uniforms/|attribs/|buffers/|state/)` at Khronos revision `39443210f7f81db4773eb104facadfb85d05dfa4`. The FIFO tests compare explicit wire words and typed/generic output on both scalar capabilities, including noncanonical NaNs, signed zero, a wide signed offset and mat3. A full-queue replay reenters, mutates and detaches the source, then grows memory before the borrowed vec3 is appended. The two new browser cases assert exact pixels and errors when conversion resizes, relinks, or loses the receiver's context, and use a saved method after restoration. JS tests also cover reconstructed, foreign, stale and current-deleted locations, reflection and same-value fragment writes.

## Frozen browser crossover

A was clean main `61a69f2884aaf52a3d6ae3f83d56c6d50d8d4a32`. B was the measured candidate `6e0abdab2bcaa938eff1e642efeb798504a57025`. The delivery amendment adds evidence only. The accepted sequence was A1, B1, B2, A2. An initial incomplete B1 of an earlier prototype revision was discarded before restarting B1. It is not part of the table.

The Apple M6 Mini ran macOS 27.2.1 (26B131, Darwin 27.2.0), with hardware ANGLE Metal on native and Apple `metal-3` WebGPU on JS and Rust (both non-fallback). Each arm ran `pnpm bench:baseline` under the shared Mini GPU lock with one worker and isolated headless Chrome profiles. Each of the eight scenes ran native, JS and Rust, with three fresh-page rounds of 30 warmups and 120 timed frames per cell. The table shows nearest-rank p50 / p95 pooled over 360 CPU samples per cell, in ms/frame. Each arm's raw environment and start/end timestamps are in the receipts.

The clock includes the scene's CPU work, input preparation and copies, GL semantic work, and shared host CPU encoding and submission through `gl.flush()`. It excludes startup, rAF pacing, GPU completion, image capture and audit. Timer steps were 0.005–0.015 ms externally and 0.005 ms for Three.js. GPU duration was not measured. Negative deltas favor B.

| Scene / route | A1 | B1 | B2 | A2 | B1 − A1 | B2 − A2 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| animometer/native | 2.905 / 3.560 | 2.870 / 3.310 | 2.885 / 3.360 | 2.875 / 3.230 | -0.035 / -0.250 | +0.010 / +0.130 |
| animometer/js | 9.050 / 9.255 | 7.215 / 7.375 | 7.265 / 7.460 | 9.200 / 9.390 | -1.835 / -1.880 | -1.935 / -1.930 |
| animometer/rust | 12.495 / 14.395 | 11.130 / 12.935 | 11.155 / 11.965 | 12.665 / 14.455 | -1.365 / -1.460 | -1.510 / -2.490 |
| animometer-attrib-256/native | 0.060 / 0.080 | 0.065 / 0.085 | 0.060 / 0.080 | 0.065 / 0.080 | +0.005 / +0.005 | -0.005 / 0.000 |
| animometer-attrib-256/js | 0.870 / 1.020 | 0.840 / 0.995 | 0.825 / 0.975 | 0.895 / 1.105 | -0.030 / -0.025 | -0.070 / -0.130 |
| animometer-attrib-256/rust | 1.085 / 1.310 | 1.070 / 1.325 | 1.095 / 1.320 | 1.155 / 1.365 | -0.015 / +0.015 | -0.060 / -0.045 |
| aquarium/native | 1.400 / 1.590 | 1.425 / 1.675 | 1.480 / 1.750 | 1.415 / 1.600 | +0.025 / +0.085 | +0.065 / +0.150 |
| aquarium/js | 3.545 / 4.375 | 3.325 / 3.940 | 3.565 / 4.405 | 3.595 / 4.515 | -0.220 / -0.435 | -0.030 / -0.110 |
| aquarium/rust | 3.905 / 4.680 | 3.870 / 4.565 | 3.835 / 4.605 | 3.745 / 4.530 | -0.035 / -0.115 | +0.090 / +0.075 |
| aquarium-20k/native | 3.715 / 3.945 | 3.680 / 3.920 | 3.740 / 3.955 | 3.635 / 3.925 | -0.035 / -0.025 | +0.105 / +0.030 |
| aquarium-20k/js | 12.690 / 13.260 | 10.120 / 10.640 | 10.120 / 10.625 | 12.770 / 13.255 | -2.570 / -2.620 | -2.650 / -2.630 |
| aquarium-20k/rust | 17.220 / 18.670 | 14.945 / 16.635 | 14.945 / 16.450 | 17.280 / 18.640 | -2.275 / -2.035 | -2.335 / -2.190 |
| cubemap/native | 0.675 / 0.840 | 0.650 / 0.775 | 0.660 / 0.835 | 0.670 / 0.830 | -0.025 / -0.065 | -0.010 / +0.005 |
| cubemap/js | 2.815 / 3.670 | 2.760 / 3.755 | 2.525 / 3.565 | 2.745 / 3.720 | -0.055 / +0.085 | -0.220 / -0.155 |
| cubemap/rust | 3.155 / 4.010 | 2.820 / 4.000 | 3.005 / 3.900 | 3.010 / 4.100 | -0.335 / -0.010 | -0.005 / -0.200 |
| suzanne-3000/native | 2.180 / 3.125 | 2.135 / 2.870 | 2.185 / 2.990 | 2.445 / 3.425 | -0.045 / -0.255 | -0.260 / -0.435 |
| suzanne-3000/js | 3.455 / 4.225 | 2.925 / 3.730 | 2.865 / 3.425 | 3.005 / 3.895 | -0.530 / -0.495 | -0.140 / -0.470 |
| suzanne-3000/rust | 4.170 / 4.755 | 4.050 / 4.515 | 3.905 / 4.520 | 4.100 / 4.525 | -0.120 / -0.240 | -0.195 / -0.005 |
| interactive-cubes/native | 3.245 / 5.995 | 2.900 / 5.875 | 3.105 / 5.660 | 2.690 / 5.495 | -0.345 / -0.120 | +0.415 / +0.165 |
| interactive-cubes/js | 4.805 / 5.540 | 4.195 / 5.005 | 4.430 / 5.070 | 4.810 / 5.480 | -0.610 / -0.535 | -0.380 / -0.410 |
| interactive-cubes/rust | 4.765 / 5.360 | 4.795 / 5.200 | 4.470 / 5.315 | 4.855 / 5.180 | +0.030 / -0.160 | -0.385 / +0.135 |
| shapes-four/native | 0.670 / 1.120 | 0.645 / 1.145 | 0.690 / 1.170 | 0.645 / 1.035 | -0.025 / +0.025 | +0.045 / +0.135 |
| shapes-four/js | 1.800 / 2.095 | 1.730 / 1.995 | 1.730 / 2.030 | 1.840 / 2.140 | -0.070 / -0.100 | -0.110 / -0.110 |
| shapes-four/rust | 1.815 / 2.125 | 1.780 / 2.080 | 1.770 / 2.085 | 1.800 / 2.140 | -0.035 / -0.045 | -0.030 / -0.055 |

- Animometer 20K p50 improved by 20–21% on JS and 11–12% on Rust. Aquarium 20K p50 improved by 20–21% on JS and 13–14% on Rust. Both scenes also improved at p95 on both cores in both orders. Suzanne JS p95 improved by 0.495 and 0.470 ms/frame in AB and BA.
- The unchanged comparator verified 24 cells in each arm, or 288 rounds and 34,560 timed frames. External draw counts were 20,000, 256, 610, 20,110 and 176. The Three.js routes matched pose and primitive counts. No timing flag crossed the comparator's reviewed noise and paired-direction rule, so no timing rerun was required. Both comparisons use Task 158's `noise-reviewed.json`.
- The only unrecognized same-route image flags were native Aquarium 20K (one AB round and three BA rounds). Decoded RGBA pairs differed by at most two pixels, with a maximum channel delta of one and unchanged alpha. Every candidate native variant matched an exact historical capture. Refral Aquarium remained byte-exact to its own control and between cores. The pre-existing Aquarium native-vs-Refral difference stayed at 9,098 pixels above delta two in Aquarium 500 and 7,760 in Aquarium 20K. The only other changed Refral captures were the two reviewed Cube Map variants, which differ at pixel (35,27) by at most seven in RGB. No comparator or image threshold was changed.

## CPU-only ablation

An isolated Chrome page alternated four facade variants over 16 measured repetitions per workload, after 12 warmups. Each sample ran 20,000 iterations and included input mutation and a recording mock call, with no GL/GPU work. For scalars the loop sent six setters and one draw per iteration. For vec3 it sent two setters using mutable fixed Float32Arrays and one draw. The tuple variant retained the fixed prototype handler and routed normalized values through `invoke`. The copy variant added an owned Float32Array snapshot after the same eligibility check. A separate sample disabled the JS matrix fast branch while retaining the same context, query storage, and two reflected stages. Matrix samples ran 20,000 setters.

| Workload | Variant A p50 / p95 | Variant B p50 / p95 |
| --- | ---: | ---: |
| Scalar, normalized tuple vs typed | 2.340 / 2.375 | 2.340 / 2.405 |
| Reused vec3, normalized tuple vs typed with no copy in either | 1.160 / 1.175 | 1.150 / 1.170 |
| Reused vec3, typed with copy vs typed borrowing | 1.935 / 1.980 | 1.150 / 1.170 |
| Reused vec3, tuple with copy vs tuple borrowing | 1.920 / 1.985 | 1.160 / 1.175 |
| Mat3, generic vs three padded columns | 0.920 / 0.940 | 0.385 / 0.395 |
| Mat4, generic vs contiguous | 1.560 / 1.570 | 0.505 / 0.525 |

These are ms per CPU sample, not GPU or frame times. The copy and matrix savings are visible in isolation. Dispatch differences in the tiny mock are near zero and cannot apportion the application-level improvement. The uninstrumented Animometer comparison is the evidence for the full scalar and draw submission change.

## Untimed GPU and FIFO equivalence

Two fresh pages per scene and Refral route used 30 warmup frames and two ordinary frames before recording one deterministic frame through `gl.flush()`. The 32 A/B frame pairs matched public GL call counts, host draws and passes, GPU calls and bind-group slots, writeBuffer size histograms, uploaded bytes, and FIFO command and byte counts. This is a usage audit, not timing evidence.

| Scene / route | Draws | uniform1f | uniform3fv | writeBuffer calls / bytes | FIFO input / reply bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Animometer 20K / JS | 20,000 | 120,000 | 0 | 22 / 5,115,584 | – |
| Animometer 20K / Rust | 20,000 | 120,000 | 0 | 22 / 5,115,584 | 3,600,036 / 2,730,424 |
| Aquarium 20K / JS | 20,110 | 40,221 | 40,042 | 35 / 5,179,680 | – |
| Aquarium 20K / Rust | 20,110 | 40,221 | 40,042 | 35 / 5,185,824 | 3,185,396 / 5,629,972 |

SHA-256 of every FIFO input and reply batch matched on the six non-Aquarium Rust scenes. Raw Aquarium hashes varied. A focused raw replay compared each opcode, record length and payload after a bijective renumbering limited to decoded logical slots and artifact IDs. Every other byte matched, including uniform words and draw arguments. A fresh clean-main vs clean-main control reproduced buffer/texture slot variation, which is consistent with independent asynchronous fixture loading. The raw data, slot-only comparisons, and the fixed-handle unit byte assertions are kept separately. No ID, opcode or payload rule changed.

## Mini receipts and delivery

Receipt root is `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-167/`.

| Evidence | Paths under the receipt root |
| --- | --- |
| Exact commands and builds | `env.sh`, `build-sha256.log`, `measured-candidate.sha`, `measured-runtime.patch`, `run-browser-checks.py` |
| Frozen uninstrumented campaign | `run-baselines.sh`, `baselines.log`, `{A1,B1,B2,A2}.log` and `.path` for the original environments, frames and PNGs. `B1-interrupted.log` is excluded. |
| Timing and image comparisons | `AB-comparison.json`, `BA-comparison.json`, `ABBA-table.md`, `benchmark-environment.json`, `repeat-cells.json`, `image-work-review.json`, `historical-image-matches.json` |
| CPU ablation | `run-ablation.py`, `ablation.mjs`, `ablation.json` |
| Untimed audit | `run-audits.py`, `audits/{A,B}/`, `audit-comparison.json`, `raw-audit/{A,B,A2}/`, `inspect-wire.py`, `inspect-wire.log` |
| PR and exact current-head CI outcome | `delivery.json`, `required-check.log`, `current-head-checks.json` |

[PR #149](https://github.com/GhostFlying/refral/pull/149) targets `main` from `p/luchengxuan/typed-facade-submission`. The PR stays open and unmerged for coordinator review. The [PR checks](https://github.com/GhostFlying/refral/pull/149/checks) and the receipt identify the required result for the delivered commit.
