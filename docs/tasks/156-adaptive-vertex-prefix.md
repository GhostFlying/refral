# 156 Budget-aware adaptive vertex prefixes

Promote archived adaptive candidate `10bc13b` onto `a047dc0` and resolve the admission counterexample in [task 151](151-mini-candidate-decisions.md). This task owns the shared BrowserHost geometry planner, its cache unit tests, and the Chrome geometry regression. Both cores use this path. No ABI or support changes.

## Design

The host only considers growth after a contiguous non-point `drawArrays` range and for unchanged immutable buffer versions. Before uploading, the planner reserves exact packed bytes for every distinct keyed stream. If the exact draw exceeds the byte or entry limit, the host uses the requested lengths. Otherwise streams spend the shared remainder in draw order, bounded by the bucket, complete source vertices, and the device buffer size. Duplicate keys reserve bytes once and share one prefix, using exact length if any duplicate is ineligible. Constant streams and transient index expansions are not cache entries. Draw arguments, validation, snapshots, and retirement are unchanged. See [ADR 011](../adr/011-vertex-input-and-topology.md) and the [vertex spec map](../spec-map.md#webgl1-interface-and-vertex-input).

## Correctness

- `pnpm check` passed (265 TypeScript unit, 79 Node tools, 9 Python tools, 78 native Rust tests). `pnpm ci:check` passed (6 policy tests plus metadata). `pnpm rust:test:wasm` passed (76 actual-Wasm tests).
- The 33,554,424 B exact vec3 and a 33,554,428 B planned multi-stream working set are admitted by GeometryCache. The multi-stream case includes a duplicate key and saturates the available budget to within four bytes. Tests also cover already-over-budget and entry-limited draws, source/device bounds, sparse ranges, indices, points, and version changes.
- `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm test:chrome --workers=1` passed all 235 tests. The native, JS, and Rust geometry regression matches pixels through updates and replacement. Both host routes reuse the contiguous allocation and allocate exactly 176 B for the sparse draw.
- `REFRAL_HEADLESS=1 REFRAL_TEST=1 pnpm conformance:run --backend all --include "^conformance/(attribs|buffers)/" --output <evidence>/cts` passed 29/29 original files on each of native, JS, and Rust (7,381 / 5,045 / 5,045 passing assertions, zero failures or skips).

## Paired Mini results

Clean main `a047dc0` versus runtime `7899f32` in A1/B1/B2/A2 order, with identical compiler and Rust Wasm artifacts. Headless Chrome 158.0.8127.108 on Apple M6, macOS Darwin 27.2.0, Node 24.14.0, and a hardware Apple Metal 3 WebGPU adapter. Each arm used one worker and an exclusive Mini GPU slot, with 3 rounds of 30 warmup and 120 timed frames per scene/route. Nearest-rank p50/p95 pool 360 frames per arm. CPU ms/frame includes scene logic, API preparation/copies, and host encoding/submission through `gl.flush()`. It excludes startup, rAF pacing, capture, and GPU completion. The timer step observed was 0.005–0.010 ms. GPU duration was not measured.

| Workload | Core | AB Δ p50 / p95 | BA Δ p50 / p95 |
| --- | --- | ---: | ---: |
| Animometer attrib-256 | JS | −1.790 / −1.080 | −1.715 / −1.110 |
| Animometer attrib-256 | Rust | −1.810 / −1.315 | −1.590 / −0.970 |
| Aquarium 20K | JS | −0.345 / −0.300 | −0.155 / −0.775 |
| Aquarium 20K | Rust | −0.090 / −0.230 | −0.180 / −0.240 |
| Interactive Cubes | JS | +0.045 / −0.230 | +0.225 / +0.255 |
| Interactive Cubes | Rust | 0.000 / +0.010 | +0.225 / +0.415 |

Δ is candidate minus main in CPU ms/frame. All matching captures are RGBA-byte-exact, including JS vs Rust. No GL, GPU, or page errors. Audit draws match at 256 and 20,110 for external scenes. Interactive Cubes matches every pose and primitive count at 2,000 calls and 24,000 triangles per frame. Measured host draw counts also match. Animometer host upload traffic fell from 5,262,672 to 130,896 B/frame on both routes. Interactive Cubes upload traffic was unchanged. Its reverse-order p95 rose on both routes, while forward p95 improved on JS and was nearly flat on Rust. The earlier repeated JS tail regression did not reproduce in both orders, but this guard is mixed and does not establish no regression.

Evidence is under `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/task-156/`, including `logs/`, `chrome-results.json`, `cts/{native,js,rust}/results.json`, and the four arms' raw frames, captures, and environment/build hashes in `{A1,B1,B2,A2}/{external,three}/`. See `run-paired.py` and `paired-run.json` for commands and `paired-summary.json` for pooled and per-round results. The PR is for supervisor review after `ci/required`, without auto-merge.
