# Task 184 · Native shared-memory command batching

Base: `a1f1b86`. Builds on [Task 181](181-native-angle-metal-comparison.md),
[Task 182](182-native-hot-facade-addon.md), [Task 183](183-repeat-range-host-caches.md)
and [ADR 017](../adr/017-native-dawn-backend.md).

## Scope and acceptance

This task owns the private Node encoder and adapter, addon binding, and
portable native Rust ABI and tests. Browser and JS semantic cores and
the Dawn executor are unchanged. Mirror the browser Rust/Wasm FIFO
without sharing its wire format or replaying its draw replies.

Use the [specification map](../spec-map.md) for pinned WebGL1/IDL
conversions, GLES 2.0 uniform and program semantics, and original CTS
identities. Transport only already normalized inputs. The core still
validates enums, signed ranges, current and link-generation uniform
locations, binding ownership, and loss in the original order. Null
locations remain no-ops. Deleting the current program retains its
executable until a successful switch. VAO wrapper retention changes
only after the core accepts the bind. Draws keep the earlier state and
default target size even when the canvas changes before submission.

1. Encode fixed commands and copy uniform views into a reusable slab.
2. Bind it once to the addon. Drain through the existing Rust validation
   and Dawn plan publication paths, with no new GPU or Wasm dependency.
3. Verify with `cargo fmt --all -- --check`, `cargo test --workspace --locked`,
   `node tools/rust.mjs abi`, `pnpm doctor`, `pnpm check`, `pnpm ci:check`,
   `pnpm rust:test:wasm`, `pnpm native:build`, and locked parity, geometry,
   RTT, and all 971 original Khronos WebGL1 CTS files.
4. Under the Mini GPU lock, pair the eight frozen scenes against the base
   and ANGLE/Metal in three rotating rounds (30 warmup, 120 timed frames).
   Include ANGLE/Dawn for Attrib-256. Audit counters and 44 base-vs-task
   RGBA pairs off-clock. Keep receipts under `artifacts/node-dawn/task-184/`.

## Wire and ordering

Node reuses a fixed 128 KiB slab per context. It writes a contiguous
FIFO prefix and reuses the slab from offset zero after synchronous
consumption. No wrap marker, allocation per command, or V8 typed-view
extraction is needed to drain. The addon roots the ArrayBuffer, checks
for ordinary fixed backing at bind time, and checks length and
detachment on each one-argument drain. Rust borrows the writable
prefix for that call only. The executor and Wasm interfaces are unchanged.

Records are little-endian and 8-byte aligned. Each opens with a u32
opcode. An object operand is three u32 words in owner, slot, generation
order. All-zero operands represent null and the opcode determines the kind.
Tail padding carries no information.

| Opcodes | Payload after opcode | Bytes including opcode and padding |
| --- | --- | --- |
| 1–3 · uniform1f, uniform1i, uniform3f | Location, then f64, i32 or three f64 values | 24, 24, 40 |
| 4–5 · uniform3fv, uniform4fv | Location and three or four f32 values | 32, 32 |
| 6–7 · uniformMatrix3fv, uniformMatrix4fv | Location, u32 transpose and nine or sixteen f32 values | 56, 88 |
| 8–9 · drawArrays, drawElements | u32 mode, i32 first/count or i32 count, u32 type, f64 offset | 16, 24 |
| 10–11 · bindBuffer, bindTexture | Object and u32 target | 24 |
| 12–13 · bindVertexArrayOES, useProgram | Object, plus an in-place u32 acceptance word for VAO | 24, 16 |
| 14–19, 21–22, 25 · activeTexture, enable, disable, depthMask, colorMask, depthFunc, cullFace, frontFace, clear | One u32, with RGBA enables in the low four bits for colorMask | 8 |
| 20 · blendFunc | Two u32 factors | 16 |
| 23–24 · viewport, scissor | Four i32 operands | 24 |

Fixed uniform views are copied before the API call returns. Other list
lengths take the synchronous path after a drain. Overflow, queries,
uploads, compile/link, direct state calls, deletion, resize and teardown
drain older commands first. Draw and clear check the surface revision
before enqueueing. The microtask checkpoint drains before the scheduled
flush. Consumption, submission, and completion stay distinct.

Each decoded operation reaches the ordinary Rust state and draw paths,
including range repeats, V-only fusion and failure rollback. A transport
drain itself does not close a draw run. The core acknowledges VAO binds
in place so rejected binds cannot replace the retained wrapper. A
slab containing a program switch checks for deferred releases after
consumption. Taking release IDs neither breaks the executor run nor
invalidates the draw proof. Truncated or unknown records return
`RF_INVALID_ABI` and leave an already consumed prefix in effect. On
device failure, remaining commands observe the core's lost state.
The encoder resets its cursor before entering native code, including
when a drain fails.

