# Task 192 · Browser unpaced throughput control

Base is `211e8e0`. Depends on the [frozen browser suite](139-browser-performance-baseline.md),
[Node ANGLE/Metal control](181-native-angle-metal-comparison.md), and
[Task 191 hardware scorecard](191-core-js-wasm-hotloops.md).

## Scope and acceptance

- Own the benchmark cell runners, shared sampler and tests under
  `packages/node/`, the comparison driver under `benchmarks/browser-sync/`,
  and this record. No runtime, ABI, scene, or default policy changes.
- Keep legacy rAF pacing and audit behavior. Add an opt-in browser
  MessageChannel lane and record timed wall, throughput, and duty cycle
  on all lanes. Exercise pacing selection and timing boundaries in `pnpm check`.
- Under the shared GPU lock, verify pinned builds and hardware, collect
  audit and exact pixel evidence, then measure eight frozen scenes
  across eight lanes in three rotating rounds of 30 warmup and 120
  measured frames. Save evidence under `artifacts/browser-sync/task-192/`.
- Run doctor, check, ci:check, rustfmt, the ABI check, and a default-rAF
  Chrome smoke. Push the task branch and leave its PR unmerged once
  Linux `ci/required` passes on the PR head.

## Pacing and timing

The browser cells default to real `requestAnimationFrame` (rAF).
Use `--pacing=unpaced`, `--unpaced`, or `REFRAL_BROWSER_PACING=unpaced`
to opt in. An explicit CLI mode overrides the environment. The
unpaced lane awaits one `MessageChannel` task between frames, outside
both latency clocks. This both yields to Chrome and avoids the nested
timer clamp. Chrome WebGL's synchronous `gl.finish()` and Browser
Refral's asynchronous WebGPU queue completion therefore use the same
pacing boundary. Node controls keep their existing synchronous,
back-to-back loop unpaced. Fixture time and seeded input are fixed
by frame index and do not advance faster in the unpaced lane.

CPU latency includes scene work, preparation and copies, GL
validation, encoding and submission through explicit `gl.flush()`.
Completed latency extends through the covering queue fence or
`gl.finish()`. The clocks exclude setup, warmup, pacing and pixel
capture. Timed wall runs from the first timed start to the last
completion, including gaps between timed frames but neither
the first pacing wait nor post-run work. Effective FPS is
`samples * 1000 / timedWallMs`. Duty cycle is
`sum(completed) / timedWallMs`, the fraction of elapsed time
inside completed-frame windows, not CPU or GPU utilization.
Completed latency is not GPU duration. Effective FPS counts
fenced work and is not display FPS. Native WebGL can complete in the
same observed timer quantum as flush.

All lanes use policy `auto` with implicit-gradient runs disabled.
Every cell starts a fresh process (and a fresh headless Chrome
profile for browser cells). Three.js performs an additional untimed
initialization frame. Off-clock audits run separately from timing
and capture one extra frame, repeating the final pose for Three.js.
Both campaign audit lanes request pacing explicitly, so their
warmup and audit-frame boundaries use rAF or MessageChannel.
Legacy unflagged audits keep their original scheduling.

## Hardware and evidence

The campaign used the Apple M6 Mac mini on macOS 27.2.1 (26B131),
Playwright's installed Chrome 158.0.8127.108, Node 24.14.0
(V8 13.6.233.17-node.41, ABI 137), Rust 1.94.1, and Three.js r162.
Chrome WebGPU reported Apple `metal-3` without fallback. Chrome WebGL,
Node Dawn, and Node ANGLE reported Apple M6 Metal. Native components
use Chromium `77a6c69`, Dawn `922930e`, and ANGLE `d1c0f87`.
The harness validated the clean checkout, unchanged runtime relative
to `211e8e0`, and SHA-256 of the local Wasm, native addons, and
their companion files. Exact pins and the Chrome binary fingerprint
are in `environment.json`.

The harness revision was `b0f9f1e`. The locked sweep on 2026-12-07
completed all 192 measurement cells (23,040 timed frames), plus
64 audit cells. The lane order rotated by scene and by round.
Chrome's observed timer steps were 0.005–0.010 ms and Node's were
0.000041–0.000542 ms. Native Attrib-256 medians are only a few Chrome
timer steps. There was no A/A noise control in this sweep.

### Raw pixels, draw counts, and WebGPU calls

