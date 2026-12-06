# Task 180 · Native binding measurements and three-backend release

Base `4d38a7d`. This task follows Tasks 174–179 and ADRs 016 and 017. The
public WebGL1 contract and existing pixel thresholds are unchanged. Read
the [specification map](../spec-map.md) for uniform input consumption, draw
ordering, program state, and original CTS identities.

## Scope and acceptance

1. Reproduce and bisect Aquarium 20K under the Mini GPU lock. Own native
   execution and verification changes in `native/dawn-host`, `crates/native`,
   and `packages/node`. Verify exact output between native draw policies or
   isolate any remaining rounding with repeat controls.
2. Measure guarded private V8 binding variants in `native/node-addon` and
   the shared facade leaves in `packages/webgl` if needed. Compare the base,
   candidate, and same-binary forced-slow controls. Record per-site counts
   and do not promote an unproved optimization.
3. Evaluate compiler-certified V+F execution on Interactive Cubes separately
   from default V-only execution. Review offset, fallback, and retirement
   coverage before considering promotion.
4. Audit build and load diagnostics, run portable and actual-Wasm checks,
   rerun Node originals and parity probes, and run all eight scenes and all
   supported routes in three rotating rounds of 30 warmup and 120 timed
   frames. Retain raw evidence under `artifacts/node-dawn/task-180/`.
5. Push `p/luchengxuan/native-fast-release` to a PR against `main`, verify
   `ci/required` for its current head, and leave it unmerged for review.

## Release decision

Aquarium 20K is byte-exact between the two Node policies again. The Metal
fallback restores the original draw boundaries for implicit-gradient
fragment programs. That correctness fix gives up Aquarium 20K's collapse,
so the release does **not** meet its Aquarium CPU goal. Node auto is faster
than both Chrome Refral cores on CPU median and completed median in the
other seven scenes. This is a qualified release report, not an assertion
of complete pixel, performance, or platform parity.

The Fast API build remains opt-in. It substantially improves Animometer
but does not clear the Aquarium timing gate. V+F remains independently
opt-in. It clearly improves Node Interactive Cubes, but has not been
selected or tested as an automatic cross-scene admission policy.

## Aquarium 20K root-cause receipt

At the frozen 1,024² pose, clean main reproduced **41 / 7 / 5** differing
pixels / pixels with an RGB delta above 2 / maximum RGBA delta. Both native
policies repeated their own original raw hashes. Auto vs each Chrome Refral
route was **44 / 7 / 5**. Ordinary vs each was **25 / 0 / 2**. The 41-pixel
delta is not A/A noise.

The diagnostic build retained the actual packed 192-byte rows, reflection,
fragment payload, dynamic bindings and shader executable. It switched each
physical chunk independently to ordinary encoding and also submitted the
storage executable with one instance per physical command, selecting the
same row through `firstInstance`. Draw indices below are one-based within
the audited frame.

| Selected storage work | Draws | Decoded delta vs ordinary |
| --- | --- | ---: |
| No instanced chunks | All ordinary | 0 / 0 / 0 |
| Chunks 1–15 | SmallFishA, 138 indices per fish | 0 / 0 / 0 |
| Chunk 16 | MediumFishA, draws 19,749–19,908, 456 indices per fish | 1 / 0 / 1 |
| Chunk 17 | MediumFishB, draws 19,909–20,068, 384 indices per fish | 40 / 7 / 5 |
| All 17 chunks, one instance per command with the same storage rows | Identical row order and F bindings | 1 / 0 / 1 |