## Paired Apple M6 measurements

Apple M6 ran macOS 27.2.1 (26B131), Node 24.14.0 (ABI 137, V8
13.6.233.17-node.41) and Rust 1.94.1. The pinned arm64 component build
used Chromium `77a6c69`, ANGLE `d1c0f87` and Dawn `922930e`. Both
Node Dawn and ANGLE/Metal used the Apple Metal adapter. Attrib-256
also used ANGLE's WebGPU backend with Dawn/Metal. Fast API and
two-stage fusion were off. `environment.json` records full revisions
and the actual addon, bundle, and compiler hashes.

The exclusive Mini GPU window used three rotating rounds and a fresh
process per cell. Each process warmed up for 30 frames and timed 120.
Quantiles use nearest rank over 360 samples per lane and scene. CPU
includes scene work, argument preparation, copies, validation and
encoding through explicit `gl.flush()`. Completed extends through the
covering `gl.finish()`. These are wall latencies. Setup, presentation,
readback and audits are off-clock. Caches are warm.
Observed timer steps were 0.000041–0.000625 ms.

Each latency cell shows **CPU p50/p95 · completed p50/p95**, in ms.

| Scene | Base a1f1b86 | Task 184 | ANGLE/Metal | ANGLE/Dawn |
| --- | ---: | ---: | ---: | ---: |
| Animometer 20K | 4.115/4.476 · 4.807/5.121 | 3.018/3.104 · 3.663/3.749 | 6.275/6.428 · 7.817/8.097 | — |
| Attrib-256 | 0.046/0.055 · 0.269/0.279 | 0.044/0.057 · 0.266/0.291 | 0.031/0.033 · 0.204/0.271 | 0.048/0.053 · 0.268/0.295 |
| Aquarium 500 | 0.687/0.782 · 1.060/1.205 | 0.588/0.667 · 0.948/1.067 | 0.474/0.512 · 0.836/0.880 | — |
| Aquarium 20K | 14.035/14.364 · 17.331/18.181 | 13.068/13.429 · 16.242/17.352 | 13.021/13.392 · 16.272/17.241 | — |
| Dynamic Cubemap | 0.374/0.475 · 0.779/0.880 | 0.331/0.430 · 0.732/0.824 | 0.191/0.217 · 0.469/0.678 | — |
| Suzanne 3000 | 1.384/1.431 · 2.219/2.495 | 1.345/1.396 · 2.193/2.436 | 1.752/1.806 · 2.912/2.982 | — |
| Interactive Cubes | 2.748/2.848 · 3.374/3.527 | 2.198/2.292 · 2.777/2.916 | 1.858/1.958 · 2.404/2.527 | — |
| Shapes Four | 0.914/0.997 · 1.286/1.672 | 0.625/0.723 · 0.953/1.395 | 0.645/0.721 · 0.984/1.128 | — |

Deltas are task minus reference in ms. Ratios are task divided by
reference. Each cell uses the same CPU and completed p50/p95 order.
`timing.json` and `ratios.json` contain the unrounded figures, with
all 9,000 raw timed frames in `native/`.

| Scene | Δ vs base | × vs base | Δ vs Metal | × vs Metal |
| --- | ---: | ---: | ---: | ---: |
| Animometer 20K | -1.097/-1.372 · -1.144/-1.372 | 0.733/0.693 · 0.762/0.732 | -3.257/-3.325 · -4.154/-4.348 | 0.481/0.483 · 0.469/0.463 |
| Attrib-256 | -0.002/+0.001 · -0.004/+0.013 | 0.960/1.022 · 0.985/1.046 | +0.014/+0.024 · +0.061/+0.021 | 1.436/1.731 · 1.299/1.076 |
| Aquarium 500 | -0.099/-0.116 · -0.112/-0.138 | 0.856/0.852 · 0.894/0.885 | +0.114/+0.155 · +0.112/+0.187 | 1.242/1.302 · 1.134/1.212 |
| Aquarium 20K | -0.967/-0.935 · -1.090/-0.829 | 0.931/0.935 · 0.937/0.954 | +0.047/+0.036 · -0.031/+0.111 | 1.004/1.003 · 0.998/1.006 |
| Dynamic Cubemap | -0.043/-0.045 · -0.047/-0.056 | 0.885/0.906 · 0.940/0.937 | +0.141/+0.213 · +0.263/+0.146 | 1.740/1.981 · 1.561/1.215 |
| Suzanne 3000 | -0.039/-0.035 · -0.026/-0.058 | 0.972/0.975 · 0.988/0.977 | -0.407/-0.410 · -0.719/-0.546 | 0.768/0.773 · 0.753/0.817 |
| Interactive Cubes | -0.550/-0.556 · -0.597/-0.611 | 0.800/0.805 · 0.823/0.827 | +0.341/+0.335 · +0.373/+0.388 | 1.183/1.171 · 1.155/1.154 |
| Shapes Four | -0.290/-0.274 · -0.334/-0.277 | 0.683/0.725 · 0.741/0.834 | -0.021/+0.002 · -0.032/+0.267 | 0.968/1.002 · 0.968/1.237 |

