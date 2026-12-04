# 161 Rust FIFO state opcodes

Batch the high-frequency void state mutations identified by the [Task 158 profiles](158-chrome-108-baseline.md) and a fresh audit of main `6c614b1`. Own the state command transport in `crates/wasm` and `packages/core-wasm`, focused tests, the adapter README and this record. The JS core, browser host and frozen workloads are out of scope. Build the candidate release Wasm in this worktree, using the Mini toolchain and pinned fixtures, without replacing main's ABI7 binary.

1. Audit the exact per-frame calls and drain triggers for Dynamic Cube Map, Aquarium 20K, Three.js Cubes 2000 and Suzanne 3000 outside the frozen timing runs.
2. Negotiate optional ABI7 state opcodes and replay each call in sequence through the existing validation. Keep synchronous calls as barriers. Check all Buffer paths and context loss.
3. Exercise each new opcode and mixed FIFO sequences with deterministic tests and both the new release binary and main's unmodified ABI7 binary. Run `cargo fmt --check`, `pnpm check`, `pnpm ci:check`, full single-worker headless Chrome, and the requested three-route original CTS selection against paired main outcomes.
4. Run the complete [v1 suite](139-browser-performance-baseline.md) A1/B1/B2/A2 using the reviewed Chrome .108 noise file. Record 24 cells in each order, work and capture checks, artifact hashes and paths, and the current-head `ci/required` receipt. Leave the PR open without auto-merge.

The transport preserves the [pinned WebGL/IDL and GLES mapping](../spec-map.md). Buffer bindings validate object ownership and lifetime before target checks and preserve the target lock; array binding is context-wide and element/pointer/enable state belongs to the current VAO. Vertex pointers validate index, dimension, stride, negative offset, component format, alignment and bound Buffer in the existing order. Texture binding validates the handle and first target, and affects only the active unit. Framebuffer binding selects the target for subsequent clears, draws and copies. GLES §§2.8–2.9, 3.5, 3.7, 4.1–4.4 and 6.1 cover vertex, raster, texture, framebuffer and query rules, including blend factors/equations, separate stencil faces, masks and clamping. The [Buffer boundary](../adr/004-buffer-core-boundary.md), [ordered execution](../adr/006-resource-execution.md) and [prepared Wasm contexts](../adr/014-prepared-wasm-contexts.md) apply. No GL feature or CTS assertion changes.

## Design and barriers

