# Shared uniform stage offsets — Mac mini, 2026-12-01

**Disposition: hold the byte-comparison implementation; do not merge it as a general renderer optimization.** Original Animometer benefits independently in both ordered full comparisons: JS p50 improves by 1.215 and 1.110 ms/frame, Rust by 1.145 and 1.415. The route with zero uniform updates also improves, so this is a host staging benefit, not an improvement in the six scalar setters. There is still a large CPU gap to native. Those wins do not generalize to Aquarium 20K: the aligned uniform upload falls by 5.14 MB/frame there, but full-suite JS p50 is 0.230 and 0.210 ms slower, Rust 0.445 and 0.705 ms slower. Three further unmodified paired runs also go in the slower direction on both paths. The counted comparison work and sampled `matches` frames provide a mechanism; bandwidth saved is not a proxy for time saved.

**Attribution check:** in same-served-module ABBA / BAAB for Aquarium 20K, JS p50 is +0.460 / +0.700 ms and Rust +0.607 / +0.595 ms. All four meet their existing two-part warning rule. Identical-implementation A/A does not flag either route in either block. Small Aquarium Rust p95 also reproduces in both A/B blocks; the guard details below distinguish two-block warnings from native, JIT and tail variance. No warning threshold or pixel allowlist was widened.

**Next candidate for review, not a measured speedup:** carry a conservative per-stage “not written since the previous draw” signal from each semantic core, instead of rediscovering equality in the browser host. In the setter/byte audit it recognizes all 19,999 equal fragment pairs in original Animometer and 20,062 of 20,094 in Aquarium 20K; all 32 other Aquarium fragment pairs merely miss the optimization. First prototype fragment-only, without a byte-scan fallback: a setter affecting that stage invalidates even for an equal-value write. Scope identity to context, linked program/generation and stage; capture the signal at draw time, and retain all arena layout, pass, upload and page rollover guards. Keep full snapshots as fallback and verify actual Wasm batch, drain and reentry behavior before any ABI rollout. Test both same-value rewrites and changes between queued draws. No additional renderer implementation or threshold change is included in this report.

## Experiment

Frozen renderer base `854b757e972637d99233c00a1d68675027ac93e9`; independently recoverable runtime candidate `f79b1bce77359518d967042f7d4d745232097cdd` (`candidate.bundle`, prerequisite base). No changes to native, Rust/Wasm, JS core, ANGLE, harness or acceptance thresholds. On a byte-for-byte adjacent match of equal original length on the same pass, current arena page and bind-group layout, reuse just that stage’s dynamic offset; a miss writes an owned range. Page spill writes both stages. Upload, clear and pass end invalidate. Every draw keeps its group-0 bind; mutable caller views are not retained.

Apple M6 Mac mini, macOS 27.2.1 (Darwin 27.2.0), Chrome 158.0.8127.37 headless, one hardware GPU worker under the cross-worktree exclusive lock. Native ANGLE Metal vs browser JS/Rust on hardware Apple WebGPU; no Node/ANGLE-on-Dawn timing pooled. Node 24.14.0, pnpm 10.12.3. Same compiler and core Wasm on both sides: `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14` and `c2ea72a8e0102b88280803d22f5e1de033e486db34c83130a857f8d36599caf8`. Raw manifests pin fixtures, adapter and binaries. Mini-only; no laptop data.

Frozen suite: eight scenes × native/JS/Rust, three rounds each, 30 warmup + 120 measured steady-state frames per round, fresh page per route/scene/round. CPU wall time covers app code, input preparation/copy, GL dispatch and host encoding through `flush`; excludes startup, screenshot, pacing and explicit GPU completion. Not FPS or GPU time. Nearest-rank pooled p50/p95 across 360 frames per cell; Δ = candidate minus same-route control (negative is faster). Raw JSON retains all frames and round quantiles. Original Animometer 20,000 draws, attrib variant 256, small Aquarium 610, large Aquarium 20,110, Cube Map 176; Three uses identical per-frame workload/pose (Suzanne 3,000 objects, Cubes 2,000, four-view Shapes).

## Primary and complete comparisons

Predeclared primary: original Animometer JS. Independent three-pair screening p50/p95 29.660 / 30.820 → 28.610 / 29.765 ms/frame. Frozen rule: target p50 gain must exceed 0.310 ms and improve in at least two of three rounds. Controller verdict before attribution: `tradeoff: native drift; repeated regression: aquarium/rust p95; unconfirmed regression`.

Fresh immutable main control, before any candidate timing:

