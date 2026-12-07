# Task 186 · Browser stage-local uniforms and varying draw ranges

Based on `9484a29`. Synchronizes [Task 183](183-repeat-range-host-caches.md)
and [Task 185](185-batch-split-vf-auto.md) into both browser cores and their
shared BrowserHost. Node Rust/Dawn behavior is unchanged.

## Scope and acceptance

- BrowserHost owns the guarded WGSL relocation, independent page/pass
  bindings, and covering-prefix decline. Keep the existing combined
  and certified run layouts available.
- JS owns the repeat proof and invalidation. Wasm publishes ordered
  repeats only with a negotiated adapter. Follow the pinned
  [draw rules](../spec-map.md) and [draw reply contract](../adr/015-validated-rust-draw-runs.md).
  Invalid or unsupported ranges take ordinary validation, including
  negative arguments, invalid framebuffer, zero count, sampler feedback
  and out-of-range fetches. No repeat crosses a changed GL state.
- Verify deterministic checks, rebuilt actual Wasm, the named locked
  Chrome specs and Node parity smoke. Run the frozen eight scenes with
  paired base and candidate JS/Wasm plus Chrome WebGL, three rotations
  of 30 warmup and 120 timed frames. Save raw samples, pixels and
  off-clock binding/draw counters under `artifacts/browser-sync/task-186/`.

## Implementation

- Ordinary uniforms keep V at group 0. With active F bytes and the
  pinned, unique ANGLE declaration outside comments, BrowserHost
  relocates only the binding attributes to group 3 binding 0. Groups
  1 (sampled) and 2 (driver) are unchanged. Unrecognized declarations
  and unsupported layouts remain combined. V-only fusion uses the
  same relocated fragment module. Certified V+F retains two storage
  bindings at group 0.
- UniformArena caches stage-local groups by page and layout. The pass
  shadows V and F independently, and new pass/layout epochs invalidate
  both shadows. V-only updates in split layouts skip F encoder binds. Clean
  repeats skip the arena entirely. Warm retained pages reuse groups.
  Arena overflow pages still follow the existing retirement policy.
- JS keeps the validated addressable limit and the last ordinary
  anchor. Changed program/link, vertex inputs, resources, textures,
  raster, framebuffer, size and loss are guarded by the same
  validation state, and invalid ranges use ordinary error ordering.
  Wasm negotiates optional reply bit 5 and publishes kind 7 after an
  ordinary anchor in the same drain. A clean record is 16 bytes
  including framing. Dirty rows append the exact V block. Older
  adapters and Wasm modules continue to use existing reply kinds.
- BrowserHost checks anchor/pass/pipeline identity and the actual
  bound prefix before issuing the range. A decline leaves the draw
  unissued. The core/adapter submits an ordinary draw with the validated
  range and current V bytes, preserving FIFO order. The adapter owns
  the reply bytes, including V used by a later clean fallback.

## Verification

- `cargo fmt --all -- --check`, `cargo test --workspace --locked`,
  `node tools/rust.mjs abi`, `pnpm rust:build`,
  `pnpm rust:test:wasm`, `pnpm run doctor`, `pnpm check` and
  `pnpm ci:check` passed. The receipts cover 525 TypeScript unit tests,
  123 native Rust tests and 111 rebuilt actual-Wasm tests.
  Against the Base Wasm binary, 109 adapter tests passed and the two
  bit-5-only regressions skipped as expected. The
  portable required check did not change. Doctor used the pinned
  prebuilt compiler artifact for the campaign. Emscripten was not
  installed in the local toolchain and the compiler was not rebuilt.
- All 99 targeted Playwright tests passed in one worker under the
  Mini GPU lock. The new Metal tests check exact pixels, an invalid
  array extent, a real covering-prefix decline, clean and dirty
  repeats, and the same shader with nonmatching declaration spelling
  using the combined layout on both cores. The original CTS selection
  and the isolated shared Buffer variant passed on native WebGL, JS
  and Rust/Wasm (2,433 assertions each for the original selection). These
  are targeted CTS results, not a claim about
  the full 971-entry inventory.
- The pinned `pnpm native:build` and locked Node Rust/Dawn parity
  and retention smoke passed. Node continues to use its existing
  Task 183/185 paths. No native host or C ABI changed.

## Hardware protocol

