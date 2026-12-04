# 154 JS uniform setter dispatch

Promote uniform dispatch pilot `e0a1393` from the [Mini archive](153-mini-candidate-archive.md) onto main `6c0c56e`. Use a precomputed set of the same 19 WebGL1 setters and avoid slicing the two-argument call. This task owns `packages/core-js/src/drawing.ts`, its unit tests, and this record. No Rust/Wasm, facade, compiler, host, ABI, or support changes.

Keep the existing [uniform and logical-handle behavior](../spec-map.md). Resolve locations after the context-loss check, treat null as a no-op, and reject foreign locations with `INVALID_OPERATION` before setter validation. Test caller input ownership and scalar and matrix argument forwarding.

Use the Mini's offline dependencies and existing compiler/Wasm artifacts. Run `pnpm check`, `pnpm ci:check`, the one-worker headless Chrome suite, and the original uniform CTS directory on all three backends. Measure JS alone in sequential AB and BA order on Chrome 158.0.8127.108 using Aquarium 20K, original Animometer, and Aquarium. Require equal audit draws, zero GL errors, and matching captures. Open a PR and wait for `ci/required` without merging.

## Correctness

- `pnpm check` passed with 256 JS unit tests across 25 files, 79 Node and nine Python tool tests, and 78 native Rust tests.
- `pnpm ci:check` passed with six CI policy tests plus Markdown and support validation.
- `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1` passed all 232 tests on Chrome 158.0.8127.108.
- `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm conformance:run --backend all --include "^conformance/uniforms/" --output "$evidence/cts"` passed all 30 original files and 1,052 assertions on each backend (native, JS, Rust). Asset and source pins and individual assertions are preserved in the CTS results.

Logs, the Playwright report, and the original CTS results are under the evidence root below.

## Paired benchmark

The evidence root is `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-154/`. Under the shared Mini GPU lock, run `node tools/external-benchmarks.mjs` in clean main, candidate, candidate, then clean main, with the following settings and `REFRAL_EXTERNAL_OUTPUT` set to each arm directory (`A1`, `B1`, `B2`, `A2`).

```sh
export REFRAL_HEADLESS=1 REFRAL_TEST=1 REFRAL_BENCHMARK=1
export REFRAL_CASES=aquarium-20k,animometer,aquarium REFRAL_BACKENDS=js
export REFRAL_WARMUP=30 REFRAL_SAMPLES=120 REFRAL_ROUNDS=3
```

Each round starts a fresh page and warms the workload for 30 frames, then records 120 CPU samples. CPU time includes the scene callback, API input preparation, dispatch, and shared host work through `gl.flush()`. It excludes startup, rAF pacing, GPU completion, and capture. Each arm pools 360 frames per scene using nearest-rank p50 and p95. Deltas are candidate minus control, so negative is faster. This focused crossover uses no historical noise thresholds or new A/A run.

Apple M6 Mini, macOS 27.2.1 (Darwin 27.2.0), Node 24.14.0, and headless Chrome 158.0.8127.108. WebGPU reported a non-fallback Apple Metal 3 adapter. The timer step was about 0.005 ms. Control was clean `6c0c56e`; the measured JS change is saved in `candidate.patch` (drawing source blob `8819d2f`). The benchmark pins, harness and Wasm hashes matched across arms.

| JS scene | Audit draws/frame | AB control → candidate p50 / p95 | AB Δ p50 / p95 | BA control → candidate p50 / p95 | BA Δ p50 / p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Aquarium 20K | 20,110 | 45.815 / 47.465 → 42.020 / 43.570 | −3.795 / −3.895 | 45.800 / 47.415 → 42.025 / 43.680 | −3.775 / −3.735 |
| Animometer | 20,000 | 29.810 / 31.070 → 24.650 / 25.880 | −5.160 / −5.190 | 29.745 / 30.970 → 24.775 / 26.075 | −4.970 / −4.895 |
| Aquarium (500 fish) | 610 | 4.395 / 5.860 → 4.320 / 5.695 | −0.075 / −0.165 | 4.240 / 5.830 → 4.470 / 5.875 | +0.230 / +0.045 |

All 36 runs passed, with equal audit and timed host draw counts, zero GL errors and byte-identical decoded RGBA in all 18 matched-round capture comparisons. Aquarium 20K and Animometer improved at both percentiles in both orders. The small Aquarium result changed sign across orders, so this pair does not establish a directional effect there. See `comparison.json` for per-round deltas and capture hashes, and the four arm directories for raw frames, captures, and environment records. Task 153 remains a dated snapshot.
