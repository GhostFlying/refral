# 151 Mini candidate decisions — 2026-12-02

Scope: integrate the approved cube/sampler pair and, after independent review, Rust known-uniform dispatch. Review adaptive geometry separately, finish the missing JS sampler-conflict reverse matrix, and investigate the two Cube Map alarms without changing the gate. This record owns no runtime code. See [the frozen baseline](139-browser-performance-baseline.md) and [investigation protocol](140-performance-investigation.md).

The production controls below are `68ab6b9` versus the named experimental commits, not cumulative comparisons versus the newly merged main. CPU ms/frame includes the scene callback and explicit `gl.flush()`, not GPU completion or FPS. Negative deltas favor the candidate. All new GPU evidence: Apple M6 Mini, headless Chrome 158.0.8127.37, one worker, shared exclusive slot, identical fixtures, 3 rounds of 30 warmup + 120 timed frames per arm. Ignored evidence under `artifacts/perf-investigation/mini-151/` in the primary checkout; historical runs in sibling `mini-149/` and `mini-150/` directories.

| Candidate | Decision | Evidence |
| --- | --- | --- |
| D `3188c4c` | Merged via [#131](https://github.com/GhostFlying/refral/pull/131) to `1a483c0`. | Combines JS cube-chain reuse and the shared sampler key. Aquarium 20K JS p50 −17.430/−17.055 across the two original orders. |
| Adaptive prefix `10bc13b` | Review only. Guard the geometry cache admission budget before delivery. | Contiguous, stable, nonindexed streams benefit (attribute Animometer JS p50 −1.405/−1.430). Device and source bounds protect reads, not the 32 MiB per-draw cache budget. Using the candidate's actual prefix helper and cache with a size-only buffer double: an exact vec3 prefix of 33,554,424 bytes is admitted; rounding to 33,619,968 rejects it. No bad pixels or measured frame slowdown asserted. Cap speculation by remaining whole-draw budget or retry exact sizes before uploading; test multi-stream boundaries too. |
| Known uniform `7a76e98` | Reviewed; [#132](https://github.com/GhostFlying/refral/pull/132) merged to `1f4ef48`. | Routes only known uniform tags directly to the semantic setter, preserves parse order, location/type/transpose checks and context-loss behavior. No ABI change. Animometer Rust p50 −1.080/−1.000. |
| JS sampler conflict `1b52588` | Reverse matrix complete; ready to review on the new base, not merged. | Memoizes both conflict and no-conflict per linked program; a valid sampler write or relink invalidates it. Texture binding changes alone do not change sampler type/unit conflicts. Aquarium 20K fell from 20,110 full scans to 44 without dropping draws or uploads. Original AB p50/p95 −3.290/−3.235; fresh BA 65.335/66.865 → 62.545/64.125 (−2.790/−2.740). No same Refral cell/metric warning repeated. Native Aquarium 20K alone flagged image identity in two rounds: 2/3/0 of 480,000 pixels changed per round, max RGB 1, no alpha change; prior native A/A also varied. No thresholds changed. Do not add these gains to D's. |
| Rust sampling levels `b6edd52` | Hold: neither a stable target tail benefit nor a causal Cube Map regression established. | Aquarium 20K p50 −0.445/−0.490, p95 +0.280/−0.460. Cube Map only does eight sampled bindings: recomputation 8→1, but both paths collect 420 image references. Texture objects gain 16 bytes; invalidation is shared by both diagnostic switch settings. |
| Inactive fragment I `879c04b` | No standalone merge; prior guard remains recorded. | Only 1/176 Cube Map draws omits an inactive fragment block, saving 256 B out of 133,328 with no reduction in 14 writes or 185 group-0 binds. Layout and staging predicates still run, so a cost is possible on this path. |

## Cube Map attribution

Forty fresh-process arms (14,400 sampled frames) compare production builds, same-code runtime switches, and unchanged A/A in opening and closing blocks. A diagnostic clock also splits render callback from flush; these are *not* pooled with the original frozen suite. Each cell below is a difference of mean per-arm CPU p95s, each arm pooling its three rounds. Orders alternate the placement of the candidate. A/A reports the middle pair minus the outside pair; it is a drift check, not a confidence interval.

| Rust Cube Map comparison | First block | Second block |
| --- | ---: | ---: |
| Unchanged A/A | −0.773 | +0.597 |
| Production Rust levels vs A | −0.550 | −0.630 |
| Cached lookup on vs off, identical diagnostic Wasm | +0.648 | +0.045 |
| Production inactive fragment vs A | +0.015 | +0.005 |
| Single-stage layout/staging on vs off, identical diagnostic host | +0.590 | +0.298 |

The new production measurements do not reproduce the earlier Cube Map tail alarms (levels +0.235/+0.425; I independent guard +0.235/+0.227). The switches sometimes cost time, primarily before flush, but unchanged code also moves by comparable amounts. This isolates the timing region, not a single slow function or a GPU cause. Retain the alarms rather than declare a regression or noise as fact. For an adoption decision that hinges on I, vary eligible draws at fixed total work and repeat randomized blocks bracketed by A/A, without instrumentation for the final gate.

## Receipts

Both PRs had a successful `ci/required` on their exact head (`3188c4c`, `93e2531`) before rebase merge and a green main build afterwards. Combined production head `1f4ef48`: `pnpm rust:build`, `pnpm rust:test:wasm` (76), `pnpm check`, `pnpm ci:check`, `pnpm test:chrome --workers=1` (232), `pnpm build`, `pnpm test:dist` all passed. Union of the original task 129 adjacent-draw, D texture and known-uniform CTS selectors: 84 original cases **per route** (native, JS, actual Rust/Wasm), all completed with zero failures/skips. These are integration correctness gates, not new performance numbers for the combined main.

Evidence files: `pr131-checks.json`, `pr132-checks.json`, `main-runs.json`, `integration/results.json` (exact commands and CTS selector), `B-conflict/comparison.json`, `aq-native.ndjson`, `prefix-budget.json`, `investigate.py`, `hashes.json`, `cube-arms.json`, `split-deltas.json`. No diagnostic switches shipped.