Apple M6, macOS 27.2.1 (26B131), installed Chrome 158.0.8127.108 in
Playwright's headless Chrome channel. Refral used the Apple WebGPU
metal-3 adapter and Chrome WebGL used ANGLE Metal on the same M6.
Each cell used a fresh Chrome process/profile. The pinned compiler
was shared and each revision used its rebuilt release Wasm. Exact
source, binary hashes, browser adapter and fixture hashes are in the
campaign receipts.

Three rotating rounds used 30 warmup and 120 timed frames per cell
(360 samples per scene and lane). Three.js also renders its untimed
initialization frame. CPU wall time includes the deterministic scene
update, input preparation/copies, validation, WebGPU encoding and
`gl.flush()`. Completed wall time starts at the same boundary and
extends through the WebGPU queue fence or native `gl.finish()`.
Startup, rAF pacing, image readback and audits are outside both clocks.
These are warmed latencies, not GPU-only durations or FPS.

## Paired hardware scorecard

Nearest-rank pooled **CPU p50/p95 · completed p50/p95** in ms.
Observed timer steps were 0.005–0.010 ms.
Same-build A/A was not repeated for this task. Small differences and
round-to-round tail variation should not be treated as established wins.

| Scene | Base JS | Task JS | Base Rust/Wasm | Task Rust/Wasm | Chrome WebGL |
| --- | ---: | ---: | ---: | ---: | ---: |
| Animometer 20K | 5.910/6.855 · 6.705/7.580 | 6.180/6.540 · 6.955/7.330 | 6.125/7.200 · 6.965/8.045 | 6.050/6.710 · 6.860/7.510 | 2.910/3.560 · 2.910/3.560 |
| Attrib-256 | 0.570/0.730 · 1.875/2.450 | 0.385/0.505 · 1.680/2.015 | 0.785/0.985 · 2.070/2.430 | 0.435/0.605 · 1.725/2.060 | 0.065/0.090 · 0.075/0.100 |
| Aquarium 500 | 3.115/3.940 · 5.835/6.860 | 3.030/3.995 · 5.575/6.715 | 3.480/4.335 · 6.070/7.210 | 3.525/4.205 · 6.060/6.890 | 1.405/1.615 · 1.410/1.625 |
| Aquarium 20K | 7.085/7.305 · 11.100/11.390 | 7.155/7.405 · 11.155/11.470 | 7.785/8.325 · 11.790/12.180 | 7.825/8.395 · 11.815/12.305 | 3.715/3.940 · 3.715/3.940 |
| Dynamic Cubemap | 2.450/3.445 · 4.760/6.090 | 2.435/3.340 · 4.870/6.080 | 2.615/3.585 · 4.750/5.975 | 2.660/3.625 · 4.940/6.175 | 0.645/0.835 · 0.650/0.845 |
| Suzanne 3000 | 5.035/5.875 · 8.325/9.240 | 5.060/6.110 · 8.340/9.505 | 5.200/6.005 · 8.435/9.295 | 5.090/5.890 · 8.325/9.265 | 4.590/5.435 · 4.600/5.440 |
| Interactive Cubes | 4.475/6.995 · 6.910/9.370 | 4.255/6.885 · 6.915/9.015 | 4.685/7.125 · 6.820/9.175 | 4.595/5.355 · 7.065/8.200 | 4.935/6.035 · 4.940/6.055 |
| Shapes Four | 3.205/4.270 · 5.615/6.900 | 3.525/4.720 · 6.105/7.585 | 3.520/4.515 · 5.870/7.175 | 3.415/4.210 · 5.870/6.995 | 2.105/2.675 · 2.130/2.700 |

Deltas are Task minus Base in ms, in the same four-metric order.

| Scene | JS Δ | Rust/Wasm Δ |
| --- | ---: | ---: |
| Animometer 20K | +0.270/−0.315 · +0.250/−0.250 | −0.075/−0.490 · −0.105/−0.535 |
| Attrib-256 | −0.185/−0.225 · −0.195/−0.435 | −0.350/−0.380 · −0.345/−0.370 |
| Aquarium 500 | −0.085/+0.055 · −0.260/−0.145 | +0.045/−0.130 · −0.010/−0.320 |
| Aquarium 20K | +0.070/+0.100 · +0.055/+0.080 | +0.040/+0.070 · +0.025/+0.125 |
| Dynamic Cubemap | −0.015/−0.105 · +0.110/−0.010 | +0.045/+0.040 · +0.190/+0.200 |
| Suzanne 3000 | +0.025/+0.235 · +0.015/+0.265 | −0.110/−0.115 · −0.110/−0.030 |
| Interactive Cubes | −0.220/−0.110 · +0.005/−0.355 | −0.090/−1.770 · +0.245/−0.975 |
| Shapes Four | +0.320/+0.450 · +0.490/+0.685 | −0.105/−0.305 · 0.000/−0.180 |

