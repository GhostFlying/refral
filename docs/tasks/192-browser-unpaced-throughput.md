# Task 192 · Browser unpaced throughput control

Base is `211e8e0`. Depends on the [frozen browser suite](139-browser-performance-baseline.md),
[Node ANGLE/Metal control](181-native-angle-metal-comparison.md), and
[Task 191 hardware scorecard](191-core-js-wasm-hotloops.md).

## Scope and acceptance

- Own the benchmark cell runners, shared sampler and tests under
  `packages/node/`, the comparison driver under `benchmarks/browser-sync/`,
  and this record. No runtime, ABI, scene, or default policy changes.
- Keep legacy rAF pacing and audit behavior. Add an opt-in browser
  MessageChannel lane and record timed wall, throughput, and duty cycle
  on all lanes. Exercise pacing selection and timing boundaries in `pnpm check`.
- Under the shared GPU lock, verify pinned builds and hardware, collect
  audit and exact pixel evidence, then measure eight frozen scenes
  across eight lanes in three rotating rounds of 30 warmup and 120
  measured frames. Save evidence under `artifacts/browser-sync/task-192/`.
- Run doctor, check, ci:check, rustfmt, the ABI check, and a default-rAF
  Chrome smoke. Push the task branch and leave its PR unmerged once
  Linux `ci/required` passes on the PR head.