All 84 required comparisons scored **0 changed pixels / 0 pixels with
RGB delta above 2 / 0 maximum channel delta**. That is 42 same-route
rAF/unpaced comparisons and 42 pairwise comparisons of unpaced JS,
Wasm, and Node Dawn. Both groups include the raw framebuffer of all
eight scenes and all six cubemap faces per pair. No cell reported a
GL error, backend diagnostic, or uncaught browser page error.

Pacing did not change the audited draw counts on any route. For
example, Animometer still rendered 20,000 logical draws in 4 physical
JS draws and 3 Wasm draws. Dynamic Cubemap still rendered 176, and
Aquarium 20K still rendered all 20,110 indexed draws on both cores.
The host counts exclude the separate presentation draw.

Every measured WebGPU call counter matched for rAF and unpaced, in
the warmup, through audit flush, and through the audit readback and
fence. Both Refral cores created one view of the swapchain texture per
audited frame, with no other `createView` or `createBindGroup` calls
through flush. At flush, each Cubemap frame had two `writeBuffer`,
one presentation `draw`, and 176 `drawIndexed` calls. The complete
audit window recorded two `onSubmittedWorkDone` calls per frame on
both cores in every scene, including the audit's readback work.
These are API call counts from `ipc-audit.json`, not a measurement
of IPC messages, service time, or GPU duration.

## Hardware scorecard

Cells show pooled CPU p50/p95 · completed p50/p95, in ms per frame.
Each quantile uses 360 frames per scene and lane (nearest rank).

| Scene | WebGL rAF | WebGL unpaced | JS rAF | JS unpaced | Wasm rAF | Wasm unpaced | Node Dawn | Node Metal |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Animometer 20K | 2.890/3.260 · 2.890/3.260 | 3.160/3.480 · 3.160/3.480 | 6.255/6.950 · 7.075/7.845 | 3.210/3.315 · 3.985/4.095 | 6.490/7.385 · 7.275/8.200 | 3.755/3.800 · 4.525/4.605 | 3.025/3.087 · 3.662/3.765 | 6.294/6.411 · 7.848/8.090 |
| Attrib-256 | 0.065/0.085 · 0.070/0.090 | 0.025/0.050 · 0.025/0.050 | 0.280/0.380 · 1.420/1.700 | 0.120/0.170 · 0.705/0.835 | 0.360/0.530 · 1.490/2.035 | 0.100/0.200 · 0.675/0.905 | 0.045/0.052 · 0.262/0.273 | 0.031/0.033 · 0.202/0.267 |
| Aquarium 500 | 1.435/1.645 · 1.445/1.650 | 0.255/0.390 · 0.255/0.390 | 3.260/4.060 · 5.970/7.130 | 0.455/0.555 · 1.145/1.605 | 3.295/4.205 · 5.855/7.080 | 0.580/0.705 · 1.320/1.845 | 0.494/0.580 · 0.823/0.999 | 0.463/0.513 · 0.832/0.881 |
| Aquarium 20K | 3.675/3.900 · 3.675/3.905 | 4.960/5.240 · 4.960/5.240 | 8.190/8.395 · 15.970/17.345 | 8.205/8.400 · 15.800/17.245 | 8.555/8.730 · 16.280/17.565 | 8.650/8.860 · 16.410/17.515 | 11.725/12.077 · 14.787/15.683 | 12.917/13.300 · 16.221/17.138 |
| Dynamic Cubemap | 0.650/0.905 · 0.660/0.920 | 0.185/0.395 · 0.190/0.400 | 2.405/3.090 · 4.860/5.720 | 0.460/0.625 · 1.210/1.520 | 2.890/3.540 · 5.225/6.070 | 0.505/0.720 · 1.225/1.565 | 0.303/0.382 · 0.702/0.780 | 0.191/0.222 · 0.473/0.688 |
| Suzanne 3000 | 4.835/5.785 · 4.840/5.790 | 1.045/1.115 · 1.045/1.115 | 5.125/6.100 · 8.410/9.545 | 1.250/1.285 · 2.160/2.225 | 4.845/5.790 · 8.200/9.200 | 1.440/1.500 · 2.495/2.635 | 1.337/1.410 · 2.208/2.454 | 1.755/1.810 · 2.911/2.985 |
| Interactive Cubes | 5.140/6.225 · 5.150/6.250 | 0.915/1.010 · 0.915/1.010 | 4.035/4.555 · 6.910/7.545 | 1.735/1.825 · 3.235/3.450 | 4.595/4.990 · 7.055/7.930 | 2.120/2.270 · 3.715/3.925 | 2.256/2.341 · 2.820/2.957 | 1.834/1.943 · 2.371/2.597 |
| Shapes Four | 2.020/2.320 · 2.040/2.330 | 0.240/0.300 · 0.245/0.300 | 2.990/4.050 · 5.665/7.135 | 0.565/0.885 · 1.290/1.850 | 3.420/4.490 · 6.075/7.415 | 0.655/0.870 · 1.360/2.000 | 0.629/0.722 · 0.951/1.376 | 0.646/0.720 · 0.977/1.134 |

