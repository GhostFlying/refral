# 165 Rust FIFO, draw planning, and reply decoding fast paths

## Scope and plan

Advance only the Rust semantic core, Rust/Wasm transport, TypeScript Wasm adapter, and their regressions on main `5df3c99`. Preserve ABI 7, resource protocol 8, batch protocol 1, and exact RFD8 records. The JS core, facade, and BrowserHost are controls. Dependencies are [Task 163](163-host-pass-and-prefix-reuse.md), [Task 164](164-js-draw-plan-and-uniform-fastpath.md), the symbolized round-three Mini profiles, and the pinned compiler and fixtures.

1. Own `packages/core-wasm/src/{render,batch}.ts` and adapter tests for hot FIFO encoding and drain-local reply decoding.
2. Own `crates/wasm/src/render/{batch.rs,../render.rs}` for checked fixed-offset dispatch and compact reply publication.
3. Own `crates/core` and native tests for link-time uniform descriptors and cached geometry proofs, with validation at the existing draw steps.
4. Build in the task worktree and run `cargo fmt --check`, `pnpm check`, `pnpm ci:check`, `pnpm rust:test:wasm` for both releases, one-worker headless Chrome and the selected three-backend original CTS.
5. Run all 24 [frozen v1 cells](139-browser-performance-baseline.md) in A1/B1/B2/A2 order against the [reviewed Chrome .108 bounds](158-chrome-108-baseline.md#capture-review). Record timing, exact Wasm, work, and images. Push an atomic PR and check current-head `ci/required`. Leave the PR open for review.

## Semantic mapping

This task changes no accepted inputs or GL error rules. Uniform location and type validation, query values, draw preconditions and error order retain the [pinned WebGL/GLES expectations](../spec-map.md). Preserve generation-tagged resource identity, ordered effects, and owned snapshots from [ADR 005](../adr/005-drawing-core-boundary.md), [ADR 006](../adr/006-resource-execution.md) and [ADR 011](../adr/011-vertex-input-and-topology.md).

## Implementation and invariants

- **FIFO.** Hot uniforms and draws reach their fixed writers before capability dispatch. Opcode 29 remains negotiated. Opcode 10 preserves all three little-endian list words, including NaN payloads, and other list lengths retain the generic path. Opcodes 21 and 22 still carry four f64 words, with a positive zero in the drawArrays pad. Draw and clear poll surface size before enqueue, and the writer reloads its input views after a capacity drain grows Wasm memory.
- **Batch execution.** Fixed-width array chunks check each hot payload before taking its fields at constant offsets. The vec3 decoder commits the fixed advance only if the complete payload declares three words. Other lengths retain checked multiplication and bounded reads. A draw still publishes in command order, with capacity reserved before advancing any framebuffer color version.
- **Uniforms.** Validated layout descriptors retain scalar kind, component and matrix widths, array length and strides, and independent stage offsets. The setter checks location, transpose, list length and type in the original order. Single float and vec3 writes convert each word once and update canonical values and active stages together. Multi-element strided writes, booleans, integers, matrices and samplers keep their validated paths.
- **Geometry.** A context-local revision and the VAO, program and link generation identify the cached plan. The revision invalidates on geometry-affecting state or storage changes, and loss discards the plan. Missing buffers are still rejected before the target check, stencil remains before index resolution, and sampler/feedback checks precede the attribute range proof. The proof addresses the shortest active enabled stream and rechecks the current exact index range and maximum. A strictly positive proved draw with the same key and indexed metadata as the preceding emitted draw can use the existing geometry bit without copying attributes. On a miss, the old bitwise metadata comparison still decides wire reuse, including equivalent VAOs and signed zero. Each drain starts with full geometry.
- **Reply decoder.** One owned copy still backs each drain and its uniform views. Inactive fragment bytes remain on the wire and are bounded and skipped, with a shared empty view sent to the host. The last executable and an immutable default target are local to the drain. Artifact release invalidates cached lookups even across nesting. FBOs still resolve exact resource versions, and the reader checks references, record ends and trailing bytes.

The mixed hot-opcode RFD8 regression pins the SHA-256 of the five framed draw records from main to `7f9070b1169ba58af22bb0a698b2a43a14dd7392d05243cd92d7cb6cfb3a6ed2`. The candidate produces the same bytes. The TypeScript writer tests independently pin the four input records and the legacy scalar form.

## Correctness receipts

| Gate | Result |
| --- | --- |
| `cargo fmt --check` | Passed. |
| `pnpm check` | Passed TypeScript, 307 unit tests, 79 Node tooling tests, 9 Python tooling tests, Rust formatting and Clippy, 87 native Rust tests, and validation of 58 support entries. |
| `pnpm ci:check` | Passed six policy tests, commit and Markdown checks, and support validation. |
| `pnpm rust:test:wasm` | 89/89 on the new release, and 89/89 with `REFRAL_WASM_TEST_PATH` pointing at main's unmodified release. |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1` | 241/241 passed, no skips, flakes or unexpected results. |
| Selected original CTS | 74/74 files passed on each route. Native ran 9,415 passing assertions, and JS and Rust each ran 6,985. No failed, skipped or timed-out assertions. |

Native tests cover scalar and vec3 stage bytes and query values, strided truncation, relink, foreign/stale/null locations, invalid setter shape, changed index maximum, storage shrink and deletion, and the missing-buffer, incomplete-target and stencil order. Wasm and adapter tests cover compact/full geometry across VAO and buffer changes, live feedback rejection, exact binary input and output, variable-length fallback, scoped target and executable reuse, malformed length handling, artifact release, nested/capacity drains and memory growth.

```sh
MINI=/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-165
SELECT='^conformance/(uniforms|attribs|buffers|state|textures/misc/(texture-mips|cube-map|tex-input)|rendering/(framebuffer-texture-switch|rendering-sampling-feedback-loop)|renderbuffers/feedback-loop)'
REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm conformance:run --backend all --include "$SELECT" --output "$MINI/cts"
```

## Frozen v1 crossover

Clean main `5df3c99be4dfcc3db0525a455d484a614b79cedb` (A) and clean candidate runtime `89abf065361208feadd0ff00e8f99a6209443f0a` (B) ran A1/B1/B2/A2. The delivery amendment changes only this record. The Rust 1.94.1 release Wasm hashes below were checked before and after the campaign. B was built with `pnpm rust:build` in the task worktree. Main's binary was not rebuilt or replaced.

| Binary | SHA-256 |
| --- | --- |
| A Rust core (378,858 bytes) | `24c856a13f49707f59ae9285445af8f1f2985edcba958af4955e55e016b40d76` |
| B Rust core (381,235 bytes) | `e9a578bc6099f629833aafe21d2610f0b268b921a05ad8cc073cb71064eb97f3` |
| A and B compiler | `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14` |

Apple M6 Mini, macOS 27.2.1 (26B131, Darwin 27.2.0), Node 24.14.0, pnpm 10.12.3, Playwright 1.65.0, and installed Chrome 158.0.8127.108 headless. Each pass used isolated profiles, one worker and the shared Mini GPU lock. Native used ANGLE Metal on Apple M6. Both Refral routes used the hardware Apple `metal-3` WebGPU adapter, with `isFallbackAdapter: false`.

Three fresh pages per cell used 30 warmup and 120 measured frames each. The nearest-rank p50 and p95 pool 360 frames per cell. CPU ms/frame includes scene logic and input preparation/copies, GL processing and shared host encoding and submission through `gl.flush()`. It excludes startup, rAF pacing, GPU completion, audit and capture. It is neither GPU duration nor FPS. Timer steps were 0.005–0.015 ms for external scenes and 0.005 ms for Three.js. No profilers or extra instrumentation ran inside the measured window.

AB compares B1 against A1, and BA compares B2 against A2. Both use the unchanged [Task 158 reviewed Chrome .108 noise input](158-chrome-108-baseline.md#capture-review). Values are CPU ms/frame, with Δ = B minus A in both orders.

| Scene | Route | AB A1 → B1 p50 / p95 | AB Δ | BA A2 → B2 p50 / p95 | BA Δ |
| --- | --- | ---: | ---: | ---: | ---: |
| Animometer 20K | Native | 2.840 / 3.190 → 2.860 / 3.135 | +0.020 / -0.055 | 2.850 / 3.595 → 2.895 / 3.325 | +0.045 / -0.270 |
| Animometer 20K | JS | 9.215 / 9.445 → 9.085 / 9.250 | -0.130 / -0.195 | 9.150 / 9.300 → 9.155 / 9.305 | +0.005 / +0.005 |
| Animometer 20K | Rust | 14.870 / 17.275 → 12.870 / 14.630 | -2.000 / -2.645 | 16.435 / 17.605 → 12.585 / 14.340 | -3.850 / -3.265 |
| Animometer attrs 256 | Native | 0.065 / 0.080 → 0.065 / 0.085 | 0.000 / +0.005 | 0.065 / 0.080 → 0.060 / 0.080 | -0.005 / 0.000 |
| Animometer attrs 256 | JS | 0.875 / 1.020 → 0.860 / 1.025 | -0.015 / +0.005 | 0.875 / 1.000 → 0.880 / 1.025 | +0.005 / +0.025 |
| Animometer attrs 256 | Rust | 1.335 / 1.895 → 1.150 / 1.355 | -0.185 / -0.540 | 1.325 / 1.845 → 1.130 / 1.315 | -0.195 / -0.530 |
| Aquarium 500 | Native | 1.415 / 1.640 → 1.460 / 1.715 | +0.045 / +0.075 | 1.430 / 1.620 → 1.470 / 1.690 | +0.040 / +0.070 |
| Aquarium 500 | JS | 3.720 / 4.380 → 3.480 / 4.215 | -0.240 / -0.165 | 3.645 / 4.380 → 3.525 / 4.305 | -0.120 / -0.075 |
| Aquarium 500 | Rust | 4.005 / 4.965 → 3.890 / 4.755 | -0.115 / -0.210 | 4.055 / 4.950 → 3.855 / 4.635 | -0.200 / -0.315 |
| Aquarium 20K | Native | 3.710 / 3.925 → 3.665 / 3.880 | -0.045 / -0.045 | 3.675 / 3.955 → 3.655 / 3.925 | -0.020 / -0.030 |
| Aquarium 20K | JS | 14.905 / 18.640 → 14.810 / 17.965 | -0.095 / -0.675 | 14.830 / 18.480 → 14.890 / 18.680 | +0.060 / +0.200 |
| Aquarium 20K | Rust | 22.035 / 23.520 → 19.180 / 21.295 | -2.855 / -2.225 | 22.175 / 23.615 → 19.125 / 20.630 | -3.050 / -2.985 |
| Dynamic Cube Map | Native | 0.630 / 0.795 → 0.655 / 0.770 | +0.025 / -0.025 | 0.650 / 0.760 → 0.680 / 0.830 | +0.030 / +0.070 |
| Dynamic Cube Map | JS | 2.565 / 3.545 → 2.770 / 3.695 | +0.205 / +0.150 | 2.685 / 3.630 → 2.770 / 3.720 | +0.085 / +0.090 |
| Dynamic Cube Map | Rust | 2.950 / 3.710 → 3.010 / 3.745 | +0.060 / +0.035 | 2.960 / 3.585 → 3.015 / 3.810 | +0.055 / +0.225 |
| Suzanne 3000 | Native | 2.285 / 2.945 → 2.140 / 2.465 | -0.145 / -0.480 | 2.265 / 2.670 → 2.160 / 3.385 | -0.105 / +0.715 |
| Suzanne 3000 | JS | 3.480 / 4.210 → 3.840 / 4.610 | +0.360 / +0.400 | 4.095 / 4.625 → 3.630 / 4.520 | -0.465 / -0.105 |
| Suzanne 3000 | Rust | 4.625 / 5.050 → 4.315 / 4.870 | -0.310 / -0.180 | 4.760 / 5.155 → 4.300 / 4.895 | -0.460 / -0.260 |
| Cubes 2000 | Native | 2.800 / 5.680 → 2.740 / 5.495 | -0.060 / -0.185 | 2.915 / 5.890 → 4.015 / 5.475 | +1.100 / -0.415 |
| Cubes 2000 | JS | 4.335 / 4.950 → 4.375 / 5.015 | +0.040 / +0.065 | 4.335 / 4.930 → 4.560 / 4.950 | +0.225 / +0.020 |
| Cubes 2000 | Rust | 4.725 / 5.225 → 4.735 / 5.175 | +0.010 / -0.050 | 4.775 / 5.255 → 4.710 / 5.125 | -0.065 / -0.130 |
| Shapes four | Native | 0.660 / 1.085 → 0.665 / 1.090 | +0.005 / +0.005 | 0.655 / 1.080 → 0.635 / 1.095 | -0.020 / +0.015 |
| Shapes four | JS | 1.820 / 2.075 → 1.825 / 2.070 | +0.005 / -0.005 | 1.750 / 2.045 → 1.790 / 2.070 | +0.040 / +0.025 |
| Shapes four | Rust | 1.860 / 2.170 → 1.805 / 2.070 | -0.055 / -0.100 | 1.825 / 2.125 → 1.755 / 2.060 | -0.070 / -0.065 |

Rust p50 fell 13.5% / 23.4% in AB / BA for Animometer 20K, and 13.0% / 13.8% for Aquarium 20K. Both p95s improved in both orders. Rust Animometer attrs 256, Aquarium 500, Suzanne and Shapes also had lower p50 and p95 in both orders. Rust Cubes had a flat p50 in AB (within 0.010 ms) and a lower one in BA.

Dynamic Cube Map Rust p95 was +0.035 ms in AB and +0.225 ms in BA against a 0.105 ms reviewed bound. One Rust-only A1/B1/B2/A2 repeat with the same three rounds and 30 + 120 frames measured +0.020/−0.010 ms p50/p95 in AB and +0.245/+0.315 ms in BA. It reproduced the BA tail alert, but not an order-independent slowdown. Keep Cube Map tail performance open for review. No native or JS recalibration was run. The unchanged-route alerts were native Cube Map p50 (+0.030 ms in BA, fractionally over the unrounded bound) and JS Cubes p50 (+0.225 ms in BA versus 0.195 ms).

### Work and captures

All four passes verified 24/24 cells, totaling 288 round/scene/route runs and 34,560 timed frames with no GL, GPU or page errors. Paired work matched in all rounds, including the exact Three.js pose and primitive sequences. Refral host draw, pass, submit, copy, upload-byte, bind-group and pipeline counters matched. All recorded Rust batch counters matched, including input and output bytes for the Three.js scenes. The focused Rust Cube Map repeat also matched its 176 audit draws and had no errors.

| Scene | Work per frame, identical across routes and paired runs |
| --- | --- |
| Animometer 20K | 20,000 audited draws and 120,000 audited uniform setters |
| Animometer attrs 256 | 256 audited draws |
| Aquarium 500 | 610 audited draws |
| Aquarium 20K | 20,110 audited draws |
| Dynamic Cube Map | 176 audited draws |
| Suzanne 3000 | 2,581–2,625 calls and 2,495,827–2,538,375 triangles |
| Cubes 2000 | 2,000 calls and 24,000 triangles |
| Shapes four | 369–370 calls, 34,592 triangles, 5,236 lines and 5,200–5,252 points |

136 of 144 paired captures were exact decoded RGBA matches. Three Aquarium 20K native pairs differed at two to four pixels, at most one RGB level. The two JS and three Rust Cube Map differences were the known single pixel at (35,27), from RGBA (45,46,45,255) to (38,40,39,255), with maximum RGB delta 7. Alpha was unchanged throughout. Each changed candidate capture exactly matched a historical same-route capture, including both flags from the stock comparator. Both Refral routes remained RGBA-exact against each other in both Aquarium scenes. Their historical [native visual failures](134-webkit-aquarium-mips.md) remained 9,098 and 7,760 pixels over RGB delta 2 for Aquarium 500 and 20K, respectively. All other scenes met the existing native tolerance.

### Snapshot retention

A separate [Task 130 probe](130-draw-snapshot-reuse.md#mini-js-memory), adapted to Rust with the matching release in each archived checkout, verified retained uniform bytes from one dense frame and the first draw of 16 successive sparse frames. Backing bytes were unchanged for all three scenes. Dense/sparse counts were 723,408/3,199,936 for Suzanne, 721,848/3,258,816 for Cubes, and 188,140/3,011,284 for Shapes. The one-owned-buffer-per-drain retention behavior is unchanged.

Across three fresh renderer pages per arm, sampled isolate backing peaks in MiB were 15.90–16.59 → 16.41–16.81 for Suzanne, 16.45–18.45 → 17.07–19.76 for Cubes, and 12.25–12.36 → 12.13–12.32 for Shapes. Post-GC backing was 12,711 bytes higher on B for each scene. These are sampled renderer-isolate backing values, not process or GPU memory.

## Mini evidence and delivery

Paths below are relative to `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-165/`.

| Evidence | Paths |
| --- | --- |
| Raw frames, captures, environments and pass receipts | `campaigns/A1/`, `campaigns/B1/`, `campaigns/B2/`, `campaigns/A2/` and matching `.path` and `.log` files. |
| Reproduction and pooled/per-round timing | `env.sh`, `run-baselines.sh`, `baselines.log`, `AB-comparison.json`, `BA-comparison.json`. Noise input is `../chrome-108-baseline/noise-reviewed.json`. |
| Work, error and exact image checks | `host-work.json`, `image-work-review.json`, `historical-image-matches.json`. |
| Rust-only Cube Map follow-up | `repeat-cubemap.py`, `timing-repeat/`, `timing-repeat-comparison.json`. |
| Rust uniform retention and isolate backing | `run-retention.py`, `memory.log`, `memory-2026-12-05T03-36-50.599Z/memory.json`. |
| Builds and correctness | `builds/`, `build.log`, `fmt.log`, `check.log`, `ci-check.log`, `wasm-main.log`, `wasm-candidate.log`, `chrome.log`, `chrome-results.json`, `cts/`, `cts.log`. |
| PR handoff | `delivery.json`, `current-head-checks.json`, `required-check.log`. Leave the PR open for supervisor review, without merge or auto-merge. |