| Scene | Native p50 / p95 | JS p50 / p95 | Rust p50 / p95 |
|---|---:|---:|---:|
| animometer | 2.920 / 3.520 | 29.745 / 30.960 | 26.650 / 28.205 |
| animometer-attrib-256 | 0.065 / 0.100 | 5.565 / 5.925 | 5.680 / 6.045 |
| aquarium | 1.400 / 1.645 | 4.905 / 5.925 | 5.570 / 7.420 |
| aquarium-20k | 3.745 / 3.955 | 64.585 / 66.245 | 52.070 / 53.305 |
| cubemap | 0.600 / 0.740 | 3.575 / 4.935 | 4.425 / 5.355 |
| suzanne-3000 | 2.440 / 3.700 | 5.320 / 5.560 | 5.170 / 5.590 |
| interactive-cubes | 4.375 / 6.240 | 5.500 / 6.415 | 5.435 / 6.065 |
| shapes-four | 0.705 / 1.180 | 1.950 / 2.275 | 2.005 / 2.305 |

Observed timer increments across the fresh baseline: median 0.005 ms, range 0.005–0.010 ms. Native is a separately sampled negative control; a change in its time is not a renderer speedup.

### Order 1: control then candidate

| Scene / route | Before p50 / p95 | After p50 / p95 | Δ ms/frame | Δ % |
|---|---:|---:|---:|---:|
| animometer/native | 2.910 / 3.625 | 2.875 / 3.545 | -0.035 / -0.080 | -1.203 / -2.207 |
| animometer/js | 29.795 / 30.970 | 28.580 / 29.810 | -1.215 / -1.160 | -4.078 / -3.746 |
| animometer/rust | 26.640 / 28.215 | 25.495 / 26.540 | -1.145 / -1.675 | -4.298 / -5.937 |
| animometer-attrib-256/native | 0.060 / 0.075 | 0.060 / 0.075 | 0.000 / 0.000 | 0.000 / 0.000 |
| animometer-attrib-256/js | 5.540 / 5.895 | 5.520 / 5.845 | -0.020 / -0.050 | -0.361 / -0.848 |
| animometer-attrib-256/rust | 5.660 / 6.045 | 5.640 / 5.970 | -0.020 / -0.075 | -0.353 / -1.241 |
| aquarium/native | 1.345 / 1.550 | 1.350 / 1.535 | 0.005 / -0.015 | 0.372 / -0.968 |
| aquarium/js | 4.915 / 6.710 | 4.975 / 6.050 | 0.060 / -0.660 | 1.221 / -9.836 |
| aquarium/rust | 5.025 / 5.545 | 5.185 / 6.770 | 0.160 / 1.225 | 3.184 / 22.092 |
| aquarium-20k/native | 3.710 / 3.935 | 3.710 / 3.970 | 0.000 / 0.035 | 0.000 / 0.889 |
| aquarium-20k/js | 65.500 / 67.110 | 65.730 / 67.335 | 0.230 / 0.225 | 0.351 / 0.335 |
| aquarium-20k/rust | 52.285 / 53.505 | 52.730 / 54.045 | 0.445 / 0.540 | 0.851 / 1.009 |
| cubemap/native | 0.575 / 0.715 | 0.595 / 0.710 | 0.020 / -0.005 | 3.478 / -0.699 |
| cubemap/js | 3.325 / 4.595 | 3.500 / 4.980 | 0.175 / 0.385 | 5.263 / 8.379 |
| cubemap/rust | 4.480 / 5.235 | 4.565 / 5.565 | 0.085 / 0.330 | 1.897 / 6.304 |
| suzanne-3000/native | 2.395 / 3.520 | 2.180 / 2.605 | -0.215 / -0.915 | -8.977 / -25.994 |
| suzanne-3000/js | 5.305 / 5.570 | 5.330 / 5.665 | 0.025 / 0.095 | 0.471 / 1.706 |
| suzanne-3000/rust | 5.165 / 5.625 | 5.235 / 5.630 | 0.070 / 0.005 | 1.355 / 0.089 |
| interactive-cubes/native | 4.250 / 5.965 | 4.510 / 6.195 | 0.260 / 0.230 | 6.118 / 3.856 |
| interactive-cubes/js | 5.440 / 5.815 | 5.395 / 6.410 | -0.045 / 0.595 | -0.827 / 10.232 |
| interactive-cubes/rust | 5.505 / 6.155 | 5.395 / 6.060 | -0.110 / -0.095 | -1.998 / -1.543 |
| shapes-four/native | 0.695 / 1.165 | 0.670 / 1.195 | -0.025 / 0.030 | -3.597 / 2.575 |
| shapes-four/js | 1.930 / 2.310 | 1.920 / 2.250 | -0.010 / -0.060 | -0.518 / -2.597 |
| shapes-four/rust | 2.005 / 2.280 | 1.990 / 2.290 | -0.015 / 0.010 | -0.748 / 0.439 |

Frozen review: Repeat timing: aquarium/rust p95 delta 1.225 ms/frame; Repeat timing: cubemap/rust p50 delta 0.085 ms/frame; Repeat timing: cubemap/rust p95 delta 0.330 ms/frame; Repeat timing: interactive-cubes/native p50 delta 0.260 ms/frame; Repeat timing: interactive-cubes/native p95 delta 0.230 ms/frame; Repeat timing: interactive-cubes/js p95 delta 0.595 ms/frame.