Duty cycle and effective throughput are per-cell medians across rounds. Cells show % · completed frames/s.

| Scene | WebGL rAF | WebGL unpaced | JS rAF | JS unpaced | Wasm rAF | Wasm unpaced | Node Dawn | Node Metal |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Animometer 20K | 17.7% · 60.4 | 99.6% · 311.9 | 41.8% · 60.3 | 99.9% · 251.0 | 45.0% · 60.4 | 99.9% · 220.8 | 100.0% · 274.0 | 100.0% · 127.7 |
| Attrib-256 | 0.4% · 60.5 | 70.5% · 20565.6 | 8.7% · 60.5 | 98.2% · 1355.8 | 9.4% · 60.5 | 98.4% · 1550.8 | 99.9% · 3818.3 | 99.8% · 4599.2 |
| Aquarium 500 | 8.8% · 60.4 | 97.6% · 3645.8 | 34.9% · 60.4 | 99.7% · 819.7 | 35.0% · 60.5 | 99.7% · 719.7 | 100.0% · 1166.8 | 100.0% · 1191.3 |
| Aquarium 20K | 22.1% · 60.3 | 99.2% · 199.6 | 93.7% · 59.2 | 99.9% · 63.4 | 95.5% · 59.0 | 99.9% · 61.7 | 100.0% · 67.8 | 100.0% · 61.5 |
| Dynamic Cubemap | 4.1% · 60.5 | 94.3% · 4169.6 | 28.1% · 60.4 | 99.5% · 830.0 | 30.9% · 60.3 | 99.6% · 806.3 | 99.9% · 1473.8 | 99.9% · 2006.9 |
| Suzanne 3000 | 29.0% · 60.4 | 99.3% · 943.8 | 51.0% · 60.4 | 99.9% · 460.3 | 49.7% · 60.3 | 99.9% · 404.1 | 100.0% · 436.6 | 100.0% · 343.6 |
| Interactive Cubes | 30.8% · 60.3 | 99.2% · 1066.2 | 42.0% · 60.3 | 99.8% · 308.0 | 43.8% · 60.3 | 99.8% · 268.1 | 100.0% · 353.8 | 100.0% · 414.6 |
| Shapes Four | 12.0% · 60.4 | 97.9% · 3856.7 | 34.5% · 60.3 | 99.7% · 724.2 | 35.9% · 60.3 | 99.7% · 673.2 | 100.0% · 983.4 | 100.0% · 1001.9 |

## Latency ratios

Cells show CPU p50/p95 · completed p50/p95 ratios. A value below
1.000 means the numerator took less time.

| Scene | WebGL unpaced/rAF | JS unpaced/rAF | Wasm unpaced/rAF |
| --- | ---: | ---: | ---: |
| Animometer 20K | 1.093/1.067 · 1.093/1.067 | 0.513/0.477 · 0.563/0.522 | 0.579/0.515 · 0.622/0.562 |
| Attrib-256 | 0.385/0.588 · 0.357/0.556 | 0.429/0.447 · 0.496/0.491 | 0.278/0.377 · 0.453/0.445 |
| Aquarium 500 | 0.178/0.237 · 0.176/0.236 | 0.140/0.137 · 0.192/0.225 | 0.176/0.168 · 0.225/0.261 |
| Aquarium 20K | 1.350/1.344 · 1.350/1.342 | 1.002/1.001 · 0.989/0.994 | 1.011/1.015 · 1.008/0.997 |
| Dynamic Cubemap | 0.285/0.436 · 0.288/0.435 | 0.191/0.202 · 0.249/0.266 | 0.175/0.203 · 0.234/0.258 |
| Suzanne 3000 | 0.216/0.193 · 0.216/0.193 | 0.244/0.211 · 0.257/0.233 | 0.297/0.259 · 0.304/0.286 |
| Interactive Cubes | 0.178/0.162 · 0.178/0.162 | 0.430/0.401 · 0.468/0.457 | 0.461/0.455 · 0.527/0.495 |
| Shapes Four | 0.119/0.129 · 0.120/0.129 | 0.189/0.219 · 0.228/0.259 | 0.192/0.194 · 0.224/0.270 |

