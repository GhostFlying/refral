# 157 — Omit unreferenced fragment uniform bindings

Replay the shared browser-host changes from `879c04b` onto main `59aa05f`. This task owns the host draw/layout code, uniform arena and its unit test, and the three-route Chrome regression. Both semantic cores continue to emit the same draw snapshots. The [pinned uniform rules](../spec-map.md) and [compiler](../adr/002-compiler.md), [draw](../adr/005-drawing-core-boundary.md), and [execution](../adr/006-resource-execution.md) contracts remain unchanged.

1. Verify that zero reflected fragment bytes means no group 0 binding 1 in the linked fragment entry point. Keep the vertex binding and the two-binding path for active fragment uniforms.
2. Check interleaving, owned staging bytes, padding, page rollover, upload and clear. Run `pnpm check`, `pnpm ci:check`, `pnpm rust:test:wasm`, `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1`, and the original `^conformance/uniforms/` selector on all three routes.
3. Run one exclusive Chrome 158.0.8127.108 A1/B1/B2/A2 crossover on Animometer, Dynamic Cube Map and Aquarium 20K (JS and Rust). Verify work, GL errors and decoded captures, then report pooled CPU p50/p95. Open the PR, verify `ci/required`, and leave it unmerged for supervisor review.

## Change and invariants

The compiler removes inactive declarations and reports the std140 size of active non-built-in numeric fields. ANGLE gathers the remaining default uniforms into a block only when there are fields, and emits that fragment block at group 0 binding 1. Samplers and driver state use groups 1 and 2. Linking forwards the stage's reflected size without adding a numeric binding. The copied release compiler verified this with seven linked shaders covering absent, unused, sampler-only, driver-only, numeric, nested numeric, and mixed sampler/numeric uniforms. [ANGLE default-uniform gathering](https://github.com/google/angle/blob/a03f7cbe9746a577b50629b78f10505744a40291/src/compiler/translator/tree_ops/GatherDefaultUniforms.cpp), [WGSL block emission](https://github.com/google/angle/blob/a03f7cbe9746a577b50629b78f10505744a40291/src/compiler/translator/wgsl/OutputUniformBlocks.cpp)

The host uses that reflected size for both layout creation and staging. With zero fragment bytes, it omits binding 1, ignores the core's placeholder, and passes one offset to `setBindGroup`. Active programs still pass two offsets in binding order. Pages interleave layouts at aligned starts and cache separate bind groups by layout. Staging copies the caller's views and zeros any padding inside bound ranges. Unbound gaps cannot be read by shaders. Upload resets used ranges before reuse and the host retires excess buffers after GPU completion. Clear resets both the page list and cursor.

## Correctness

