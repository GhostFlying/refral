# Fragment no-write uniform offsets — Mac mini, 2026-12-01

**Hold the renderer; archive the candidate for review.** Two large target workloads improve and the aligned upload savings are real. Interactive Cubes and Cube Map Rust timing warnings did not repeat against their controls. Suzanne 3000 Rust is different: isolating just how the host lays out the uniform page reproduced a median cost with identical shaders, draw count, hints and captures. See the Suzanne breakdown below. Do not waive this warning or change a threshold. No experimental runtime is delivered in this report.

## What changed

The previous candidate scanned both stage buffers and lost time on Aquarium 20K. This one never scans the vertex or fragment bytes. Each semantic core records whether the linked program’s fragment uniform data was written. A same-value fragment write still invalidates the hint. An adjacent compatible draw can reuse the preceding fragment dynamic offset, but still copies vertex data, retains both owned snapshots and issues the group-0 bind. A hint is not permission to reuse across layouts, pages, pass boundaries, clears or uploads. Rust emits bit 8 only in negotiated compact replies; adapter hint identity is local to a drain, including nested drains. Old/full replies require no format change. Neither native nor ANGLE changed.

## Method

Control `9d42b6627c99bcca0610bcf1b9e712ac55ad32ef`; experimental renderer `f1dca37834e4d11be0d4342b3e1d37bc6127b2da` (local branch and Git bundle only). Apple M6, Darwin 27.2.0, Chrome 158.0.8127.37, Node v24.14.0. Headless installed Chrome, isolated pages, Apple metal-3 hardware adapter, one GPU worker and a lock shared across worktrees. No notebook samples. Same fixture/compiler hashes and submitted workload by route; different actual Rust module hashes as expected. External draw counts: Animometer 20,000, attrib sweep 256, Aquarium 610 / 20,110, Cube Map 176. Three: Suzanne 3,000 objects, 2,000 Cubes and four-view Shapes, identical pose and geometry counts by frame.

Three fresh rounds per arm, 30 warm-up then 120 measured frames each. Tables show pooled nearest-rank p50 / p95 **CPU ms/frame**; Δ is candidate minus control. External clock: scheduled callback(s) through return from `gl.flush()`; Three: `scene.render()` through `gl.flush()`. Includes application draw preparation, uniform data copies, encoding and any synchronous submission cost, not initialization, waiting for RAF, separate GPU duration or completion. Work auditing, image readback and memory instrumentation are outside the measured interval. This is not an FPS comparison or a native-backend benchmark. Native is an independently timed negative control. Observed timer step across 288 full-suite pages: median 0.005 ms (range 0.005–0.010).

Frozen review rule: cell-specific A/A noise ceiling and a matching direction in at least two of three rounds. For native the test is two-sided; for a Refral regression it is one-sided. No noise or image thresholds changed. Initial three paired screens used AB, BA, AB with rotating route order. A full comparison runs all 24 cells before switching builds; reversing build order checks for order effects.

## Independent three-pair screens

| Workload / route | Control p50 / p95 | Candidate p50 / p95 | Δ ms/frame |
|---|---:|---:|---:|
| animometer/native | 2.910 / 3.615 | 2.970 / 3.655 | 0.060 / 0.040 |
| animometer/js | 29.710 / 30.930 | 28.535 / 29.765 | -1.175 / -1.165 |
| animometer/rust | 26.500 / 28.000 | 25.230 / 26.345 | -1.270 / -1.655 |
| aquarium-20k/native | 3.705 / 3.945 | 3.695 / 3.935 | -0.010 / -0.010 |
| aquarium-20k/js | 65.040 / 66.800 | 63.955 / 65.575 | -1.085 / -1.225 |
| aquarium-20k/rust | 52.370 / 53.540 | 50.675 / 52.035 | -1.695 / -1.505 |
| cubemap/native | 0.585 / 0.705 | 0.590 / 0.810 | 0.005 / 0.105 |
| cubemap/js | 3.620 / 4.795 | 3.565 / 4.725 | -0.055 / -0.070 |
| cubemap/rust | 4.565 / 5.545 | 4.380 / 5.060 | -0.185 / -0.485 |

Zero setters per draw (not zero uniforms or zero staging work):