| Scene | JS/WebGL rAF | JS/WebGL unpaced | Wasm/WebGL rAF | Wasm/WebGL unpaced | JS unpaced/Node Dawn | Wasm unpaced/Node Dawn |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Animometer 20K | 2.164/2.132 · 2.448/2.406 | 1.016/0.953 · 1.261/1.177 | 2.246/2.265 · 2.517/2.515 | 1.188/1.092 · 1.432/1.323 | 1.061/1.074 · 1.088/1.088 | 1.241/1.231 · 1.236/1.223 |
| Attrib-256 | 4.308/4.471 · 20.286/18.889 | 4.800/3.400 · 28.200/16.700 | 5.538/6.235 · 21.286/22.611 | 4.000/4.000 · 27.000/18.100 | 2.672/3.282 · 2.693/3.060 | 2.226/3.862 · 2.578/3.316 |
| Aquarium 500 | 2.272/2.468 · 4.131/4.321 | 1.784/1.423 · 4.490/4.115 | 2.296/2.556 · 4.052/4.291 | 2.275/1.808 · 5.176/4.731 | 0.921/0.957 · 1.392/1.607 | 1.174/1.215 · 1.604/1.848 |
| Aquarium 20K | 2.229/2.153 · 4.346/4.442 | 1.654/1.603 · 3.185/3.291 | 2.328/2.238 · 4.430/4.498 | 1.744/1.691 · 3.308/3.343 | 0.700/0.696 · 1.068/1.100 | 0.738/0.734 · 1.110/1.117 |
| Dynamic Cubemap | 3.700/3.414 · 7.364/6.217 | 2.486/1.582 · 6.368/3.800 | 4.446/3.912 · 7.917/6.598 | 2.730/1.823 · 6.447/3.913 | 1.518/1.635 · 1.724/1.948 | 1.666/1.884 · 1.745/2.006 |
| Suzanne 3000 | 1.060/1.054 · 1.738/1.649 | 1.196/1.152 · 2.067/1.996 | 1.002/1.001 · 1.694/1.589 | 1.378/1.345 · 2.388/2.363 | 0.935/0.911 · 0.978/0.907 | 1.077/1.064 · 1.130/1.074 |
| Interactive Cubes | 0.785/0.732 · 1.342/1.207 | 1.896/1.807 · 3.536/3.416 | 0.894/0.802 · 1.370/1.269 | 2.317/2.248 · 4.060/3.886 | 0.769/0.780 · 1.147/1.167 | 0.940/0.970 · 1.317/1.327 |
| Shapes Four | 1.480/1.746 · 2.777/3.062 | 2.354/2.950 · 5.265/6.167 | 1.693/1.935 · 2.978/3.182 | 2.729/2.900 · 5.551/6.667 | 0.898/1.226 · 1.356/1.345 | 1.041/1.205 · 1.430/1.454 |

The full-precision Metal reference ratios and paired deltas are in `ratios.json`.

## What the control separates

- **Animometer 20K was strongly pacing-sensitive.** JS/Wasm CPU p50
  fell from 6.255/6.490 ms to 3.210/3.755 ms (49%/42% lower),
  at unchanged draw and WebGPU call counts. Against unpaced WebGL,
  the CPU gap shrank from 2.16×/2.25× under rAF to 1.02×/1.19×.
  Unpaced completed p50 was still 1.09×/1.24× Node Dawn.
- **Lighter scenes were often more pacing-sensitive.** Dynamic
  Cubemap CPU p50 fell 81%/83% to 0.460/0.505 ms, but still took
  1.52×/1.67× Dawn CPU and 1.72×/1.75× Dawn completed latency.
  Attrib-256 fell 57%/72% on CPU and 50%/55% on completion, with
  a remaining 2.69×/2.58× Dawn completed gap. Aquarium 500 CPU
  fell 86%/82%, and JS CPU p50 was already below Dawn's. Native
  Chrome also sped up sharply on these light scenes. In Interactive
  Cubes its larger reduction reversed the rAF CPU ranking.