The first affected chunk in draw order is 16. It changes raw pixel
`(824,534)` from `[11,20,26,255]` to `[12,20,26,255]`. Chunk 17 changes
`(640,359)` from `[107,105,117,255]` to `[108,105,117,255]`, the first
difference in bottom-left readback order. Chunks 16 and 17 both use storage
page 14, at V offsets 105,984 and 136,704. Splitting the instance commands
without changing that placement removes precisely the 40-pixel component.
Forcing constant level zero for **every** implicit sample in both diagnostic
arms removes both components. Applying that only to the cube sample,
disabling blend, replacing samples with explicit gradients, and strict
shader math did not restore parity. These controls localize the observed
failure to Metal draw grouping interacting with gradient-dependent sampling,
rather than wrong matrix bytes, storage stride, instance indices, fragment
row reuse or uniform-page flush. They do not isolate a proprietary driver
instruction or justify changing the shader's LOD semantics.

The shipped host leaves those fragment programs on the original ordinary
pipeline, with the original textures and LOD behavior. Animometer and
Suzanne retain V-only. Both the focused run and the fresh release output
record **0 / 0 / 0** for Node auto vs ordinary, including alpha, with raw
SHA-256 `0f36e0950609fc02ddaa0fb255b3e0b34e4b76f3d4ca549f393648e6db679aec`.
The old ordinary image has the same digest. Both Chrome Refral comparisons
still differ in 25 pixels, none above 2. That existing cross-host delta is
still reported by the strict comparison. No threshold was loosened. Raw
receipts are in `baseline-aquarium/`, `triage/`, `focus/` and `release/`.

## V8 Fast API and attribution

The binding experiment started from clean main, before the Aquarium
correctness fallback. It does not quantify a speedup from removing that
fallback. A1 and A2 use the same base binary. The candidate and forced-slow
arms use the same experimental binary and the same TypeScript bundle.
Per scene, two opposite-order rounds use fresh processes, 30 warmups and
120 timed frames per arm per round. Each audit frame is off-clock. CPU
includes the original fixture preparation, public facade, binding, Rust
validation/copy, Dawn encoding and explicit flush. Completed extends that
clock through the covering Dawn fence. Percentiles are pooled nearest-rank
milliseconds per frame.

The baseline V8 profile's top Aquarium self samples include TDL
`pseudoRandom` (1,333), Node's generic `invoke` (1,165), fixture
`render` (844), the `uniform3fv` leaf (576), `uniform1f` (393) and
`drawElements` (312). On Animometer the two native-facing `uniform1f`
call sites account for 1,219 samples. The macOS stack samples attribute
work under those leaves to V8 callback and receiver checks, the Rust
uniform validator and repeat draw FFI, and Dawn staging and submission.
The JS labels also cover time in native callees. These are separate
statistical profiles and not additive phase-latency estimates. Evidence
includes both `.cpuprofile` and native stack samples under `base/`.

The opt-in build uses only the signed private V8 methods. Both paths check
context, disposed state, shapes and normalized handles. Array data still
passes fixed, attached, non-shared backing checks before Rust consumes it.
The pinned V8 header has no `FastApiTypedArray` path. The candidate uses
local V8 values for spans and keeps the public wrapper, conversions and
Proxy identity unchanged. `uniform3f`, `bindBuffer` and `bindTexture`
remain on ordinary callbacks. Profiling did not justify a separate public
non-Proxy overlay.

