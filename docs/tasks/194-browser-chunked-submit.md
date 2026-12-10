# Task 194 · Browser mid-frame chunked submission

Base is `471bef4`. Depends on [Task 192](192-browser-unpaced-throughput.md),
[Task 193](193-first-instance-and-vf-fastpath.md),
[ADR 006](../adr/006-resource-execution.md), and
[ADR 007](../adr/007-synchronous-readback.md). BrowserHost owns the split,
upload ordering and tests. Both browser cores share this execution path.
The benchmark harness owns threshold selection and the paired Metal receipts.
No semantic-core, native host, compiler, or ABI change.

At 2,048 ordinary physical draws, the host submits from a clean default-pass
draw boundary. It includes settled ordinary range and fallback draws in the
count, but doesn't split from inside their emitters, count offscreen draws, or
split storage-backed runs. This internal submission doesn't publish or discard
the drawing buffer. Stored color, depth and stencil reload on the next pass.
Queue order permits uniform, clear-parameter and draw-run storage reuse after
the consuming submit. New uniform staging invalidates the fragment reuse hint
at that boundary. Retirement fences, bitmap transfer, run-pool aging and
frame-level run discovery stay at normal flush, even when the last chunk
leaves no presentation encoder.

Public clear, drawing-buffer composition and synchronous readPixels retain
their existing ordering and errors. Caller inputs are still consumed before
return and publication remains separate from GPU submission and completion.
See the [readPixels assertions](../spec-map.md#public-readpixels-assertions)
and [OffscreenCanvas transfer rules](../spec-map.md#transfer-of-an-offscreencanvas-rendering-result).

## Acceptance

1. Test ordinary, repeat and transport paths, attachment and uniform
   continuity, no mid-frame presentation or fences, and ordered clears
   and readback. Run doctor, check, ci:check, rustfmt, ABI and actual Wasm.
2. Under the Mini GPU lock, compare off, 2048, 4096 and 5000 on Aquarium
   20K for JS and Wasm in both pacing modes before choosing a threshold.
3. On the locked hardware, run the full Chrome suite and a three-round
   paired Base/Task comparison across all eight frozen scenes, with raw RGBA
   including the six cubemap faces, off-clock call counts, and Chrome WebGL
   and Node Dawn controls. Keep receipts in `artifacts/browser-sync/task-194/`.
4. Push the task branch and leave its PR unmerged after Linux
   `ci/required` passes.

## Threshold sweep

The locked Apple M6 Mini used macOS 27.2.1 (26B131), Chrome
158.0.8127.108 with Apple `metal-3` and no fallback, Node 24.14.0,
Rust 1.94.1 and Three.js r162. Compiler, Wasm and native addon
fingerprints, dependency revisions and the measured runtime diff are
in the receipt directories.

Aquarium 20K ran in 32 fresh Chrome processes, two rotated/reversed
rounds of 15 warmup and 45 timed frames per cell. Cells show
CPU p50/p95 · completed p50/p95 in ms per frame (90 samples per lane).

| Draws per chunk | JS rAF | JS unpaced | Wasm rAF | Wasm unpaced |
| --- | ---: | ---: | ---: | ---: |
| Off | 6.995/7.320 · 14.595/15.900 | 7.095/7.445 · 14.485/15.690 | 8.255/8.705 · 15.800/16.940 | 8.285/8.735 · 15.925/17.725 |
| 2,048 | 7.280/7.450 · 8.805/9.020 | 7.350/7.575 · 8.915/9.165 | 8.495/8.905 · 10.000/10.545 | 8.505/8.980 · 10.095/10.540 |
| 4,096 | 7.255/7.460 · 9.790/10.095 | 7.200/7.420 · 9.615/9.780 | 8.440/8.985 · 10.985/11.660 | 8.460/8.835 · 10.875/11.170 |
| 5,000 | 7.180/7.460 · 10.195/10.410 | 7.235/7.445 · 10.100/10.335 | 8.375/8.720 · 11.455/12.025 | 8.465/8.835 · 11.435/11.855 |

2,048 had the lowest completed p50 and p95 in all four lanes. It
reduced completed p50 by 36.6–39.7% while adding 0.22–0.29 ms to
CPU p50. This is consistent with renderer/GPU-process overlap improving
end-to-end latency despite extra queue and pass work. These clocks do
not isolate Metal translation, tile reload, or GPU execution time.

## Pixel and submission audit

All 98 comparisons were exact (**0 changed pixels / 0 pixels over
2 RGB levels / 0 maximum channel delta**). This covers Base vs Task
in all four browser lanes and pairwise unpaced Task JS, Wasm and
Node Dawn. Each pair includes the eight raw scene images and six
Dynamic Cubemap faces. Chrome WebGL is a timing reference, not an
exact pixel gate for scenes with known renderer differences.

Aquarium 20K still rendered 20,110 indexed draws on both cores. In
the warmed audit frame (either pacing) Base issued one submit and
Task issued nine chunks plus the normal submit. Render passes went
from 2 to 11, `writeBuffer` calls from 21 to 31, and slot-3 binds
increased by nine. Both built one swapchain view, made zero
`onSubmittedWorkDone` calls through flush, and made two through the
audit readback and fence. All seven other warmed scenes issued zero
chunks, including Interactive Cubes at 2,000 physical draws. Their
audited draw, pass and WebGPU API call counts matched Base.

Startup is different. Across 30 audit warmup frames, Animometer
made 11 chunk submits and Suzanne made two in each Task browser lane
while ordinary fallback still exceeded the threshold. Their warmed
draw-run paths used 3–4 and 2–3 physical draws respectively. The
threshold applies to physical work actually emitted, not scene names
or logical draw counts.

## Paired timing

The campaign rotates 11 lanes by round and scene across the eight
frozen scenes. Each cell uses a fresh process, 30 warmup frames and
120 timed frames in each of three rounds (31,680 timed frames).
Policy is `auto` with implicit-gradient draw runs off. CPU wall time
includes scene input preparation, copies, GL processing, encoding
and submission through `gl.flush()`. Completed extends to a covering
GPU fence or native `gl.finish()`. Both clocks exclude setup, pacing
waits, warmup and pixel collection. The scene inputs follow frame
index and warmup primes pipelines and caches. These are completed
workload latencies, not GPU duration or display FPS.

Aquarium 20K, pooled nearest rank across 360 samples per lane.
Cells show CPU p50/p95 · completed p50/p95 in ms per frame.

| Lane | Base `471bef4` | Task or reference |
| --- | ---: | ---: |
| JS rAF | 7.075/7.225 · 14.620/16.080 | 7.225/7.395 · 8.740/8.920 |
| JS unpaced | 7.095/7.275 · 14.550/15.960 | 7.195/7.405 · 8.755/8.965 |
| Wasm rAF | 8.230/8.445 · 15.980/17.475 | 8.425/8.625 · 9.925/10.195 |
| Wasm unpaced | 8.170/8.400 · 15.805/17.195 | 8.440/8.925 · 9.975/10.445 |
| Chrome WebGL rAF | — | 3.700/3.945 · 3.700/3.950 |
| Chrome WebGL unpaced | — | 4.990/5.250 · 4.990/5.250 |
| Node Rust/Dawn unpaced | — | 11.312/11.604 · 14.269/15.134 |

Completed p50 fell 36.9–40.2% with 0.10–0.27 ms more CPU time at
p50. Unpaced throughput rose from 69.0 to 113.9 completed frames/s
for JS and from 63.4 to 99.9 for Wasm (median of three rounds). rAF
throughput stayed near 60 frames/s. Both Refral browser lanes still
trail native WebGL on this workload but now complete sooner than
the unpaced Node Rust/Dawn reference.

Across the 28 warmed below-threshold Base/Task pairs, completed
p50 changed by −4.6% to +5.0% and p95 by −13.4% to +5.9%, with no
change in audited API counts. For example, Shapes Four JS rAF
completed at 5.530/6.820 → 5.805/7.225 ms, while its unpaced p50
was 1.290 → 1.280 ms. Attrib-256 Wasm unpaced CPU p50 rose from
0.080 to 0.100 ms, with unchanged 0.225 ms p95. Observed timer steps
were 0.005–0.015 ms in Chrome and 0.000041–0.000542 ms in Node. No A/A
control was measured. The warm audit rules out extra submissions or
passes as the cause of these small-scene deltas, but does not separate
host bookkeeping, browser pacing, and measurement variation.

## Verification

`pnpm run doctor`, `pnpm check` (618 TypeScript and 124 native Rust
tests plus tooling and support), `pnpm ci:check`, `cargo fmt --all -- --check`,
`node tools/rust.mjs abi`, and `pnpm rust:test:wasm` (113 tests) passed.
The deterministic host tests assert draw, upload and retirement order.
The new Chrome cases assert exact public readPixels bytes with split
color, depth and stencil and with both values of preserveDrawingBuffer.
The full one-worker Chrome suite passed all 277 tests without retries.
The first run reached 276 passes and one 404 for the separate trace
Wasm fixture. Staging that fixture fixed the rerun. Logs and generated
test receipts are under `checks/`.

## Reproduction

Use the locked Mini toolchain and a clean Base worktree at `471bef4`.
Both worktrees need the pinned compiler, core Wasm, native addon,
external benchmarks and Three.js assets. The full Chrome suite also
needs `third_party/`, `artifacts/fixtures/` and the separate trace
Wasm build in `artifacts/core-selection/` (`pnpm core:build`).
Copy immutable artifacts separately from generated browser-test receipts.

```sh
out=artifacts/browser-sync/task-194
python3 tools/native-gpu-lock.py benchmarks/browser-sync/chunked-submit.mjs sweep "$out/sweep"
python3 tools/native-gpu-lock.py benchmarks/browser-sync/chunked-submit.mjs campaign "$out/campaign" "$BASE_WORKTREE"
CI=1 PLAYWRIGHT_JSON_OUTPUT_FILE="$out/checks/chrome-results.json" python3 tools/native-gpu-lock.py \
  node_modules/@playwright/test/cli.js test --workers=1 --output "$out/playwright"
```

Use fresh output directories. `REFRAL_BROWSER_CHUNK_DRAWS` overrides the
threshold only in the benchmark runner (`off` or a positive integer).
There is no public WebGL configuration knob. `frames/` holds the raw
timing samples, `pixels/` the audit JSON and PNGs, and `timing.json` and
`ratios.json` the pooled and per-round results. `ipc-audit.json` contains
WebGPU API call counts, not measured IPC messages or service time.
