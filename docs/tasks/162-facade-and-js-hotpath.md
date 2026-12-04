# 162 WebGL facade and JS core hot paths

Reduce facade dispatch and conversion overhead for both cores, and remove repeated uniform and draw state work from the JS core. Base is `da83f1c`. Own `packages/webgl`, `packages/core-js`, affected tests and this record. Keep Rust/Wasm, the ABI, BrowserHost, the compiler and the frozen workloads unchanged. Use the locked Mini toolchain and the same pinned compiler and release Wasm on both arms.

1. Consolidate per-generation dispatch without changing context or resource brands. Convert draw and vertex-pointer arguments once, in IDL order. Use one intrinsic owned copy for matching fixed-length vector arrays without an identity cache.
2. Resolve sampler bindings and uniform setter targets per link. Reuse immutable draw texture parameters, buffer version keys and the empty inactive fragment payload. Keep validation, input consumption and queued versions intact.
3. Run `pnpm check`, `pnpm ci:check`, `pnpm rust:test:wasm`, the full one-worker headless Chrome suite and the selected original CTS on all three routes. Compare CTS with clean main.
4. Run the complete frozen v1 suite in A1/B1/B2/A2 order against clean main using the [Task 158 reviewed noise envelope](158-chrome-108-baseline.md). Record the 24 cells, equal work, errors and capture review. Open the PR and leave it unmerged after `ci/required`.

## Behavior and ownership

The [specification map](../spec-map.md) pins WebGL1 and its IDL at `39443210`. The draw and pointer arguments use Web IDL unsigned/signed 32-bit conversions and a signed 64-bit byte offset. Receiver and arity checks precede conversion, conversion precedes GL validation, and direct BigInt input throws a JavaScript TypeError. Rejected drawing and attribute calls preserve the prior state. Link, current program and location checks follow WebGL uniform rules and GLES 2.0.25 §2.10.4. Successful relinks reset values and invalidate locations, and failed relinks invalidate updates and draws. The facade must own a copy of fixed shared values and reject detached or variable-length matching typed arrays. Buffer and texture updates follow the draw-time snapshot rules in [ADR 006](../adr/006-resource-execution.md) and [ADR 011](../adr/011-vertex-input-and-topology.md).

## Implementation

- The realm still shares a single context prototype. Each prototype method brand-checks the receiver, then reads its generation's dispatch table. A restored context replaces the table without rebinding or replacing public methods. The table sends hot calls directly to a buffer, program or resource handler with the original argument array. Slow properties, extension queries and unhandled operations keep the existing fallback. Prepared-realm query adaptation still runs after dispatch.
- The draw and pointer calls share the signed offset converter with buffer APIs. Safe integer offsets take no BigInt path. Wide numbers take one signed 64-bit conversion. Matching vector typed arrays use the intrinsic same-type constructor for a single owned copy, avoiding user-defined metadata, iteration and species. Fresh and reused arrays take the same path. The existing synchronous matrix view optimization is unchanged for ordinary buffers. Shared inputs are always copied to non-shared storage before either core consumes them.
- A Buffer version key combines object identity, storage generation and content version. Successful allocation or nonempty subdata invalidates the cached key together with the data change. Draws retain their old bytes and keys. Texture parameter updates publish a frozen replacement only when validated state changes and invalidate the sampled mip chain at the same point. Earlier draws retain their previous parameter record.
- Link resolves names into numeric or sampler targets, builds the ordered sampler list, and precomputes unit arrays and sampler target flags. Uniform locations reference that link's storage directly. Owner, current program, link status and link generation still gate every setter. A successful relink starts fresh storage and resets sampler conflict state. JS draw and uniform routing bypasses reflective dispatch, and scalar setters write components without an intermediate array. Active stages keep their draw-time uniform snapshots. An inactive fragment stage uses one shared empty view, which BrowserHost already treats as having no binding.

## Correctness