Each cell is **CPU p50/p95 · completed p50/p95** (ms).
| Scene | A1 | A2 | Fast | Forced slow |
| --- | ---: | ---: | ---: | ---: |
| animometer | 5.353/5.397 · 6.046/6.138 | 5.338/5.406 · 6.007/6.098 | 4.309/4.473 · 5.014/5.169 | 5.489/5.613 · 6.191/6.334 |
| animometer-attrib-256 | 0.110/0.119 · 0.329/0.342 | 0.109/0.118 · 0.322/0.333 | 0.108/0.120 · 0.329/0.342 | 0.113/0.121 · 0.331/0.345 |
| aquarium | 0.858/0.940 · 1.246/1.424 | 0.874/0.953 · 1.263/1.394 | 0.833/0.989 · 1.221/1.499 | 0.853/0.930 · 1.246/1.337 |
| aquarium-20k | 10.414/10.670 · 13.246/13.978 | 10.367/10.627 · 13.142/14.082 | 9.576/17.705 · 12.362/20.985 | 10.417/10.687 · 13.266/13.980 |
| cubemap | 0.464/0.553 · 0.860/0.951 | 0.472/0.774 · 0.871/1.168 | 0.459/0.543 · 0.857/0.951 | 0.472/0.570 · 0.877/0.971 |
| suzanne-3000 | 1.855/1.905 · 2.926/3.007 | 1.867/1.916 · 2.926/3.004 | 1.856/1.918 · 2.938/2.992 | 1.874/1.922 · 2.945/3.017 |
| interactive-cubes | 3.503/3.649 · 4.232/4.431 | 3.535/3.712 · 4.284/4.445 | 3.447/3.607 · 4.186/4.364 | 3.541/3.684 · 4.275/4.458 |
| shapes-four | 1.157/1.259 · 1.565/1.984 | 1.156/1.252 · 1.547/1.914 | 1.159/1.245 · 1.540/1.924 | 1.168/1.272 · 1.564/1.897 |


The warmed audit counts below are fast/slow calls in the candidate. All
fast counts drop to zero with `--no-turbo-fast-api-calls`. For each
instrumented site, the forced-slow count is the sum of the two candidate
counts. Pixels are byte-exact between these two arms on all eight scenes,
with zero GL or Dawn errors in the scene audits. The separate parity probe
passes both arms with the same explicit GL error assertions, foreign
receiver/handle, reentrant conversion, retention and device-loss checks.

| Scene | `1f` | `1i` | `3fv` | `4fv` | `mat3` | `mat4` | `drawArrays` | `drawElements` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Animometer | 120000/0 | — | — | — | — | — | 20000/0 | — |
| Attrib-256 | 0/1 | — | — | — | — | — | 256/0 | — |
| Aquarium 500 | 1221/0 | 0/84 | 1042/0 | 0/157 | — | 0/280 | — | 610/0 |
| Aquarium 20K | 40221/0 | 0/84 | 40042/0 | 0/157 | — | 0/280 | — | 20110/0 |
| Cubemap | 0/56 | 0/8 | 0/28 | 0/196 | — | 0/543 | — | 0/176 |
| Suzanne 3000 | — | — | — | — | 0/2621 | 0/2621 | — | 2621/0 |
| Interactive Cubes | — | — | — | — | 0/2000 | 0/2000 | — | 2000/0 |
| Shapes Four | — | — | — | — | 0/60 | 0/366 | 281/0 | 88/0 |

Animometer gains about **20%** at the CPU median vs the A/A controls and
about **22%** vs forced slow. Aquarium 20K gains about **8%** at the
median before the draw-boundary fix, but p95 rises to 17.705 ms and the
median does not reach either Chrome Refral control. The colder matrix
sites did not produce a fast hit in these audited poses. The rest do not
establish a general win beyond A/A variation. No Fast API overlay is
enabled by default. Samples, counters and errors are in `fast/crossover/`
and `fast/parity*.json`.

## V+F opt-in evaluation

Node `runPolicy: 'two-stage'` builds the independently certified executable,
checks device limits and async pipeline readiness, and owns both uniform
rows past CPU ingress. The host stages a maximum of 256 KiB of CPU row data,
uses an at-most-16-page GPU storage pool and replays only the suffix that
did not commit. The native bridge avoids an execution barrier for the three
normalized scalar float vector setters. They cannot update sampler bindings,
and Rust's fragment version still rejects V-only repeat on an F write.
Neither the common Rust core nor the compiler changed.

The frozen Interactive Cubes pose has 2,000 logical draws and 24,000
triangles. On the same default addon, the experiment changes 2,000 ordinary
draws to **3 physical draws** (962 / 962 / 76 instances) and preserves raw
and presented RGBA byte for byte. The two-stage frame writes 544,512 bytes
of storage and submits once. Three opposite-order rounds per arm, 30
warmups and 120 timed frames each, give the following pooled results.