### Order 2: candidate then control

| Scene / route | Before p50 / p95 | After p50 / p95 | Δ ms/frame | Δ % |
|---|---:|---:|---:|---:|
| animometer/native | 2.990 / 3.660 | 2.910 / 3.640 | -0.080 / -0.020 | -2.676 / -0.546 |
| animometer/js | 29.820 / 31.020 | 28.710 / 30.045 | -1.110 / -0.975 | -3.722 / -3.143 |
| animometer/rust | 26.755 / 28.310 | 25.340 / 26.415 | -1.415 / -1.895 | -5.289 / -6.694 |
| animometer-attrib-256/native | 0.060 / 0.075 | 0.060 / 0.075 | 0.000 / 0.000 | 0.000 / 0.000 |
| animometer-attrib-256/js | 5.530 / 5.940 | 5.550 / 5.935 | 0.020 / -0.005 | 0.362 / -0.084 |
| animometer-attrib-256/rust | 5.670 / 6.040 | 5.695 / 6.040 | 0.025 / 0.000 | 0.441 / 0.000 |
| aquarium/native | 1.380 / 1.570 | 1.365 / 1.800 | -0.015 / 0.230 | -1.087 / 14.650 |
| aquarium/js | 4.995 / 7.260 | 5.060 / 7.420 | 0.065 / 0.160 | 1.301 / 2.204 |
| aquarium/rust | 5.165 / 5.905 | 5.205 / 5.995 | 0.040 / 0.090 | 0.774 / 1.524 |
| aquarium-20k/native | 3.710 / 3.925 | 3.725 / 3.970 | 0.015 / 0.045 | 0.404 / 1.146 |
| aquarium-20k/js | 65.205 / 66.870 | 65.415 / 66.830 | 0.210 / -0.040 | 0.322 / -0.060 |
| aquarium-20k/rust | 52.150 / 53.480 | 52.855 / 54.195 | 0.705 / 0.715 | 1.352 / 1.337 |
| cubemap/native | 0.595 / 0.735 | 0.605 / 0.770 | 0.010 / 0.035 | 1.681 / 4.762 |
| cubemap/js | 3.425 / 4.940 | 3.405 / 4.655 | -0.020 / -0.285 | -0.584 / -5.769 |
| cubemap/rust | 4.770 / 6.130 | 4.505 / 5.615 | -0.265 / -0.515 | -5.556 / -8.401 |
| suzanne-3000/native | 2.435 / 3.620 | 2.215 / 3.395 | -0.220 / -0.225 | -9.035 / -6.215 |
| suzanne-3000/js | 5.395 / 5.665 | 5.460 / 5.720 | 0.065 / 0.055 | 1.205 / 0.971 |
| suzanne-3000/rust | 5.195 / 5.710 | 5.355 / 5.710 | 0.160 / -0.000 | 3.080 / -0.000 |
| interactive-cubes/native | 4.395 / 5.520 | 4.345 / 5.835 | -0.050 / 0.315 | -1.138 / 5.707 |
| interactive-cubes/js | 5.285 / 5.625 | 5.290 / 5.640 | 0.005 / 0.015 | 0.095 / 0.267 |
| interactive-cubes/rust | 5.185 / 5.620 | 5.355 / 6.350 | 0.170 / 0.730 | 3.279 / 12.989 |
| shapes-four/native | 0.695 / 1.265 | 0.705 / 1.165 | 0.010 / -0.100 | 1.439 / -7.905 |
| shapes-four/js | 2.025 / 2.365 | 1.995 / 2.300 | -0.030 / -0.065 | -1.481 / -2.748 |
| shapes-four/rust | 2.010 / 2.320 | 1.935 / 2.175 | -0.075 / -0.145 | -3.731 / -6.250 |

Frozen review: Repeat timing: aquarium/native p95 delta 0.230 ms/frame; Repeat timing: aquarium/rust p95 delta 0.090 ms/frame; Repeat timing: aquarium-20k/native p95 delta 0.045 ms/frame; Repeat timing: aquarium-20k/rust p50 delta 0.705 ms/frame; Repeat timing: aquarium-20k/rust p95 delta 0.715 ms/frame; Repeat timing: suzanne-3000/rust p50 delta 0.160 ms/frame; Repeat timing: interactive-cubes/native p95 delta 0.315 ms/frame; Repeat timing: interactive-cubes/rust p95 delta 0.730 ms/frame.

## Mechanism, not timing

Single out-of-clock audit frame after identical pose (8 warmup / 6 samples). `bytes` is the aligned span actually passed to queue writes by the uniform arena, not logical uniform payload or all-frame traffic. JS and Rust have identical counts. Compared bytes are modelled from each candidate lookup’s actual previous page and uploaded contents; actual reuse is checked against offsets. Page count is a transient active staging count; two 256 KiB retained pages means 512 KiB in CPU arena backing, not process or GPU peak.

