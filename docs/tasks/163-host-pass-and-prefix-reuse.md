# 163 Shared host active-pass and vertex prefix reuse

Reduce shared BrowserHost draw costs found in the post-162 symbolized Mini profiles of clean main `c5d289f`. In the JS Animometer attributes workload, vertex prefix planning and geometry cache access took 46.4% of non-idle samples. Both cores also repeat pass and uniform bookkeeping. Rust reply replay repeats DOM resize polls within a single synchronous drain.

## Scope and plan

Own `packages/browser-host`, the optional drawing-surface replay hook in `packages/core-api/src/execution.ts`, its caller in `packages/core-wasm/src/batch.ts`, associated tests, and this record. Use the pinned compiler, existing release Wasm, and frozen benchmark fixtures. There are no changes to either semantic core, the Wasm binary or ABI, shader-stage layout, render workload, or CI policy.

1. Retain the minimum fully packed vertex capacity of an admitted array draw. Advance the contiguous planner cursor on reuse without reentering the cache. Keep the existing index representation, fallback paths and working-set limits.
2. Scope redundant observer polling to synchronous Rust reply consumption. Initial drain and enqueue polls still run, including on nested drains.
3. Reuse already encoded bindings only for compatible default-target triangles in the same live pass. Invalidate on pass/state/resource boundaries, including in-pass clears and ordered framebuffer writes.
4. Cache uniform layout sizing and page/group lookups and add an allocation-free immediate bind. Preserve the staged bytes, upload ordering and retention.
5. Run `pnpm check`, `pnpm ci:check`, `pnpm rust:test:wasm`, the single-worker headless Chrome suite, and the requested original CTS directories on all three backends.
6. Run all 24 cells of the [v1 baseline](139-browser-performance-baseline.md) in A1/B1/B2/A2 order using the [Chrome .108 calibration](158-chrome-108-baseline.md). Verify work, uploads, images and errors. Push an atomic PR, verify `ci/required` on its head, and leave it open for review.

The host preserves draw snapshots and execution order in [ADR 005](../adr/005-drawing-core-boundary.md), canonical resource versions in [ADR 006](../adr/006-resource-execution.md), packed vertex and index semantics in [ADR 011](../adr/011-vertex-input-and-topology.md), and ordered sampled-image effects in [ADR 012](../adr/012-ordered-texture-mipmaps.md). No new WebGL inputs, transitions or errors are introduced. Regressions exercise the existing draw, clear and sampling assertions in the [specification map](../spec-map.md).

## Design and invariants

- **Resident geometry.** Array prefixes and exact indexed working sets use distinct keys. A usable array set requires all streams to be versioned and cache admission to succeed. Its capacity is the shortest actually packed stream, never a padded buffer size. Reusing the set advances the prefix planner's end without rebuilding keys or probing the LRU. The proven ordered versions stay unchanged, so the first contiguous draw past capacity can grow again. Geometry misses drop the shortcut before eviction. Points, expanded indices, restart widening, unversioned attributes and constants keep the existing paths and the 32 MiB / 512-entry budget.
- **Rust replay.** The existing resize barrier still polls before enqueue and drain. The optional drawing-surface callback marks only synchronous consumption of the framed reply. The depth counter restores correctly on nesting and throws, and the barrier's polling closure bypasses suppression even in a nested drain. Only redundant observer polling during target resolution is skipped. Canvas size handling, equal-size republication, DOM fresh-texture and visibility checks, and OffscreenCanvas discard handling are unchanged. Public JS draws have no replay scope.
- **Active default render pass.** A compatible triangle draw uses the same pass and canonical target, executable and immutable raster snapshot, mode, packed stream layout and coverage, equivalent sampled bindings at the same write epoch, and exact versioned index range for indexed draws. It stages and binds group 0 and emits the draw without revisiting pipeline, geometry or the other groups. Clear invalidates even when it keeps the same GPU render pass, and again after target resolution in case a resize barrier replayed draws. Incompatible draws, passes ending, target resets, flush, disposal and storage changes also abandon the record. Ordered FBO writes still bump the epoch and later sampling resolves the current content.
- **Uniform arena.** Repeated layouts reuse sizing and stride, and repeated page/layout pairs bypass the group map. Immediate binding uses one- and two-offset scratch arrays consumed synchronously by WebGPU. The original stage API still returns independent offsets. Binding padding, byte lengths, alignment gaps, rollover, upload order and the two retained pages are unchanged.

## Correctness receipts

