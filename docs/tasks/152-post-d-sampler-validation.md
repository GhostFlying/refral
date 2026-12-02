# 152 Isolate sampler conflict validation after D

Review-only experiment on the Mini. Measure the incremental value of the JS sampler-unit conflict cache on top of the merged D and known-uniform changes, rather than adding speedups from different controls. Separately adjudicate the earlier Rust sampling-level candidate's Dynamic Cube Map tail warning. No change to native, workloads, thresholds or shipping Rust. Depends on [baseline v1](139-browser-performance-baseline.md), [the investigation protocol](140-performance-investigation.md) and [the previous six decisions](151-mini-candidate-decisions.md).

## Protocol

The current-base control is `e06db4a`; treatment `ee4ba74` replays `1b52588` (one JS semantic source file, regressions and a task record). A linked program now keeps a tri-state boolean: unknown, conflicting or not conflicting. A successful relink or a validated sampler write invalidates it. A draw still validates, and texture binds do not change which sampler types share a unit. The entry retains no texture or caller data. The two actual release Rust Wasm builds are byte-identical (`d436d76c4c09`); the compiler is identical (`d62226acfc67`).

Run four independent frozen eight-scene, three-route suites in A-B-B-A order with `pnpm bench:baseline` (34,560 sampled frames). Headless Chrome **158.0.8127.91**, Apple M6 hardware, exclusive single-worker Mini, pinned sources, deterministic pose. Each arm/scene/route warms 30 and samples 120 frames three times. CPU ms/frame includes scene callback, input processing and explicit flush; not GPU completion, frame interval or FPS. Compare per-arm pooled nearest-rank p50/p95, separate AB and BA, retaining all images and exact work. The stock comparator rejected the historical .37 A/A as incompatible. Run two independent full control suites N1/N2 on .91 (17,280 further frames) for matching noise, using the original per-cell gate formula, not the historical numbers. Keep image findings separate and visible. Run actual-Wasm, CPU/policy, Chrome, original CTS and matched memory checks separately. Do not ascribe a native sentinel shift to the patch.

The separate Rust guard uses unmodified historical production A (`68ab6b9`, Wasm `c2ea72a8e010`) and levels candidate L (`b6edd52`, `8090fc936667`). No diagnostic Wasm switch, extra clock or profile. Twenty consecutive two-process pairs in four shuffled blocks (seed 152): twelve A/L, balanced L-first and A-first; eight A/A, balanced pseudo-treatment order. Each process samples 3 × 120 frames after warmup, on the stock Cube Map scene at 176 draws/frame. Compare the within-pair difference of pooled CPU p95, not independent draws from 14,400 frames. The frozen +0.225 ms/frame slowdown margin stays fixed; A/A shows drift, not ground truth about treatment. This is not evidence about combining L with the post-D main.

Primary Mini evidence: `artifacts/perf-investigation/mini-152/`. The four full suites retain frames/PNGs; `matrix.csv` contains each of the 24 cells in both orders, `cross.json` records review flags, and `pixels.json` compares all differing captures. The seeded Rust arm schedule, all per-pair results and the verification scripts are separate from the frozen JS matrices.

## Post-D JS results

| Aquarium 20K, CPU ms/frame | Control p50 / p95 | With cache p50 / p95 | Delta p50 / p95 |
| --- | ---: | ---: | ---: |
| JS, AB | 47.910 / 49.670 | 46.105 / 48.315 | −1.805 / −1.355 |
| JS, BA | 48.470 / 50.120 | 45.795 / 47.445 | −2.675 / −2.675 |
| Unchanged Rust, AB | 47.620 / 49.060 | 48.030 / 50.555 | +0.410 / +1.495 |
| Unchanged Rust, BA | 47.995 / 49.290 | 48.530 / 51.460 | +0.535 / +2.170 |

All six JS target rounds improved on both metrics. This is an additional 3.8–5.5% p50 reduction after D (per-order baselines), not the previous −2.790/−3.290 added to D. No JS cell/metric was slower beyond the matched A/A threshold in both orders. Two native sentinels flagged twice: Animometer p95 changed in opposite directions; Shapes p50 moved +0.080 both times. The only repeated Refral alarms were the two Rust entries shown above. Module loading includes the JS source but the selected Rust semantic core does not construct a JS semantic context.