- **Aquarium 20K was already near saturation.** At 94%/96% rAF
  duty, JS/Wasm CPU p50 remained about 8.2/8.6 ms and completion
  about 16 ms unpaced. Unpaced Refral used 26–30% less CPU wall time
  than Node Dawn but still completed 7–11% later. Its improved ratio
  against native Chrome mostly reflects native Chrome slowing from
  3.675 to 4.960 ms CPU p50, not Refral getting faster.
- **The residual is route-specific.** Unpaced browser Refral reached
  98.2–99.9% duty. Native Attrib-256 reached 70.5% because that
  frame is short relative to the task boundary. Scheduling and
  clock-state effects are consistent with the large pacing-sensitive
  component, but this experiment does not measure CPU/GPU clocks or
  separate Apple Silicon DVFS from browser scheduling and compositor
  effects. The remaining differences are whole-path costs, not an
  isolated estimate of Blink IPC or JS/Wasm overhead.

Prioritize reducing the **20,110 indexed submissions** on Aquarium
20K under the default, gradient-safe policy. This is the largest
per-frame cost that survived removal of pacing, and the audit
identifies command volume that did not fall with the lighter scenes'
latency. Compare any candidate byte-for-byte and in both pacing
lanes. For low-draw cases such as Attrib-256, profile Chrome's
flush-to-fence path separately before further tuning core loops.

## Verification and reproduction

`pnpm run doctor`, `pnpm check` (595 CPU unit and 124 Rust tests,
plus tooling and support checks), `pnpm ci:check`,
`cargo fmt --all -- --check`, and `node tools/rust.mjs abi` passed.
The unflagged Chrome WebGL Attrib-256 smoke reported `raf`, five
completed samples and zero GL, page, or backend errors. The
new deterministic tests cover mode selection, sync and async frame
timing, interframe gaps, off-clock audit pacing and duty-cycle math.

Use a clean Task 192 worktree on the Mini and a clean main source
worktree at `211e8e0` with its pinned artifacts and frozen assets.
Populate the ignored destinations once. Use a fresh campaign output
directory for each run, with no concurrent performance or GPU jobs.

```sh
TOOLS="/Volumes/ExternalData/WORKSPACE/refral/artifacts/draw-snapshot-release/mini-tools"
export CARGO_HOME="$TOOLS/cargo" RUSTUP_HOME="$TOOLS/rustup"
export PATH="$TOOLS/bin:$TOOLS/node-v24.14.0-darwin-arm64/bin:$TOOLS/npm/node_modules/.bin:$TOOLS/cargo/bin:$TOOLS/python/bin:$PATH"

main=/Volumes/ExternalData/WORKSPACE/refral
test "$(git -C "$main" rev-parse HEAD)" = 211e8e0cecd878964427e15c30675c1ec72c122b
test -z "$(git -C "$main" status --porcelain)"
pnpm install --frozen-lockfile --offline
mkdir -p artifacts
for dir in compiler core-wasm node-dawn external-benchmarks three-scene-assets; do
  cp -al "$main/artifacts/$dir" "artifacts/$dir"
done

out=artifacts/browser-sync/task-192
mkdir -p "$out/checks"
pnpm run doctor
pnpm check
pnpm ci:check
cargo fmt --all -- --check
node tools/rust.mjs abi
python3 tools/native-gpu-lock.py packages/node/chrome-cell.mjs \
  animometer-attrib-256 chrome-webgl measure "$out/checks/default-raf" 2 5
python3 tools/native-gpu-lock.py benchmarks/browser-sync/pacing-comparison.mjs "$out" \
  > "$out/campaign.log" 2>&1
```

The receipts are under `artifacts/browser-sync/task-192/`.
`pixels/` contains the audit JSON and RGBA PNGs including cube faces,
`frames/` contains the raw per-cell samples, and `timing.json` has
pooled and per-round quantiles, timer steps and median wall metrics.
`pixel-comparison.json`, `draw-counts.json`, and `ipc-audit.json`
contain the audit comparisons. `checks/` holds local check logs and
the default-rAF smoke receipt. No generated artifacts are tracked.
