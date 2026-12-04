# 159 Shared BrowserHost sampled-image and draw fast paths

Reduce shared host CPU work on Aquarium 20K and Animometer 20K for both JS and actual Rust/Wasm. [Task 158](158-chrome-108-baseline.md) profiles motivate this change. Own `packages/browser-host/src/index.ts`, focused host and Chrome regressions, and this record. No core, ABI, compiler, fixture protocol, or threshold changes.

1. Audit draw snapshot ownership and the ordered image writes in [the resource ADR](../adr/006-resource-execution.md), [mip ADR](../adr/012-ordered-texture-mipmaps.md), and [spec map](../spec-map.md). Keep an identity-and-epoch shortcut backed by the existing per-image identity/version check.
2. Compare resolved sampled bindings and driver uniform fields directly, keep driver buffer reuse submission-local, and hoist invariant device and canvas checks. Test cache hits and invalidation, and compare ordered texture writes to explicit Chrome pixel expectations.
3. Run `pnpm check`, `pnpm ci:check`, `pnpm rust:test:wasm`, the full headless single-worker Chrome suite and a focused original texture/uniform CTS set on all routes.
4. Measure the unchanged [v1 suite](139-browser-performance-baseline.md) on the Mini in A1/B1/B2/A2 order. Compare both pairs with the reviewed Chrome .108 noise file, record all 24 cells and work/image checks, and leave the current-head required-check PR open for review.

## Design and invariants

- The JS core builds its level/face list before publishing it and clears its cached list by assignment on invalidation. The Rust adapter builds a new list when decoding bindings and reuses the prior binding list for a batch reference. Neither edits a published list. The canonical storage objects inside those lists are separate from their mutable `reference` fields.
- The only assignment to a published `TextureStorage.reference` is the resource bridge's `write-texture` operation. JS calls it after host draw/clear, and Rust delivers it after replaying the draw/clear. The host advances its epoch at non-default draw/clear entry, including clipped draws that the core still versions. Define/update/copy/generate and resource retirement enter through `replaceStorage` or `retireStorage`. Lazy canonical allocation, uploads, parent copies, framebuffer copy/downsample, initial offscreen attachment clears, backing retirement during resize or depth/aggregate replacement, and disposal are also covered. Flush destroys already-retired backing only after its fence. Default presentation writes to canvas backing outside the aggregate cache.
- The aggregate cache checks the layer count plus list identity and epoch. After a write elsewhere or a different list instance it checks each canonical storage identity and captured version before accepting the same backing. A failed comparison rebuilds the aggregate while earlier draws keep their old backing alive through submission and completion. Retirement evicts aggregates that include the retired image.
- Sampled bind groups compare layout and resolved texture/sampler identities in an indexed loop. Only a miss allocates arrays and descriptors. The empty layout retains its own cached group. Filterable devices use one program resource entry per executable. Other devices preserve layout variants for unfilterable float slots. DOM canvas classification and the device feature are fixed at construction.
- Identical immutable raster snapshots bypass the effective pipeline comparison. The last driver group matches by layout, target dimensions, depth range and point viewport dimensions. Non-point draws use zero point dimensions, and viewport origin is still set separately on the pass. The last group is cleared when transient buffers move into the submission retirement path, including disposal through flush.

## Correctness

All requested checks passed with the locked Mini toolchain. The first Chrome attempts exposed missing generated worktree assets. Copying the existing compiler JS loader and core-selection Wasm/build manifest fixed provisioning without source changes. The final full Chrome invocation ran all tests.