Ratios below 1 are faster. `paired/ratios.json` retains unrounded values.

| Scene | JS / Base JS | Rust/Wasm / Base Rust/Wasm | JS / Chrome WebGL | Rust/Wasm / Chrome WebGL |
| --- | ---: | ---: | ---: | ---: |
| Animometer 20K | 1.0457/0.9540 · 1.0373/0.9670 | 0.9878/0.9319 · 0.9849/0.9335 | 2.1237/1.8371 · 2.3900/2.0590 | 2.0790/1.8848 · 2.3574/2.1096 |
| Attrib-256 | 0.6754/0.6918 · 0.8960/0.8224 | 0.5541/0.6142 · 0.8333/0.8477 | 5.9231/5.6111 · 22.4001/20.1500 | 6.6923/6.7222 · 23.0001/20.6000 |
| Aquarium 500 | 0.9727/1.0140 · 0.9554/0.9789 | 1.0129/0.9700 · 0.9984/0.9556 | 2.1566/2.4737 · 3.9539/4.1323 | 2.5089/2.6037 · 4.2979/4.2400 |
| Aquarium 20K | 1.0099/1.0137 · 1.0050/1.0070 | 1.0051/1.0084 · 1.0021/1.0103 | 1.9260/1.8794 · 3.0027/2.9112 | 2.1063/2.1307 · 3.1804/3.1231 |
| Dynamic Cubemap | 0.9939/0.9695 · 1.0231/0.9984 | 1.0172/1.0112 · 1.0400/1.0335 | 3.7752/4.0000 · 7.4923/7.1953 | 4.1240/4.3413 · 7.6000/7.3077 |
| Suzanne 3000 | 1.0050/1.0400 · 1.0018/1.0287 | 0.9788/0.9808 · 0.9870/0.9968 | 1.1024/1.1242 · 1.8130/1.7472 | 1.1089/1.0837 · 1.8098/1.7031 |
| Interactive Cubes | 0.9508/0.9843 · 1.0007/0.9621 | 0.9808/0.7516 · 1.0359/0.8937 | 0.8622/1.1408 · 1.3998/1.4889 | 0.9311/0.8873 · 1.4302/1.3543 |
| Shapes Four | 1.0998/1.1054 · 1.0873/1.0993 | 0.9702/0.9324 · 1.0000/0.9749 | 1.6746/1.7645 · 2.8662/2.8093 | 1.6223/1.5738 · 2.7559/2.5907 |

## Warm-frame audit

Slot counts are actual WebGPU encoder calls for uniforms, excluding
clear/presentation binds. Each cell is **slot 0 / slot 3 → slot 0 / slot 3**.

| Scene | JS base → task | Rust/Wasm base → task | Range repeats JS / Rust |
| --- | ---: | ---: | ---: |
| Animometer 20K | 4 / 0 → 4 / 0 | 30 / 0 → 30 / 0 | 0 / 0 |
| Attrib-256 | 1 / 0 → 1 / 0 | 1 / 0 → 1 / 0 | 255 / 255 |
| Aquarium 500 | 610 / 0 → 610 / 46 | 610 / 0 → 610 / 47 | 0 / 0 |
| Aquarium 20K | 215 / 0 → 215 / 65 | 155 / 0 → 155 / 84 | 0 / 0 |
| Dynamic Cubemap | 176 / 0 → 176 / 175 | 176 / 0 → 176 / 175 | 0 / 0 |
| Suzanne 3000 | 3 / 0 → 3 / 3 | 5 / 0 → 5 / 5 | 0 / 0 |
| Interactive Cubes | 2000 / 0 → 2000 / 2000 | 2000 / 0 → 2000 / 2000 | 0 / 0 |
| Shapes Four | 369 / 0 → 369 / 252 | 369 / 0 → 369 / 252 | 0 / 0 |

All 44 same-core Base/Task comparisons were byte-exact
(0 changed pixels, 0 changed channels, max absolute delta 0), including
raw outputs, canvas-only presentation for pages with overlays, and
all six Dynamic Cubemap faces. Chrome WebGL is a timing reference and
a differential image control, not an interchangeable RGBA source.
See `paired/pixel-comparison.json` for the native differences.

