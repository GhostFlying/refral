# Task 185 · Native hot state batching and stage-local uniforms

Base: `8f2aa90`. Follows [Tasks 180](180-native-fast-bindings-release.md),
[181](181-native-angle-metal-comparison.md), [182](182-native-hot-facade-addon.md),
[183](183-repeat-range-host-caches.md), [184](184-native-command-batch.md),
[ADR 016](../adr/016-two-stage-draw-runs.md), and
[ADR 017](../adr/017-native-dawn-backend.md).

## Scope and acceptance

- Node batching and the portable native decoder own transport only. Mirror the
  existing browser Rust/Wasm state coverage. Preserve the normalized WebIDL
  operands, resource owner/generation, and state/error order described in the
  [specification map](../spec-map.md). The same GL setters still validate and
  break runs. Queries, resource operations, resize, flush and completion drain
  earlier work.
- DawnHost owns stage-local uniform layouts and bind caches. Verify the source
  transformation against the compiler's generated declaration and keep the
  original layout if it cannot be proved. Keep constant-space uniforms, preserve
  run layouts and do not change the portable ABI's link dependencies.
- Evaluate guarded two-stage auto-admission on its own benchmark lane. Leave
  default auto V-only unless all timing, pixel and correctness guards pass.
- Acceptance uses portable format, workspace, ABI, doctor, CI and Wasm checks,
  pinned native build, locked parity/two-stage/geometry/RTT probes and the full
  original CTS inventory. Run both eight-scene paired comparisons with 30
  warmup and 120 timed frames per cell over three rotating rounds. Record
  44 pixel pairs and off-clock transport, bind and draw counts for each
  comparison under `artifacts/node-dawn/task-185/`.

## Implementation

New fixed records extend the 128 KiB Node slab. All records are aligned to
eight bytes and are little-endian. Existing opcodes and the Rust/C ABI
remain unchanged. Build the native addon and the Node bundle from the same
revision.

| Opcodes | Operands after opcode | Total bytes |
| --- | --- | ---: |
| 26 · vertexAttribPointer | u32 index, i32 size, u32 type and normalized flag, i32 stride, f64 offset | 32 |
| 27–28 · enable/disableVertexAttribArray | u32 index | 8 |
| 29 · bindFramebuffer | u32 owner, slot, generation and target | 24 |
| 30, 36 · blendEquation, stencilMask | u32 | 8 |
| 31–32 · blendFuncSeparate, blendEquationSeparate | Four or two u32s | 24 / 16 |
| 33, 39 · clearColor, blendColor | Four WebIDL f32s | 24 |
| 34–35 · clearDepth, clearStencil | WebIDL f32 or i32 | 8 |
| 37–38 · polygonOffset, depthRange | Two WebIDL f32s | 16 |

The f64 pointer offset preserves the facade's already-normalized
`GLintptr` without narrowing. Zero handle words encode null. Rust uses
the same per-operation break, semantic entry and reply publication as
the direct call. It still decides whether a state mutation succeeds. The
transport drain is not a pass boundary. Observations, resource mutations,
surface revisions and submission/completion still consume the older FIFO
prefix first. The Task 184 release, error, loss and VAO acknowledgement
rules are unchanged. No shared C ABI struct, Wasm binary or semantic core
changed.

Ordinary F uses dynamic `@group(3) @binding(0)` when reflection reports
fragment uniform bytes and the fragment module contains the pinned ANGLE
generator's unique full declaration outside comments. No type, struct,
storage class or value changes. Unrecognized spelling keeps the original
combined layout. V-only fusion uses the same fragment module and slot 3
layout. Certified V+F keeps a separate two-storage-binding slot 0. Groups
1 (samplers) and 2 (driver uniforms) keep their original numbers.

The program owns the per-page V and F groups and independent last hits.
The active render pass remembers slot 3 by group and offset, independently
of slot 0. On a changed V repeat with the same pipeline and pass, there
is no slot 3 lookup or set. A new pass invalidates both cached slots. In
the combined fallback, the V cache key still includes the F page. The
new audit counter counts actual slot 3 encoder calls, not internal Dawn/
Metal calls. The stage-local binding stops V-only slot 0 sets from making
that same group update mark F dirty in `BindGroupTrackerMTL`.