| Workload / route | Control p50 / p95 | Candidate p50 / p95 | Δ ms/frame |
|---|---:|---:|---:|
| animometer-uniforms-0/native | 1.265 / 1.655 | 1.625 / 1.720 | 0.360 / 0.065 |
| animometer-uniforms-0/js | 15.350 / 19.420 | 13.960 / 14.550 | -1.390 / -4.870 |
| animometer-uniforms-0/rust | 16.315 / 17.460 | 15.295 / 17.645 | -1.020 / 0.185 |

## Full suite 1: control first

| Scene / route | Before p50 / p95 | After p50 / p95 | Δ ms/frame | Δ % |
|---|---:|---:|---:|---:|
| animometer/native | 2.975 / 3.665 | 2.960 / 3.660 | -0.015 / -0.005 | -0.504 / -0.136 |
| animometer/js | 29.875 / 31.165 | 28.490 / 29.705 | -1.385 / -1.460 | -4.636 / -4.685 |
| animometer/rust | 26.670 / 28.070 | 25.270 / 26.205 | -1.400 / -1.865 | -5.249 / -6.644 |
| animometer-attrib-256/native | 0.060 / 0.075 | 0.060 / 0.080 | 0.000 / 0.005 | 0.000 / 6.666 |
| animometer-attrib-256/js | 5.535 / 5.915 | 5.540 / 5.925 | 0.005 / 0.010 | 0.090 / 0.169 |
| animometer-attrib-256/rust | 5.720 / 6.100 | 5.660 / 6.020 | -0.060 / -0.080 | -1.049 / -1.311 |
| aquarium/native | 1.380 / 1.555 | 1.355 / 1.565 | -0.025 / 0.010 | -1.812 / 0.643 |
| aquarium/js | 4.945 / 6.625 | 4.925 / 7.005 | -0.020 / 0.380 | -0.404 / 5.736 |
| aquarium/rust | 5.320 / 6.870 | 4.875 / 5.400 | -0.445 / -1.470 | -8.365 / -21.397 |
| aquarium-20k/native | 3.705 / 3.940 | 3.725 / 3.935 | 0.020 / -0.005 | 0.540 / -0.127 |
| aquarium-20k/js | 65.400 / 67.105 | 64.465 / 65.910 | -0.935 / -1.195 | -1.430 / -1.781 |
| aquarium-20k/rust | 52.175 / 53.730 | 50.845 / 52.070 | -1.330 / -1.660 | -2.549 / -3.090 |
| cubemap/native | 0.585 / 0.725 | 0.600 / 0.765 | 0.015 / 0.040 | 2.564 / 5.517 |
| cubemap/js | 3.155 / 4.600 | 3.380 / 4.780 | 0.225 / 0.180 | 7.132 / 3.913 |
| cubemap/rust | 4.405 / 5.270 | 4.495 / 5.235 | 0.090 / -0.035 | 2.043 / -0.664 |
| suzanne-3000/native | 2.455 / 3.810 | 2.495 / 3.750 | 0.040 / -0.060 | 1.629 / -1.575 |
| suzanne-3000/js | 5.285 / 5.545 | 5.385 / 5.680 | 0.100 / 0.135 | 1.892 / 2.435 |
| suzanne-3000/rust | 5.160 / 5.590 | 5.415 / 5.770 | 0.255 / 0.180 | 4.942 / 3.220 |
| interactive-cubes/native | 4.200 / 5.945 | 4.370 / 6.090 | 0.170 / 0.145 | 4.048 / 2.439 |
| interactive-cubes/js | 5.295 / 5.905 | 5.115 / 5.545 | -0.180 / -0.360 | -3.399 / -6.097 |
| interactive-cubes/rust | 5.265 / 5.745 | 5.210 / 5.570 | -0.055 / -0.175 | -1.045 / -3.046 |
| shapes-four/native | 0.695 / 1.140 | 0.675 / 1.135 | -0.020 / -0.005 | -2.878 / -0.439 |
| shapes-four/js | 2.030 / 2.365 | 1.950 / 2.325 | -0.080 / -0.040 | -3.941 / -1.691 |
| shapes-four/rust | 1.930 / 2.290 | 2.025 / 2.355 | 0.095 / 0.065 | 4.922 / 2.838 |

Frozen review flags: Inspect same-route image: aquarium-20k/native, round 1; Inspect same-route image: aquarium-20k/native, round 3; Repeat timing: cubemap/rust p50 delta 0.090 ms/frame; Repeat timing: suzanne-3000/rust p50 delta 0.255 ms/frame.