Attrib-256 versus ANGLE/Dawn was **-0.004/+0.003 · -0.002/-0.004 ms** at
**0.923/1.063 · 0.992/0.988×**. Aquarium 20K closed nearly all the CPU
median gap to Metal (0.047 ms remains). It was 0.031 ms faster at
completed p50, while Metal kept its lower completed p95. The largest
CPU median gains against base were Shapes Four (31.7%) and Animometer
(26.7%). Metal kept the lower CPU median in Aquarium 500, Dynamic
Cubemap, Interactive Cubes and Attrib-256.

## Batch efficiency

One warmed frame per scene was audited separately. A batched command
would formerly use one callback. Drain counts cover transport calls,
not direct barriers, release checkpoints, flushes, or GPU submissions.
All eight audited frames recorded zero length fallbacks.

| Scene | Commands/frame | Drains/frame | Bytes/frame |
| --- | ---: | ---: | ---: |
| Animometer 20K | 140,001 | 25 | 3,200,008 |
| Attrib-256 | 258 | 1 | 4,128 |
| Aquarium 500 | 3,958 | 199 | 119,064 |
| Aquarium 20K | 101,458 | 219 | 2,771,064 |
| Dynamic Cubemap | 1,224 | 110 | 65,064 |
| Suzanne 3000 | 7,864 | 4 | 440,336 |
| Interactive Cubes | 8,003 | 4 | 416,088 |
| Shapes Four | 1,708 | 1 | 63,672 |

## Verification

- `cargo fmt --all -- --check`, `cargo test --workspace --locked`,
  `node tools/rust.mjs abi`, `pnpm run doctor`, `pnpm check`, and
  `pnpm ci:check` passed. The portable suite ran 505 TypeScript and
  121 Rust tests. The ABI check linked only Rust, C++ and system
  libraries. `pnpm rust:test:wasm` passed 109 adapter tests against the
  existing Wasm build. No shared core or Wasm source changed.
- Both full Node Khronos WebGL1 CTS 1.0.4 inventories ran all 971 original
  files at revision `39443210f7f81db4773eb104facadfb85d05dfa4`.
  Both recorded 864 passes, 3 known failures and 104 platform-unavailable
  files, with no timeouts, unsupported files or harness errors. Per-file
  statuses and assertion counts match (232,663 passing and 33 failing
  assertions). The known failing files are
  `shader-with-double-underscore.html`, `shader-with-reserved-words.html`
  and `array-large-array-tests.html`. See `cts/`, `cts-base/` and
  `cts-comparison.json`.
- The native parity and retention probe passed. Geometry passed 165
  assertions across two Node policies and three Chrome routes.
  The RTT probe passed 332 exact cross-route assertions and recorded
  four Chrome Native observations. Chrome used the installed 158.0.8127.108
  channel. See `parity.json`, `geometry/results.json` and `rtt/results.json`.
  `binding.json` checks malformed input and missing, shared, resizable,
  detached and out-of-range slab handling on the pinned addon.
- All 44 base-vs-task RGBA pairs matched exactly (0 changed pixels,
  0 changed channels, maximum delta 0). These cover eight scenes ×
  raw/presented × auto/ordinary and six Cubemap faces × two policies.
  See `pixels/` and `pixel-comparison.json`. This is Refral-to-Refral
  pixel parity. ANGLE/Metal is a timing reference here.

Receipts and check logs are under `artifacts/node-dawn/task-184/`.
Reproduce with the locked Mini toolchain and pinned component and fixture
builds. Build both the task checkout and a detached `a1f1b86` checkout
with `pnpm native:build`. Run CTS from each worktree with its own output
directory. The benchmark command holds the GPU lock across all cells.

```sh
out=artifacts/node-dawn/task-184
python3 tools/native-gpu-lock.py packages/node/parity-probe.mjs "$out/parity.json"
python3 tools/native-gpu-lock.py packages/node/geometry-correctness.mjs "$out/geometry"
python3 tools/native-gpu-lock.py packages/node/rtt-correctness.mjs "$out/rtt"
pnpm native:cts --timeout-ms 10000 --hard-timeout-ms 90000 --allow-nonpass --output "$out/cts"
python3 tools/native-gpu-lock.py benchmarks/native-dawn/paired-command-batch.mjs "$BASE_WORKTREE" "$out"
```