| Command | Result |
| --- | --- |
| `pnpm check` | TypeScript, 275 CPU unit tests, 79 Node tooling tests, 9 Python tooling tests, 78 native Rust tests and 58 support records passed |
| `pnpm ci:check` | Six policy tests, Markdown, commit and support validation passed |
| `pnpm rust:test:wasm` | 76 tests against the actual release Wasm passed |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1` | 241 passed on Chrome 158.0.8127.108, including the new ordered mip-sampling pixels on all three routes |
| `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm conformance:run --backend all --include "$SELECT" --output "$MINI/cts"` | 45 original WebGL1 files passed on each route, zero failures, skips, timeouts or runner errors |

`SELECT` was `^conformance/(uniforms/|textures/misc/(texture-mips|cube-map|cube-incomplete|tex-input|texture-size|texture-(cube-as|draw-with|sub-image-cube|upload-cube|copying-and|copying-feedback)|mipmap-fbo|tex-image-and-uniform))`. Native passed 3,196 assertions and JS/Rust each passed 3,116. Only `texture-size.html` and `texture-size-limit.html` had different assertion counts across routes. The original tests use reported texture limits to choose cases. The source is pinned to Khronos WebGL `39443210f7f81db4773eb104facadfb85d05dfa4`.

The host unit tests cover an O(1) mip hit after initial assembly, fallback refresh for an unrelated write or a new equivalent array, differing image identities, reference advances after FBO clear/draw including a clipped draw, and cube face retirement behind the fence. They also cover sampled group/layout changes, empty groups, filterability variants, and the driver layout/depth/viewport/point fields through flush and disposal. The Chrome regression checks that an already queued red draw stays red, then later draws sample green after the FBO clear and blue after the FBO draw.

## Chrome .108 frozen v1 crossover

Four complete `pnpm bench:baseline` passes ran sequentially under the shared Mini GPU lock in A1, B1, B2, A2 order. The controls were clean main `f73bfeb19ea67e9a4f072e56834075d6e2140a42`. B1/B2 were clean `8c873f5941e6fcf4e191d8d31851500f3625a752`, before the evidence-only amendment. The measured host and tests are unchanged by that amendment.

Hardware was the Apple M6 Mini on macOS 27.2.1 (26B131), with headless Chrome 158.0.8127.108, Playwright 1.65.0, Node 24.14.0 and pnpm 10.12.3. Native was ANGLE Metal on Apple M6 and both polyfill routes used Apple `metal-3` WebGPU with `isFallbackAdapter: false`. All four passes used the same compiler Wasm SHA-256 `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14` and Rust release ABI 7 Wasm SHA-256 `d436d76c4c09ae592a2b89bf69cf760bf61db2643c610ea72442be4c1d3afeec`.

Each cell had three fresh-page rounds with 30 warmup frames and 120 timed frames per round. The table shows nearest-rank p50/p95 of 360 pooled CPU ms/frame samples per pass and cell. Delta is candidate minus its paired main, including BA. CPU time includes scene logic, input preparation/copy, validation and host CPU work through `gl.flush()`. It excludes startup, GPU completion, pacing and capture. External timer steps were typically 0.005 ms and reached 0.020 ms. Three.js reported 0.005 ms. This is not a GPU-duration or FPS result.

| Scene | Route | AB A1 → B1 p50 / p95 | AB Δ | BA A2 → B2 p50 / p95 | BA Δ |
| --- | --- | ---: | ---: | ---: | ---: |
| Animometer 20K | Native | 2.880 / 3.330 → 2.845 / 3.350 | -0.035 / +0.020 | 2.875 / 3.515 → 2.845 / 3.175 | -0.030 / -0.340 |
| Animometer 20K | JS | 21.875 / 22.980 → 20.075 / 21.240 | -1.800 / -1.740 | 22.195 / 23.205 → 20.160 / 21.245 | -2.035 / -1.960 |
| Animometer 20K | Rust | 23.940 / 24.950 → 22.405 / 23.395 | -1.535 / -1.555 | 23.985 / 25.035 → 22.380 / 23.410 | -1.605 / -1.625 |
| Animometer attrs 256 | Native | 0.065 / 0.085 → 0.065 / 0.085 | 0.000 / 0.000 | 0.060 / 0.080 → 0.065 / 0.080 | +0.005 / 0.000 |
| Animometer attrs 256 | JS | 4.080 / 4.835 → 3.900 / 4.545 | -0.180 / -0.290 | 4.060 / 4.735 → 3.925 / 4.560 | -0.135 / -0.175 |
| Animometer attrs 256 | Rust | 4.185 / 4.970 → 4.030 / 4.675 | -0.155 / -0.295 | 4.010 / 4.795 → 4.110 / 4.785 | +0.100 / -0.010 |
| Aquarium 500 | Native | 1.450 / 1.660 → 1.410 / 1.595 | -0.040 / -0.065 | 1.420 / 1.565 → 1.420 / 1.670 | 0.000 / +0.105 |
| Aquarium 500 | JS | 4.700 / 5.735 → 4.250 / 5.085 | -0.450 / -0.650 | 4.440 / 5.940 → 4.410 / 5.120 | -0.030 / -0.820 |
| Aquarium 500 | Rust | 4.825 / 5.345 → 4.770 / 5.450 | -0.055 / +0.105 | 4.980 / 5.475 → 4.725 / 5.370 | -0.255 / -0.105 |
| Aquarium 20K | Native | 3.700 / 3.930 → 3.680 / 3.910 | -0.020 / -0.020 | 3.685 / 3.930 → 3.595 / 3.905 | -0.090 / -0.025 |
| Aquarium 20K | JS | 41.120 / 42.690 → 33.485 / 35.120 | -7.635 / -7.570 | 41.100 / 42.575 → 33.740 / 35.380 | -7.360 / -7.195 |
| Aquarium 20K | Rust | 48.190 / 49.340 → 41.905 / 43.040 | -6.285 / -6.300 | 48.385 / 50.670 → 41.950 / 43.100 | -6.435 / -7.570 |
| Dynamic Cube Map | Native | 0.645 / 0.775 → 0.635 / 0.765 | -0.010 / -0.010 | 0.665 / 0.810 → 0.690 / 1.005 | +0.025 / +0.195 |
| Dynamic Cube Map | JS | 2.875 / 3.945 → 2.770 / 3.750 | -0.105 / -0.195 | 2.705 / 3.760 → 2.775 / 3.685 | +0.070 / -0.075 |
| Dynamic Cube Map | Rust | 4.310 / 5.030 → 4.240 / 5.005 | -0.070 / -0.025 | 4.330 / 4.920 → 4.295 / 4.985 | -0.035 / +0.065 |
| Suzanne 3000 | Native | 2.140 / 2.470 → 2.185 / 2.505 | +0.045 / +0.035 | 2.175 / 2.830 → 2.150 / 2.510 | -0.025 / -0.320 |
| Suzanne 3000 | JS | 4.950 / 5.265 → 4.940 / 5.255 | -0.010 / -0.010 | 5.090 / 5.435 → 4.945 / 5.260 | -0.145 / -0.175 |
| Suzanne 3000 | Rust | 4.940 / 5.405 → 4.900 / 5.315 | -0.040 / -0.090 | 4.965 / 5.385 → 4.975 / 5.435 | +0.010 / +0.050 |
| Cubes 2000 | Native | 2.705 / 5.505 → 2.715 / 5.600 | +0.010 / +0.095 | 2.710 / 5.305 → 3.940 / 5.450 | +1.230 / +0.145 |
| Cubes 2000 | JS | 5.220 / 5.635 → 5.150 / 5.525 | -0.070 / -0.110 | 4.990 / 5.440 → 5.060 / 5.455 | +0.070 / +0.015 |
| Cubes 2000 | Rust | 5.165 / 5.475 → 5.140 / 5.510 | -0.025 / +0.035 | 5.235 / 5.550 → 5.110 / 5.490 | -0.125 / -0.060 |
| Shapes four | Native | 0.630 / 1.075 → 0.630 / 0.895 | 0.000 / -0.180 | 0.625 / 1.085 → 0.665 / 1.110 | +0.040 / +0.025 |
| Shapes four | JS | 1.895 / 2.150 → 1.910 / 2.210 | +0.015 / +0.060 | 1.935 / 2.160 → 1.885 / 2.190 | -0.050 / +0.030 |
| Shapes four | Rust | 1.905 / 2.155 → 1.885 / 2.125 | -0.020 / -0.030 | 1.875 / 2.115 → 1.900 / 2.235 | +0.025 / +0.120 |

Aquarium 20K and Animometer 20K improved at both percentiles, on both cores in both orders. No JS or Rust cell triggered a timing flag. Shapes four JS p95 rose by 0.060 and 0.030 ms/frame, below its noise bound. AB returned zero review items. BA flagged native Cube Map p95 at +0.195 ms/frame against the 0.115 ms bound, with paired round deltas +0.015, +0.240 and -0.020. AB was -0.010. BA also had a +1.230 ms/frame native Cubes p50 shift, below its 2.055 ms bound. Those are native observations, not attributed to the candidate. No extra recalibration runs were taken.

### Work and capture checks

- Across 288 successful scene/route/round runs and 34,560 timed frames, all external audit draws/uniform counts or Three.js poses and primitive counts matched in both pairs. There were no GL, page or GPU errors. The external audit counted 20,000 draws for Animometer, 256 for its scaled attributes variant, 610 / 20,110 for the two Aquarium scenes, and 176 for Cube Map. The full Animometer case also audited 120,000 uniform calls per frame. Cubes recorded 2,000 calls and 24,000 triangles per timed frame.
- Host draw and copy counts matched on both cores in every paired round. The one-entry driver cache does recreate groups when keys recur after an intervening key. Both orders recorded 3 extra host bind groups per frame on each Aquarium scene, 10 on Cube Map and 247 on Shapes four, on both cores. The raw counter comparison is in `host-work.json`.
- Every paired same-route capture was RGBA exact except the two known Refral Cube Map variants and the native Aquarium 20K differences below. The Cube Map alternates match the reference round sets and the prior .108 captures. They differ at (35,27) by at most 7 RGB levels and do not change alpha.
- Aquarium 20K native had two AB pairwise differences of two and one pixels, each at most one RGB level. The candidate captures matched other A1 rounds. BA flagged three exact hashes not present in A2's rounds. Pairwise differences were respectively one, two and three pixels out of 480,000, with maximum RGB deltas 1, 1 and 2, and no alpha change. One of those B2 hashes was already present in the task 158 controls. The other two were not in those controls. No Refral Aquarium capture changed. The existing Aquarium native mismatches remain at 9,098 / 7,760 pixels over RGB delta 2 for 500 / 20K respectively, with JS and Rust pixel-exact in each pass. The unchanged <0.2% native tolerance held for all other scenes.

### Mini receipts

`MINI=/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-159`. The directory contains correctness logs, `chrome-results.json`, original CTS receipts in `cts/`, four pass logs and `A1.path`, `B1.path`, `B2.path`, `A2.path` pointers. It also contains `AB-comparison.json`, `BA-comparison.json`, corresponding exit codes, `image-work-review.json` and `host-work.json`. The exact native capture hashes, coordinates and pixel deltas are in the image review.

| Pass | Raw Mini path |
| --- | --- |
| A1 | `/Volumes/ExternalData/WORKSPACE/refral/artifacts/browser-baseline-v1/20261204T182819.654811Z` |
| B1 | `/Volumes/ExternalData/orca/workspaces/refral/task-159-host-hotpath/artifacts/browser-baseline-v1/20261204T183242.056697Z` |
| B2 | `/Volumes/ExternalData/orca/workspaces/refral/task-159-host-hotpath/artifacts/browser-baseline-v1/20261204T183657.084561Z` |
| A2 | `/Volumes/ExternalData/WORKSPACE/refral/artifacts/browser-baseline-v1/20261204T184112.027170Z` |

Reproduce the reports with the unchanged reviewed noise file.

```sh
MINI=/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-159
NOISE=/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/chrome-108-baseline/noise-reviewed.json
node tools/browser-baseline-report.mjs "$(cat "$MINI/B1.path")" "$(cat "$MINI/A1.path")" "$NOISE"
node tools/browser-baseline-report.mjs "$(cat "$MINI/B2.path")" "$(cat "$MINI/A2.path")" "$NOISE"
```

The BA command returns 1 for the four review items, after writing the full 24-cell comparison. Delivery and current-head CI are recorded in `$MINI/delivery.json`. Leave the PR open without auto-merge for supervisor review.