## Full suite 2: candidate first

| Scene / route | Before p50 / p95 | After p50 / p95 | Δ ms/frame | Δ % |
|---|---:|---:|---:|---:|
| animometer/native | 2.950 / 3.650 | 2.940 / 3.640 | -0.010 / -0.010 | -0.339 / -0.274 |
| animometer/js | 29.935 / 31.105 | 28.570 / 29.860 | -1.365 / -1.245 | -4.560 / -4.003 |
| animometer/rust | 26.610 / 28.140 | 25.225 / 26.290 | -1.385 / -1.850 | -5.205 / -6.574 |
| animometer-attrib-256/native | 0.060 / 0.075 | 0.060 / 0.075 | 0.000 / 0.000 | 0.000 / 0.000 |
| animometer-attrib-256/js | 5.525 / 5.875 | 5.510 / 5.825 | -0.015 / -0.050 | -0.271 / -0.851 |
| animometer-attrib-256/rust | 5.675 / 6.030 | 5.655 / 6.035 | -0.020 / 0.005 | -0.352 / 0.083 |
| aquarium/native | 1.370 / 1.635 | 1.340 / 1.530 | -0.030 / -0.105 | -2.190 / -6.422 |
| aquarium/js | 5.210 / 7.225 | 4.870 / 6.750 | -0.340 / -0.475 | -6.526 / -6.574 |
| aquarium/rust | 5.360 / 6.520 | 5.225 / 6.145 | -0.135 / -0.375 | -2.519 / -5.752 |
| aquarium-20k/native | 3.785 / 4.005 | 3.840 / 3.960 | 0.055 / -0.045 | 1.453 / -1.124 |
| aquarium-20k/js | 65.580 / 67.330 | 63.655 / 65.095 | -1.925 / -2.235 | -2.935 / -3.319 |
| aquarium-20k/rust | 52.245 / 53.540 | 50.745 / 52.005 | -1.500 / -1.535 | -2.871 / -2.867 |
| cubemap/native | 0.650 / 0.810 | 0.615 / 0.865 | -0.035 / 0.055 | -5.385 / 6.790 |
| cubemap/js | 3.465 / 4.725 | 3.270 / 4.565 | -0.195 / -0.160 | -5.628 / -3.386 |
| cubemap/rust | 4.545 / 5.415 | 4.535 / 5.485 | -0.010 / 0.070 | -0.220 / 1.293 |
| suzanne-3000/native | 2.430 / 3.000 | 2.155 / 2.485 | -0.275 / -0.515 | -11.317 / -17.167 |
| suzanne-3000/js | 5.330 / 5.625 | 5.370 / 5.785 | 0.040 / 0.160 | 0.750 / 2.844 |
| suzanne-3000/rust | 5.170 / 5.700 | 5.225 / 5.565 | 0.055 / -0.135 | 1.064 / -2.368 |
| interactive-cubes/native | 4.415 / 6.160 | 4.385 / 5.775 | -0.030 / -0.385 | -0.680 / -6.250 |
| interactive-cubes/js | 5.375 / 5.755 | 5.275 / 5.730 | -0.100 / -0.025 | -1.860 / -0.434 |
| interactive-cubes/rust | 5.230 / 5.605 | 5.620 / 6.125 | 0.390 / 0.520 | 7.457 / 9.277 |
| shapes-four/native | 0.675 / 1.215 | 0.690 / 1.180 | 0.015 / -0.035 | 2.222 / -2.881 |
| shapes-four/js | 2.050 / 2.405 | 2.015 / 2.290 | -0.035 / -0.115 | -1.707 / -4.782 |
| shapes-four/rust | 1.945 / 2.245 | 1.895 / 2.200 | -0.050 / -0.045 | -2.571 / -2.004 |

Frozen review flags: Inspect same-route image: aquarium-20k/native, round 1; Inspect same-route image: aquarium-20k/native, round 3; Repeat timing: aquarium-20k/native p95 delta -0.045 ms/frame; Repeat timing: suzanne-3000/js p95 delta 0.160 ms/frame; Repeat timing: interactive-cubes/native p95 delta -0.385 ms/frame; Repeat timing: interactive-cubes/rust p50 delta 0.390 ms/frame; Repeat timing: interactive-cubes/rust p95 delta 0.520 ms/frame.

