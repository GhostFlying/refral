# 140 On-demand browser optimization campaigns

Build a bounded, resumable Mini workflow and run its first investigation on main `6c06238`. Dependencies: tasks 135–139 and the frozen v1 suite. Own local campaign tooling, GPU serialization and review records; leave workload, acceptance thresholds, native and ANGLE untouched. Independently branch each renderer hypothesis from the control. Nothing here grants permission to integrate a candidate.

1. Rank absolute CPU gaps, record a prediction, counterexample and evidence before patching. Separate diagnostic profiling/uniform sweeps from uninstrumented timings.
2. Screen the target, validate successful candidates against all eight scenes and repeat drift/regression signals with order reversed. Retain failed and interrupted work; never roll partial samples into a new run.
3. Publish a review list with per-cell CPU p50/p95, verified work/images, builds, commands and limitations. Only recommended patches get draft PRs. Require explicit user acceptance before integration.

Acceptance: doctor, deterministic campaign-policy tests, `pnpm check`, `pnpm ci:check`, and an actual headless single-worker pilot on the Mini. Leave raw evidence in `artifacts/perf-investigation/`.

## Run one investigation

The investigator is the current coding session, not a scheduled service. The Python controller measures and adjudicates committed hypotheses; it does not synthesize patches, schedule itself, open PRs or merge. Use it only on request. Plan at most two independent hypotheses and two hours per invocation, including diagnosis and authoring. Pass the remaining whole minutes to the runner; if there is no time left, stop. No delegation, parallel builds during timing, competing browser or Node/Dawn runs, or work on the source laptop.

