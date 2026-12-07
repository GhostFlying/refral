# Task 190 · Three-backend performance wave 2

Base is `7d29b50`. BrowserHost owns sampled aggregate refresh, pass state,
uniform/storage pages, and lookup caches. BrowserHost and DawnHost share
the same range-repeat eligibility and barriers without changing the core
contract, Wasm/native ABI, or Linux required-check dependencies.

The ordered image contract in [ADR 012](../adr/012-ordered-texture-mipmaps.md)
requires earlier reads to see their old contents. Copy changed face/level
versions in encoder order. The [specification map](../spec-map.md) and
[ADR 015](../adr/015-validated-rust-draw-runs.md) govern validated draw
ranges, independent triangle triples, and ordered uniform writes. Preserve
clear masks, scissor, opaque alpha, and explicit completion semantics.

BrowserHost changes are in `packages/browser-host/src`. DawnHost's
range encoder is in `native/dawn-host/host.cc`. Shared GPU cases live in the
Node geometry probe and the Chrome geometry spec. The frozen campaign uses
`benchmarks/browser-sync/three-backend.mjs --ipc-overhaul`.

GLES 2.0.25 §§2.6 and 3.5 define nonindexed primitive assembly. The
hosts join only adjacent clean nonindexed `TRIANGLES` ranges made of
complete triples, after the cores prove the same inputs and the host
proves its actual packed prefix. Gaps, overlap, incomplete triples,
dirty uniforms and ordering boundaries do not join. GLES §4.2.3 defines
clear and the relevant masks. This task makes no GL validation changes.

## Acceptance

1. Add call-count and exact-pixel regressions in the browser host,
   Chrome geometry spec, and Node geometry probe.
2. Run portable checks, actual Wasm, the pinned native build, and locked
   native/Chrome geometry, RTT, cubemap, uniform, finish and original CTS checks.
3. Rotate the frozen eight-scene campaign for three rounds with 30 warmup
   and 120 timed frames. Capture raw RGBA parity and separate warm call counts
   at `artifacts/browser-sync/task-190/`.
4. Push the task branch and leave the PR unmerged after `ci/required` passes.

## Warm WebGPU calls

Identical counts for Browser JS and Rust/Wasm. Each cell is Base → Task
for one off-clock frame after 30 warmup frames. Clear and presentation
draws are included in the WebGPU counters. The swapchain view is the
one view still created each frame, independent of sampled cube views.

| Scene and Browser policy | createTexture | createView (cube) | createBindGroup (run storage) | writeBuffer | setViewport | setScissorRect | setBlendConstant | draw / drawIndexed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Dynamic Cubemap, both policies | 1 → 0 | 2 (1) → 1 (0) | 1 (0) → 0 (0) | 3 → 2 | 15 → 0 | 9 → 0 | 7 → 0 | 9 / 176 → 1 / 176 |
| Attrib-256, both policies | 0 → 0 | 1 (0) → 1 (0) | 0 → 0 | 2 → 1 | 2 → 0 | 1 → 0 | 1 → 0 | 258 / 0 → 2 / 0 |
| Shapes Four, both policies | 0 → 0 | 1 (0) → 1 (0) | 0 → 0 | 3 → 3 | 8 → 7 | 4 → 4 | 4 → 0 | 286 / 88 → 286 / 88 |
| Aquarium 500, both policies | 0 → 0 | 1 (0) → 1 (0) | 0 → 0 | 3 → 2 | 3 → 0 | 2 → 0 | 1 → 0 | 3 / 610 → 1 / 610 |
| Interactive Cubes, auto | 0 → 0 | 1 (0) → 1 (0) | 2 (0) → 0 (0) | 5 → 4 | 2 → 0 | 1 → 0 | 1 → 0 | 2 / 2000 → 1 / 2000 |
| Interactive Cubes, auto-two-stage | 0 → 0 | 1 (0) → 1 (0) | 3 (3) → 0 (0) | 9 → 5 | 3 → 0 | 2 → 0 | 2 → 0 | 2 / 4 → 1 / 4 |

Dynamic Cubemap performs six ordered subresource copies. Hardware color
load clears increased from 2 to 8 and depth load clears from 1 to 7.
Its eight nonindexed quad clears disappeared from the warm frame.
On the V-only Animometer 20K auto lane, storage bind-group creation
went 3 → 0 (JS) and 30 → 0 (Rust/Wasm). Collected storage uploads
contributed to reducing warm `writeBuffer` calls from 5 to 4 and
31 to 3 respectively.
Attrib-256 used one `draw(768)` for geometry instead of 256
`draw(3)` calls on Browser JS, Browser Rust/Wasm, and Node Rust/Dawn.
The warm Browser frames in the table stopped issuing implicit completion
fences (1 → 0). Explicit completion and retirement still fence.

The campaign checked 103 byte-exact RGBA pairs (0 changed pixels,
0 changed channels, maximum channel delta 0), including the eight
frozen scenes for each Refral backend, all six Dynamic Cubemap faces,
and the paired Browser auto-two-stage audits. Native WebGL and ANGLE
are differential controls, not required to match every Refral pixel.