## Negative controls and attribution

The two unchanged full controls, compared to one another (descriptive reuse of the scheduled controls, not extra repetitions): Repeat timing: aquarium/js p50 delta 0.265 ms/frame; Repeat timing: aquarium/js p95 delta 0.600 ms/frame; Repeat timing: aquarium-20k/native p95 delta 0.065 ms/frame; Repeat timing: cubemap/rust p50 delta 0.140 ms/frame; Repeat timing: interactive-cubes/native p50 delta 0.215 ms/frame; Repeat timing: interactive-cubes/native p95 delta 0.215 ms/frame.

Host-only crossover: both builds of the arena and both host entry modules are present in each page. Only the selected arena changes; candidate core, hint production, host lifecycle and actual Wasm remain enabled on both arms. A/A selects between two copies of the control arena. This isolates the consumer, not the total cost of producing the hint. Both arm sequences run ABBA then BAAB, with three 30/120 rounds per arm. Columns are the average of the two on-arm quantiles minus the average of the two off-arm quantiles. All five served module hashes must match across arms, and workload and same-route image checks are required.

| Scene / route | A/B block 1 p50 / p95 | A/B block 2 | A/A block 1 | A/A block 2 |
|---|---:|---:|---:|---:|
| animometer/js | -1.505 / -1.570 | -1.365 / -1.510 | 0.140 / 0.125 | 0.082 / -0.072 |
| animometer/rust | -1.365 / -1.790 | -1.345 / -1.735 | 0.130 / 0.013 | -0.002 / -0.020 |
| aquarium-20k/js | -2.050 / -2.288 | -1.847 / -1.845 | 0.045 / -0.178 | -0.058 / -1.045 |
| aquarium-20k/rust | -1.660 / -1.573 | -1.780 / -1.760 | 0.120 / -0.082 | -0.070 / 0.542 |
| cubemap/js | -0.065 / -0.035 | 0.040 / -0.018 | -0.260 / -0.180 | -0.158 / -0.017 |
| cubemap/rust | -0.037 / -0.158 | -0.130 / -0.340 | -0.112 / -0.565 | 0.075 / 0.202 |

### Fresh guard pairs
Three additional control/candidate pairs (AB/BA/AB), then three identical immutable control/control pairs for each selection. These test the **whole patch**, unlike the host-only crossover. Each cell uses 360 timed frames per arm. An asterisk marks the original cell-specific warning threshold and round-direction rule. Negative native movements are not improvements attributable to Refral.
| Workload / route | Fresh A/B Δ p50 / p95 | Fresh A/A Δ p50 / p95 |
|---|---:|---:|
| cubemap/native | +0.005 / +0.035 | -0.015 / -0.125 ∗ |
| cubemap/js | +0.290 / +0.355 | -0.405 / -0.645 |
| cubemap/rust | +0.010 / -0.005 | +0.130 ∗ / +1.080 ∗ |
| suzanne-3000/native | +0.000 / +0.020 | +0.010 / -0.620 |
| suzanne-3000/js | +0.000 / +0.110 | +0.090 / +0.170 ∗ |
| suzanne-3000/rust | +0.160 ∗ / -0.035 | +0.020 / +0.020 |
| interactive-cubes/native | -0.925 / -0.280 ∗ | -0.315 ∗ / -0.090 |
| interactive-cubes/js | +0.095 / +0.420 ∗ | +0.180 / +0.765 ∗ |
| interactive-cubes/rust | +0.265 / +0.185 | -0.345 / -0.220 |

### Rust guard isolation

Four conditions, four counterbalanced orders (ABDC / BCAD / CDBA / DACB). A and B are identical control Wasm + old arena; C changes only the actual Wasm binary; D also enables the new arena. All use the same candidate TS adapter, host lifecycle and five served TS modules, verified per page. A/B/C/D select only at initialization. All 96 timed pages have the exact corresponding frozen image/work hash. Workloads and timing are unmodified. The two blocks are the first and last eight arms; each condition appears twice per block. The producer column includes effects of the changed binary and the bit it emits when consumed by the same adapter, not just the raw instruction cost. Shared adapter costs relative to old main cannot be identified by this test.