| Scene | Draws | Actual reuse V / F | Bytes examined V / F | Input copy skipped V / F (B) | Arena upload B: old → new | Peak pages: old → new | Retained pages: old → new | Group-0 binds: old → new |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| animometer | 20000 | 0 / 19,980 | 20,078 / 319,984 | 0 / 319,680 | 10,230,400 → 5,120,640 | 40 → 20 | 2 → 2 | 20,002 → 20,002 |
| animometer-uniforms-0 | 20000 | 19,999 / 19,999 | 639,968 / 319,984 | 639,968 / 319,984 | 10,230,400 → 272 | 40 → 1 | 2 → 1 | 20,002 → 20,002 |
| aquarium | 610 | 15 / 578 | 79,739 / 55,316 | 4,080 / 55,264 | 332,912 → 177,424 | 2 → 1 | 2 → 1 | 613 → 613 |
| aquarium-20k | 20110 | 15 / 20,059 | 2,907,316 / 1,927,316 | 4,080 / 1,925,440 | 10,310,832 → 5,173,072 | 40 → 20 | 2 → 2 | 20,113 → 20,113 |
| cubemap | 176 | 0 / 0 | 529 / 595 | 0 / 0 | 132,912 → 132,912 | 1 → 1 | 1 → 1 | 185 → 185 |
| animometer-attrib-256 | 256 | 255 / 255 | 4,080 / 4,080 | 4,080 / 4,080 | 130,832 → 272 | 1 → 1 | 1 → 1 | 258 → 258 |

On original Animometer, unchanged fragment data is 16 B per draw and changing vertex data usually differs in the first byte. Aquarium 20K repeatedly hits a 96 B fragment block and scans much of the vertex block before finding a mismatch: 4,834,632 examined bytes/frame versus 340,062 on Animometer (14.2×). The two workloads save about the same aligned upload span, not the same CPU work. Stage reuse is less frequent than semantic equality because crossing a page forces both stages to be written. Cube Map copies no fewer input bytes even though it performs comparisons.

### Independent CPU samples

CDP JS CPU profiler (requested 500 µs) on separate, otherwise unmodified pages; control–candidate–candidate–control. Milliseconds of leaf samples for the arena **over the entire recording**, including 8 warmup, 20 timed and one audit frame. These are neither frame times nor a decomposition of the unprofiled p95. Inlining and GC can shift attribution.

| Cell | Arena base 1 / 2 | Arena candidate 1 / 2 | Candidate samples in `matches`, 1 / 2 |
|---|---:|---:|---:|
| animometer/js | 30.186 / 15.128 | 20.355 / 25.742 | not in top 12 / not in top 12 |
| animometer/rust | 27.315 / 27.986 | 20.723 / 20.431 | not in top 12 / not in top 12 |
| aquarium-20k/js | 28.140 / 28.480 | 85.621 / 91.112 | 68.58 / 76.93 |
| aquarium-20k/rust | 34.217 / 28.179 | 75.775 / 76.497 | 65.31 / 58.33 |

The arena gets markedly more expensive in both profiled Aquarium 20K builds that compare bytes. This supports a shared-host comparison cost; it does not establish that every tail warning is caused by that cost. The unchanged Wasm and negative-control native route must not be credited with a runtime change.

### A cheaper signal to test next

Separate control-build audit, not a timed implementation. Real compiler reflection maps each successful benchmark setter to the vertex/fragment buffer(s) it writes, excluding samplers. Adjacent draws with the same program, compatible arena layout and no intervening upload are compared against the actual snapshots. A write increments the model version even if it stores the same value. These are eligible adjacent pairs before page-spill or pass restrictions, not guaranteed offset or CPU wins.

| Scene | Same program/layout pairs | Unchanged by bytes V / F | Recognized by no intervening setter V / F | Equal despite a setter V / F |
|---|---:|---:|---:|---:|
| animometer | 19,999 | 0 / 19,999 | 0 / 19,999 | 0 / 0 |
| animometer-uniforms-0 | 19,999 | 19,999 / 19,999 | 19,999 / 19,999 | 0 / 0 |
| aquarium | 598 | 18 / 594 | 0 / 562 | 18 / 32 |
| aquarium-20k | 20,098 | 18 / 20,094 | 0 / 20,062 | 18 / 32 |
| cubemap | 161 | 0 / 0 | 0 / 0 | 0 / 0 |
| animometer-attrib-256 | 255 | 255 / 255 | 255 / 255 | 0 / 0 |

## Independent controls

Zero uniform updates per draw; six initialization calls, 20,000 draws, timed independently of the diagnostic. Three alternating pairs, 360 frames per role/cell; estimates characterize the fixed workload, not zero total uniform data.