The guarded candidate retains the V-only path. The compiler must certify
V+F and the host rejects implicit sampling/derivatives and incompatible
Dawn limits. A changing F version across adjacent default-framebuffer
triangles of the same program, range, geometry, samples and raster state
is needed before requesting the optional pipeline. The already-encoded
prefix stays ordinary or V-only. The V+F modules are created on demand
(certificate construction may run at link). Unchanged F therefore never
requests a V+F GPU pipeline. Pending reuse checks the actual physical
geometry, sampling group, pipeline, driver state and raster. Draw order
and the uploaded bytes stay authoritative across chunks, state barriers
and ordinary replay. Limit or pipeline denial stays ordinary. Storage or
scoped allocation failure replays only unresolved rows, and device loss
does not replay them on a dead device.

## Delivery decision

Default `auto` stays V-only. Use `runPolicy: 'auto-two-stage'` to opt in
to guarded admission while retaining V-only preference. Explicit
`'two-stage'` remains the forced-policy probe and `'ordinary'` disables
both run paths.

On the first crossover, Interactive Cubes fell from
2.305/2.405 · 2.876/3.001 to
1.623/1.687 · 2.034/2.125 ms, ahead of Node
ANGLE/Metal's 1.838/1.928 · 2.375/2.499 ms across all
four metrics. The guarded lane fused the last 1,999 of 2,000 rows into
three two-stage draws after one ordinary draw. The other seven audited
scenes encoded no two-stage rows. Both 44-pair RGBA sets were exact.

The repeat crossover added duplicate V-only lanes to measure noise.
Each metric's envelope is the largest absolute same-build A/A delta
(pooled or per round). A slowdown requires a pooled delta above that
envelope and positive deltas in at least two of three rounds, as in
[Task 139](139-browser-performance-baseline.md). Cubemap exceeded that
envelope on all four metrics. Animometer exceeded it on both tails and
Aquarium 500 exceeded it on completed p50. This fails the no-regression
guard despite the repeat Interactive Cubes win. These measured
differences do not establish their cause. A/A is an empirical noise
estimate, not a confidence interval.

Each cell is **CPU p50/p95 · completed p50/p95**, in ms. Positive deltas
are slower. The per-round deltas and individual flags are in
`guard-aa/guard-noise.json`.

| Scene | Candidate minus V-only | Observed A/A envelope | Outside guard |
| --- | ---: | ---: | --- |
| Animometer 20K | 0.019/0.049 · 0.023/0.058 | 0.034/0.021 · 0.031/0.031 | CPU p95, completed p95 |
| Attrib-256 | -0.000/-0.001 · -0.002/-0.003 | 0.001/0.004 · 0.006/0.009 | — |
| Aquarium 500 | 0.002/-0.010 · 0.006/0.041 | 0.005/0.011 · 0.005/0.048 | completed p50 |
| Aquarium 20K | 0.044/0.026 · 0.020/0.071 | 0.155/0.130 · 0.172/0.588 | — |
| Dynamic Cubemap | 0.067/0.048 · 0.064/0.049 | 0.004/0.019 · 0.017/0.045 | CPU p50, CPU p95, completed p50, completed p95 |
| Suzanne 3000 | -0.001/0.001 · 0.171/0.021 | 0.014/0.016 · 0.197/0.212 | — |
| Interactive Cubes | -0.647/-0.651 · -0.816/-0.801 | 0.057/0.056 · 0.066/0.062 | — |
| Shapes Four | -0.002/0.007 · -0.020/0.019 | 0.011/0.045 · 0.010/0.025 | — |

## Paired Apple M6 results