ABI7 batch v1 adds one optional capability. New modules advertise `rf_batch_state_opcodes() == 1` and the paired `rf_batch_run_state` and `rf_batch_finish_state_reply` exports. Old modules drain and call individual setters. The existing numeric, uniform, VAO and draw records and all reply layouts still work. The [adapter README](../../packages/core-wasm/README.md#optional-batch-state-opcodes-v1) lists every record. The audit did not identify any other warmed per-frame setup setter. `frontFace` keeps opcode 28 and `depthRange` now shares the FIFO.

Each normalized setter is replayed through existing Rust semantics, even if immediately overwritten or repeated. Binding opcodes carry kind, context, slot and generation, with the kind identified by the opcode. Foreign, malformed and wrong-kind inputs fall back after the earlier queue drains. Stale same-context generations reach the core's usual liveness check. The vertex pointer record keeps signed size/stride and the full f64 GL offset. It cannot turn a negative or wide misaligned offset into a valid 32-bit value. Integer input that would lose information if narrowed falls back as well.

The drawing adapter drains before every Buffer observation and update except the new queued bind itself. This includes create, delete, isBuffer, getBinding, allocation, upload, subdata and inspection. The standalone Buffer adapter in `index.ts` has no FIFO. The drawing adapter also drains before state, capability-value, error and loss observations, loss transition, synchronous invokes, resource mutations and readback. It publishes draw and clear replies in order using the existing host seam. Private teardown still discards pending transport. The loss transition drains before clearing state and releasing resources. The shared facade, JS core and BrowserHost are unchanged.

A draw may refer to a deleted Buffer retained by an inactive VAO. A later pointer or ELEMENT_ARRAY_BUFFER bind in the same batch may remove its last reference. Rust keeps its bytes resident through reply consumption, including nested drains, and only then reclaims the slot. Immediate paths retain their existing behavior. No per-draw buffer copies or extra GPU uploads are needed.

## Mini build and audit

The offline install used the locked Mini toolchain and pnpm store. Compiler and core-selection artifacts were copied into this worktree. The pinned source and fixture directories were linked to the Mini checkout. `pnpm rust:build` wrote only the task worktree's release artifact. The release build uses Rust 1.94.1 and `wasm32-unknown-unknown` without host imports. The exact SHA-256 hashes follow.

| Artifact | SHA-256 |
| --- | --- |
| Control ABI7 Wasm at `6c614b1` | `00634b3697e5d4a96d532868bc1fad9b6aaad10e1a9095928bed4029c0adbe95` |
| Candidate ABI7 Wasm | `24c856a13f49707f59ae9285445af8f1f2985edcba958af4955e55e016b40d76` |
| Shared compiler Wasm | `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14` |

Separate Chrome .108 stop-clock audits count the same deterministic frame after 30 warmups and two samples. The wrappers do not run in the frozen timing campaigns. Work counts matched at the facade, BrowserHost, and GPU API in the audit.

| Scene | Drains main → candidate | Draws / passes / copies / submits | Host upload bytes per audited frame |
| --- | ---: | ---: | ---: |
| Dynamic Cube Map | 60 → 2 | 176 / 9 / 6 / 1 | 133,392 |
| Aquarium 20K | 161 → 26 | 20,110 / 2 / 0 / 1 | 10,310,768 |
| Cubes 2000 | 4 → 4 | 2,000 / 2 / 0 / 1 | 1,023,424 |
| Suzanne 3000 | 4 → 4 | 2,583 / 2 / 0 / 1 | 1,321,120 |
| Shapes four | 1 → 1 | 369 / 2 / 0 / 1 | 196,880 |

On main, Cube Map drained on `bindBuffer` (36), `activeTexture` (8), `colorMask` (7), `bindFramebuffer` (6), and one each on `depthFunc`, `blendFunc` and flush. Its 373 formerly unbatched setters were 243 JSON calls and 130 typed Buffer binds. Aquarium drained on `activeTexture` (85), `bindBuffer` (43), `blendFunc` (3), `depthMask` (3), `colorMask` (2), `disableVertexAttribArray` (1), 23 capacity drains and flush. Its 817 formerly unbatched setters were 582 JSON calls and 235 typed Buffer binds. The full call histograms also include setters that reached an already empty FIFO, including vertex pointers, texture binds and common clear state. On the candidate, Cube Map drains at `drawingBufferWidth` and flush. Aquarium drains at the same two barriers and 24 times at capacity, on 23 `uniform3fv` calls and one `uniform1f` call. Width reads synchronously observe context loss state. Neither warmed Cubes nor Suzanne issues material or geometry rebinds in this fixture. Their non-flush drains hit the 128 KiB FIFO capacity.

The actual-Wasm regression alternates two materials and FBOs for 20 draws and clears followed by a synchronous copy. It measures 40 → 1 drains on the old and new binary with the same sequence, draw data, raster masks, texture writes and copy. This is an ordering and work-count test, not a claim about the frozen Three.js scenes.

## Correctness receipts

| Command | Result |
| --- | --- |
| `pnpm run doctor` | Verified the locked toolchain and Chrome 158.0.8127.108. Used the existing compiler release artifact. |
| `cargo fmt --check` | Passed. |
| `pnpm check` | TypeScript, 282 CPU unit tests, 79 Node and nine Python tooling tests, 83 native Rust tests and 58 support entries passed. |
| `pnpm ci:check` | Passed the policy, commit, Markdown and support checks. |
| `pnpm rust:build` | Produced a 378,858-byte release ABI7/resource8 module in this worktree. |
| `pnpm rust:test:wasm` | All 85 passed with the new binary and all 85 passed with main's unmodified ABI7 binary via `REFRAL_WASM_TEST_PATH`. |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1` | 241 passed, with no failed, skipped or flaky tests. |
| Requested original CTS, all three routes, same Chrome and locked fixture | 72 files passed per route. Native passed 9,395 assertions, JS and Rust each passed 6,971. No skips or assertion/runner failures. Exact per-file status and assertion counts match the paired control. |

The CTS selection below uses the pinned Khronos WebGL revision `39443210f7f81db4773eb104facadfb85d05dfa4`. No upstream assertion or threshold changed.

```sh
SELECT='^conformance/(attribs|buffers|state|uniforms|rendering/framebuffer-texture-switch|textures/misc/(cube-map|texture-mips|tex-input))'
REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm conformance:run --backend all --include "$SELECT" --output "$MINI/cts"
```

## Chrome .108 frozen v1 crossover

All four `pnpm bench:baseline` passes completed in A1/B1/B2/A2 order under the shared Mini GPU lock. A1/A2 used clean main `6c614b1e2ad1ce6c5416ec828c855c3aefd7e07b`. B1/B2 used clean candidate `b193f1f251bc7b440e4a15a5694edd0f342d29ce` and the candidate release Wasm above. The delivery amendment only changes this task record.

The environment was Mac mini Apple M6, macOS 27.2.1 (build 26B131, Darwin 27.2.0), Node 24.14.0 and headless Chrome 158.0.8127.108, one worker with an isolated profile. Native used ANGLE Metal on Apple M6. Both Refral routes used the hardware Apple `metal-3` WebGPU adapter. Three fresh-page rounds per cell and pass used 30 warmup and 120 timed frames each. The table reports pooled nearest-rank p50 and p95 over 360 samples. CPU ms/frame includes scene updates, API and input preparation/copy, Rust/JS and shared-host CPU work through `gl.flush()`. Startup, rAF pacing, audit, capture and GPU completion are excluded. Timer steps were 0.005–0.020 ms for external workloads and 0.005 ms for Three.js. Δ is always candidate minus paired main. This is neither GPU duration nor FPS.

| Scene | Route | AB A1 → B1 p50 / p95 | AB Δ | BA A2 → B2 p50 / p95 | BA Δ |
| --- | --- | ---: | ---: | ---: | ---: |
| Animometer 20K | Native | 2.875 / 3.465 → 2.845 / 3.140 | -0.030 / -0.325 | 2.905 / 3.640 → 2.870 / 3.140 | -0.035 / -0.500 |
| Animometer 20K | JS | 20.035 / 21.340 → 20.135 / 21.205 | +0.100 / -0.135 | 19.905 / 21.045 → 20.265 / 21.330 | +0.360 / +0.285 |
| Animometer 20K | Rust | 19.160 / 20.225 → 19.185 / 20.380 | +0.025 / +0.155 | 19.115 / 20.180 → 19.165 / 20.180 | +0.050 / 0.000 |
| Animometer attrs 256 | Native | 0.065 / 0.080 → 0.060 / 0.080 | -0.005 / 0.000 | 0.060 / 0.080 → 0.065 / 0.080 | +0.005 / 0.000 |
| Animometer attrs 256 | JS | 3.965 / 4.600 → 3.920 / 4.560 | -0.045 / -0.040 | 3.990 / 4.575 → 3.940 / 4.555 | -0.050 / -0.020 |
| Animometer attrs 256 | Rust | 3.745 / 4.595 → 3.915 / 4.585 | +0.170 / -0.010 | 3.955 / 4.650 → 3.880 / 4.620 | -0.075 / -0.030 |
| Aquarium 500 | Native | 1.445 / 1.605 → 1.425 / 1.775 | -0.020 / +0.170 | 1.425 / 1.620 → 1.415 / 1.580 | -0.010 / -0.040 |
| Aquarium 500 | JS | 4.375 / 5.190 → 4.260 / 5.005 | -0.115 / -0.185 | 4.305 / 5.140 → 4.315 / 5.025 | +0.010 / -0.115 |
| Aquarium 500 | Rust | 4.715 / 5.655 → 4.330 / 5.110 | -0.385 / -0.545 | 4.695 / 5.535 → 4.165 / 5.325 | -0.530 / -0.210 |
| Aquarium 20K | Native | 3.680 / 3.945 → 3.675 / 3.930 | -0.005 / -0.015 | 3.685 / 3.920 → 3.715 / 3.955 | +0.030 / +0.035 |
| Aquarium 20K | JS | 33.790 / 35.620 → 33.730 / 35.320 | -0.060 / -0.300 | 33.635 / 35.335 → 33.580 / 35.160 | -0.055 / -0.175 |
| Aquarium 20K | Rust | 30.245 / 31.480 → 29.590 / 30.980 | -0.655 / -0.500 | 30.260 / 31.530 → 29.575 / 31.045 | -0.685 / -0.485 |
| Dynamic Cube Map | Native | 0.660 / 0.810 → 0.660 / 0.790 | 0.000 / -0.020 | 0.650 / 0.805 → 0.670 / 0.840 | +0.020 / +0.035 |
| Dynamic Cube Map | JS | 2.830 / 3.970 → 2.945 / 3.825 | +0.115 / -0.145 | 2.850 / 3.775 → 2.960 / 3.805 | +0.110 / +0.030 |
| Dynamic Cube Map | Rust | 4.240 / 5.015 → 3.255 / 4.025 | -0.985 / -0.990 | 4.190 / 5.060 → 3.250 / 3.790 | -0.940 / -1.270 |
| Suzanne 3000 | Native | 2.145 / 2.600 → 2.295 / 3.105 | +0.150 / +0.505 | 2.150 / 2.475 → 2.180 / 2.690 | +0.030 / +0.215 |
| Suzanne 3000 | JS | 4.960 / 5.235 → 4.985 / 5.305 | +0.025 / +0.070 | 4.930 / 5.195 → 5.000 / 5.300 | +0.070 / +0.105 |
| Suzanne 3000 | Rust | 4.835 / 5.355 → 4.850 / 5.390 | +0.015 / +0.035 | 4.885 / 5.295 → 4.775 / 5.250 | -0.110 / -0.045 |
| Cubes 2000 | Native | 2.835 / 5.600 → 2.730 / 5.360 | -0.105 / -0.240 | 2.885 / 5.545 → 2.815 / 5.445 | -0.070 / -0.100 |
| Cubes 2000 | JS | 4.850 / 5.360 → 5.220 / 5.745 | +0.370 / +0.385 | 5.100 / 5.410 → 5.170 / 5.630 | +0.070 / +0.220 |
| Cubes 2000 | Rust | 4.990 / 5.455 → 5.065 / 5.430 | +0.075 / -0.025 | 4.955 / 5.460 → 5.085 / 5.495 | +0.130 / +0.035 |
| Shapes four | Native | 0.665 / 1.125 → 0.640 / 1.095 | -0.025 / -0.030 | 0.650 / 1.045 → 0.635 / 0.875 | -0.015 / -0.170 |
| Shapes four | JS | 1.925 / 2.220 → 1.875 / 2.155 | -0.050 / -0.065 | 1.925 / 2.235 → 1.915 / 2.150 | -0.010 / -0.085 |
| Shapes four | Rust | 1.860 / 2.160 → 1.875 / 2.110 | +0.015 / -0.050 | 1.825 / 2.080 → 1.795 / 2.075 | -0.030 / -0.005 |

Cube Map Rust p50 improved by 0.985/0.940 ms in AB/BA (23.2%/22.4%). The gap to JS narrowed from 1.410/1.340 ms to 0.310/0.290 ms. Aquarium 20K Rust p50 improved by 0.655/0.685 ms and Aquarium 500 by 0.385/0.530 ms. Each also improved at p95 in both orders. The reviewed Task 158 envelope flagged three p50 cells for repeat: Cubes JS in AB (+0.370 ms), and Animometer JS (+0.360 ms) and Cubes Rust (+0.130 ms) in BA. The full observations are retained above.

### Work and capture review

- All 288 runs and 34,560 timed frames completed without GL, browser page, or GPU errors. External draws matched in every pair (20,000 and 256 Animometer, 610 and 20,110 Aquarium, and 176 Cube Map). The original Animometer also matched 120,000 uniform calls in each audit frame. All Three.js per-frame poses and calls, triangle, line and point counts matched. Cubes used 2,000 draws and 24,000 triangles per frame.
- All paired host draw, pass, submit, copy, upload-byte, bind-group and pipeline counts matched. The Three.js Rust stream command and byte counts and buffer copy counts also matched. The independent audit shows the intentional batch segmentation differences without changing calls, WebGPU work, or output content.
- 141 of 144 paired same-route captures were decoded RGBA exact. The three exceptions were AB native Aquarium 20K captures. They differed at 3, 2 and 1 of 480,000 pixels, respectively, with maximum RGB delta 1 and no alpha change. For rounds 1 and 3 the stock comparator requested review because B1's capture did not occur in A1. Both exactly match all A2 native rounds and the historical .108 capture. Round 2 exactly matches A1 round 3. There were no new images and no comparator edits.
- Both Aquarium scenes still have their known native visual mismatch (9,098 and 7,760 pixels over RGB delta 2, respectively). JS and Rust are RGBA exact across builds and routes in those scenes. Every other scene met the unchanged native limit of less than 0.2% of pixels over RGB delta 2. See [Task 134](134-webkit-aquarium-mips.md).

### Timing follow-up

A targeted A1/B1/B2/A2 repeat used the same warmup, frames, builds and Chrome for Animometer native/JS and Cubes native/JS/Rust. Neither JS timing flag repeated. Rust Cubes p50 was +0.130 ms in AB and +0.005 ms in BA, with p95 at +0.130/+0.120 ms. Only AB p50 crossed the 0.125 ms bound, by one timer step. The full suite had crossed the same bound in BA. Work was unchanged.

An independent same-binary diagnostic masked only the capability at context creation in the candidate worktree. It compared capability off/on/on/off with four fresh pages per pass, 30 warmups, and 120 timed frames per page. The frozen workloads and renderer stayed unchanged. Rust Cubes stayed at four drains and 2,000 draws per frame. Capability on minus off was +0.130/−0.175 ms at p50/p95 in AB and +0.040/+0.050 ms in BA. Taken together, the runs indicate a small possible median cost in this workload even though it does not switch materials during warm frames. The isolated switch does not identify which writer or replay cost accounts for it. Keep the Rust Cubes result open for supervisor review. The repeat and diagnostic do not replace any cell in the frozen table.

## Mini artifacts and delivery

`MINI=/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-161` contains the pinned environment and build receipts, exact Wasm hashes, correctness logs, `chrome-results.json`, paired original outcomes in `cts-main/` and `cts/`, and `cts-summary.json`. The independent audit is in `audit-main-getters/` and `audit-candidate-getters/`, summarized by `drain-audit.json`. Frozen pass logs, start and end times and paths are in `baselines.log` and the per-pass pointer files. `AB-comparison.json`, `BA-comparison.json`, `host-work.json`, `image-work-review.json` and `historical-image-matches.json` retain per-round timings, work and capture evidence. `timing-repeat/` and `timing-repeat-comparison.json` hold the targeted recurrence check. The same-binary probe and raw samples are in `cubes-capability/` and `cubes-capability.log`. `delivery.json` records the final PR head and required check. Leave the PR open without auto-merge for supervisor review.

| Pass | Raw Mini path |
| --- | --- |
| A1 | `/Volumes/ExternalData/WORKSPACE/refral/artifacts/browser-baseline-v1/20261204T193655.808313Z` |
| B1 | `/Volumes/ExternalData/orca/workspaces/refral/task-161-rust-fifo-opcodes/artifacts/browser-baseline-v1/20261204T194104.391420Z` |
| B2 | `/Volumes/ExternalData/orca/workspaces/refral/task-161-rust-fifo-opcodes/artifacts/browser-baseline-v1/20261204T194512.743217Z` |
| A2 | `/Volumes/ExternalData/WORKSPACE/refral/artifacts/browser-baseline-v1/20261204T194920.972336Z` |

The recorded frozen comparisons can be rerun with these commands.

```sh
NOISE=/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/chrome-108-baseline/noise-reviewed.json
node tools/browser-baseline-report.mjs "$(cat "$MINI/B1.path")" "$(cat "$MINI/A1.path")" "$NOISE"
node tools/browser-baseline-report.mjs "$(cat "$MINI/B2.path")" "$(cat "$MINI/A2.path")" "$NOISE"
```
