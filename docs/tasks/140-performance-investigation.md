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