Apple M6 ran macOS 27.2.1 (26B131), Node 24.14.0 (ABI 137, V8
13.6.233.17-node.41), Rust 1.94.1 and the pinned arm64 Chromium
`77a6c69`, ANGLE `d1c0f87` and Dawn `922930e` component build.
The hardware routes used Metal. Fast API was off. The benchmark saved
the revisions, executable and compiler hashes, pinned input hashes and
raw samples. Each cell ran in a fresh process under the Mini GPU lock,
in three rotating rounds with 30 warmup and 120 timed frames per round.
Quantiles are nearest ranks over 360 frames. CPU includes scene updates,
input preparation and copies, validation, encoding and `gl.flush()`.
Completed extends through `gl.finish()`. Both are wall latencies with
warmed caches. Setup, presentation, readback and audits are off-clock.
Observed Node timer steps were 0.000041–0.000542 ms.
ANGLE is a same-Node throughput control, not an exact image reference.

Each latency cell is **CPU p50/p95 · completed p50/p95**, in ms.
Task 181 is historical. The other columns were collected together.

| Scene | Task 181 | Task 184 / 8f2aa90 | Task 185 default | Guarded V+F | ANGLE/Metal |
| --- | ---: | ---: | ---: | ---: | ---: |
| Animometer 20K | 5.445/5.724 · 6.134/6.365 | 3.065/3.126 · 3.692/3.794 | 3.044/3.136 · 3.689/3.807 | 3.017/3.149 · 3.662/3.839 | 6.341/6.458 · 7.859/8.182 |
| Attrib-256 | 0.111/0.119 · 0.334/0.344 | 0.045/0.057 · 0.266/0.280 | 0.045/0.053 · 0.264/0.276 | 0.045/0.052 · 0.265/0.277 | 0.031/0.032 · 0.225/0.252 |
| Aquarium 500 | 0.870/0.935 · 1.261/1.398 | 0.580/0.671 · 0.933/1.087 | 0.498/0.573 · 0.830/0.944 | 0.498/0.564 · 0.824/1.003 | 0.473/0.530 · 0.838/0.900 |
| Aquarium 20K | 15.563/15.913 · 18.944/20.376 | 13.009/13.362 · 16.212/16.986 | 11.686/12.172 · 14.749/15.767 | 11.647/11.938 · 14.667/15.536 | 13.019/13.389 · 16.308/17.284 |
| Dynamic Cubemap | 0.468/0.553 · 0.859/0.946 | 0.330/0.415 · 0.735/0.818 | 0.297/0.372 · 0.637/0.753 | 0.304/0.458 · 0.700/0.847 | 0.189/0.214 · 0.467/0.563 |
| Suzanne 3000 | 1.890/1.943 · 2.953/3.026 | 1.338/1.390 · 2.295/2.466 | 1.341/1.407 · 2.200/2.454 | 1.337/1.392 · 2.178/2.437 | 1.762/1.823 · 2.925/3.000 |
| Interactive Cubes | 3.578/3.766 · 4.324/4.522 | 2.198/2.717 · 2.777/3.387 | 2.305/2.405 · 2.876/3.001 | 1.623/1.687 · 2.034/2.125 | 1.838/1.928 · 2.375/2.499 |
| Shapes Four | 1.170/1.313 · 1.577/1.977 | 0.621/0.764 · 0.949/1.371 | 0.627/0.721 · 0.944/1.367 | 0.623/0.740 · 0.936/1.349 | 0.648/0.723 · 0.986/1.194 |

| Scene | Task 185 / Task 184 | Task 185 / ANGLE/Metal |
| --- | ---: | ---: |
| Animometer 20K | 0.9934/1.0034 · 0.9992/1.0035 | 0.4801/0.4857 · 0.4694/0.4653 |
| Attrib-256 | 1.0084/0.9230 · 0.9908/0.9864 | 1.4498/1.6282 · 1.1726/1.0964 |
| Aquarium 500 | 0.8585/0.8531 · 0.8898/0.8686 | 1.0512/1.0809 · 0.9908/1.0491 |
| Aquarium 20K | 0.8983/0.9109 · 0.9098/0.9282 | 0.8976/0.9091 · 0.9044/0.9122 |
| Dynamic Cubemap | 0.9004/0.8973 · 0.8672/0.9205 | 1.5734/1.7427 · 1.3641/1.3365 |
| Suzanne 3000 | 1.0023/1.0122 · 0.9588/0.9952 | 0.7612/0.7715 · 0.7522/0.8181 |
| Interactive Cubes | 1.0485/0.8853 · 1.0356/0.8861 | 1.2543/1.2478 · 1.2109/1.2007 |
| Shapes Four | 1.0109/0.9440 · 0.9950/0.9976 | 0.9681/0.9974 · 0.9574/1.1447 |

