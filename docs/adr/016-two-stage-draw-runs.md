# ADR 016 — Compiler-certified two-stage draw runs

Status: Proposed. See [Task 174](../tasks/174-two-stage-draw-runs.md) for correctness, measured policy selection, and rollout.

The compiler may attach an optional two-stage executable to an immutable WebGL1 link artifact. It has its own positive and negative memoization, independent of the V-only executable. It carries both WGSL modules and entry points, packed row strides, and the required interstage location, variable and legacy component bounds. It changes neither the installed program nor compile/link status, queries, or diagnostics.

Both default uniform blocks must have the same WGSL physical value bytes, leaf offsets and array/matrix strides as linked reflection, with exact rounded storage-array element strides. The proof follows the selected stage interfaces and allowed call graphs. The fragment subset excludes discard, depth/sample-mask outputs, derivatives and implicit LOD, unknown builtins, and resource side effects. Function pointers may refer only to explicitly typed mutable locals and may be dereferenced through proved fields and bounds or forwarded to another proved helper. They may not escape. A wrapper sets a private row before calling the selected function once and carries it between stages as a flat u32 in a free user location. Alternate point entry interfaces do not participate in that choice. Async module diagnostics, explicit pipeline validation and device generation checks are still required. See the [WGSL layout and uniformity rules](https://www.w3.org/TR/WGSL/#memory-layout) and [WebGPU interstage validation](https://www.w3.org/TR/webgpu/#abstract-opdef-validating-inter-stage-interfaces).

BrowserHost decides after receiving validated, ordered draws. It prefers V-only for unchanged F, and can promote a structural streak with varying F. Pending or rejected work remains ordinary. State, target, geometry, resource versions and ordering barriers are shared with ordinary execution. The first row used to resolve state is already encoded. Two packed, aligned static bindings use one shared 256 KiB slab and the existing bounded GPU pool. The host owns pending V and F bytes and cannot retain core reply views as queued rows. Finalization encodes a committed chunk with first instance zero or replays only its unresolved rows with their own V and F bytes. CPU input consumption, WebGPU queue writes/submission, and completion remain separate. Storage ranges can be reused after queue submission orders reads before later writes. Removed pages are destroyed only through existing retirement or loss handling.

[ADR 015](015-validated-rust-draw-runs.md) is unchanged. A kind-6 reply contains V-only rows against identical F. It can qualify for V-only admission independently of the preceding submission's draw count. Two-stage execution on Rust consumes ordinary snapshots and does not require a wire change. Lowering the JS window, bypassing the window for validated bulk, and enabling automatic V+F have independent economic gates.

[Task 187](../tasks/187-three-backend-policy-parity.md) exposes the same
`auto`, `ordinary`, `two-stage` and `auto-two-stage` choices in
BrowserHost and DawnHost. Only `auto-two-stage` requires changing
fragment bytes before requesting a V+F pipeline. The default remains
V-only when admitted. The compiler classifies derivative and implicit
sampling calls in finalized fragment WGSL. Both hosts use the linked
flag to retain ordinary draw boundaries for those shaders by default.
[Task 188](../tasks/188-implicit-gradient-run-switch.md) adds
`allowImplicitGradientDrawRuns: true` to relax that host veto in exchange
for possible driver-level derivative or implicit-LOD rounding differences.
It leaves `ordinary`, missing metadata, and all certificate and readiness
checks intact. It does not extend the compiler's V+F proof. The distinction
is physical draw admission, not a GLSL or WebGL validation rule.

[Task 193](../tasks/193-first-instance-and-vf-fastpath.md) additionally
provides a V-only opt-in execution mode with one physical draw per
storage row. Both `allowImplicitGradientDrawRuns` and
`separateImplicitGradientDrawRuns` must be true. The row-index builtin
uses increasing first-instance values within each chunk, and the
fragment shader and draw boundaries otherwise stay unchanged. The
separate mode neither promotes to V+F nor affects gradient-free runs.
The Metal pixel gate found a one-channel difference in Aquarium 20K
even without fusion, so this mode does not relax default admission.