| Policy | CPU p50/p95 (ms) | Completed p50/p95 (ms) |
| --- | ---: | ---: |
| Ordinary | 3.494 / 3.635 | 4.220 / 4.390 |
| V+F | 2.768 / 2.968 | 3.270 / 3.469 |

The CPU median falls **21%**, with a win in every paired round. Keep opt-in
pending a full forced-V+F guard crossover and an automatic policy review.
The scorecard below uses the shipping policy, not V+F.

The varying-F probe compares exact pixels and an explicit expected color
across two partially filled chunks with nonzero second V and F offsets.
Admission denied by a device limit or Dawn pipeline validation draws all
88 rows ordinarily. Storage exhaustion after 130,944 fused rows replays
the final 1,056 rows with both saved stages. A separate instrumented addon
injects a real Dawn scoped OOM during bind-group creation on the second
chunk. The first 37 rows remain committed, the remaining 51 replay, and
pixels and GL errors match the control. Forced Dawn device loss with a
staged chunk takes the loss path, never a replay on the dead device.
Post-fence retirement counters are zero. Two stress-and-disposal cycles
return to the same device-level upload pool (two buffers, 8 MiB, zero
textures), not the pre-warm zero allocation state. See `two-stage/`,
`two-stage-probe.log` and `oom/`.

## Eight-scene hardware scorecard

Apple M6 Metal, macOS 27.2.1 (26B131), installed Chrome 158.0.8127.108 with
isolated profiles, Node 24.14.0, V8 13.6.233.17-node.41, Node ABI 137, Rust
1.94.1 and native ABI 5. Chromium `77a6c69`, Dawn `922930e`, ANGLE
`d1c0f87`. Build and fixture fingerprints and linked dylibs are in
`release/environment.json`. The compiler and semantic Wasm were unchanged.
The release command ran under `tools/native-gpu-lock.py` with three rotating
rounds of 30 warmup and 120 timed frames. The five routes have six cells per
scene because Node Rust/Dawn has two policies. The 44 valid cells each have
360 observations, for 15,840 timed frames.

Timing is **CPU p50/p95 · completed p50/p95**, in ms per frame. CPU covers
fixture simulation, normalized input preparation/copy, host staging,
encoding and explicit flush. It excludes pixel capture, audit counters and
rAF wait. Completion includes a covering Dawn fence, Chrome WebGPU submitted
work, or Chrome native `gl.finish`, per route. Native `gl.finish` can
return in the same clock quantum as flush. This is not equivalent hardware
timestamp or display latency, so the scorecard does not claim GPU time or
FPS. Observed clock steps ranged from approximately 0.00004 ms in Node to
0.010 ms in Chrome. The two latency verdict signs compare CPU and completed
**medians** with Chrome Refral JS in that row. `−` is lower and `+` higher.
These are observed directions, not a significance test.
### Hardware latency

