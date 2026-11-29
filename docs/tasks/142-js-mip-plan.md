# 142 Reuse complete JS sampled mip chains

Mini base `d2d06a8`, independent of the parked dispatch experiment; follow task 140 and ADRs 005, 009 and 012. Two control CDP profiles of Aquarium 20K JS showed 136/138 ms at `textureSamplingLevelCount` plus 102/99 ms at `image` across each instrumented run. Predict lower uninstrumented Aquarium 20K JS p50; untextured Animometer and Rust should not benefit.

Own JS texture state, draw planning and JS regressions. Retain at most one complete 2D multilevel image array per texture on the registry-backed path. Only the resolved list is reused: still check feedback at each draw, and snapshot parameters and uniforms. Invalidate on image definition, update, framebuffer write, generation, copy, parameter changes, retirement and loss. No generated GPU objects, version history or changed Rust/native behavior. Check old draw ownership and directly exercise an updated non-base mip. Inspect retained memory and images separately from timing.

Acceptance: deterministic JS tests, three paired screens, and on gain the task 140 eight-scene suite, `pnpm check`, `ci:check`, actual Wasm, one-worker headless Chrome and original texture completeness, mipmap FBO and texture-copy CTS. Keep raw evidence under `artifacts/perf-investigation/mini-142` in the primary checkout. Review only; keep the frozen noise and image thresholds.

## Delivery after review

The maintainer accepted the JS-only candidate `37c0e14` after [the full-suite review](../validation/2026-11-29-mini-performance-candidates.md) and [small Aquarium attribution](146-scalar-delivery-mip-attribution.md). Deliver unchanged JS semantics and tests on `0808a4b`; do not include the diagnostic switch or change Rust, benchmarks, or thresholds. The measured Aquarium 20K JS p50 gains of 5.810 and 7.420 ms/frame belong to the original two comparisons, not a fresh measurement of the combined main build. Continue monitoring small Aquarium p95 and retention with many live textures.

Revalidate on the Mini with `pnpm check`, `pnpm ci:check`, `pnpm rust:build`, `pnpm rust:test:wasm`, `pnpm test:chrome --workers=1` and the same three original texture CTS files on native/JS/Rust. Keep integration logs and the PR/main receipts under `artifacts/perf-investigation/js-mip-delivery/`.