## Hardware protocol

Apple M6, macOS 27.2.1 (26B131), headless installed Chrome
158.0.8127.108 via Playwright, Apple WebGPU metal-3 and ANGLE/Metal.
Node 24.14.0 used the pinned Chromium/Dawn/ANGLE component build.
Three rotating rounds per scene used a fresh browser/profile for each
Chrome cell, 30 warmup and 120 timed frames (360 timed samples per
scene/lane). CPU wall time covers scene update and input preparation,
validation and encoding/submission through `gl.flush()`. Completed
wall time extends through the queue fence or native `gl.finish()`.
Startup, frame pacing, readback and the audit are outside the clocks.
These are not GPU-only durations or FPS.

## Paired hardware timings

Pooled nearest-rank CPU p50/p95 · completed p50/p95, in ms.

| Scene | Browser JS, Base → Task | Browser Rust/Wasm, Base → Task | Node Rust/Dawn, Base → Task | Chrome WebGL | Node ANGLE/Metal |
| --- | ---: | ---: | ---: | ---: | ---: |
| Animometer 20K | 6.055/6.750 · 6.860/7.555 → 6.045/6.690 · 6.830/7.505 | 6.165/6.920 · 7.015/7.785 → 6.245/6.510 · 7.075/7.450 | 2.846/2.910 · 3.477/3.574 → 2.828/2.875 · 3.447/3.542 | 2.980/3.640 · 2.980/3.640 | 6.298/6.458 · 7.845/8.123 |
| Attrib-256 | 0.360/0.465 · 1.630/1.940 → 0.305/0.425 · 1.440/1.810 | 0.415/0.580 · 1.685/2.135 → 0.380/0.510 · 1.540/1.890 | 0.047/0.058 · 0.262/0.278 → 0.031/0.043 · 0.217/0.234 | 0.065/0.090 · 0.070/0.095 | 0.031/0.034 · 0.244/0.272 |
| Aquarium 500 | 3.045/4.010 · 5.635/6.820 → 3.070/4.125 · 5.735/7.180 | 3.740/4.930 · 6.300/7.835 → 3.510/4.535 · 6.050/7.375 | 0.485/0.560 · 0.814/0.987 → 0.486/0.550 · 0.805/0.946 | 1.400/1.635 · 1.405/1.640 | 0.461/0.505 · 0.828/0.869 |
| Aquarium 20K | 8.580/8.755 · 16.485/17.830 → 8.575/8.910 · 16.330/18.005 | 9.500/10.485 · 17.665/19.865 → 9.225/9.395 · 17.145/18.820 | 11.345/11.589 · 14.258/15.147 → 11.345/11.644 · 14.318/15.157 | 3.725/3.945 · 3.725/3.945 | 12.976/13.269 · 16.227/17.182 |
| Dynamic Cubemap | 2.410/3.340 · 4.835/6.095 → 2.435/3.125 · 4.955/5.775 | 2.770/3.650 · 5.045/6.310 → 2.930/3.575 · 5.255/6.110 | 0.296/0.368 · 0.690/0.754 → 0.297/0.383 · 0.704/0.794 | 0.635/0.800 · 0.640/0.805 | 0.196/0.219 · 0.476/0.667 |
| Suzanne 3000 | 4.985/6.220 · 8.265/9.680 → 5.175/5.935 · 8.435/9.350 | 5.025/6.130 · 8.320/9.475 → 5.030/6.035 · 8.325/9.370 | 1.358/1.401 · 2.351/2.478 → 1.350/1.406 · 2.317/2.461 | 4.835/5.615 · 4.845/5.635 | 1.747/1.813 · 2.904/2.992 |
| Interactive Cubes | 4.060/4.535 · 6.920/7.575 → 4.100/5.150 · 6.985/8.060 | 4.350/4.925 · 6.840/7.515 → 4.800/5.235 · 7.250/8.080 | 2.309/2.402 · 2.873/3.004 → 2.258/2.367 · 2.822/2.949 | 4.985/6.130 · 4.990/6.145 | 1.828/1.902 · 2.367/2.472 |
| Shapes Four | 3.540/4.510 · 6.180/7.565 → 3.120/4.235 · 5.775/7.295 | 3.595/4.645 · 6.130/7.390 → 3.440/4.385 · 6.075/7.125 | 0.628/0.721 · 0.941/1.373 → 0.633/0.725 · 0.952/1.377 | 2.020/2.280 · 2.035/2.295 | 0.641/0.719 · 0.976/1.141 |

Ratios use CPU p50 / completed p50. Each cell gives Task divided by
Chrome WebGL, then by Node ANGLE/Metal. Lower is faster.
Unrounded ratios for both medians and tails are in `paired/ratios.json`.