## Split-only crossover

Both lanes use the candidate code and vary only the uniform layout.

| Scene | JS combined | JS split | Rust/Wasm combined | Rust/Wasm split |
| --- | ---: | ---: | ---: | ---: |
| Aquarium 500 | 2.980/3.800 · 5.650/6.735 | 3.095/4.145 · 5.695/6.985 | 3.430/4.125 · 6.065/6.925 | 3.550/4.390 · 6.060/7.215 |
| Aquarium 20K | 7.240/7.470 · 11.225/11.575 | 7.200/7.400 · 11.195/11.490 | 7.880/8.400 · 11.865/12.340 | 7.875/8.480 · 11.850/12.540 |
| Interactive Cubes | 4.395/6.335 · 6.870/8.925 | 4.340/5.040 · 7.125/8.135 | 4.935/5.510 · 7.065/8.075 | 4.565/5.255 · 6.975/8.125 |
| Shapes Four | 3.380/4.580 · 5.880/7.280 | 3.240/4.240 · 5.665/7.010 | 3.345/4.180 · 5.705/6.905 | 3.455/4.145 · 5.865/6.765 |

The split is workload-dependent on Chrome Metal. Aquarium 500 CPU
medians were slower with the split on both cores. Aquarium 20K was
within 0.6% at all four medians, so this does not reproduce Node's
roughly 10% gain. Interactive Cubes improved Rust/Wasm CPU p50 by
7.5% and JS CPU p95 by 20.4%, with JS completed p50 3.7% slower.
Shapes Four was faster across all four JS metrics in the crossover
even though JS Shapes was slower against Base in the main comparison.
The two experiments do not identify the cause of that Base/Task delta.
All 16 split/combined RGBA pairs were byte-exact.

The most direct win is Attrib-256. Each warmed Task frame recorded
255 clean covered repeats and zero prefix misses, just one slot-0 bind
and no bind-group allocations. The native reference still led both
browser cores. In the main comparison JS CPU p50 decreased 32.5%
and Rust/Wasm CPU p50 decreased 44.6%. Other scenes had zero accepted
range repeats in the audited frame. In Aquarium 20K, ordinary and fused
draws together made 65 JS and 84 Wasm slot-3 calls for 20,110 logical
draws. In Interactive Cubes both stages changed on all 2,000 draws.

The Task JS and Task Wasm raw images also matched each other in all
eight scenes. The known Aquarium native-image differences persist.
The canvas-only Aquarium 500 and 20K comparisons had 8,829 and 1,347
of 480,000 pixels above RGB delta 2, respectively. The same-core
byte-exact result means this task did not change those differences.
Shapes Four was within the frozen native image tolerance
(1,140 of 1,920,000 pixels above RGB delta 2).

The renderer sources for both campaigns are commit `5401b09`.
Both campaigns agree with the environment and build receipts.

## Reproduction

Use the locked Mini toolchain, pinned compiler and fixture assets in
both worktrees. Build release Wasm separately in the candidate and a
clean, detached `9484a29` worktree. Run these from the candidate, with
`BASE_WORKTREE` pointing to the detached worktree.

```sh
out="$PWD/artifacts/browser-sync/task-186"
python3 tools/native-gpu-lock.py node_modules/@playwright/test/cli.js test \
  geometry-cache.spec.ts vertex-arrays.spec.ts draw-run-fusion.spec.ts \
  ordered-uniforms.spec.ts uniform-batching.spec.ts program-spec.spec.ts \
  host-sampled-images.spec.ts cubemap.spec.ts rtt.spec.ts read-pixels.spec.ts \
  cts.spec.ts --workers=1
python3 tools/native-gpu-lock.py benchmarks/browser-sync/paired.mjs "$BASE_WORKTREE" "$out/paired"
python3 tools/native-gpu-lock.py benchmarks/browser-sync/paired.mjs "$BASE_WORKTREE" "$out/split-only" split-only
pnpm native:build
python3 tools/native-gpu-lock.py packages/node/parity-probe.mjs "$out/parity.json"
```

Receipts are under `artifacts/browser-sync/task-186/`. `checks/` has
portable, Wasm, Node and Chrome logs. `chrome-results.json` and
`chrome-cts*.json` retain the browser assertions. `paired/` and
`split-only/` contain per-cell samples, exact build/fixture and adapter
identities, screenshots, raw RGBA captures, ratios and audit counts.
