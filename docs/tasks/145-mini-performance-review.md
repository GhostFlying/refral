# Task 145: two-hour Mini performance review

## Scope

Continue [the performance investigation](140-performance-investigation.md) on the Apple M6 after [the vec3 change](141-rust-vec3-copy.md). Compare independent proposals against the same clean `d2d06a8` main, with the frozen [browser suite](139-browser-performance-baseline.md) and noise envelope. This is a report-only change: it neither adopts a renderer patch nor changes ANGLE, a workload, a threshold, or a reviewed image.

1. Run `pnpm run doctor`; record host, toolchain, release-Wasm hashes and pristine checkout identities. Use the Mini only, headless Chrome and the shared exclusive single-GPU-worker lock. Start the time box at 20:20:58 UTC+8, November 29, 2026.
2. Screen each separate candidate against its control, run deterministic, actual-Wasm, Chrome and relevant original CTS checks, then run the full three-route eight-scene suite in both orders. Include negative results and unchanged-route drift.
3. Use out-of-band profiles, fixed-work uniform sweeps, independent crossover arms and retention probes to distinguish mechanism evidence from a timing correlation. Do not replace or override a frozen guard with a follow-up result.
4. Produce a reviewable report: exact SHAs, mechanism and affected scenarios, CPU p50/p95 in ms/frame, image and memory status, remaining uncertainty and next investment. Keep full frames, screenshots, scripts and a verified Git bundle for all candidates under `artifacts/perf-investigation/mini-142/` on the Mini.

## Review and reproduction

See the [full candidate report, including six 24-cell matrices](../validation/2026-11-29-mini-performance-candidates.md). All three variants completed two order-reversed full comparisons (103,680 measured frames in total), plus independent diagnostics. Candidates remain local and recoverable from the bundle; no runtime candidate met all automatic recommendation criteria. This delivery is documentation only.

From the primary Mini checkout, use `source artifacts/draw-snapshot-release/handoff/mini-env.sh`, then `node artifacts/perf-investigation/mini-142/images.mjs` and `python3 -B artifacts/perf-investigation/mini-142/report.py` to inspect the existing evidence. For fresh timing, follow task 140 with each revision and a **new** output directory. Never mix the profile/audit frames with the uninstrumented timings. `pnpm ci:check` validates this documentation change.