| Route | Before | After | Δ ms/frame | Δ % |
|---|---:|---:|---:|---:|
| animometer-uniforms-0/native | 1.610 / 1.655 | 1.240 / 1.655 | -0.370 / 0.000 | -22.981 / 0.000 |
| animometer-uniforms-0/js | 15.355 / 17.960 | 12.975 / 13.115 | -2.380 / -4.845 | -15.500 / -26.977 |
| animometer-uniforms-0/rust | 16.440 / 17.495 | 13.940 / 14.265 | -2.500 / -3.230 | -15.207 / -18.462 |

Full same-SHA/binary A/A comparisons (fresh main → first full control → reversed full control). These are independent control *runs*, adjacent comparisons share a run, and intervals enclose other work. Flags are evidence of host/run variability, not a license to waive same-path regressions:

A/A 1: Repeat timing: animometer-attrib-256/native p50 delta -0.005 ms/frame; Repeat timing: animometer-attrib-256/native p95 delta -0.025 ms/frame; Repeat timing: aquarium/js p95 delta 0.785 ms/frame; Repeat timing: aquarium-20k/js p50 delta 0.915 ms/frame; Repeat timing: aquarium-20k/js p95 delta 0.865 ms/frame; Repeat timing: interactive-cubes/native p95 delta -0.275 ms/frame.

A/A 2: Repeat timing: aquarium/rust p95 delta 0.360 ms/frame; Inspect same-route image: aquarium-20k/native, round 1; Inspect same-route image: aquarium-20k/native, round 3; Repeat timing: cubemap/rust p50 delta 0.290 ms/frame; Repeat timing: cubemap/rust p95 delta 0.895 ms/frame; Repeat timing: interactive-cubes/native p95 delta -0.445 ms/frame; Repeat timing: shapes-four/js p50 delta 0.095 ms/frame.

Same-served-modules crossover `aquarium20k-matched` (A/A: False); startup selects the host before context creation; both host classes load in every arm, no per-draw timing hooks. ABBA then BAAB, three 30/120 rounds per arm. Block Δ = mean candidate arm quantile minus mean control arm quantile. Five served host module hashes and work must match; require exact same-route PNG except for exact pixel hashes already listed for that hardware/browser and cell. Previously aborted strict-PNG pilot runs (`guard-crossover*`) are excluded, not pooled. Frozen warnings remain in the tables.

| Scene / route | ABBA Δ p50 / p95 | BAAB Δ p50 / p95 | Above rule p50/p95, by block |
|---|---:|---:|---|
| aquarium-20k/js | 0.460 / 0.195 | 0.700 / 0.688 | yes/no; yes/yes |
| aquarium-20k/rust | 0.607 / 0.598 | 0.595 / 0.555 | yes/no; yes/no |

Same-served-modules crossover `aquarium20k-matched-aa` (A/A: True); startup selects the host before context creation; both host classes load in every arm, no per-draw timing hooks. ABBA then BAAB, three 30/120 rounds per arm. Block Δ = mean candidate arm quantile minus mean control arm quantile. Five served host module hashes and work must match; require exact same-route PNG except for exact pixel hashes already listed for that hardware/browser and cell. Previously aborted strict-PNG pilot runs (`guard-crossover*`) are excluded, not pooled. Frozen warnings remain in the tables.

| Scene / route | ABBA Δ p50 / p95 | BAAB Δ p50 / p95 | Above rule p50/p95, by block |
|---|---:|---:|---|
| aquarium-20k/js | 0.315 / 0.170 | -0.205 / 0.237 | no/no; no/no |
| aquarium-20k/rust | -0.168 / -0.060 | 0.082 / 0.067 | no/no; no/no |

Same-served-modules crossover `guard-matched` (A/A: False); startup selects the host before context creation; both host classes load in every arm, no per-draw timing hooks. ABBA then BAAB, three 30/120 rounds per arm. Block Δ = mean candidate arm quantile minus mean control arm quantile. Five served host module hashes and work must match; require exact same-route PNG except for exact pixel hashes already listed for that hardware/browser and cell. Previously aborted strict-PNG pilot runs (`guard-crossover*`) are excluded, not pooled. Frozen warnings remain in the tables.

| Scene / route | ABBA Δ p50 / p95 | BAAB Δ p50 / p95 | Above rule p50/p95, by block |
|---|---:|---:|---|
| aquarium/js | 0.047 / 0.020 | 0.025 / -0.230 | no/no; no/no |
| aquarium/rust | -0.168 / 0.310 | 0.272 / 0.573 | no/yes; yes/yes |
| cubemap/js | 0.027 / -0.085 | -0.192 / -0.230 | no/no; no/no |
| cubemap/rust | 0.355 / 0.570 | 0.212 / 0.523 | yes/yes; yes/yes |

Same-served-modules crossover `guard-matched-aa` (A/A: True); startup selects the host before context creation; both host classes load in every arm, no per-draw timing hooks. ABBA then BAAB, three 30/120 rounds per arm. Block Δ = mean candidate arm quantile minus mean control arm quantile. Five served host module hashes and work must match; require exact same-route PNG except for exact pixel hashes already listed for that hardware/browser and cell. Previously aborted strict-PNG pilot runs (`guard-crossover*`) are excluded, not pooled. Frozen warnings remain in the tables.