1. Confirm the Mini hostname, hardware, clean worktree, `git fetch origin main`, SHA, `pnpm doctor`, locked tools and existing Git/GitHub identity. Rank the latest compatible **verified** full control with `pnpm bench:investigate --rank "$CONTROL/summary.json"`. Pick a large absolute p50 gap and look at its p95, a contrasting workload, and the unchanged routes. The gap with native prioritizes investigation; it does not estimate attainable gain. Node/Dawn and ANGLE remain diagnostic references only.
2. On the unchanged source, under the primary GPU lock, run the [uniform sweep](137-animometer-uniform-cost.md) or a short CDP CPU profile (Mini's `artifacts/sampled-binding-reuse/profile.mjs`). Inspect draw and uniform counts, leaf samples and owning module; do not treat timings with instrumentation as uninstrumented samples. Record the mechanism, target, prediction, counterexample, expected memory effects, and relevant original CTS selector in a task **before** editing. If there is no supported hypothesis, return an empty shortlist and the evidence, not a speculative patch.
3. Create a detached clean control and a distinct `p/luchengxuan/` worktree from the same base for each hypothesis. Install isolated frozen dependencies and provision matching compiler, external fixtures, Three scene assets and original CTS; do not share writable package links or build outputs. Make one coherent renderer change with targeted tests, commit locally with the user's identity, never change the workload or optimize the native/ANGLE comparator. Save a queue in a fresh ignored directory, e.g. `artifacts/perf-investigation/<round>/queue.json`:

```json
{
  "base": "<full origin/main sha>", "control": "<absolute control worktree>",
  "noise": "<absolute verified v1 A/A comparison.json>",
  "candidates": [{
    "id": "uniform_dispatch", "tree": "<absolute independent worktree>", "head": "<full candidate sha>",
    "target": "aquarium-20k/js", "problem": "Repeated resource classification on uniform setters",
    "change": "Dispatch setters before unrelated operations", "prediction": "Lower JS Aquarium 20K median",
    "counterexample": "Attribute-only and Rust routes should not regress", "cts": "^conformance/uniforms/",
    "memoryRequired": false,
    "mechanismEvidence": {"file": "profile-analysis.txt", "observation": "<observed counter/profile result>"}
  }]
}
```

4. Run `pnpm bench:investigate "$QUEUE" --minutes 90` (use actual remaining time). Three targeted A/B, B/A, A/B screens precede expensive verification; Three screens also exercise the other two routes. Demand equal work, exact same-route screen PNGs, and p50 improvement over the cell's empirical A/A noise with at least two of three paired medians lower. A successful screen triggers `check`, `ci:check`, actual-Wasm, single-worker Chrome, original CTS on all routes (or an explicit `ctsNotApplicable` reason), and the full frozen [v1 suite](139-browser-performance-baseline.md). Missing or failing original CTS **records**, not just process exit codes, block promotion. Use fresh B/A bundles for flagged timings. Never clear an image flag merely because a repeat passed.
5. Review `review.md`, each candidate's `review.md`, `checkpoint.json`, `progress.txt`, per-attempt `command.json`, logs, frames and PNGs. Differences are **candidate minus same-route control**, CPU ms/frame, not FPS or GPU time. Keep rejected, blocked and incomplete entries. Interrupted steps use fresh outputs when the same queue is explicitly resumed; do not carry partial frames forward. Do not edit inputs in place or reuse checkpoints with rebased patches, changed environments or reviewed rules. A busy Mini skips immediately. A confirmed regression is a trade-off, not an automatic recommendation.
6. Paging, caches and retention changes require separate matched dense, 16-frame sparse and sampled-peak probes ([task 130](130-draw-snapshot-reuse.md)). Set `memoryRequired: true`; supply the task 130 `memory.json` as `memoryEvidence` relative to the queue after preparing SHA-matched modules. Report bytes, intact views and the limitations of sampled peaks. The runner deliberately leaves these candidates pending human memory review. Do not use JS heap probes as evidence for Rust or GPU memory. Only open a **draft** for an independently recommended candidate after inspecting the mechanism evidence and checking that main still matches; attach the results and reproduction steps. Ask the user which candidate to adopt. Neither a green CI run nor this workflow authorizes candidate integration; rebase and retest after main changes.

To regenerate a timing/image review without taking the GPU lock or rerunning Chrome, use `pnpm bench:investigate --inspect "$B1/comparison.json" "$B2/comparison.json" --target aquarium-20k/js --noise "$AA/comparison.json"`. Keep the corresponding reference bundles accessible at the paths recorded by the comparator. This command does not certify correctness, memory behavior, or PR eligibility.

## First Mini review, 2026-11-29

**Shortlist: no candidate for integration.** One independent JS patch `e0a1393` on `p/luchengxuan/uniform-dispatch-pilot` against `6c06238`: move uniform dispatch ahead of unrelated resource classification and avoid slicing/spreading the common two-argument form. Aquarium 20K updates four uniforms per fish. Its baseline profile attributed 151 ms of leaf samples to the JS drawing adapter's `invoke`; this is a sampled mixed-operation call site, not 151 ms/frame or proof all its time is removable. The uninstrumented target screen passed all three pairs (pooled p50/p95 71.025/72.655 → 68.485/70.275 ms). No retained storage or cache was added. The negative controls are attribute-driven Animometer, Rust and native. No ANGLE or workload changes.

Apple M6, Darwin 27.2.0, Chrome 158.0.8127.37, Node 24.14.0; hardware adapters, original images/work and actual release Wasm as in task 139. Four complete full-suite bundles in A/B/B/A order: 24 cells × 3 rounds × 120 sampled frames per bundle = 34,560 frames, excluding warmup. Selected **CPU ms/frame**, p50/p95; separate pairs, never pooled across controls:

| Cell | Control A1 | Patch B1 | Control A2 (run last) | Patch B2 |
| --- | ---: | ---: | ---: | ---: |
| Aquarium 20K / JS | 71.835 / 73.460 | 68.755 / 70.415 | 71.185 / 72.960 | 68.310 / 70.040 |
| Animometer 20K / JS | 29.820 / 31.140 | 25.765 / 26.915 | 29.765 / 30.990 | 25.835 / 27.025 |
| Aquarium 500 / JS | 5.110 / 5.520 | 5.100 / 6.740 | 5.250 / 7.180 | 5.030 / 6.145 |

Aquarium 20K JS saved 2.875–3.080 ms at p50; original Animometer JS saved 3.930–4.055 ms. **Hold**: Aquarium 500 Rust p95 was slower by 0.475/0.265 ms; Cube Map Rust p50 by 0.080/0.225 ms. Both exceeded their cell's A/A rule in both orders. Neither establishes a JS-only change made Rust slower: Rust code and Wasm hash are unchanged and native Cubes p50 moved −0.395/+0.770 ms. JS Aquarium 500 tail did *not* reproduce its first slowdown. All same-route JS and Rust captures were accepted. Unseen native Aquarium 20K captures differed at 0–3 pixels by at most two RGB levels, equal alpha. The native drift and repeated control signals remain visible; do not widen the image or timing gate to clear this pilot. Next useful experiment: same-SHA, same-order A/A on the two Rust guards and native Cubes before reconsidering the candidate. Do not merge it.

Evidence root: `artifacts/perf-investigation/pilot/` on the Mini. `review.md` contains both full 24-row matrices. `screen-*-{control,candidate}` holds the paired screen, `sweep/` the 45 controlled uniform-sweep runs (setup plus 0/1/3/6 writes, three routes and three rounds), and `control`, `candidate`, `candidate-repeat`, `control-repeat` the archived complete bundles, including builds, per-round raw frames and PNGs. These first bundles were collected with the existing task 139 runner under one outer Mini lock while the controller was being implemented; the same controller policy independently reads the resulting comparisons. Required CI is only for the investigation infrastructure ([PR 123](https://github.com/GhostFlying/refral/pull/123)); no renderer candidate PR or merge.

Matched diagnostic Aquarium 20K JS profiles attributed 150.6 → 76.0 ms of leaf samples to the drawing adapter's `invoke` (8.5% → 4.4% of non-idle samples, one 8-warmup/20-sample run each). These are not frame timings. `profile-analysis.txt` and the two `profile-*` bundles retain the evidence. Doctor, `pnpm check` and `pnpm ci:check` passed; the candidate passed the 20 targeted cases, 73 actual-Wasm cases, and 30 original uniform CTS cases on each of native/JS/Rust. The first full Chrome run failed two ordinary-environment assertions with timing-only isolation headers enabled (`chrome.log`); all 232 passed after separating correctness from timing (`chrome-ordinary.log`). The nine deterministic campaign tests include coverage for that separation. A live run through the new controller rejected the unchanged Rust attribute target as within noise (screen p50/p95 5.695/6.035 → 5.680/6.020 ms), without spending a full verification run. See `artifacts/perf-investigation/controller-smoke/review.md`.