| Scene / route | Contrast | First block Δ p50 / p95 | Second block |
|---|---|---:|---:|
| suzanne-3000/rust | aa | 0.030 / -0.027 | 0.025 / 0.047 |
| suzanne-3000/rust | producer | 0.038 / 0.085 | -0.003 / 0.000 |
| suzanne-3000/rust | consumer | 0.097 / 0.003 | 0.115 / 0.035 |
| suzanne-3000/rust | combined | 0.165 / 0.060 | 0.137 / 0.082 |
| interactive-cubes/rust | aa | 0.050 / 0.312 | -0.237 / -0.238 |
| interactive-cubes/rust | producer | 0.040 / -0.222 | -0.265 / -0.125 |
| interactive-cubes/rust | consumer | -0.205 / -0.095 | -0.025 / 0.090 |
| interactive-cubes/rust | combined | -0.115 / -0.005 | -0.528 / -0.272 |

### Why Suzanne responds to fragment reuse

The workload submits 3,000 meshes with one geometry and one `MeshNormalMaterial`; frustum culling leaves 311,964 draws over the 120 measured poses (2,599.7/frame). All actual bindings had **176 vertex bytes / 16 fragment bytes**, aligned to 256. In a separate instrumented Rust run, **311,244/311,964 fragment offsets were reused (99.77%)**. The 720 misses were 120 first draws after a frame/pass boundary, 360 changes of drain and 240 page boundaries. No remaining miss was due to a version, layout or size mismatch. The audit checked the bytes at both bound offsets on every draw. There was still one group-0 bind per draw. Average CPU fragment data not copied into the arena: 41,499 B/frame. Actual arena queue spans fell by **662,787 B/frame**, from 1,329,606 to 666,819, mostly alignment space. Queue writes fell from 6 to 3/frame; neither the number of draws nor the bytes emitted by the Rust command batch changed. This is a high-hit workload, not a no-op path.

Hold the candidate Wasm, TS adapter, host ordering, shader, fixture and pose fixed. A and B select the *same* old arena constructor. T adds compatible-hit bookkeeping but preserves fresh copies, offsets and page spacing. R binds the previous fragment offset on a hit but still copies to the (unused) fresh slot. S drops that fresh copy but still reserves the space. P is the actual candidate: it also allows the next vertex block to occupy that space. No code counts or clocks individual draws in the timing matrix. Each arm placement has three independent pages with 30 warmup/120 sample frames; each of the two blocks contains a sequence and its reverse, and averages the two per-arm pooled quantiles. Positive means slower, in CPU ms/frame. Direct controls isolate variants, not the exact number of cycles spent in individual instructions.

| Increment | Block 1 Δ p50 / p95 | Block 2 Δ p50 / p95 |
|---|---:|---:|
| B − A: identical control | −0.0075 / −0.0300 | +0.0075 / −0.0600 |
| T − A: track hints only | +0.0075 / +0.0550 | −0.0075 / −0.0375 |
| R − T: reuse bound offset only | +0.0150 / 0.0000 | +0.0300 / +0.0200 |
| S − R: skip the copy only | −0.0675 / −0.0875 | −0.0175 / −0.0300 |
| P − S: pack the allocation on hits | **+0.1675 / +0.0825** | **+0.1825 / +0.0575** |
| P − A: whole arena vs old | +0.1225 / +0.0500 | +0.1875 / +0.0100 |

Separately, put one timer between `scene.render()` and `gl.flush()`. Capacity-triggered command drains and their host encoding can occur **inside** `render`; the final flush includes the trailing drain, uploads and submission. P − S p50: **render +0.3025/+0.2450, flush −0.1325/−0.1475**, end-to-end +0.1725/+0.0975. Render and flush quantiles are separate distributions, not summable. The end-of-frame flush got cheaper, not more expensive. Neither these boundaries nor the frame clock measure GPU duration.

Two controls guard against over-interpreting “packed is slower.” At two retained pages, halving P's page size restored six page writes/frame; its end-to-end p50 still exceeded S by +0.1625/+0.1225. Conversely, raising the **retention** cap from 2 to 8 on *both* layouts kept all pages after warmup. This changed the comparison's sign: packed minus spaced was **−0.1150/−0.0875** versus **+0.0900/+0.1575** with the production cap of two in the very same experiment. The spaced arm itself became +0.2400/+0.2400 slower with retention, while the packed arm moved just +0.0350/−0.0050. This is evidence of an interaction with backing-page lifetime, **not** a speedup from retaining eight pages. It does not distinguish V8 allocation/GC, WebGPU validation, or backend reuse of in-flight storage. Do not claim Metal stalls or use the diagnostic page caps as a production fix. An independent GPU completion trace or a bounded frame-in-flight page ring with age/retirement counters would distinguish those hypotheses.