| Gate | Receipt |
| --- | --- |
| `pnpm check` | 269 TS unit tests, 79 Node and 9 Python tooling tests, 78 native Rust tests, 58 support entries validated |
| `pnpm ci:check` | 6 tests, Markdown link checks, and 58 support entries validated |
| `pnpm rust:test:wasm` | 76 actual-Wasm adapter tests |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1` | 238 passed (1.7m), 0 failed, 0 flaky, 0 skipped. The new layout-switch regression passed on native, JS, and actual Rust/Wasm. |
| `pnpm conformance:run --backend all --include "^conformance/uniforms/"` | 30 original files and 1,052 passing assertions per route on native, JS, and actual Rust/Wasm |
| Release compiler binding probe | 7 linked fragment shaders matched the reflected byte count and binding presence |

The initial Chrome run had 237 passes and one `core-selection.spec.ts` failure because the experiment fixture at `artifacts/core-selection/core.wasm` returned HTTP 404. The fixture was built before the full rerun, with no runtime source changes. Both runs are preserved in `logs/test-chrome.initial.log` and `logs/test-chrome.log`, with their Playwright JSON receipts.

## Paired Chrome benchmark

Headless Chrome **158.0.8127.108** via Playwright's installed `chrome` channel on the Mini (Apple M6, Darwin 27.2.0, Node 24.14.0, non-fallback Apple `metal-3` WebGPU adapter). A is clean main `59aa05f` and B is the same revision with the candidate host changes. The linked compiler and actual Rust core Wasm blobs, pinned upstream scene revisions, and runner hashes match across all arms. The Mini GPU lock serialized sampling. The original A1 and B1 were kept, the interrupted B2 output was discarded, and fresh B2 and A2 completed the sequence. The saved host blob hashes matched before and after the resumed runs.

The external-benchmark runner used a fresh Chrome instance per arm and a fresh page per round. Each cell had three rounds of 30 warmup frames and 120 measured frames per arm, for 360 pooled samples per arm per cell and 8,640 total measured frames. CPU time starts just before the deterministic scene callbacks and ends after `gl.flush()`. It includes scene input preparation, GL processing and copying, and shared host CPU encoding/submission. It excludes cold startup, frame pacing, GPU completion, the audit frame, and capture. Observed timer steps were about 0.005–0.010 ms.

Values are nearest-rank p50 / p95 in CPU ms/frame. Deltas are candidate minus control in each order.

| Scene | Core | A1 | B1 | B2 | A2 | AB Δ (B1 − A1) | BA Δ (B2 − A2) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Animometer | JS | 23.685 / 25.400 | 22.055 / 23.410 | 21.890 / 22.905 | 23.685 / 24.840 | −1.630 / −1.990 | −1.795 / −1.935 |
| Animometer | Rust | 25.795 / 27.665 | 23.975 / 25.075 | 23.850 / 24.855 | 25.660 / 27.285 | −1.820 / −2.590 | −1.810 / −2.430 |
| Dynamic Cube Map | JS | 2.940 / 4.015 | 2.900 / 3.975 | 2.745 / 3.750 | 2.960 / 3.970 | −0.040 / −0.040 | −0.215 / −0.220 |
| Dynamic Cube Map | Rust | 4.185 / 5.065 | 4.440 / 5.155 | 4.300 / 4.960 | 4.330 / 5.050 | +0.255 / +0.090 | −0.030 / −0.090 |
| Aquarium 20K | JS | 41.550 / 43.450 | 41.370 / 48.245 | 40.965 / 42.500 | 40.975 / 42.420 | −0.180 / +4.795 | −0.010 / +0.080 |
| Aquarium 20K | Rust | 48.570 / 50.125 | 48.330 / 50.160 | 48.140 / 49.370 | 47.660 / 49.250 | −0.240 / +0.035 | +0.480 / +0.120 |

Animometer improved at both percentiles on both cores in both orders. Rust Cube Map was slower in AB and faster in BA. Aquarium 20K JS p95 rose by 4.795 ms in AB and 0.080 ms in BA, and Rust p50 changed direction. This crossover has no fresh A/A noise control and does not resolve whether the Aquarium tail or historical Rust Cube Map signal is stable.

All 72 scene/core/round runs had `gl.getError() == 0` and no host or uncaught page errors. Audit work and encoded draws were identical across all arms and both cores.

| Scene | Audit draws per frame | Encoded draws per 120 sampled frames |
| --- | ---: | ---: |
| Animometer | 20,000 | 2,400,000 |
| Dynamic Cube Map | 176 | 21,120 |
| Aquarium 20K | 20,110 | 2,413,200 |

Animometer also audited 120,000 `uniform1f` calls per frame. All 72 PNGs decoded to 800 × 600 RGBA. Animometer and Aquarium 20K were pixel-exact across all arms and both cores. Cube Map produced the same two decoded variants on both cores, differing by one pixel with maximum RGB delta 7 and no alpha change. Both variants occurred on clean main on each core, so there was no candidate-only capture. The comparator emitted no warnings.

## Evidence and handoff

Mini evidence root is `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-157/`. `logs/` holds the correctness receipts, the post-documentation `ci-check-docs.log`, and the benchmark and comparator logs. `cts/{native,js,rust}/results.json` holds the original uniform CTS results. `{A1,B1,B2,A2}/` contains the per-round samples, draw and error audits, environment manifests, and PNGs. `runtime-blobs.json` identifies the measured host files. `comparison.json` contains the pooled stats, paired deltas, decoded hashes, and pixel differences. `run-paired.py` documents the original crossover, `run-resume.py` runs only B2 and A2 with the same settings and checks the saved input hashes, and `compare.mjs` verifies the completed matrix.

`delivery.json` records the PR head and required check. The PR is for supervisor review and must remain unmerged.
