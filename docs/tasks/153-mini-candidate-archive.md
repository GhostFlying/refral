# 153 Mini performance candidate archive

Disposition of all 23 candidate revisions from rounds 140, 147, 148, 149, 150, 151 and 152, including component and combination trials. This task owns only this archive and its documentation index entry. Inventory the candidates against the Mini reports and main history, then check the links and metadata with `pnpm ci:check`. The archive does not promote a patch or remove a worktree.

Times are **CPU ms/frame** through `gl.flush()`, not GPU time or FPS. Δ is candidate minus its matched same-route control (negative is faster). Pairs are AB, then BA unless labeled otherwise. Screens and diagnostic workloads are identified separately. The Mini used Apple M6 hardware, headless Chrome 158.0.8127.37 for the earlier rounds and 158.0.8127.91 for round 152. Frozen arms used three rounds of 30 warmup and 120 measured frames. Do not add gains measured against different controls. See the [frozen suite](139-browser-performance-baseline.md) for the timing and acceptance rules.

## Merged to main

| Candidate | Delivery | Headline CPU Δ |
| --- | --- | --- |
| **D**, JS cube-chain reuse + host sampler key, `3188c4c22203fa096b788611768a07a56552f799` (149/151) | [PR #131](https://github.com/GhostFlying/refral/pull/131) delivered both components below. | Aquarium 20K p50 JS −17.430 / −17.055, Rust −3.415 / −3.195. Measured as a combination. |
| JS cube sampling, `7a8e0f2e96074d460a74984c8a58d2105b569082` (149/151) | D's JS component, main `1a33f420b30b19597a2e151b127f3bab614b7d5a`. | Standalone Aquarium 20K JS p50 −13.675 / −13.750. Retains one recent image-reference list per eligible live texture. |
| Host sampler key, `8c7e3f5a230fe04605322aba1ccb0e0f1dae5b25` (149/151) | D's shared-host component, main `1a483c0cee2e0704a1057879f3f6a38f5ae7693d` (PR #131 tip). | Standalone Aquarium 20K Rust p50 −2.975 / −3.170. |
| Rust known-uniform dispatch, `7a76e98b66c8f0172c36cc87594d76296834a543` (149/151) | [PR #132](https://github.com/GhostFlying/refral/pull/132), head `93e2531`, main `1f4ef48e667f2b3fbc5f6730117fd19a7197399f`. | Animometer Rust p50 −1.080 / −1.000. Existing semantic setter and validation, no ABI change. |
| JS sampler conflict cache, `1b52588c94cba447991f83ba52b1544fa822aa54` (149/151/152) | Post-D replay `ee4ba74f259e90ab136019703b69f81b3a00dca5` in [PR #134](https://github.com/GhostFlying/refral/pull/134), runtime main `0514cc59f1eef5c3247f3097273fc113097d5976`, report tip `808c3b5dfc1effc5b97f7ea665f7a89eab1aaad2`. | Aquarium 20K JS post-D p50 −1.805 / −2.675 and p95 −1.355 / −2.675, with scans 20,110 → 44. Earlier pre-D p50 was −3.290 / −2.790. Repeated unchanged-Rust alarms did not reproduce as a stable slowdown of the same size in the focused rerun. |

## Active promotion queue

These are next tasks, not approvals to ship.

| Candidate | Evidence and remaining gate |
| --- | --- |
| `uniform-dispatch-pilot` `e0a139313a2b5135eff29885a8a8fcc58ce4c777` (140) | On `6c06238`, Aquarium 20K JS p50 −3.080 / −2.875 and original Animometer JS p50 −4.055 / −3.930. No new cache or retained storage. Unchanged Rust still flagged on Aquarium 500 p95 (+0.475 / +0.265) and Cube Map p50 (+0.080 / +0.225). Rebase and rerun against current main, with same-build A/A to adjudicate the guards. This is distinct from merged Rust known-uniform dispatch. |
| `js-raster-snapshots` `ef5fd605f8ce5a069eeed2f7bd395b164d375d31` (149) | Animometer JS screen Δp50/p95 −1.005 / −1.120, no frozen full matrix. Unchanged raster state reused 1 snapshot over 512 draws. The initial native video CORS failure did not recur in the full Chrome rerun (232 passed). Original scissored default-framebuffer clear CTS failed on both JS and Rust in both control and candidate (8/9 each, native 9/9). Resolve the baseline CTS gate and complete the performance matrix. |
| `adaptive-vertex-prefix` `10bc13b123d22f610a7d2ab859d6c340ec629e0c` (149/151) | Animometer attrib-256 JS p50 −1.405 / −1.430, with no repeated frozen alarm. Speculative growth can reject a draw that fits the **32 MiB whole-draw cache budget** (exact 33,554,424 B admitted, rounded 33,619,968 B rejected). Cap growth by the remaining budget or retry exact sizes before uploading, and test multi-stream boundary cases. The original 20K attribute variant had no qualifying matched control, so there is no 20K speedup claim. |
| `inactive-uniform-stage` (I) `879c04ba54bcf8fe94edca05ad5904df2a3547e8` (150/151) | Standalone Animometer p50 JS −1.700 / −1.465, Rust −1.825 / −1.625. All 20,000 draws qualify, saving 5,114,880 B/frame and reducing writes 42 → 22 with 20,002 group-0 binds unchanged. Standalone Cube Map Rust p50 +0.225 / +0.180 and p95 +0.310 / +0.600, with only 1/176 draws qualifying (256 B saved). Round 151 production crossover p95 was +0.015 / +0.005, so the earlier alarm stays open. Verify I alone on current post-D main in Chrome 158.0.8127.91 before promotion. The round 152 Rust guard tested `rust-sampling-level-cache`, not I. |

## Held candidates

| Candidate | Measured benefit and reason to hold |
| --- | --- |
| `direct-owned-vectors` `3a7376644764e493940198e8aa8bb706f88c75ee` (149) | Aquarium 20K JS Δp50/p95 −0.560 / −0.655 (AB), −1.555 / −1.515 (BA). An owned copy improved both identity-reuse and fresh-array diagnostics without retaining caller views. Aquarium 500 JS p95 repeatedly worsened (+0.850 / +0.585) on a reachable path. Cause not isolated. |
| `host-typed-offsets` `19d20b5b3b74bc12b2c9a7f3651acfd4ca121749` (149) | Animometer JS Δp50/p95 −0.810 / −0.805 (AB), −0.905 / −0.670 (BA). Reused `Uint32Array` reaches Interactive Cubes, where JS p95 flagged twice (+0.565 / +0.500). Focused ABBA/BAAB p95 changed direction (−0.210 / +0.475), leaving the shared encoding trade-off unresolved. |
| `rust-sampling-level-cache` `b6edd52f6fe4f60ccffd65ef80adedd77e1d896a` (149/151/152) | Aquarium 20K Rust Δp50/p95 −0.445 / +0.280 (AB), −0.490 / −0.460 (BA). Completeness checks 79,860 → 25, but still 1,671,370 image references collected and +16 B per texture. The unchanged Aquarium 20K JS p95 also flagged (+1.405 / +0.250). Old Cube Map Rust p95 +0.235 / +0.425 did not survive the .91 randomized guard on the historical base (median −0.275, 1/12 slowdown flags vs 4/8 A/A). Hold for a current-main Aquarium 20K Rust retest and stable target benefit, not on the Cube Map alarm alone. |
| `host-driver-group` `d041641a40668608c921976a10129df6a38d8b1f` (149) | Aquarium 20K JS Δp50/p95 −0.690 / −0.515 (AB), −0.485 / −0.500 (BA), despite 20,098 consecutive hits. Interactive Cubes Rust p95 flagged twice (+0.425 / +0.705), and focused A/A itself moved +0.545 / +0.228. Sub-ms upside does not justify promotion with the reachable shared-host tail signal unresolved. |
| `fragment-no-write` `f1dca37834e4d11be0d4342b3e1d37bc6127b2da` (148) | Frozen p50 improved on Animometer JS (−1.385 / −1.365) and Aquarium 20K JS (−0.935 / −1.925) and Rust (−1.330 / −1.500). In Suzanne 3000 Rust, 99.77% fragment-offset reuse cut aligned upload traffic nearly in half, but packing vs skipping the same copies without packing cost +0.1675 / +0.1825 at p50 with the production two-page retention cap. Cost preceded the faster final flush. The sign reversed when both layouts retained all pages, isolating a page-lifetime interaction that still needs a production fix. |

## Dropped candidates

These revisions are out of the promotion queue. Keep their counterexamples and diagnostics.

| Candidate | Why dropped |
| --- | --- |
| `uniform-stage-offsets` `f79b1bce77359518d967042f7d4d745232097cdd` (147) | Byte comparisons saved 5,137,760 upload B/frame on Aquarium 20K but examined 4,834,632 B/frame. Frozen p50 regressed on JS (+0.230 / +0.210) and Rust (+0.445 / +0.705). Same-served A/B reproduced it (JS +0.460 / +0.700, Rust +0.607 / +0.595), identical-implementation A/A did not flag. Do not ship the general byte-scan path despite the Animometer gains. |
| `adjacent-uniform-pair` (P) `42eb64aed4cc6a372d7a819bdd526211f01a6349` (150) | Diagnostic zero-update 20K draws cut uploads 10,230,464 → 336 B and group-0 binds 20,002 → 3, saving about 4 ms at p50 on both cores. Original Animometer had no hits and p50 regressed on JS (+0.275 / +0.240) and Rust (+0.290 / +0.325). Keep as a diagnostic, not the default. |
| `diagnose-stage-with-binding` (S) `105ad2d38d0c9d9edf01861411855be27c1439e0` (150) | Staging-only ablation kept group-0 binds. With zero updates, the two diagnostic orders gave JS p50 −2.485 / −2.465 and Rust −2.385 / −2.830. In the six-setter workload it instead cost JS +0.130 / +0.425 and Rust +0.200 / +0.275 at p50. No standalone delivery. |
| `bounded-uniform-pages` (R) `e4bfaef724f930314795d1a2182158f3f9527fb2` (150) | Animometer JS screen p50/p95 29.815 / 31.040 → 30.050 / 31.235. Fewer bind-group creations did not buy CPU time. After pressure without a later submit, four arenas together retained an extra 8 MiB GPU plus 8 MiB CPU staging. A light submit returned retention to the old cap. No full matrix. |
| `vertex-prefix-buckets` `4b37ce1c3f5ed83a0d4f8c7b7c7b329c12f216c8` (149) | Attrib-256 JS p50 −1.490 / −1.390, but Interactive Cubes JS p95 +0.460 / +0.520. Four sparse offsets grew vertex allocation from 524,472 to 851,968 B. The adaptive alternative kept it at 524,472 B. Drop unconditional speculation. |
| `mini-triplet-view` `cfce3545433efda25ff6c9cd972d2ce0b45fc3c8` (149) | WeakMap caching improved reused vec3 inputs, but fresh-array Aquarium 20K diagnostics regressed p50 on JS (+5.205 / +5.770) and Rust (+4.655 / +4.043) in ABBA/BAAB. With 17 of 257 inputs deliberately retained, source backing matched control (1,048,588 B), then fell to zero on release. Drop for identity churn, not a demonstrated leak. No full frozen comparison. |
| `mini-mip-version-pairs` `56e4a593bd569147ad6fe8d3f02060f1b56697ce` (149) | Rust Aquarium 20K screen Δp50/p95 +2.370 / +2.220, so no full matrix. Actual wasm32 element size 40 → 16 B, but end-of-run Wasm linear memory in Aquarium 20K was only 19.188 → 19.125 MiB in both repeats (small Aquarium stayed at 19.125 MiB). Neither measure is live heap or GPU upload savings. |
| `host-layout-filterability` `4a5e5d18df5d101a9dfa66d600bcc62d3777c4bd` (149) | Hoisting the device feature and empty layout key gave Animometer Rust screen Δp50/p95 −0.535 / −0.380, within the prespecified p50 noise gate. No full matrix or promotion. |

**Superseded combination.** `texture-inactive-interaction` (T) `575a6fff9d38c9690f4c1ea1a1ca9f37ae711188` (150) was D + I, not a separate shipping patch. Frozen p50 was −1.440 / −1.220 on Animometer JS, −1.840 / −1.240 on Rust, and −17.910 / −16.905 on Aquarium 20K JS, −3.645 / −3.340 on Rust. The reverse suite still flagged Cube Map Rust p95 +0.315 and attrib-256 Rust p95 +0.085. In the separate D-to-T crossover, I's incremental Aquarium 20K p50 was only −0.275 / −0.230 on JS and +0.150 / +0.420 on Rust. D shipped separately and I remains queued, so there is no reason to promote this old combination.

## Mini evidence and recovery

The ignored evidence lives below `/Volumes/ExternalData/WORKSPACE/refral/artifacts/perf-investigation/` on the Mini. Paths below are relative to that root, not repository links. Use the archived patches or bundles against their recorded bases for recovery.

| Rounds | Tracked record | Mini paths |
| --- | --- | --- |
| 140 | [First Mini pilot](140-performance-investigation.md) | `pilot/review.md`, suite bundles, `profile-analysis.txt` |
| 147 | [Stage offsets task](147-stage-uniform-offsets.md) and [validation](../validation/2026-12-01-uniform-stage-offsets.md) | `mini-147/review-evidence.tar.gz`, `mini-147/candidate.bundle`, `mini-147/delivery.json` |
| 148 | [Fragment no-write task](148-fragment-no-write.md) and [validation](../validation/2026-12-01-fragment-no-write.md) | `mini-148/review-evidence.tar.gz`, `mini-148/candidate.bundle`, `mini-148/suzanne-detail/` |
| 149 | [Candidate decisions](151-mini-candidate-decisions.md) | `mini-149/REPORT.md`, `mini-149/matrices.csv`, `mini-149/review-analysis.md`, `mini-149/review-149.tar.gz` (candidate mboxes and `SHA256SUMS`) |
| 150 | [Follow-up attribution](151-mini-candidate-decisions.md) | `mini-150/REPORT.md`, `mini-150/interaction.md`, `mini-150/review.tar.gz` (candidate patches), `mini-150/seal.json` |
| 151 | [Integration and guard decisions](151-mini-candidate-decisions.md) | `mini-151/prefix-budget.json`, `mini-151/split-deltas.json`, `mini-151/pr131.json`, `mini-151/pr132.json` |
| 152 | [Post-D validation](152-post-d-sampler-validation.md) | `mini-152/matrix.csv`, `mini-152/cube-results.json`, `mini-152/guard-results.json`, `mini-152/merged.json` |
