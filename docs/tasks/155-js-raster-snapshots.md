# 155 JS raster snapshot reuse

Promote the JS portion of round 149's `ef5fd60` onto main `d5a02a0`, matching the reuse already on main for Rust batch replies. See the [candidate archive](153-mini-candidate-archive.md), [drawing contract](../core-api.md), and [resource execution ADR](../adr/006-resource-execution.md). Scope is `packages/core-js/src/context.ts`, its drawing and raster tests, and this record. No Rust, Wasm, host, or public support changes.

The [specification map](../spec-map.md#task-020-resource-and-rtt-mapping) covers the pinned WebGL raster APIs and GLES 2.0 §§3.5 and 4.1. Keep existing validation and errors. Successful setters update live state, rejected calls leave it intact, and each emitted draw or clear observes state at its call. Reuse one detached snapshot per context until a raster write, clear the cache on loss, and confirm the host only reads the shared snapshot.

Acceptance uses the existing Mini compiler and Rust Wasm artifacts and the pinned sources. Run `pnpm check`, `pnpm ci:check`, one-worker headless Chrome, and the original state/raster CTS selection. If the scissored default-framebuffer clear fails, compare it against clean main on the same Chrome build. Run the three JS benchmarks sequentially in A1/B1/B2/A2 order, checking draws, errors, and captures. Save evidence under `artifacts/perf-investigation/task-155/` in the Mini's primary checkout. Push one atomic commit and require `ci/required` on the PR head. Leave the PR open for supervisor review.

## Change

Draw and clear both use `captureRaster()`. Every live raster write after construction goes through `writableRaster`, including nested stencil-face updates, polygon offset and its clamp, depth clamp, and clear-stencil. Invalid calls do not invalidate the cached snapshot. The snapshot is detached from live state and BrowserHost only reads it, including the nested values it retains for pipeline and pass bindings. Context loss drops the cache through `markLost()`, disposal takes the same path, and restoration creates a fresh generation. Regression tests cover identity reuse across draw and clear, preserved earlier states after writes, rejected writes, extensions, and context isolation.

## Verification

- `pnpm check` passed (258 unit, 79 Node tooling, 9 Python tooling, 78 native Rust tests, and 58 support entries).
- `pnpm ci:check` passed (6 CI policy tests, Markdown and support checks). The affected-module selector picked JS only.
- `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1` passed all 232 Chrome tests with no skips or retries, including context loss/restoration.
- `pnpm conformance:run --backend all --screenshots --include '^conformance/state/|^conformance/rendering/(cull-face|polygon-offset|scissor|clear-default-framebuffer-with-scissor-test)'` selected 12 original files on Chrome 158.0.8127.108. Candidate and clean `d5a02a0` matched file by file, including assertion counts and failure text. Native passed 12/12 (881 assertions). JS and Rust each passed 11/12 (793 passing assertions, one failure). The sole failing file on both revisions was `conformance/rendering/clear-default-framebuffer-with-scissor-test.html`, with 1 pass and 1 fail on JS and Rust (native 1 pass, 0 fail). Both cores reported “The canvas color at (0, 0) is not expected.” This reproduces the pre-existing baseline failure and is not a patch regression.

## Paired JS CPU benchmark

Mac mini Apple M6, macOS 27.2.1 (26B131), Node 24.14.0, headless Chrome 158.0.8127.108, hardware Apple WebGPU (`metal-3`, not fallback). Ran under the shared Mini GPU lock in A1/B1/B2/A2 order with no concurrent builds. A was clean `d5a02a0`. B was the replayed JS patch whose runtime diff is saved as `candidate.patch`. All arms used the same locked scene sources and compiler/Wasm artifacts, hashed in each arm's `environment.json`.

`REFRAL_CASES=animometer,aquarium-20k,cubemap REFRAL_BACKENDS=js REFRAL_BENCHMARK=1 REFRAL_WARMUP=30 REFRAL_SAMPLES=120 REFRAL_ROUNDS=3 node tools/external-benchmarks.mjs` ran three independent rounds per arm with 30 warmup frames and 120 measured frames each. Each cell reports nearest-rank p50/p95 over its 360 CPU samples. Timing starts before the scene callbacks and ends after `gl.flush()`. It includes scene work, API input preparation and copies, JS dispatch, and shared host CPU encoding/submission. It excludes startup, rAF pacing, GPU completion, and capture. Observed timer steps were about 0.005–0.010 ms.

| JS scene | A1 → B1 p50/p95 | AB Δ p50/p95 | A2 → B2 p50/p95 | BA Δ p50/p95 |
| --- | ---: | ---: | ---: | ---: |
| Animometer | 24.720 / 25.950 → 23.550 / 24.650 | −1.170 / −1.300 | 24.980 / 26.125 → 23.625 / 24.765 | −1.355 / −1.360 |
| Aquarium 20K | 41.850 / 43.470 → 41.485 / 42.950 | −0.365 / −0.520 | 42.075 / 43.710 → 40.775 / 42.260 | −1.300 / −1.450 |
| Dynamic Cube Map | 3.105 / 4.100 → 2.965 / 4.120 | −0.140 / +0.020 | 2.940 / 3.890 → 3.105 / 4.295 | +0.165 / +0.405 |

All values are CPU ms/frame and Δ is candidate minus main. Animometer and Aquarium improved at both percentiles in both orders. Cube Map p50 changed direction and p95 was higher in both orders, by 0.020 and 0.405 ms. This paired run alone does not resolve that tail difference.

All 36 runs had zero GL, host, or page errors and equal audit draws per scene (20,000, 20,110, and 176 respectively). Animometer and Aquarium captures were pixel-exact in every pair. For Cube Map, two reverse-order round pairs differed by one pixel each (maximum channel delta 7). Both decoded candidate captures matched exact captures from clean-main rounds of this run, so there was no new candidate image.

Mini evidence root is `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-155/`. `checks/` holds local receipts, `cts/{candidate,main}/` holds the original-runner JSON and captures, and `cts/comparison.json` records the baseline comparison. Benchmark samples, audits, and PNGs are in `{A1,B1,B2,A2}/`. `comparison.json` has pooled and per-round comparisons and decoded capture hashes. Delivery head and required-check status are recorded in `delivery.json` after CI. No merge or auto-merge is requested.