`suzanne-detail/` contains the harness, source variants or their deterministic transforms, counters (`audit/`), untimed image/work checks and raw frames (`timing/`, `boundaries/`, `retention/`); `review.py` regenerates `contrasts.json`. All 168 timed pages and five separate audit pages matched the frozen Suzanne Rust RGBA and per-frame work hashes on Apple M6/metal-3, headless Chrome 158.0.8127.37 under the shared GPU lock. This is a fixed-input Rust attribution, not a JS regression or a new native speed comparison.

## What the GPU host uploads

Separate instrumented audit, one deterministic post-clock frame. Bytes are actual aligned uniform arena queue-write spans, not JS input sizes or GPU timings. The probe compared the bytes of each reused offset with the preceding fragment bytes. Fewer hits than byte-equal pairs are expected on page/pass/drain changes and after same-value setters.

| Workload / route | Draws | Fragment hits | Queue bytes before → after | Peak pages before → after | Group-0 binds (both) |
|---|---:|---:|---:|---:|---:|
| animometer/js | 20,000 | 19,980 | 10,230,400 → 5,120,640 | 40 → 20 | 20,002 |
| animometer/rust | 20,000 | 19,953 | 10,230,400 → 5,127,552 | 40 → 20 | 20,002 |
| animometer-uniforms-0/js | 20,000 | 19,980 | 10,230,400 → 5,120,640 | 40 → 20 | 20,002 |
| animometer-uniforms-0/rust | 20,000 | 19,975 | 10,230,400 → 5,121,920 | 40 → 20 | 20,002 |
| animometer-uniforms-6/js | 20,000 | 19,980 | 10,230,400 → 5,120,640 | 40 → 20 | 20,002 |
| animometer-uniforms-6/rust | 20,000 | 19,953 | 10,230,400 → 5,127,552 | 40 → 20 | 20,002 |
| aquarium/js | 610 | 562 | 332,912 → 189,200 | 2 → 1 | 613 |
| aquarium/rust | 610 | 562 | 332,912 → 189,200 | 2 → 1 | 613 |
| aquarium-20k/js | 20,110 | 20,043 | 10,310,832 → 5,184,848 | 40 → 20 | 20,113 |
| aquarium-20k/rust | 20,110 | 20,020 | 10,310,832 → 5,190,736 | 40 → 20 | 20,113 |
| cubemap/js | 176 | 0 | 132,912 → 132,912 | 1 → 1 | 185 |
| cubemap/rust | 176 | 0 | 132,912 → 132,912 | 1 → 1 | 185 |
| animometer-attrib-256/js | 256 | 255 | 130,832 → 65,552 | 1 → 1 | 258 |
| animometer-attrib-256/rust | 256 | 255 | 130,832 → 65,552 | 1 → 1 | 258 |

### Three workloads: actual host counters

Per-frame means of total host upload bytes (not just the uniform arena) and bind-group **creations**, not bind commands. Counter deltas agree across all six rounds of each build for each route. No instrumentation overlay. Equal uploads in Cubes mean there is no measured transfer saving there; the candidate still executes producer/consumer logic. A timing alarm here is not impossible by construction.

| Scene / route | Draws/frame | Total upload bytes/frame, before → after | Bind groups created/frame, before → after |
|---|---:|---:|---:|
| suzanne-3000/js | 2,599.7 | 1,329,670.4 → 666,115.2 | 6.0 → 3.0 |
| suzanne-3000/rust | 2,599.7 | 1,329,670.4 → 666,883.2 | 6.0 → 3.0 |
| interactive-cubes/js | 2,000.0 | 1,023,424.0 → 1,023,424.0 | 4.0 → 4.0 |
| interactive-cubes/rust | 2,000.0 | 1,023,424.0 → 1,023,424.0 | 4.0 → 4.0 |
| shapes-four/js | 369.2 | 189,069.9 → 159,198.9 | 9.0 → 9.0 |
| shapes-four/rust | 369.2 | 189,069.9 → 159,198.9 | 9.0 → 9.0 |