| Scene | Browser JS | Browser Rust/Wasm | Node Rust/Dawn |
| --- | ---: | ---: | ---: |
| Animometer 20K | 2.03/2.29 · 0.96/0.87 | 2.10/2.37 · 0.99/0.90 | 0.95/1.16 · 0.45/0.44 |
| Attrib-256 | 4.69/20.57 · 9.73/5.91 | 5.85/22.00 · 12.13/6.32 | 0.48/3.10 · 1.00/0.89 |
| Aquarium 500 | 2.19/4.08 · 6.67/6.93 | 2.51/4.31 · 7.62/7.31 | 0.35/0.57 · 1.06/0.97 |
| Aquarium 20K | 2.30/4.38 · 0.66/1.01 | 2.48/4.60 · 0.71/1.06 | 3.05/3.84 · 0.87/0.88 |
| Dynamic Cubemap | 3.83/7.74 · 12.39/10.41 | 4.61/8.21 · 14.91/11.04 | 0.47/1.10 · 1.51/1.48 |
| Suzanne 3000 | 1.07/1.74 · 2.96/2.90 | 1.04/1.72 · 2.88/2.87 | 0.28/0.48 · 0.77/0.80 |
| Interactive Cubes | 0.82/1.40 · 2.24/2.95 | 0.96/1.45 · 2.63/3.06 | 0.45/0.57 · 1.24/1.19 |
| Shapes Four | 1.54/2.84 · 4.87/5.92 | 1.70/2.99 · 5.36/6.22 | 0.31/0.47 · 0.99/0.98 |

Interactive Cubes under Browser auto-two-stage (same 3 × 30/120 protocol)

| Browser core | Base → Task | Task auto-two-stage vs Task auto (CPU/complete p50) |
| --- | ---: | ---: |
| JS | 5.620/7.170 · 6.680/8.415 → 5.670/7.215 · 6.750/8.330 | 1.38/0.97 |
| Rust/Wasm | 5.660/8.160 · 6.690/9.230 → 5.010/7.900 · 6.020/9.025 | 1.04/0.83 |

Chrome's observed timer step was 0.005–0.010 ms. Node reported a
minimum step near 0.000041 ms. No same-build A/A control was run for
this task. Browser and reference cells came from the full rotating
sweep. Both Dawn lanes were recollected in rotating order after
tightening the native topology guard. Small differences are not proof of
a speedup, and cross-platform API clocks include different host work.

Attrib-256 is the clearest result. CPU p50 fell by 15.3% on Browser JS,
8.4% on Browser Rust/Wasm and 32.6% on Node Rust/Dawn. Shapes Four
Browser CPU p50 fell by 11.9% (JS) and 4.3% (Rust/Wasm). Dynamic
Cubemap removed its sampled aggregate allocation and redundant state
calls but did not improve Browser CPU p50. Interactive Cubes auto was
10.3% slower in Browser Rust/Wasm CPU p50, while its auto-two-stage lane
was 11.5% faster than Base auto-two-stage and 17% faster than Task auto
on completed p50. These are workload-specific observations, not a
general draw-policy recommendation.

## Verification and receipts

- Portable checks passed with the locked Mini tools. This includes
  `cargo fmt --all -- --check`, `cargo test --workspace --locked`,
  `node tools/rust.mjs abi`, `pnpm run doctor`, `pnpm check`,
  `pnpm ci:check`, rebuilt `pnpm rust:build`, and `pnpm rust:test:wasm`.
  The ABI check links the Rust static archive and C++ standard library
  only. No native runtime links or Actions requirements changed.
  The receipts include 579 TypeScript unit tests, 124 Rust tests and
  111 rebuilt actual-Wasm tests.
- The pinned `pnpm native:build` passed. Locked Node parity, RTT,
  geometry, and guarded two-stage probes passed. Geometry checked 237
  assertions on five routes/policies, including exact RGBA against
  separately submitted ranges. The forced-ready control still takes
  its certified instanced-template path and declines differing ranges
  without changing pixels.
- All 102 requested Chrome tests passed with one GPU worker. The
  targeted original CTS selection covered 21 files and 2,433 passing
  assertions each on native WebGL, JS and Rust/Wasm, plus the isolated
  SharedArrayBuffer case. This is not the full CTS inventory.
- Receipts live under `artifacts/browser-sync/task-190/`. The
  `checks/` logs hold tool output and exit statuses. `parity.json`,
  `geometry/`, `rtt/` and Chrome/CTS results hold correctness evidence.
  `paired/` contains revision and binary hashes, per-round frame
  samples, pixels, actual IPC counters, pooled timing and reference
  ratios. `paired-before-mode-proof/` preserves the first sweep.
  `reproduce.txt` records the command lines.

Run the campaign from the task checkout with the locked Mini toolchain,
a clean detached Base worktree and separately built release artifacts.

```sh
out=artifacts/browser-sync/task-190
python3 tools/native-gpu-lock.py benchmarks/browser-sync/three-backend.mjs \
  "$BASE_WORKTREE" "$out/paired" --ipc-overhaul
```