| Scene / route | ABBA Δ p50 / p95 | BAAB Δ p50 / p95 | Above rule p50/p95, by block |
|---|---:|---:|---|
| aquarium/js | 0.005 / 0.390 | -0.032 / -0.403 | no/no; no/no |
| aquarium/rust | -0.015 / -0.205 | 0.105 / 0.398 | no/no; no/no |
| cubemap/js | -0.093 / -0.118 | -0.575 / -0.620 | no/no; no/no |
| cubemap/rust | 0.018 / 0.577 | -0.040 / 0.208 | no/yes; no/no |

Focused unmodified builds `guard-focus-aa` (A/A: True); paired 30/120 runs.

| Cell | Δ ms/frame p50 / p95 | Rounded p50 / p95 by pair (candidate − base) |
|---|---:|---|
| aquarium/native | 0.000 / -0.035 | -0.035 / -0.175; 0.040 / 0.015; -0.010 / 0.075 |
| aquarium/js | -0.055 / -0.760 | 0.020 / 1.095; -0.345 / -1.105; -0.035 / 0.555 |
| aquarium/rust | -0.140 / -0.820 | -0.130 / -0.155; -0.160 / -0.065; -0.140 / -1.595 |
| aquarium-20k/native | 0.120 / 0.025 | 0.075 / 0.105; 0.140 / -0.005; 0.105 / 0.015 |
| aquarium-20k/js | -0.980 / -1.235 | -0.020 / -0.020; -0.420 / -0.355; -1.510 / -1.595 |
| aquarium-20k/rust | 0.500 / 0.505 | 0.265 / 0.205; -0.325 / -0.290; 1.160 / 1.110 |
| cubemap/native | 0.005 / 0.020 | 0.005 / 0.000; 0.030 / 0.045; -0.015 / -0.025 |
| cubemap/js | -0.065 / -0.090 | -0.060 / -0.345; -0.255 / 0.120; 0.025 / -0.210 |
| cubemap/rust | 0.115 / 0.415 | 0.100 / -0.020; -0.165 / -0.160; 0.430 / 0.885 |
| suzanne-3000/native | -0.055 / -0.100 | -0.020 / -0.260; -0.095 / -0.345; -0.050 / -0.060 |
| suzanne-3000/js | 0.015 / -0.020 | 0.060 / 0.095; -0.065 / -0.105; 0.040 / 0.010 |
| suzanne-3000/rust | -0.040 / -0.045 | -0.005 / -0.015; -0.015 / -0.075; -0.060 / 0.005 |
| interactive-cubes/native | -0.045 / 0.125 | 0.300 / -0.490; -0.050 / 0.620; -0.340 / 0.375 |
| interactive-cubes/js | 0.315 / 0.445 | 0.305 / 0.190; 0.035 / 0.085; 0.865 / 0.940 |
| interactive-cubes/rust | -0.010 / 0.085 | -0.115 / -0.060; -0.060 / 0.070; 0.155 / 0.270 |

Focused unmodified builds `guard-focus-ab` (A/A: False); paired 30/120 runs.

| Cell | Δ ms/frame p50 / p95 | Rounded p50 / p95 by pair (candidate − base) |
|---|---:|---|
| aquarium-20k/native | -0.035 / -0.070 | -0.010 / -0.065; 0.015 / -0.235; -0.020 / -0.005 |
| aquarium-20k/js | 1.455 / 1.200 | 1.305 / 1.025; 1.500 / 1.300; 1.410 / 1.290 |
| aquarium-20k/rust | 0.700 / 0.550 | 1.010 / 0.765; 0.815 / 0.680; 0.380 / 0.405 |
| suzanne-3000/native | -0.025 / -0.165 | -0.225 / -0.025; 0.000 / -0.010; -0.280 / -1.305 |
| suzanne-3000/js | -0.055 / 0.070 | 0.125 / 0.120; -0.080 / 0.090; -0.110 / -0.030 |
| suzanne-3000/rust | 0.000 / -0.100 | -0.060 / -0.285; -0.045 / -0.070; 0.080 / -0.025 |
| interactive-cubes/native | 0.410 / 0.370 | -0.190 / -0.090; 0.450 / 0.660; 0.865 / 0.530 |
| interactive-cubes/js | -0.200 / -0.845 | -0.065 / -0.085; -0.070 / 0.055; -1.200 / -1.005 |
| interactive-cubes/rust | -0.045 / 0.010 | -0.180 / -0.225; -0.105 / -0.010; 0.035 / 0.015 |

**Small Aquarium:** the Rust p95 warning of +1.225 / +0.090 ms (full AB / BA) reproduced under same-served host selection: +0.310 / +0.573 ms, warning in both blocks. In the identical-implementation crossover it was −0.205 / +0.398 ms; neither block met the predeclared direction-and-size rule. An independent full A/A did warn on Rust p95 (+0.360 ms). This tail is noisy, but treating the two A/B warnings as unrelated to a shared host change is not justified. No comparable repeated warning in the small JS crossover.