## Images and memory

Original between-route gates still apply: Aquarium JS and Rust must match one another; the previously recorded discrepancy versus native is not fixed by offset reuse. Other scenes retain their `<0.2%` gate for pixels with max RGB error >2. Separately, compare candidate vs control within each route and round. Counts below describe precise RGBA captures, not a new tolerance.

three-pair screen: 23/27 exact. Changed pairs (changed RGB pixels / max RGB delta / changed alpha pixels): aquarium-20k/native r1: 1/1/0; aquarium-20k/native r2: 5/2/0; aquarium-20k/native r3: 3/1/0; cubemap/js r1: 1/7/0.

zero-setter probe: 9/9 exact. Changed pairs (changed RGB pixels / max RGB delta / changed alpha pixels): none.

both full-suite comparisons: 130/144 exact. Changed pairs (changed RGB pixels / max RGB delta / changed alpha pixels): 1/aquarium-20k/native r1: 2/1/0; 1/aquarium-20k/native r2: 2/1/0; 1/aquarium-20k/native r3: 3/1/0; 1/cubemap/js r1: 1/7/0; 1/cubemap/js r2: 1/7/0; 1/cubemap/js r3: 1/7/0; 1/cubemap/rust r1: 1/7/0; 1/cubemap/rust r2: 1/7/0; 2/aquarium-20k/native r1: 2/1/0; 2/aquarium-20k/native r2: 2/1/0; 2/aquarium-20k/native r3: 3/1/0; 2/cubemap/js r3: 1/7/0; 2/cubemap/rust r2: 1/7/0; 2/cubemap/rust r3: 1/7/0.

JS retained-array and CDP live backing-store probes run on separate pages, not during paired clocks. Dense holds every draw from one frame; sparse holds the first draw of 16 frames. Every held view passed its checksum. Three sampled peaks are whole-page CDP backing-store observations, not a limit on GPU or process memory; ordinary GC and sampling affect them.

- suzanne-3000 dense bytes, sparse bytes, three sampled peaks: (589824, 1048576, [21957115, 21957115, 16713915]) → (589824, 1048576, [14104626, 13776882, 13711346])
- interactive-cubes dense bytes, sparse bytes, three sampled peaks: (589824, 1048576, [19504283, 18848859, 20552923]) → (589824, 1048576, [18067647, 20033983, 17412287])
- shapes-four dense bytes, sparse bytes, three sampled peaks: (131072, 1048576, [11861766, 11860326, 11865222]) → (131072, 1048576, [11863434, 11870922, 11867754])

## Verification and reproduction

`pnpm check`: 252 JS tests, 66 + 11 Rust tests and 58 support entries. `pnpm ci:check`, `pnpm rust:build`, `pnpm rust:test:wasm` (78), old module + new adapter (78), new module + old adapter (76); single-worker `pnpm test:chrome` (232). `pnpm build` and `pnpm test:dist` passed. Original CTS: 30 uniform cases per route and a separate 71-case adjacent-draw selection per route; the sets overlap, and are not added together. No original assertions changed.

On the Mini the evidence root is `artifacts/perf-investigation/mini-148/`. `queue.json` identifies worktrees and frozen noise sample; `candidate.bundle` and `modules/` retain the candidate and both exact Wasm binaries. Verify with `git bundle verify` from a repository containing the base. To rerun into a **fresh evidence directory**, use the pinned environment in `artifacts/draw-snapshot-release/handoff/mini-env.sh`, and copy the launchers/config, adjusting absolute paths. `focus.py screen --cases animometer,aquarium-20k,cubemap` runs independent alternating pairs; `tools/perf-investigation.py --help` documents the frozen runner. `crossover.py host-ab --cases animometer,aquarium-20k,cubemap` and its `--aa` counterpart isolate the consumer. `probe.py`, `memory.mjs` and `extra-checks.py` reproduce the diagnostic, memory and product gates. Do not pool diagnostic frame times. `external` and `three` samples, screenshots, environment manifests and per-step commands are stored alongside the comparisons.

Exact Wasm SHA-256: candidate `d1846c6eb611b447840ddb20705b1807d811f12623c87fb827bc48d09fca5607`, control `c2ea72a8e0102b88280803d22f5e1de033e486db34c83130a857f8d36599caf8`; compiler `d62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14`.