| Gate | Result |
| --- | --- |
| `pnpm check` | Passed TypeScript, 298 unit tests, 79 Node tooling tests, 9 Python tooling tests, Rust formatting and Clippy, 83 native Rust tests, and 58 support entries. |
| `pnpm ci:check` | Passed six CI-policy tests, commit convention, local Markdown links and support metadata. |
| `pnpm rust:test:wasm` | 85/85 passed on the unchanged release Wasm. |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1` | 241/241 passed, no skips, unexpected outcomes or flakes. |
| Selected original CTS on native, JS and Rust | 72/72 original files passed on each route. Native had 9,395 passing assertions and each Refral core had 6,971. No failed or skipped assertions. The framebuffer-texture-switch original passed all 9 assertions on each route. |

Mock tests distinguish the resident-geometry hit from the active-pass hit, follow 3→6→8→9→12→15→16→19→32→33 with planner/cache spies, and check short-stream capacity, sparse misses, changed versions and formats, unversioned attributes, eviction and retirement. They also verify exact indexed draws, raster, shader, mode and vertex location changes, draw → same-pass clear → draw, FBO write → sample, nested replay and thrown callbacks, and independent staged offsets across padding, rollover and page retention. The real Chrome suite includes adjacent geometry, ordered mip sampling, resizing, and default/OffscreenCanvas behavior.

Reproduce the selected CTS gate with:

```sh
MINI=/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-163
SELECT='^conformance/(uniforms|attribs|buffers|state|textures/misc/(texture-mips|cube-map|tex-input)|rendering/framebuffer-texture-switch)'
REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm conformance:run --backend all --include "$SELECT" --output "$MINI/cts"
```

## Frozen v1 crossover

Clean main `c5d289f31221bc8bb07f6d6e2a552376badcc2c1` (A) versus clean candidate runtime `17f74bba32145d383d3addd294ecdc364eead6b5` (B), in A1/B1/B2/A2 order. The delivery amendment changes only this record. Both arms used compiler Wasm SHA-256 `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14` and identical Rust 1.94.1 release Wasm SHA-256 `24c856a13f49707f59ae9285445af8f1f2985edcba958af4955e55e016b40d76` (ABI 7, resource protocol 8, batch protocol 1).

The Apple M6 Mini ran macOS 27.2.1 (Darwin 27.2.0), Node 24.14.0, pnpm 10.12.3, Playwright 1.65.0 and installed headless Chrome 158.0.8127.108 with isolated profiles, one GPU worker and the shared GPU lock. Native used ANGLE Metal on Apple M6. Both Refral routes used the hardware Apple `metal-3` WebGPU adapter with `isFallbackAdapter: false`.

Each of the four `pnpm bench:baseline` passes used three fresh-page rounds per route and scene, with 30 warmup and 120 measured frames per round. The nearest-rank p50 and p95 pool 360 frames per cell. CPU ms/frame includes scene work, input preparation/copies, GL processing and shared-host encoding/submission through `gl.flush()`. It excludes startup, GPU completion, rAF pacing, audit and capture. This is not GPU duration or FPS. Timer steps ranged from 0.005 to 0.020 ms for external scenes and were 0.005 ms for Three.js.

The stock comparator uses `node tools/browser-baseline-report.mjs "$B1" "$A1" "$NOISE"` for AB and `node tools/browser-baseline-report.mjs "$B2" "$A2" "$NOISE"` for BA. The noise argument is the [reviewed Task 158 control](158-chrome-108-baseline.md#capture-review). All values are CPU ms/frame and Δ is B minus its paired A in both orders.

| Scene | Route | AB A1 → B1 p50 / p95 | AB Δ | BA A2 → B2 p50 / p95 | BA Δ |
| --- | --- | ---: | ---: | ---: | ---: |
| Animometer 20K | Native | 2.900 / 3.380 → 2.885 / 3.475 | -0.015 / +0.095 | 2.820 / 3.285 → 2.930 / 3.550 | +0.110 / +0.265 |
| Animometer 20K | JS | 13.175 / 13.365 → 11.165 / 11.525 | -2.010 / -1.840 | 13.270 / 13.720 → 11.160 / 11.440 | -2.110 / -2.280 |
| Animometer 20K | Rust | 17.470 / 18.630 → 16.305 / 17.320 | -1.165 / -1.310 | 17.460 / 18.510 → 15.285 / 17.475 | -2.175 / -1.035 |
| Animometer attrs 256 | Native | 0.065 / 0.085 → 0.065 / 0.085 | 0.000 / 0.000 | 0.065 / 0.085 → 0.065 / 0.080 | 0.000 / -0.005 |
| Animometer attrs 256 | JS | 3.545 / 4.180 → 1.195 / 1.485 | -2.350 / -2.695 | 3.705 / 4.220 → 1.200 / 1.420 | -2.505 / -2.800 |
| Animometer attrs 256 | Rust | 3.915 / 4.595 → 1.345 / 1.845 | -2.570 / -2.750 | 3.835 / 4.540 → 1.325 / 1.820 | -2.510 / -2.720 |
| Aquarium 500 | Native | 1.400 / 1.600 → 1.390 / 1.590 | -0.010 / -0.010 | 1.420 / 1.605 → 1.420 / 1.605 | 0.000 / 0.000 |
| Aquarium 500 | JS | 4.120 / 4.895 → 3.785 / 4.460 | -0.335 / -0.435 | 3.955 / 4.595 → 3.810 / 4.580 | -0.145 / -0.015 |
| Aquarium 500 | Rust | 4.120 / 5.160 → 4.065 / 4.925 | -0.055 / -0.235 | 4.205 / 5.205 → 4.125 / 4.905 | -0.080 / -0.300 |
| Aquarium 20K | Native | 3.650 / 3.785 → 3.645 / 3.845 | -0.005 / +0.060 | 3.710 / 3.880 → 3.625 / 3.945 | -0.085 / +0.065 |
| Aquarium 20K | JS | 23.940 / 25.680 → 19.185 / 20.835 | -4.755 / -4.845 | 23.780 / 25.425 → 19.485 / 21.110 | -4.295 / -4.315 |
| Aquarium 20K | Rust | 27.545 / 29.015 → 22.245 / 23.840 | -5.300 / -5.175 | 27.385 / 28.830 → 22.080 / 23.675 | -5.305 / -5.155 |
| Dynamic Cube Map | Native | 0.660 / 0.805 → 0.650 / 0.780 | -0.010 / -0.025 | 0.660 / 0.800 → 0.655 / 0.785 | -0.005 / -0.015 |
| Dynamic Cube Map | JS | 2.515 / 3.650 → 2.710 / 3.675 | +0.195 / +0.025 | 2.615 / 3.570 → 2.580 / 3.460 | -0.035 / -0.110 |
| Dynamic Cube Map | Rust | 3.005 / 3.615 → 2.895 / 3.610 | -0.110 / -0.005 | 3.105 / 3.760 → 3.090 / 3.885 | -0.015 / +0.125 |
| Suzanne 3000 | Native | 2.160 / 2.605 → 2.160 / 2.480 | 0.000 / -0.125 | 2.255 / 3.320 → 2.465 / 3.560 | +0.210 / +0.240 |
| Suzanne 3000 | JS | 4.545 / 5.005 → 4.205 / 4.710 | -0.340 / -0.295 | 4.595 / 5.055 → 4.275 / 4.775 | -0.320 / -0.280 |
| Suzanne 3000 | Rust | 4.755 / 5.275 → 4.705 / 5.190 | -0.050 / -0.085 | 4.770 / 5.255 → 4.595 / 5.130 | -0.175 / -0.125 |
| Cubes 2000 | Native | 2.750 / 5.765 → 2.825 / 5.775 | +0.075 / +0.010 | 3.550 / 6.090 → 3.690 / 5.925 | +0.140 / -0.165 |
| Cubes 2000 | JS | 4.910 / 5.265 → 4.580 / 5.455 | -0.330 / +0.190 | 4.930 / 5.205 → 4.620 / 5.170 | -0.310 / -0.035 |
| Cubes 2000 | Rust | 4.955 / 5.530 → 4.870 / 5.550 | -0.085 / +0.020 | 5.015 / 5.380 → 4.780 / 5.255 | -0.235 / -0.125 |
| Shapes four | Native | 0.645 / 0.950 → 0.665 / 1.045 | +0.020 / +0.095 | 0.630 / 1.040 → 0.620 / 0.990 | -0.010 / -0.050 |
| Shapes four | JS | 1.745 / 1.995 → 1.745 / 2.020 | 0.000 / +0.025 | 1.795 / 2.090 → 1.815 / 2.050 | +0.020 / -0.040 |
| Shapes four | Rust | 1.860 / 2.180 → 1.835 / 2.145 | -0.025 / -0.035 | 1.840 / 2.085 → 1.795 / 2.110 | -0.045 / +0.025 |

Attrib-256 p50 fell by 2.350 / 2.505 ms on JS (66% / 68%) and 2.570 / 2.510 ms on Rust (66% / 65%) in AB / BA. Aquarium 20K p50 improved by 4.755 / 4.295 ms on JS and 5.300 / 5.305 ms on Rust. Original Animometer p50 improved on both cores in both orders. Native sentinels stayed within the reviewed bounds. No native recalibration was run.

The stock guard flagged only Rust Cube Map p95, up 0.125 ms in BA against a 0.105 ms bound, with a 0.005 ms improvement in AB. One focused Rust-only A1/B1/B2/A2 repeat used the same three rounds and frame counts. Its p50/p95 deltas were +0.020/+0.240 ms (AB) and −0.040/−0.110 ms (BA). The positive tail alert recurred in the other order, while each reverse pair went the opposite way. That leaves an intermittent tail signal for review, not a confirmed order-independent regression or a demonstrated Cube Map speedup. The focused run does not replace the frozen table.

### Work and captures

- The four passes completed all 288 scene/route/round runs and 34,560 timed frames with no GL, GPU or page errors. External audit draw counts matched at 20,000 and 256 for Animometer, 610 and 20,110 for Aquarium, and 176 for Cube Map. Original Animometer matched 120,000 audited uniform calls. All Three.js per-frame poses, calls and primitive counts matched. Every paired Refral round matched host draws, passes, submissions, copies, uploaded bytes, bind groups and pipelines, and the measured Rust batch counters matched. The focused Rust Cube Map rounds also matched their 176 audit draws and were error-free.
- 131 of 144 paired same-route captures were exact decoded RGBA matches. Five native Aquarium 20K pairs differed at one or two pixels, at most one RGB level. Five JS and three Rust Cube Map pairs switched between the two known variants at (35,27), with maximum RGB delta 7. No paired alpha values changed. Every changed candidate capture exactly matched a historical same-route capture, including the six that the stock comparator marked as unseen in their paired control.
- The Aquarium native visual exception remains unchanged, with 9,098 and 7,760 pixels over RGB delta 2 in the 500- and 20K-fish scenes. Both Refral routes stayed RGBA-exact with each other and across builds in both scenes. Every other scene met the unchanged native tolerance.

### Uniform ownership and retention probes

The [Task 130 probes](130-draw-snapshot-reuse.md#mini-js-memory) ran again on clean A/B archives with the same JS scenes. All captured uniform views stayed byte-exact. Dense retained backing was unchanged for Suzanne, Cubes and Shapes at 589,824 / 589,824 / 131,072 bytes. Sparsely holding one draw per frame for 16 frames still pinned 1,048,576 bytes in each scene, an intentional probe of caller-side snapshot retention. Three live runs per scene/build sampled renderer-isolate backing storage every five frames. Sampled peak ranges in MiB were 16.11–16.31 → 15.20–16.20 for Suzanne, 18.34–19.34 → 18.80–19.36 for Cubes, and 11.83–11.98 → 11.86–11.99 for Shapes. After final GC the sampled backing was 20,480 bytes higher on B in each scene. These are renderer-isolate backing measurements, not GPU or process memory.

## Mini evidence and delivery

Paths below are relative to `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-163/`.

| Evidence | Path |
| --- | --- |
| Raw frames, images, builds and full harness logs | `campaigns/A1/`, `campaigns/B1/`, `campaigns/B2/`, `campaigns/A2/` and `A1.log`, `B1.log`, `B2.log`, `A2.log`. Original paths are in the matching `.path` files. |
| Reproduction, pooled and per-round quantiles | `run-baselines.sh`, `baselines.log`, `AB-comparison.json`, `BA-comparison.json`. Noise file is `../chrome-108-baseline/noise-reviewed.json`. |
| Raw work, errors and exact capture review | `host-work.json`, `image-work-review.json`, `historical-image-matches.json`. |
| Focused Rust Cube Map follow-up | `timing-repeat/`, `timing-repeat-comparison.json`. |
| Uniform retention and renderer backing | `memory-2026-12-05T02-33-02.739Z/memory.json`, `memory.log`, `memory.mjs`. |
| Correctness | `doctor.log`, `check.log`, `ci-check.log`, `rust-test-wasm.log`, `chrome.log`, `chrome-results.json`, `cts/`, `cts.log`. |
| Delivery receipts | `delivery.json`, `required-check.log`, `current-head-checks.json`. The PR is left open for supervisor review, without merge or auto-merge. |