**Cube Map:** zero eligible stage hits. The original two full comparisons change direction on Rust. The two same-served A/B blocks warn on Rust p50 and p95; identical-code crossover only warns on p95 in the first block. Thus the controlled test raises a downside risk even though the formal suite does not show a consistently slower p95. A/A variation precludes billing the entire wall-time change to 1,124 checked bytes. No corresponding two-block JS warning.

**Three:** Cubes native p95 moves in both full comparisons with no renderer on that path, and focused Cubes JS p95 improves in A/B yet worsens in A/A. Suzanne Rust p50 does not repeat under the focused A/B. These are not reasons to claim speedups, nor reasons to waive the directly exercised Aquarium guards.

## Visual and memory checks

Full comparisons checked 144 same-route captures. Changes relative to the matching round: 8; see `images.json` (new or known hash, exact pixel counts and max delta). Neither zero-workload nor targeted crossover screenshots replace the original frozen image checks.

- Order 1 cubemap/rust round 1: exact known same-route pose; 1 RGB pixels changed, 1 over 2, max 7, alpha changed 0.
- Order 1 cubemap/rust round 2: exact known same-route pose; 1 RGB pixels changed, 1 over 2, max 7, alpha changed 0.
- Order 1 cubemap/rust round 3: exact known same-route pose; 1 RGB pixels changed, 1 over 2, max 7, alpha changed 0.
- Order 2 aquarium-20k/native round 1: exact known same-route pose; 1 RGB pixels changed, 0 over 2, max 1, alpha changed 0.
- Order 2 aquarium-20k/native round 2: exact known same-route pose; 1 RGB pixels changed, 0 over 2, max 1, alpha changed 0.
- Order 2 aquarium-20k/native round 3: exact known same-route pose; 3 RGB pixels changed, 0 over 2, max 1, alpha changed 0.
- Order 2 cubemap/js round 3: Mini v1 A/A: the two observed polyfill poses differ at one of 480,000 pixels by at most seven RGB levels.; 1 RGB pixels changed, 1 over 2, max 7, alpha changed 0.
- Order 2 cubemap/rust round 3: Mini v1 A/A: the two observed polyfill poses differ at one of 480,000 pixels by at most seven RGB levels.; 1 RGB pixels changed, 1 over 2, max 7, alpha changed 0.

Auxiliary `aa-full-1` aquarium-20k/native: 1 non-identical captures, 2–2 RGB pixels changed, max channel delta 1, max alpha differences 0. `guard-images.json` includes both hashes for every mismatch. Identical-code native capture variation is not a polyfill change; no new hashes were allowlisted.

Auxiliary `aa-full-1` cubemap/js: 3 non-identical captures, 1–1 RGB pixels changed, max channel delta 7, max alpha differences 0. `guard-images.json` includes both hashes for every mismatch. Identical-code native capture variation is not a polyfill change; no new hashes were allowlisted.

Auxiliary `aa-full-1` cubemap/rust: 2 non-identical captures, 1–1 RGB pixels changed, max channel delta 7, max alpha differences 0. `guard-images.json` includes both hashes for every mismatch. Identical-code native capture variation is not a polyfill change; no new hashes were allowlisted.

Auxiliary `aa-full-2` aquarium-20k/native: 2 non-identical captures, 1–2 RGB pixels changed, max channel delta 1, max alpha differences 0. `guard-images.json` includes both hashes for every mismatch. Identical-code native capture variation is not a polyfill change; no new hashes were allowlisted.

Auxiliary `aa-full-2` cubemap/js: 1 non-identical captures, 1–1 RGB pixels changed, max channel delta 7, max alpha differences 0. `guard-images.json` includes both hashes for every mismatch. Identical-code native capture variation is not a polyfill change; no new hashes were allowlisted.

Auxiliary `aa-full-2` cubemap/rust: 1 non-identical captures, 1–1 RGB pixels changed, max channel delta 7, max alpha differences 0. `guard-images.json` includes both hashes for every mismatch. Identical-code native capture variation is not a polyfill change; no new hashes were allowlisted.

Auxiliary `guard-focus-ab` aquarium-20k/native: 3 non-identical captures, 1–3 RGB pixels changed, max channel delta 1, max alpha differences 0. `guard-images.json` includes both hashes for every mismatch. Identical-code native capture variation is not a polyfill change; no new hashes were allowlisted.

Auxiliary `guard-focus-aa` aquarium-20k/native: 3 non-identical captures, 1–3 RGB pixels changed, max channel delta 2, max alpha differences 0. `guard-images.json` includes both hashes for every mismatch. Identical-code native capture variation is not a polyfill change; no new hashes were allowlisted.

