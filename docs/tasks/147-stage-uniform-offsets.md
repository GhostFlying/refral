# 147 Measure independent uniform stage offset reuse

Review only. Base `854b757`, after both scalar dispatch and JS mip delivery. Dependencies: ADRs 005/006, [frozen suite](139-browser-performance-baseline.md), [campaign policy](140-performance-investigation.md), [earlier byte model](../validation/2026-11-29-mini-performance-candidates.md). No changes to benchmarks, cores, GL validation, ANGLE, bind-command suppression or thresholds.

1. Verify a fresh 8-scene main baseline and independently audit uniform bytes, draw and group counts on both Refral routes. Old data predicted roughly 5.1 MB/frame fewer arena bytes in original Animometer and Aquarium 20K. Bytes are not CPU time.
2. Only if the repeated-stage pattern persists, implement one shared browser-host candidate. Own `uniform-arena.ts`, its host pass-boundary hook, and arena tests. Reuse aligned offsets only for equal-length, byte-identical contents in the same active page/layout and pass. Keep only last offsets/lengths/layout; no caller views, hash table, GPU object or cross-upload reuse. Keep every group-0 bind. Predict lower original Animometer JS p50 (primary), inspect Aquarium 20K on both routes. Cube Map has no expected hits; the cost of checking and small Aquarium p95 matter. Check page rollover, pass/upload/clear, mutation after staging, A→B→A and stage-only updates, padding and queued old draw data.
3. Screen with three paired orders per task 140; also collect uninstrumented secondary-target and zero-hit data even if the primary screen fails. For a winning screen, run `pnpm check`, `pnpm ci:check`, actual Wasm, one-worker Chrome, original uniform CTS across native/JS/Rust and paired full frozen suites with reverse order. Isolate any repeated guard before attribution. Compare arena bytes, transient/retained pages and peak/sparse memory separately from clocks. No benchmark scores from instrumented pages.

Keep raw evidence, commands, worktree SHAs and decision under `artifacts/perf-investigation/mini-147/` on the Mini. Two-hour maximum. No candidate merge without review.

## Review deliverable

The [complete Mini report](../validation/2026-12-01-uniform-stage-offsets.md) records the base and candidate revisions, fresh main baseline, both complete 24-cell comparisons, independent attribution controls, memory and conformance. The runtime patch is recoverable in the Mini evidence directory as `candidate.bundle`; it is not part of this documentation delivery. Reproduction and the raw evidence locations are in the report.

Decision: hold `f79b1bc`. Animometer improves, but both Aquarium 20K routes have repeatable median regressions under same-served A/B that do not flag under identical-implementation A/A. Measure a fragment-stage no-write signal next; its measured hit opportunity is not a speed claim. No renderer, ANGLE, benchmark or thresholds changed on main through this task.

Delivery: [report-only PR 129](https://github.com/GhostFlying/refral/pull/129). The Mini's offline `review-evidence.tar.gz` (880,101,704 bytes, SHA-256 `9c403e39390e2aef9e457061d89b4d37547fa715df9b73980645035435e542db`) includes the frame samples, captures, profiles, probes and renderer bundle. It was read back before delivery. Exact PR-head and main check receipts are stored separately in `artifacts/perf-investigation/mini-147/delivery.json`.