| Scene | Node auto | Node ordinary | Chrome JS | Chrome Wasm | Chrome WebGL | Node ANGLE |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| animometer | 5.420/5.474 · 6.110/6.186 (−−) | 9.156/9.521 · 11.158/11.718 (++) | 6.000/6.310 · 6.805/7.110 (ref) | 6.080/6.345 · 6.900/7.175 (++) | 2.925/3.390 · 2.925/3.390 (−−) | 85.729/86.896 · 91.322/92.520 (++) |
| animometer-attrib-256 | 0.112/0.119 · 0.335/0.346 (−−) | 0.112/0.119 · 0.335/0.348 (−−) | 0.555/0.670 · 1.820/2.120 (ref) | 0.800/0.980 · 2.060/2.420 (++) | 0.070/0.100 · 0.075/0.105 (−−) | 0.048/0.054 · 0.257/0.294 (−−) |
| aquarium | 0.868/0.957 · 1.258/1.392 (−−) | 0.866/0.948 · 1.255/1.462 (−−) | 3.345/4.265 · 6.105/7.335 (ref) | 3.630/4.470 · 6.270/7.345 (++) | 1.440/1.635 · 1.445/1.645 (−−) | — |
| aquarium-20k | 15.581/17.065 · 19.154/22.132 (++) | 15.756/16.219 · 19.191/20.672 (++) | 7.225/7.445 · 11.230/11.465 (ref) | 7.945/8.300 · 11.965/12.340 (++) | 3.715/3.965 · 3.715/3.965 (−−) | — |
| cubemap | 0.465/0.551 · 0.854/0.939 (−−) | 0.469/0.552 · 0.851/0.948 (−−) | 2.600/3.585 · 4.925/6.165 (ref) | 2.810/3.860 · 5.025/6.415 (++) | 0.605/0.805 · 0.610/0.810 (−−) | — |
| suzanne-3000 | 1.847/1.910 · 2.919/2.983 (−−) | 2.538/2.598 · 3.749/3.846 (−−) | 5.200/6.025 · 8.455/9.315 (ref) | 5.385/5.950 · 8.595/9.215 (++) | 4.900/5.835 · 4.905/5.845 (−−) | 11.487/11.833 · 13.979/15.252 (++) |
| interactive-cubes | 3.505/3.655 · 4.244/4.407 (−−) | 3.510/3.674 · 4.263/4.448 (−−) | 4.560/5.100 · 6.925/7.690 (ref) | 4.945/5.680 · 6.995/8.030 (++) | 5.065/5.685 · 5.075/5.700 (+−) | 9.798/10.023 · 10.876/11.212 (++) |
| shapes-four | 1.151/1.256 · 1.533/1.894 (−−) | 1.147/1.283 · 1.538/1.926 (−−) | 3.670/4.385 · 6.015/7.020 (ref) | 3.515/4.325 · 5.880/6.940 (−−) | 2.035/2.375 · 2.050/2.405 (−−) | — |

### Draw collapse and raw pixels

| Scene | Node auto | Node ordinary | Chrome JS | Chrome Wasm | Chrome WebGL | Node ANGLE |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| animometer | 4/20000 (ref) | 20000/0 (3/0/1) | 4/19999 (exact) | 30/20000 (exact) | 20000/— (3/0/1) | 20000/— (3/0/1) |
| animometer-attrib-256 | 256/0 (ref) | 256/0 (exact) | 256/0 (exact) | 256/0 (exact) | 256/— (exact) | 256/— (exact) |
| aquarium | 610/0 (ref) | 610/0 (exact) | 610/0 (exact) | 610/0 (exact) | 610/— (diff) | — |
| aquarium-20k | 20110/0 (ref) | 20110/0 (exact) | 215/19912 (25/0/2) | 155/19996 (25/0/2) | 20110/— (diff) | — |
| cubemap | 176/0 (ref) | 176/0 (exact) | 176/0 (exact) | 176/0 (exact) | 176/— (diff) | — |
| suzanne-3000 | 2/2621 (ref) | 2621/0 (exact) | 3/2620 (exact) | 5/2621 (exact) | 2621/— (exact) | 2621/— (diff) |
| interactive-cubes | 2000/0 (ref) | 2000/0 (exact) | 2000/0 (exact) | 2000/0 (exact) | 2000/— (exact) | 2000/— (diff) |
| shapes-four | 369/0 (ref) | 369/0 (exact) | 369/0 (exact) | 369/0 (exact) | 369/— (tol) | — |


Draw cells are **physical scene draws / fused logical rows**, on the audited
warm frame. A dash after the slash means the comparator exposes API draw
count only, so internal driver collapse is not measured. Raw pixel status
in parentheses compares to Node auto. `exact` is byte-for-byte, `tol` is
the unchanged native ratio rule, `diff` is an independent-renderer
difference, and numeric triples retain the strict decoded counts. Cubemap
face and presentation comparisons are preserved separately in
`release/face-pixels.json` and `release/pixels.json`.