On a separate, post-clock audit frame in the new builds, both arms still validate and render all 20,110 JS draws. Full conflict scans fall from 20,110 to 44 (20,066 memo hits), unit entries examined from 79,860 to 84; uploaded bytes stay exactly 10,311,184. On Rust no JS conflict validation runs on either build, and draw counts/uploads remain equal. This verifies the JS mechanism without using instrumented timings.

The N1/N2 comparison itself flagged an unseen native Aquarium 20K capture (3/480,000 pixels, max RGB 2, equal alpha). The stock reporter will not accept a noise file with an unresolved image review. Rather than edit that file or loosen the suite, retain its review, inspect all changed pixels and use the stock `contrast()` independently for timing on matching environments/builds. These are separately adjudicated timings, not an all-green stock comparator. In AB/BA the only image changes were native Aquarium 20K (1–4 pixels, max RGB 2) and the previously observed Cube Map pair (one pixel, max RGB 7); no alpha changes. Aquarium JS/Rust match each other and their own before images. The known Aquarium difference from native is not resolved by this optimization.

## Was the Rust Cube Map alarm real?

| Randomized comparison on .91 | Pairs | Median paired Δp95 | Range of paired Δp95 | Slowdown flags |
| --- | ---: | ---: | ---: | ---: |
| L vs A | 12 | −0.275 | −1.035 to +0.285 | 1/12 |
| Identical A vs A, randomly assigned pseudo-treatment | 8 | +0.240 | −0.880 to +0.550 | 4/8 |

Numbers are CPU ms/frame. Both the old +0.225 practical margin and the independent .91 Cube Map noise (+0.245), requiring at least two positive rounds, flag exactly the same pairs. L-first and A-first median differences were −0.375 and −0.062 respectively. Nine of twelve treatment pairs had lower p95. Even the tenth sorted difference was only +0.025; this is a conservative upper median bound under independence, not evidence that every individual run or driver version is non-regressing. The controls explain why two alarms alone are not causal evidence.

For the question “is there a repeatable Cube Map regression?”, the old alarm looks like a **false positive**. For the different question “did we reject a worthwhile optimization?”, a **false negative** remains possible, not established. The old .37 frozen warning remains in the record; these uninstrumented fresh-process results are on .91 and cannot retrospectively prove that .37 never regressed. Do not use Cube Map alone to veto L. Before adopting L, test its intended Aquarium 20K Rust target on current main: the older target improved p50 modestly but had p95 moving both ways.

## Correctness and memory

Both independent checkouts used offline frozen dependencies and their own actual release Wasm build. On candidate `ee4ba74`: `pnpm check`, `pnpm ci:check`, actual `pnpm rust:test:wasm` (76), headless `pnpm test:chrome --workers=1` (232) passed. Original uniform and sampler CTS: 31 cases each on native, JS and Rust, all completed with no failures/skips (`gates/results.json`).

The matched JS retention probe found identical intact backing sizes in both arms for all three scenes: dense Suzanne/Cubes 589,824 B and Shapes 131,072 B; sparse first-draw retention over 16 frames 1,048,576 B in each scene. Sampled whole-context backing peaks fluctuated (e.g. Cubes maxima across three runs 21,341,887 vs 25,471,998 B); these are not allocator maxima or proof of a memory saving. Raw samples and live/retained probe configuration are in `memory/`.

## Decision

Recommend the **JS-only cache** for review; do not integrate without acceptance. The only repeated Refral alarm in the two full matrices was independently rechecked in eight fresh Aquarium 20K Rust-only processes (2,880 sampled frames, same binaries/fixtures and pixel-identical output). Four-arm contrasts of mean per-arm p50/p95: ABBA −0.195/−0.243 ms, BAAB +0.205/+0.063 ms. BAAB p50 just exceeded the matched +0.200 gate; p95 did not exceed +0.180 in either block. This does not reproduce a stable slowdown of the size seen in the full matrix. Do not erase the alarms or claim Rust got faster. No cache implementation from the separate Rust L experiment is in this patch.

For reproduction use a freshly provisioned control and candidate and the repository commands in [task 139](139-browser-performance-baseline.md); match the actual Chrome revision before applying any noise file. `mini-152/task.md` records intent; `N1/`, `N2/`, `aa-images.json`, `calibrate.mjs`, `A1/`, `B1/`, `B2/`, `A2/`, `review.py`, `mechanism.json`, `follow.py`, `cube-results.json`, `guard.py` and `guard-results.json` preserve the full and diagnostic contrasts separately on the Mini. Historical .37 data are in `mini-149/` and `mini-151/`, never pooled.