Ratios below 1 are faster. The unrounded ratios and deltas are in
`ratios.json`. Attrib-256's ANGLE/Dawn control was 0.048/0.053 · 0.257/0.290
ms. Task 185 was 0.9393/1.0048 · 1.0283/0.9520× that control.

## Off-clock transport and bind counts

One warmed frame per scene. Each slot cell is slot 0 / slot 3.
In the base, slot 3 did not exist and any F uniforms shared slot 0. For
example, Aquarium 20K sent 20,110 combined changes to Dawn before the
split and now sends 20,110 V-only changes and 46 F changes.
Transport bytes include fixed-record padding. All frames had zero
fallbacks. These are transport drains, not GPU submissions.

| Scene | Drains, base → task | Task bytes | Binds, base → task | Logical / physical draws, base → task |
| --- | ---: | ---: | ---: | ---: |
| Animometer 20K | 25 → 25 | 3,200,008 | 4 / 0 → 4 / 0 | 20000 / 4 → 20000 / 4 |
| Attrib-256 | 1 → 1 | 4,128 | 1 / 0 → 1 / 0 | 256 / 256 → 256 / 256 |
| Aquarium 500 | 199 → 2 | 127,024 | 610 / 0 → 610 / 46 | 610 / 610 → 610 / 610 |
| Aquarium 20K | 219 → 23 | 2,779,024 | 20110 / 0 → 20110 / 46 | 20110 / 20110 → 20110 / 20110 |
| Dynamic Cubemap | 110 → 2 | 69,240 | 176 / 0 → 176 / 175 | 176 / 176 → 176 / 176 |
| Suzanne 3000 | 4 → 4 | 440,336 | 2 / 0 → 2 / 1 | 2621 / 2 → 2621 / 2 |
| Interactive Cubes | 4 → 4 | 416,088 | 2000 / 0 → 2000 / 2000 | 2000 / 2000 → 2000 / 2000 |
| Shapes Four | 1 → 1 | 63,672 | 369 / 0 → 369 / 252 | 369 / 369 → 369 / 369 |

The guarded lane's counts match the default outside Interactive Cubes,
where it used four slot 0 sets, one slot 3 set and four physical draws.
See `efficiency.json`.

### Split-only crossover

A separate four-scene crossover used an identical Task 185 batch transport
and bundle, with the split rewrite disabled in the control addon. Both
lanes used default V-only auto and the same three-round timing protocol.
All 16 raw/presented, auto/ordinary RGBA pairs were exact. The control
source delta, binaries, hashes and counters are under `combined/` and
`split-ab/`.

| Scene | Combined slot 0 | Split slots 0 and 3 |
| --- | ---: | ---: |
| Aquarium 500 | 0.533/0.601 · 0.883/1.007 | 0.501/0.564 · 0.826/1.003 |
| Aquarium 20K | 13.100/13.456 · 16.274/17.329 | 11.733/12.122 · 14.742/15.937 |
| Interactive Cubes | 2.218/2.313 · 2.804/2.920 | 2.313/2.872 · 2.890/3.529 |
| Shapes Four | 0.622/0.729 · 0.950/1.361 | 0.627/0.756 · 0.959/1.362 |

The split alone improves Aquarium 20K CPU and completed medians by
10.4% and 9.4%. It also helps Aquarium 500. Splitting is not a win on
Interactive Cubes with fusion off, where both stages change almost
every draw and the second bind is additional work. Shapes Four is
close at the medians and does not establish a win.

## Verification and reproduction