The four missing ANGLE/Dawn cells were attempted. The two Aquarium cells
hit the previously recorded multilayer cube-view validation error. Cubemap
hits the pinned ANGLE control's skybox vertex-buffer error. Shapes Four has
no `EXT_sRGB` on that route. Suzanne and Interactive Cubes complete on
ANGLE/Dawn but are not pixel-equivalent (independent culling differences
from Task 178). The full release invocation exits 1 for the three invalid
control audits and the existing strict Node-vs-Chrome Refral Aquarium
delta. All 44 eligible timing cells completed, and there were no Node
Rust/Dawn GL or Dawn errors. See `release/failures.json`,
`release/unavailable-controls.json` and `release.status`.

## Semantics, originals and packaging

The full pinned Khronos WebGL 1.0.4 inventory
(`39443210f7f81db4773eb104facadfb85d05dfa4`) ran unchanged via
`pnpm native:cts`. Node Rust/Dawn matches Task 179: **864 pass, 3 fail,
104 platform-unavailable**, zero unsupported, timeout or harness error.
It records 232,663 passing and 33 failing assertions. The three failing
originals remain IDs 332, 371 and 856 (double-underscore GLSL, reserved-word
GLSL, and oversized Node typed arrays). The platform-disposition ledger
is separate from assertion failures. Buffers, uniforms, programs,
framebuffers, readPixels and extension originals were included. The
historical Chrome Refral JS and Rust/Wasm inventory is 965 pass, four fail,
one timeout and one harness error per route. Task 179's focused Chrome
controls and the [extension regression](../validation/webgl1-extensions.md)
give their dated evidence. This task does not relabel those counts as a fresh
full browser CTS run.

The native parity probe confirms 14 enabled extensions, wrapper and GL
error semantics, reentry, resource retention, and simulated and real Dawn
loss/recovery. The 58 support entries and their portable validation are
unchanged. The full native GPU correctness command ran as part of the scene
campaign. Rust formatting, native unit tests (20), the stdlib-only C++/Rust
ABI check, doctor, `pnpm check` (491 JS unit tests plus tooling and Rust),
`pnpm ci:check` and actual-Wasm adapter tests (109) passed. Doctor notes the
optional pinned Emscripten checkout is absent in this worktree. No compiler
rebuild was required.

The native build checks the platform, exact Node/V8 ABI tuple, pinned
source revisions, headers and dylibs before linking. The Node package can
still be imported without an addon. Preparation reports the resolved file
and the loader's actual dependency error. A fresh worktree build and
Apple M6 smoke passed, as did diagnostic probes for a nonexistent addon,
an injected missing Dawn dylib, and a nonexistent Chromium checkout.
The optional header provenance is in [THIRD_PARTY.md](../../THIRD_PARTY.md).
The portable Linux CI configuration neither fetches that header nor links
the addon or Dawn.

## Reproduce and review

All raw evidence is in ignored `artifacts/node-dawn/task-180/`. Use the
locked Mini toolchain and the pinned Chromium components.

```sh
pnpm native:build
pnpm native:verify --scenes animometer,animometer-attrib-256,aquarium,aquarium-20k,cubemap,suzanne-3000,interactive-cubes,shapes-four --routes rust-dawn,angle-dawn --measure --output artifacts/node-dawn/task-180/release
pnpm native:cts --timeout-ms 10000 --hard-timeout-ms 90000 --allow-nonpass --output artifacts/node-dawn/task-180/cts
python3 tools/native-gpu-lock.py packages/node/parity-probe.mjs artifacts/node-dawn/task-180/parity.json
python3 tools/native-gpu-lock.py packages/node/two-stage-probe.mjs
```

For the binding crossover, preserve the separate clean-main and
`REFRAL_V8_FAST_API=1` addon builds and run
`packages/node/binding-verify.mjs --baseline <base.node> --candidate <fast.node> --output <artifact-directory>`
through the same GPU lock. Keep their compiler, bundle, fixtures, Node and
Dawn pins identical. The branch is for coordinator review and rebase-merge.
