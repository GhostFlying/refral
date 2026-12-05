# 168 Synchronous canvas resize guard

Replace repeated empty HTML canvas MutationObserver queue reads in the shared BrowserHost on main `d2f47b4`. This advances both semantic cores without changing the Rust crates, release Wasm, compiler, or core wire contracts. Depends on the resize ordering established in [Task 100](../spec-map.md#equal-size-html-canvas-assignment) and the shared host in [ADR 006](../adr/006-resource-execution.md). The scope is the Section 168 blueprint, BrowserHost and its tests, the DrawingSurface barrier comment, and the Chrome resize fixture.

The [pinned WebGL drawing-buffer contract](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#THE_DRAWING_BUFFER) and [canvas resize specification map](../spec-map.md) apply unchanged. Equal effective HTML dimensions preserve attachments, an intervening effective resize discards them even if the final dimensions match, and GL viewport and errors are unaffected. The old-value parser retains HTML's attribute parsing. Drawing buffers retain the existing one-pixel minimum and device limit. Composition and OffscreenCanvas discards are independent of HTML attribute observation. The original [CTS resize case](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/sdk/tests/conformance/canvas/render-after-resize-test.html) supplies color, depth and stencil assertions.

1. Share one host poll at the existing JS target and Rust FIFO pre-draw/pre-replay boundaries. A realm-qualified light-DOM XPath iterator can only prove clean state. Keep the observer and resize parser authoritative. Clear before record handling or nested barriers, recheck before publishing a token, and bound rearm work under churn. Leave the Rust adapter's surface width/height reads intact.
2. Add counter and ordering unit tests and actual Chrome regressions on both cores. Keep original CTS files unmodified.
3. Run doctor, check, ci:check, actual release Wasm tests, the five targeted Chrome specs, affected and original resize CTS on all backends, and the full headless one-worker suite.
4. Run A1/B1/B2/A2 frozen baseline under the Mini GPU lock. Compare both directions against the reviewed Chrome .108 noise control and repeat any flagged timing cells. Preserve raw receipts under `artifacts/perf-investigation/task-168/`.
5. Push a lowercase atomic commit to `p/luchengxuan/synchronous-canvas-resize-guard`. Verify current-head `ci/required` and leave the PR open for the coordinator.

## Implementation

- The guard captures Chrome's native evaluator and getters from BrowserHost's module realm and qualifies their synchronous invalidation behavior on a private HTML document. Arming requires the exact HTML canvas prototype, the captured document as native owner and the document as native noncomposed root. Removal of an ancestor invalidates the token before the canvas can enter another tree. Detached, shadow, foreign-document, and unverified XPath surfaces continue to poll. Author overrides do not participate in the clean check.
- Both existing boundaries use `pollCanvasSize()`. A clean token can only skip a queue read. A dirty observation clears the token before letting the width/height observer records and existing HTML parser decide whether to reset, preserve or republish. A nested Rust barrier cannot consume an outer observation's records while the old attachments are being replayed. A candidate is created before the final queue check and is published only if that check is empty and the candidate remains valid. Disposal, including the existing context-loss release path, clears the token.
- Four consecutive dirty-token observations with no canvas records trigger a 64-observation ordinary-poll window, including the threshold-crossing observation. A hit or canvas record breaks the streak. At most one XPath result remains armed per host. The candidate is transient and not retained on backoff, dirty paths or disposal. `canvasResizeRearms` counts created candidates, including discarded candidates. The other diagnostics count clean hits, actual `takeRecords()` calls and dirty-token observations with empty queues.
- Rust reads `surface.width` and `surface.height` before its FIFO poll. They still determine the effective dimensions the Rust adapter passes to replay and preserve the existing DOM getter, clamp and OffscreenCanvas semantics. This task does not cache or reorder either read. Compositor identity, presentation and OffscreenCanvas discard logic are unchanged.

## Verification and counter audit

The locked Mini used Node 24.14.0, pnpm 10.12.3, Rust 1.94.1, Playwright 1.65.0 and headless Chrome 158.0.8127.108. Both arms used the existing release Wasm `8ceedf72d36458454e40ca3931bf175c26833324ade8c29e006c4021a9354ab3` and ANGLE compiler Wasm `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14`. No Rust code or binary changed.

| Check | Result | Receipt |
| --- | --- | --- |
| `pnpm run doctor` | Locked executables and installed Chrome verified. Task used the existing compiler, so Emscripten was not needed. | `doctor.log`, `build-sha256.log`, `os.log` |
| `pnpm check` | 320 TypeScript unit, 79 Node tooling, 9 Python and 88 native Rust tests passed. Support validation passed. | `check.log` |
| `pnpm ci:check` | Passed. | `ci-check.log` |
| `pnpm rust:test:wasm` | 93 passed using the pinned release. | `wasm.log` |

The Chrome tests independently count calls to the real `MutationObserver.takeRecords()` and require those counts to match the host diagnostics. This wrapper ran only in the correctness audit. Each stable trial ran 20,000 actual draws and flushed. Rust armed during setup and had zero further true polls during the draw loop or flush. JS armed on its first draw. Both routes took exactly two real polls total through that flush.

| Route | Stable-loop clean hits | Stable loop true polls (total through flush) | True polls during 2,048 unrelated edits | Dirty tokens with empty queues / rearms during churn |
| --- | ---: | ---: | ---: | ---: |
| JS | 19,999 | 2 (2) | 2,171 | 124 / 123 |
| Rust | 20,006 | 0 (2) | 2,172 | 124 / 123 |

The unrelated edits preserved green and left GPU attachment allocations unchanged at 128 bytes on both routes. A 4→5→4 assignment during backoff took one real queue read, did not rearm, and was immediately transparent to `readPixels`. After churn ended, both routes resumed clean hits. The fixture checked that equal-size assignments retain depth and stencil independently, and that a round trip resets both. Unit tests assert one stored token at most, replay against the old attachment, a dirty or nonempty final queue cannot publish the candidate, and dispose disables more polls. The additional dedicated Chrome fixture passed same-value, removed, namespaced, NamedNodeMap, Attr.value, noncanonical, zero and clamped-oversized attribute cases, document removal, shadow and iframe adoption, reattachment, overridden XPath fallback, retained Canvas2D publication, and unchanged viewport. The existing visible, hidden and detached fixture retains its same-task and post-composite assertions across all three routes.

The change does not address the [Task 100 DOM-only same-stack Canvas2D limit](100-render-after-resize.md) where an equal-size assignment replaces the public bitmap and no GL call or observer microtask has run yet.

| Browser and original CTS check | Result | Receipt |
| --- | --- | --- |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1 canvas-resize.spec.ts canvas-publication.spec.ts lifecycle.spec.ts read-pixels.spec.ts fresh-canvas-texture.spec.ts` | 21 passed. | `chrome.log`, `chrome-results.json` |
| Full one-worker headless `pnpm test:chrome --workers=1` | 250 passed. | `chrome-full.log`, `chrome-full-results.json` |
| Original resize CTS on `--backend all` | Original 41 passed all 11 assertions on every route on both arms. | `cts-resize-{A,B}/`, `cts-resize-comparison.json` |
| Affected original canvas, state and rendering CTS on `--backend all` | 30 files per route. Native passed all 30 (2,093 assertions). JS and Rust each passed 29 (2,005 passing assertions, one known failure). | `cts-{A,B}/`, `cts-comparison.json` |

The affected CTS results matched clean main file by file, including completion, assertion counts, and failure text. The exact original selector is `^conformance/canvas/render-after-resize-test\.html$`. The full affected selector is stored in `run-browser-checks.py`. Sources and unchanged assertions are from Khronos revision `39443210f7f81db4773eb104facadfb85d05dfa4`. The sole known failure, original 636 `rendering/clear-default-framebuffer-with-scissor-test.html`, is the [previously recorded same-stack Canvas2D observation](155-js-raster-snapshots.md#verification). Both cores report the same canvas color mismatch at (0, 0). No adapter or original test was changed.

## Frozen browser crossover

A was a clean detached checkout of main `d2f47b45b96a632eef2ebfdfcc7923d6aaa716f2`. B was the measured candidate `4fe5442c76e12c3cdd9ff0baa8d1e96749e7f59a`. The delivery amendment adds documentation only. Each arm ran `pnpm bench:baseline` under the shared Mini GPU lock in A1/B1/B2/A2 order. The Mini ran macOS 27.2.1 (26B131, Darwin 27.2.0), with hardware Apple M6 ANGLE Metal for native and Apple `metal-3` WebGPU for both cores, neither a fallback adapter.

The unchanged harness used one worker, isolated headless Chrome profiles, and three fresh-page rounds of 30 warmup and 120 measured frames per cell. Each of four arms verified all eight scenes × three routes, with equal audited inputs and work. That is 288 scene/route rounds and 34,560 timed frames. The timed interval includes scene code, input preparation and copies, semantic work and shared host CPU encoding/submission through `gl.flush()`. It excludes startup, rAF pacing, GPU completion, image capture and the extra audit frame. No wrappers or profiler were active during sampling. Timer steps were 0.005–0.020 ms in the external scenes and 0.005 ms in Three.js. The table shows pooled nearest-rank p50 / p95 **CPU ms/frame**, not FPS or GPU duration.

| Scene / route | A1 | B1 | B2 | A2 | B1 − A1 | B2 − A2 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| animometer/native | 2.915 / 3.635 | 2.875 / 3.465 | 2.825 / 3.155 | 2.890 / 3.650 | -0.040 / -0.170 | -0.065 / -0.495 |
| animometer/js | 7.145 / 7.385 | 6.620 / 6.810 | 6.690 / 6.895 | 7.235 / 7.435 | -0.525 / -0.575 | -0.545 / -0.540 |
| animometer/rust | 11.135 / 12.915 | 10.530 / 11.815 | 10.670 / 12.610 | 11.300 / 13.185 | -0.605 / -1.100 | -0.630 / -0.575 |
| animometer-attrib-256/native | 0.065 / 0.080 | 0.060 / 0.080 | 0.060 / 0.080 | 0.060 / 0.080 | -0.005 / 0.000 | 0.000 / 0.000 |
| animometer-attrib-256/js | 0.850 / 1.000 | 0.775 / 0.915 | 0.760 / 0.890 | 0.830 / 0.980 | -0.075 / -0.085 | -0.070 / -0.090 |
| animometer-attrib-256/rust | 1.095 / 1.310 | 1.035 / 1.245 | 1.045 / 1.235 | 1.110 / 1.340 | -0.060 / -0.065 | -0.065 / -0.105 |
| aquarium/native | 1.460 / 1.730 | 1.410 / 1.575 | 1.410 / 1.555 | 1.400 / 1.590 | -0.050 / -0.155 | +0.010 / -0.035 |
| aquarium/js | 3.415 / 4.385 | 3.405 / 4.075 | 3.370 / 4.110 | 3.340 / 4.040 | -0.010 / -0.310 | +0.030 / +0.070 |
| aquarium/rust | 3.735 / 4.515 | 3.815 / 4.700 | 3.700 / 4.470 | 3.835 / 4.685 | +0.080 / +0.185 | -0.135 / -0.215 |
| aquarium-20k/native | 3.735 / 3.985 | 3.675 / 3.930 | 3.690 / 3.945 | 3.730 / 3.970 | -0.060 / -0.055 | -0.040 / -0.025 |
| aquarium-20k/js | 10.015 / 10.505 | 9.500 / 9.935 | 9.500 / 9.985 | 10.180 / 10.695 | -0.515 / -0.570 | -0.680 / -0.710 |
| aquarium-20k/rust | 14.960 / 16.435 | 14.330 / 15.725 | 14.315 / 15.750 | 14.860 / 15.915 | -0.630 / -0.710 | -0.545 / -0.165 |
| cubemap/native | 0.650 / 0.785 | 0.680 / 0.845 | 0.650 / 0.800 | 0.630 / 0.790 | +0.030 / +0.060 | +0.020 / +0.010 |
| cubemap/js | 2.600 / 3.645 | 2.685 / 3.600 | 2.705 / 3.825 | 2.580 / 3.590 | +0.085 / -0.045 | +0.125 / +0.235 |
| cubemap/rust | 3.030 / 3.900 | 2.970 / 3.700 | 2.970 / 3.830 | 2.900 / 4.045 | -0.060 / -0.200 | +0.070 / -0.215 |
| suzanne-3000/native | 2.150 / 2.515 | 2.140 / 2.475 | 2.135 / 2.895 | 2.420 / 3.485 | -0.010 / -0.040 | -0.285 / -0.590 |
| suzanne-3000/js | 2.985 / 3.845 | 2.760 / 3.000 | 2.820 / 3.750 | 2.875 / 3.830 | -0.225 / -0.845 | -0.055 / -0.080 |
| suzanne-3000/rust | 3.810 / 4.630 | 3.975 / 4.650 | 3.860 / 4.645 | 4.015 / 4.690 | +0.165 / +0.020 | -0.155 / -0.045 |
| interactive-cubes/native | 2.690 / 5.390 | 3.050 / 5.755 | 2.925 / 6.050 | 4.220 / 5.645 | +0.360 / +0.365 | -1.295 / +0.405 |
| interactive-cubes/js | 4.180 / 5.060 | 3.775 / 4.840 | 4.060 / 4.885 | 4.375 / 4.935 | -0.405 / -0.220 | -0.315 / -0.050 |
| interactive-cubes/rust | 4.845 / 5.460 | 4.795 / 5.320 | 4.765 / 5.375 | 4.730 / 5.405 | -0.050 / -0.140 | +0.035 / -0.030 |
| shapes-four/native | 0.650 / 1.075 | 0.670 / 1.145 | 0.650 / 1.090 | 0.640 / 1.075 | +0.020 / +0.070 | +0.010 / +0.015 |
| shapes-four/js | 1.760 / 2.095 | 1.750 / 2.080 | 1.730 / 2.005 | 1.770 / 2.065 | -0.010 / -0.015 | -0.040 / -0.060 |
| shapes-four/rust | 1.770 / 2.115 | 1.730 / 2.060 | 1.725 / 2.090 | 1.735 / 1.975 | -0.040 / -0.055 | -0.010 / +0.115 |

- Animometer 20K p50 improved by 0.525–0.545 ms/frame on JS and 0.605–0.630 on Rust. Aquarium 20K p50 improved by 0.515–0.680 on JS and 0.545–0.630 on Rust. Both p95s improved on both routes in both orders. The guard is the only runtime change between arms. Retain the narrower benchmark finding rather than inferring a GPU or FPS gain.
- The unchanged report command compared B1/A1 and B2/A2 with [Task 158's reviewed noise](158-chrome-108-baseline.md#capture-review). One timing flag crossed its bound and paired-direction rule, an AB Suzanne/Rust median of +0.165 ms/frame versus a 0.060 ms bound. BA was −0.155 ms/frame. A focused A1/B1/B2/A2 repeat found −0.260 ms in AB and +0.355 in BA. The repeated candidate medians differed by 0.015 ms (3.920 and 3.935), while the repeated controls differed by 0.600 ms (4.180 and 3.580). The flag changed order rather than following B. Rust p95 improved in both repeat orders. The same-build follow-up below checked the guard directly.
- All changed Cube Map Refral comparisons were the same known one-pixel variation at (35,27), exact to historical captures, with at most seven RGB levels and unchanged alpha. Native Aquarium 20K image differences changed at most three of 480,000 pixels per pair, by at most two levels with no alpha change. Both Refral Aquarium routes remained byte-exact to their own controls and each other. Their existing native-vs-Refral differences were 9,098 and 7,760 pixels above RGB delta two for Aquarium 500 and 20K. The focused reverse-order capture repeat reproduced the historical Cube Map variation and at most two one-level native Aquarium pixels. Refral Aquarium JS remained byte-exact in every repeated capture. The small Cube Map JS p50 increases in the frozen passes were within reviewed noise and reversed in this focused repeat (−0.105 ms p50 and −0.245 ms p95). No image threshold was modified.

The existing benchmark snapshots expose the host counters outside the timed interval. The deltas below were identical in each of the six candidate rounds per cell, measured across 120 frames. Rust includes FIFO pre-replay checks, whereas JS only observes at default-target use. Cube Map spends most of its draws on offscreen FBOs, so most of its JS draws have no observation site.

| Scene / route | Host draws | Clean guard hits | True polls | False invalidations / rearms |
| --- | ---: | ---: | ---: | ---: |
| Animometer 20K / JS | 2,400,000 | 2,400,120 | 0 | 0 / 0 |
| Animometer 20K / Rust | 2,400,000 | 2,403,480 | 0 | 0 / 0 |
| Aquarium 20K / JS | 2,413,200 | 2,413,320 | 240 | 120 / 120 |
| Aquarium 20K / Rust | 2,413,200 | 2,416,440 | 240 | 120 / 120 |
| Suzanne / JS | 311,964 | 312,084 | 0 | 0 / 0 |
| Suzanne / Rust | 311,964 | 312,564 | 0 | 0 / 0 |
| Cube Map / JS | 21,120 | 3,240 | 240 | 120 / 120 |
| Cube Map / Rust | 21,120 | 22,200 | 240 | 120 / 120 |

Quiet documents stayed on the clean branch. Aquarium and Cube Map each incurred one dirty poll and one final empty check per frame, not per draw. This counter audit is separate from the direct native-call wrapper in the correctness test.

### Suzanne guard-on/guard-off follow-up

A separate one-worker Mini lock session compared the same pinned Suzanne workload on main, the candidate with the native XPath evaluator absent before module initialization, and the normal candidate. All three covered six fresh-page rounds per core in balanced order, each with 30 warmup and 120 timed frames and identical work and hardware. The evaluator override existed only before loading the module, with no call tracing in sampled work. The normal candidate took zero real queue reads in every sampled round. The forced fallback took 312,084 per JS round and 312,564 per Rust round. The columns below pool 720 CPU samples per variant and route within this follow-up, not with the frozen campaign.

| Core | Clean main | Candidate, ordinary polling | Candidate, XPath guard |
| --- | ---: | ---: | ---: |
| JS | 4.655 / 4.820 | 4.655 / 4.870 | 4.560 / 4.730 |
| Rust | 4.705 / 5.230 | 4.675 / 5.235 | 4.630 / 5.095 |

Against clean main, the normal candidate had lower p50 in six of six JS rounds and four of six Rust rounds, and lower p95 in five of six rounds for each. Against forced polling, p50 improved in five of six JS and four of six Rust rounds. The frozen Suzanne alert did not reproduce as a consistent slowdown attributable to the guard.

## Receipts and handoff

Ignored receipts are rooted at `artifacts/perf-investigation/task-168/`.

| Evidence | Files |
| --- | --- |
| Build, browser and source identity | `build-sha256.log`, `chrome-version.log`, `measured-candidate.sha`, `measured-candidate.patch`, `benchmark-environment.json` |
| Pinned XPath and real-call audit | `xpath-qualification.json`, `resize-counters-{js,rust}.json`, `attachment-observation.json` |
| Targeted and complete browser suite | `chrome.log`, `chrome-results.json`, `chrome-full.log`, `chrome-full-results.json` |
| Original CTS inventories and assertions | `cts-resize-{A,B}/`, `cts-{A,B}/`, `cts-resize-comparison.json`, `cts-comparison.json`, `run-browser-checks.py` |
| Four uninstrumented benchmark arms | `baselines/{A1,B1,B2,A2}/`, `{A1,B1,B2,A2}.log`, `run-baselines.sh`, `AB-comparison.json`, `BA-comparison.json`, `noise-reviewed.json`, `benchmark-resize-audit.json` |
| Timing and capture flag review | `timing-repeat/`, `timing-repeat-comparison.json`, `suzanne-ablation/`, `image-review.json`, `image-history.json`, `image-repeat/`, `image-repeat-summary.json` |
| Delivery | `delivery.json`, `required-check.log`, `current-head-checks.json` |

The PR targets main from the task branch. Integration is left to the coordinator.
