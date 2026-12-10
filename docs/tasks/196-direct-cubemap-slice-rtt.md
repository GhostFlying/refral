# Task 196 · Direct cubemap face-slice rendering

Base is `2de0f4b`. This task changes BrowserHost (JS and Rust/Wasm)
and DawnHost (Node Rust) without changing semantic cores or the ABI.
The hosts own the image backings, views, and retirement. Browser
host mocks, the Node parity probe, and the [frozen benchmark
harness](139-browser-performance-baseline.md) own verification.

## Contract and plan

[ADR 009](../adr/009-texture-image-subresources.md),
[ADR 012](../adr/012-ordered-texture-mipmaps.md),
[ADR 013](../adr/013-framebuffer-color-copies.md), and the
[specification map](../spec-map.md) govern cube completeness,
content versions, ordered framebuffer copies, mip generation, and
readback. The cores continue to validate all six faces, sampler
completeness, the exact FBO image, and feedback against the sampled
mip range. Incomplete or mismatched cubes retain the black sampling
fallback. No GL validation rules, ordering, or errors change.

1. Assemble a complete single-level renderable cube once and let
   its faces retain individual 2D slices. Retire displaced backings
   after GPU completion. Version refresh of a still-aliased face
   does not copy or invalidate its view or bind group.
2. Address slice and mip in attachments, uploads, framebuffer
   copies, mip generation, and both browser readback paths. On
   replacement or retirement drop the sampled entry without
   discarding sibling contents. Keep multi-level sampled chains
   separate so nonzero FBO mips cannot overlap a level-zero sampler.
3. Test exact per-face pixels, update ordering, face isolation and
   retirement, and warm copy counts. Run doctor, check, ci:check,
   rustfmt, workspace tests, ABI, actual Wasm, the pinned native
   build, and locked parity, original CTS and one-worker Chrome.
4. Under the Mini GPU lock, compare Base and Task on all eight
   scenes for three rotating rounds of 30 warmup and 120 timed
   frames in browser rAF/unpaced and native lanes. Record off-clock
   exact raw RGBA (including six cube faces) and copy counts in
   `artifacts/browser-sync/task-196/`.
5. Push the task branch, verify `ci/required` on the PR head,
   and leave it unmerged for review.

## Implementation and pixel gate

The first sampled level-zero cube copies six standalone images, retains a
2D view per face, and fences the displaced textures. Same-storage uploads and
framebuffer copies operate directly on a slice in encoder order. A new
storage generation evicts the aggregate without retiring live sibling
slices. Mipmap generation reads the aliased slice with a one-level view.
Both hosts keep the assembled multi-level sampler separate, so an FBO
attached to mip one can still sample mip zero.

The locked Apple M6 audit measured **6 → 0** texture-to-texture copies
through flush on Browser JS and Browser Rust/Wasm (both pacing modes)
and Node Rust/Dawn. Warm cube frames allocated no textures, offscreen
views, or sampled bind groups. Chrome still creates one swapchain view
for presentation. The copy counters exclude the subsequent readbacks.

All **154** raw RGBA comparisons scored **0 changed pixels / 0 pixels
with RGB delta above 2 / 0 maximum channel delta**, including **66**
comparisons of individual Dynamic Cubemap faces. The gate covers
Base/Task on the same Refral route and comparisons across the three Task
routes. Chrome WebGL and Node ANGLE/Metal are performance controls.

## Paired Apple M6 timings

The locked sweep used macOS 27.2.1 (26B131), installed Chrome
158.0.8127.108 with Apple WebGPU metal-3, and Node 24.14.0 with
native Dawn and ANGLE/Metal. It completed 312 cells and 37,440
timed frames across eight scenes and 13 lanes. Each lane has 360
timed observations per scene. CPU wall includes frame input preparation,
GL validation, encoding, and submission through `gl.flush()`. Completed
wall adds queue completion or native `gl.finish()`. Both exclude startup,
warmup, pacing waits, and audits. These are not GPU-only durations or
display frame rates. Chrome's timer steps were 0.005–0.010 ms and
Node Dawn's were 0.000041–0.000625 ms. No A/A control was run.