Auxiliary `guard-focus-aa` cubemap/js: 1 non-identical captures, 1–1 RGB pixels changed, max channel delta 7, max alpha differences 0. `guard-images.json` includes both hashes for every mismatch. Identical-code native capture variation is not a polyfill change; no new hashes were allowlisted.

Auxiliary `guard-focus-aa` cubemap/rust: 3 non-identical captures, 1–1 RGB pixels changed, max channel delta 7, max alpha differences 0. `guard-images.json` includes both hashes for every mismatch. Identical-code native capture variation is not a polyfill change; no new hashes were allowlisted.

Native parity is a separate question. Per frozen suite, previously documented Aquarium-vs-native visual failures are not suppressed; JS/Rust must agree. Fractions with RGB delta >2, across the two candidate comparisons (JS route):

aquarium: 1.89542%–1.89542%.

aquarium-20k: 1.61667%–1.61667%.

cubemap: 0.00250%–0.00271%.

shapes-four: 0.06130%–0.06130%.

JS snapshot retention and live backing storage (CDP sampling every fifth frame, GC boundaries, 26 observations/page and three live pages per scene/build; sampled, not true peaks). Dense = retain all views from one frame, sparse = retain first draw in each of 16 frames. Report CPU JS backing only, not RSS or device memory. All captured views are required intact.

```text
suzanne-3000 dense bytes, sparse bytes, three sampled peaks: (589824, 1048576, [16713915, 16713915, 22022651]) → (589824, 1048576, [14037560, 14037560, 13972024])
interactive-cubes dense bytes, sparse bytes, three sampled peaks: (589824, 1048576, [17472347, 18586587, 19176475]) → (589824, 1048576, [17541765, 18590469, 18197189])
shapes-four dense bytes, sparse bytes, three sampled peaks: (131072, 1048576, [11858310, 11863206, 11862342]) → (131072, 1048576, [11868816, 11869392, 11869104])
```

Cubes illustrates sparse retention independently of upload traffic: 4,352 B of useful JS data retained in 32 views over 16 frames keeps 1,048,576 B of backing alive on both builds. A dense Cubes frame is 544,000 B on 589,824 B of backing in both. No improvement to JS snapshot retention is claimed.

## Checks and reproduction

`pnpm run doctor`; `pnpm rust:build` in both clean worktrees; candidate `pnpm check` (252 unit / 77 native Rust), `pnpm ci:check`, `pnpm rust:test:wasm` (76), `pnpm test:chrome --workers=1` (232), original uniform CTS (30 each, native/JS/Rust). `pnpm build`, `pnpm test:dist` and all 71 adjacent-draw original CTS cases on each route passed.

Mini evidence root: `artifacts/perf-investigation/mini-147/` in the primary checkout. `fresh-control`, `queue.json`, `checkpoint.json`, `stage_offsets/full-{1,2}-{control,candidate}`, `stage_offsets/review.md`, `diagnostic-{control,stage}`, `comparison-work`, `zero-draw`, `memory.json`, `guard-crossover`, `aa-full`, `product-checks` and `candidate.bundle`. Every timing arm retains frames, PNGs, revision and environment. Independent profiles/counters/memory probes do not contribute timed frames.

To recompute from saved evidence on the Mini: load `artifacts/draw-snapshot-release/handoff/mini-env.sh` in the primary checkout, then `pnpm bench:investigate --inspect "$OUT/stage_offsets/full-1-candidate/comparison.json" "$OUT/stage_offsets/full-2-candidate/comparison.json" --target animometer/js --noise "$(jq -r .noise "$OUT/queue.json")"`, with `OUT="$PWD/artifacts/perf-investigation/mini-147"`. `node "$OUT/images.mjs"`, `python3 "$OUT/base-drift.py"` and `python3 "$OUT/report.py"` regenerate the supplements/report. For new samples, use fresh destinations, pristine worktrees at the declared SHAs and the shared GPU lock; never resume a completed queue as if its samples were fresh.

The automatic controller review was written before the paired memory process finished. This final report runs the same strict `memory_review` validation against the completed `memory.json`; it supersedes the earlier missing-memory note, not the controller timing flags. Concordant memory results are not required for the timing A/A attribution. Additional scripts/results: `work-probe.py`, `stage-writes.py`, `profile.py`, `focus.py`, `crossover.py`, `guard-images.mjs`, `setter-audit/`, `profiles/`, `guard-matched*`, `aquarium20k-matched/`, `guard-focus-{ab,aa}/`, `guard-images.json`, `decision.txt`. Timed startup overlays are archived per run. `git bundle verify "$OUT/candidate.bundle"` authenticates the local candidate bundle structure against the base; it does not imply acceptance.

For offline evidence transfer, `review-evidence.tar.gz` in that root includes the per-frame data and rendered PNGs with worktree symlinks resolved, the source overlays and Wasm binaries, this report and `candidate.bundle`. `archive.json` records its SHA-256. The archive does not install dependencies or replace the pinned upstream fixture checkouts.