| Gate | Result |
| --- | --- |
| `pnpm run doctor` | Locked Node 24.14.0, pnpm 10.12.3, Rust 1.94.1 and Chrome 158.0.8127.108. Pinned compiler and unchanged release Wasm reused. |
| `pnpm check` | Passed TypeScript, 289 CPU unit tests, 79 Node and 9 Python tooling tests, 83 native Rust tests, and 58 support entries. |
| `pnpm ci:check` | Passed CI policy, commit, Markdown link and support checks. |
| `pnpm rust:test:wasm` | All 85 actual-Wasm tests passed against the copied release module. |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1` | 241 passed, with no failures, skips or flaky tests. |
| Selected original CTS, all three routes | All 71 files passed on each route, matching clean main per file. Native passed 9,386 assertions and JS and Rust each passed 6,962. Zero new failures, skips or timeouts. |

The CPU regressions cover public receiver brands and arity, conversion order, wide and negative fractional offsets, saved method calls across restoration, detached, resizable and shared typed-array inputs, ignored property overrides, relink invalidation, indexed and vertex data versions across writes, frozen sampler parameters, and empty fragment payload reuse. The real Chrome suite exercises both cores on the same facade and host. The CTS run uses the original source and assertions with the existing adapter. Reproduce it with:

```sh
MINI=/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-162
SELECT='^conformance/(uniforms|attribs|buffers|state|textures/misc/(texture-mips|cube-map|tex-input))'
REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm conformance:run --backend all --include "$SELECT" --output "$MINI/cts"
```

## Frozen v1 crossover

All four passes ran in A1/B1/B2/A2 order under the shared Mini GPU lock. A used clean main `da83f1c35fd4fb8215c78a36de57e46c2326389e`. B used clean runtime revision `cc7b257a98afda6dfe87d468b3df53d9627ee54b`; the delivery amendment changes only this record. Both arms used compiler Wasm SHA-256 `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14` and the same Rust 1.94.1 release Wasm, ABI 7/resource protocol 8, SHA-256 `24c856a13f49707f59ae9285445af8f1f2985edcba958af4955e55e016b40d76`.

The Apple M6 Mini ran macOS 27.2.1 (Darwin 27.2.0), Node 24.14.0, pnpm 10.12.3, and headless Chrome 158.0.8127.108 on the installed Playwright `chrome` channel with one worker and an isolated profile. Native used ANGLE Metal on Apple M6, and both Refral routes used hardware Apple `metal-3` WebGPU (`isFallbackAdapter: false`). Each pass used three fresh-page rounds per cell with 30 warmup and 120 measured frames each. The nearest-rank p50 and p95 pool 360 measurements per cell. CPU ms/frame includes scene work, input preparation and copying, GL dispatch and semantic work, and shared-host CPU encoding/submission through `gl.flush()`. It excludes startup, rAF pacing, audit, capture and GPU completion. This is not GPU time or FPS. Timer steps were 0.005–0.020 ms for external scenes and 0.005 ms for Three.js.

Run the stock comparator as `node tools/browser-baseline-report.mjs "$B1" "$A1" "$NOISE"` and then `node tools/browser-baseline-report.mjs "$B2" "$A2" "$NOISE"`. `NOISE` is the Task 158 reviewed noise file listed below. Δ is B minus paired A in both orders, so negative is faster.

| Scene | Route | AB A1 → B1 p50 / p95 | AB Δ | BA A2 → B2 p50 / p95 | BA Δ |
| --- | --- | ---: | ---: | ---: | ---: |
| Animometer 20K | Native | 2.840 / 3.300 → 2.835 / 3.145 | -0.005 / -0.155 | 2.890 / 3.250 → 2.895 / 3.550 | +0.005 / +0.300 |
| Animometer 20K | JS | 20.065 / 21.140 → 13.265 / 13.590 | -6.800 / -7.550 | 20.210 / 21.250 → 13.220 / 13.795 | -6.990 / -7.455 |
| Animometer 20K | Rust | 19.170 / 20.130 → 17.555 / 18.370 | -1.615 / -1.760 | 19.175 / 20.170 → 17.550 / 18.545 | -1.625 / -1.625 |
| Animometer attrs 256 | Native | 0.065 / 0.080 → 0.060 / 0.080 | -0.005 / 0.000 | 0.065 / 0.085 → 0.065 / 0.080 | 0.000 / -0.005 |
| Animometer attrs 256 | JS | 4.040 / 4.590 → 3.410 / 4.140 | -0.630 / -0.450 | 3.835 / 4.525 → 3.635 / 4.205 | -0.200 / -0.320 |
| Animometer attrs 256 | Rust | 3.980 / 4.540 → 3.080 / 4.435 | -0.900 / -0.105 | 3.875 / 4.665 → 3.720 / 4.585 | -0.155 / -0.080 |
| Aquarium 500 | Native | 1.430 / 1.635 → 1.420 / 1.600 | -0.010 / -0.035 | 1.450 / 1.650 → 1.415 / 1.605 | -0.035 / -0.045 |
| Aquarium 500 | JS | 4.245 / 4.945 → 3.875 / 4.570 | -0.370 / -0.375 | 4.300 / 5.075 → 3.955 / 4.620 | -0.345 / -0.455 |
| Aquarium 500 | Rust | 4.315 / 5.150 → 4.085 / 4.955 | -0.230 / -0.195 | 4.195 / 5.190 → 4.045 / 4.970 | -0.150 / -0.220 |
| Aquarium 20K | Native | 3.660 / 3.900 → 3.695 / 3.920 | +0.035 / +0.020 | 3.665 / 3.905 → 3.680 / 3.885 | +0.015 / -0.020 |
| Aquarium 20K | JS | 33.790 / 35.395 → 23.840 / 25.415 | -9.950 / -9.980 | 33.560 / 35.165 → 23.710 / 25.390 | -9.850 / -9.775 |
| Aquarium 20K | Rust | 29.610 / 31.000 → 27.475 / 29.085 | -2.135 / -1.915 | 29.455 / 30.875 → 27.325 / 28.820 | -2.130 / -2.055 |
| Dynamic Cube Map | Native | 0.635 / 0.760 → 0.655 / 0.790 | +0.020 / +0.030 | 0.665 / 0.875 → 0.660 / 0.795 | -0.005 / -0.080 |
| Dynamic Cube Map | JS | 2.935 / 3.850 → 2.715 / 3.685 | -0.220 / -0.165 | 2.780 / 3.725 → 2.725 / 3.690 | -0.055 / -0.035 |
| Dynamic Cube Map | Rust | 3.105 / 3.805 → 2.850 / 3.840 | -0.255 / +0.035 | 3.220 / 3.745 → 3.105 / 4.100 | -0.115 / +0.355 |
| Suzanne 3000 | Native | 2.290 / 2.525 → 2.165 / 2.465 | -0.125 / -0.060 | 2.130 / 2.440 → 2.370 / 2.900 | +0.240 / +0.460 |
| Suzanne 3000 | JS | 5.005 / 5.320 → 4.505 / 5.020 | -0.500 / -0.300 | 4.960 / 5.300 → 4.575 / 5.055 | -0.385 / -0.245 |
| Suzanne 3000 | Rust | 4.880 / 5.360 → 4.800 / 5.300 | -0.080 / -0.060 | 4.910 / 5.340 → 4.795 / 5.370 | -0.115 / +0.030 |
| Cubes 2000 | Native | 2.730 / 5.655 → 4.095 / 5.565 | +1.365 / -0.090 | 2.895 / 5.490 → 2.955 / 5.560 | +0.060 / +0.070 |
| Cubes 2000 | JS | 5.085 / 5.385 → 4.955 / 5.185 | -0.130 / -0.200 | 5.015 / 5.525 → 4.990 / 5.350 | -0.025 / -0.175 |
| Cubes 2000 | Rust | 5.100 / 5.465 → 4.975 / 5.300 | -0.125 / -0.165 | 5.110 / 5.525 → 5.045 / 5.400 | -0.065 / -0.125 |
| Shapes four | Native | 0.640 / 1.035 → 0.645 / 1.090 | +0.005 / +0.055 | 0.635 / 0.990 → 0.635 / 1.035 | 0.000 / +0.045 |
| Shapes four | JS | 1.930 / 2.155 → 1.810 / 2.085 | -0.120 / -0.070 | 1.895 / 2.140 → 1.765 / 2.075 | -0.130 / -0.065 |
| Shapes four | Rust | 1.910 / 2.245 → 1.870 / 2.105 | -0.040 / -0.140 | 1.895 / 2.190 → 1.830 / 2.130 | -0.065 / -0.060 |

JS p50 improved by **9.950 / 9.850 ms** in Aquarium 20K (29.4% / 29.4%) and **6.800 / 6.990 ms** in Animometer 20K (33.9% / 34.6%). Rust p50 improved by **2.135 / 2.130 ms** and **1.615 / 1.625 ms**, respectively, with byte-identical Wasm. In Aquarium 20K the JS route went from roughly 4.1 ms slower to 3.6 ms faster than Rust at p50. No native timing cell crossed the reviewed guard. Native Cubes p50 moved +1.365 ms in AB and +0.060 ms in BA, both within its 2.055 ms bound. No native recalibration was run.

The stock comparator flagged one timing cell: Rust Cube Map p95 in BA (+0.355 ms against its 0.105 ms noise bound), versus +0.035 ms in AB. One focused A1/B1/B2/A2 repeat covered only that non-native cell with the same three rounds, warmup and frame count. The focused p50/p95 deltas were −0.070/+0.030 ms (AB) and −0.195/−0.115 ms (BA). Each audit frame still drew 176 times, with no GL or GPU errors. The flagged p95 increase did not repeat. The diagnostic does not replace the frozen table.

### Work and captures

- All 288 runs and 34,560 timed frames completed without GL, page or GPU errors. External audit draw counts matched at 20,000 and 256 for Animometer, 610 and 20,110 for Aquarium, and 176 for Cube Map. Original Animometer also matched 120,000 audited uniform calls. All Three.js per-frame poses, calls and primitive counts matched. Suzanne rendered 2,581–2,625 calls and 2,495,827–2,538,375 triangles per frame. Cubes rendered 2,000 calls and 24,000 triangles. Shapes rendered 369–370 calls, 34,592 triangles, 5,236 lines and 5,200–5,252 points. Where recorded, paired host draws, passes, submits, copies, uploaded bytes, bind groups and pipelines matched.
- 133 of 144 paired same-route captures were exact decoded RGBA matches. Five native Aquarium 20K pairs differed at 1–3 of 480,000 pixels, at most one RGB level and no alpha difference. Six Refral Cube Map pairs switched between the two known variants at (35,27), maximum RGB delta 7 with no alpha difference. Every changed candidate capture exactly matched a historical same-route capture. The raw comparator flags and separate decoded review are retained.
- Both Aquarium scenes retain the known cross-route mismatch against native, with 9,098 and 7,760 pixels over RGB delta 2. The Refral routes stayed RGBA-exact across builds and with one another in both scenes. Every other scene met the unchanged native tolerance.

## Mini evidence and delivery

All Task 162 evidence paths below are relative to `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-162/`.

| Evidence | Path |
| --- | --- |
| Raw benchmark frames, captures, build identities | `campaigns/A1/`, `campaigns/B1/`, `campaigns/B2/`, `campaigns/A2/`; original output paths in `A1.path`, `B1.path`, `B2.path`, `A2.path` |
| AB/BA comparisons with round quantiles and review flags | `AB-comparison.json`, `BA-comparison.json`, `AB.log`, `BA.log` |
| Work, adapters, GL errors and image review | `host-work.json`, `image-work-review.json`, `historical-image-matches.json` |
| Focused Rust Cube Map timing | `timing-repeat/`, `timing-repeat-comparison.json` |
| Correctness and CTS comparison | `check.log`, `ci-check.log`, `rust-test-wasm.log`, `chrome.log`, `chrome-results.json`, `cts/`, `cts-main/`, `cts-summary.json` |
| Binary and environment receipts | `wasm-sha256.txt`, `doctor.log` |
| PR and current-head required check | `delivery.json`, `current-head-checks.json` |

The exact noise argument was `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/chrome-108-baseline/noise-reviewed.json`. The PR remains open for supervisor review without merging or auto-merge. No Rust/Wasm, ABI or BrowserHost source changed.