The table gives pooled nearest-rank p50/p95 in ms per Dynamic Cubemap frame.

| Route and pacing | Base CPU · completed | Task CPU · completed |
| --- | ---: | ---: |
| Browser JS rAF | 2.380/3.100 · 4.865/5.735 | 2.430/3.100 · 4.820/5.755 |
| Browser JS unpaced | 0.450/0.680 · 1.205/1.555 | 0.485/0.685 · 1.205/1.505 |
| Browser Wasm rAF | 2.805/3.625 · 5.020/6.095 | 2.720/3.495 · 4.840/5.845 |
| Browser Wasm unpaced | 0.535/0.730 · 1.265/1.570 | 0.520/0.735 · 1.205/1.520 |
| Node Dawn unpaced | 0.288/0.374 · 0.688/0.778 | 0.286/0.362 · 0.666/0.730 |
| Chrome WebGL rAF control | — | 0.675/0.860 · 0.685/0.870 |
| Chrome WebGL unpaced control | — | 0.185/0.390 · 0.190/0.395 |
| Node ANGLE/Metal unpaced control | — | 0.189/0.218 · 0.464/0.565 |

The completed median fell on Node Dawn and Browser Wasm, but the
gap to ANGLE/Metal and Chrome WebGL remains. The
unpaced JS CPU median rose by 0.035 ms and its completed median was
unchanged. The wider scorecard is mixed. Wasm Attrib-256 unpaced moved from
0.065 to 0.110 ms CPU p50 and 0.425 to 0.650 ms completed p50 with
unchanged audited calls, wide round-to-round spread, and no A/A control.
The campaign does not isolate the cause of that shift.

Receipts are under `artifacts/browser-sync/task-196/`.
`paired/environment.json` records the pins, hashes, lanes and revision
used by each build. `paired/runtime.patch` identifies the measured runtime
before commit. `paired/timing.json` and `paired/frames/` hold the full
eight-scene scorecard and per-cell samples. `paired/pixels/`,
`paired/pixel-comparison.json`, `paired/ipc-audit.json` (WebGPU calls),
and `paired/cubemap-copy-audit.json` retain the audit evidence.

## Verification and reproduction

- The pinned native build and portable checks passed. These include
  `pnpm run doctor`, `pnpm check` (620 TypeScript unit tests plus Rust,
  tooling, and support), `pnpm ci:check`, `cargo fmt --all -- --check`,
  `cargo test --workspace --locked`, `node tools/rust.mjs abi`, and
  `pnpm rust:test:wasm` (117 actual-Wasm tests). No Rust or Wasm ABI
  changes were needed.
- The locked Node parity and retention probe passed. The full installed
  Chrome suite passed all **279** tests with one worker. The shared public
  fixture covers six distinct RGBA8 and sRGB face reads, in-place
  framebuffer copies and uploads, mipmap generation and non-overlap,
  mismatched redefinition, and sibling reads after deletion.
- The full pinned Node original CTS took about 150 seconds across 971 files.
  It matched the [Task 179 baseline](179-native-webgl1-parity-cts.md#full-971-file-disposition)
  with 864 passed, 104 platform-unavailable, and the same three known
  failures (332, 371, 856). Assertion totals matched at 232,663 passing
  and 33 failing. Cubemap FBO, framebuffer copy, mipmap, and readPixels
  originals passed. The per-file ledger is in `node-cts/`.

Use fresh output directories and separately built Base and Task native
addons. With the locked Mini tools and pinned fixture assets staged:

```sh
out=artifacts/browser-sync/task-196
python3 tools/native-gpu-lock.py benchmarks/browser-sync/chunked-submit.mjs \
  cube-slices "$out/paired" "$BASE_WORKTREE"
python3 tools/native-gpu-lock.py packages/node/parity-probe.mjs "$out/parity.json"
CI=1 PLAYWRIGHT_JSON_OUTPUT_FILE="$out/checks/chrome-results.json" python3 tools/native-gpu-lock.py \
  node_modules/@playwright/test/cli.js test --workers=1 --output "$out/playwright"
pnpm native:cts --output "$out/node-cts" --timeout-ms 10000 --hard-timeout-ms 90000 --allow-nonpass
```