- `cargo fmt --all -- --check`, `cargo test --workspace --locked`,
  `node tools/rust.mjs abi`, `pnpm run doctor`, `pnpm check`,
  `pnpm ci:check`, and the pinned `pnpm native:build` passed. The
  portable checks ran 506 TypeScript and 122 Rust tests. The ABI layout
  executable linked the Rust archive, the C++ standard library and
  system libraries only. No Dawn or V8 dependency was introduced into
  the portable crate. Actual-Wasm adapter tests passed 109 cases
  without rebuilding the unchanged Wasm core.
- Native parity and retention passed. The geometry probe passed 165
  assertions, and RTT passed 332 exact cross-route assertions with
  four recorded Chrome Native observations (Chrome 158.0.8127.108).
  See `parity.json`, `geometry/results.json` and `rtt/results.json`.
- Base, default and guarded runtimes each ran all 971 original Khronos
  WebGL1 1.0.4 files at `39443210f7f81db4773eb104facadfb85d05dfa4`.
  All three recorded 864 passes, 3 known failures and 104 platform gaps,
  with identical per-file statuses and assertion counts (232,663 passing,
  33 failing). No timeouts, unsupported files or harness errors.
  The known failures remain `shader-with-double-underscore.html`,
  `shader-with-reserved-words.html` and `array-large-array-tests.html`.
  See `cts-base/`, `cts/`, `cts-guarded/` and `cts-comparison.json`.
- In both shipping and guarded crossover audits, all 44 RGBA pairs
  matched with 0 changed pixels, 0 changed channels and maximum delta
  0. That is eight scenes × raw/presented × two policies, plus six
  Cubemap faces × two policies. See `pixels/`, `pixel-comparison.json`
  and `guard-pixel-comparison.json`.
- Both two-stage policies passed varying-F partial chunks, limit and
  pipeline denial, storage exhaustion and forced device loss. They
  also verified the split declaration and a nonmatching spelling's
  combined fallback against the same pixels. The guarded probe kept
  constant F on V-only and requested no extra pipeline. See
  `two-stage.log` and `two-stage-guarded.log`. The instrumented Dawn
  scoped OOM kept the first 37 rows committed and replayed the 51-row
  suffix with exact pixels. See `oom/` and `two-stage-oom.log`.

Use the locked Mini toolchain and pinned component, compiler, Wasm and
fixture builds. Build both this worktree and a detached `8f2aa90`
worktree with `pnpm native:build`. The output directory here is local
and ignored.

```sh
out=artifacts/node-dawn/task-185
python3 tools/native-gpu-lock.py packages/node/parity-probe.mjs "$out/parity.json"
python3 tools/native-gpu-lock.py packages/node/two-stage-probe.mjs
python3 tools/native-gpu-lock.py packages/node/two-stage-probe.mjs --guarded-auto
python3 tools/native-gpu-lock.py packages/node/geometry-correctness.mjs "$out/geometry"
python3 tools/native-gpu-lock.py packages/node/rtt-correctness.mjs "$out/rtt"
pnpm native:cts --timeout-ms 10000 --hard-timeout-ms 90000 --allow-nonpass --output "$out/cts"
pnpm native:cts --timeout-ms 10000 --hard-timeout-ms 90000 --allow-nonpass --run-policy auto-two-stage --output "$out/cts-guarded"
python3 tools/native-gpu-lock.py benchmarks/native-dawn/paired-command-batch.mjs "$BASE_WORKTREE" "$out" 185
python3 tools/native-gpu-lock.py benchmarks/native-dawn/paired-command-batch.mjs "$BASE_WORKTREE" "$out/guard-aa" 185-aa
REFRAL_185_COMBINED_ADDON="$PWD/$out/combined/refral.node" \
  python3 tools/native-gpu-lock.py benchmarks/native-dawn/paired-command-batch.mjs "$BASE_WORKTREE" "$out/split-ab" 185-split
```

Run the default CTS command in the base worktree with a separate output
path. For the split-only control, disable only the fragment rewrite
condition in `Host::State::Install` and build a separate native addon.
The instrumented OOM addon inserts Dawn's scoped
`deviceInjectError(OutOfMemory)` before popping the optional group
scopes for a 51-row chunk. Run the same two-stage probe with
`REFRAL_NODE_TEST_ADDON` pointing at that addon and `--injected-oom`.
