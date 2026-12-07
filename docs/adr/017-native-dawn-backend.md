# ADR 017 · Node native Rust/Dawn execution

Status: accepted and implemented incrementally in Tasks 175–179.

## Decision

Node Rust/Dawn is a third explicit route, with no third WebGL semantic core.
A Node-specific asynchronous preparation step resolves the compiler Wasm and
native addon. Synchronous context acquisition then reuses the shared TypeScript
WebGL facade, including WebIDL conversion, object wrappers, and destination
packing. Browser factories keep their existing device and core selection.
Route metadata identifies `node-rust-dawn` independently of semantic core kind
`rust`.

The existing compiler registry owns ESSL translation, diagnostics, reflected
layouts and WGSL. Rust owns GL validation, object identity, storage and content
versions, executable selection and draw order. The native bridge holds an opaque
context and publishes borrowed, explicit C records through a versioned executor
vtable. Neither the Wasm command FIFO nor a serialized JavaScript object crosses
this path. Native uses the same Rust ContextCore and compares buffer versions
as exact u64 values. Buffer uploads change owned Rust storage and
the executor resolves the exact borrowed bytes on the first use of each packed
geometry version. The bridge can be built and tested without Dawn, Node or
Chromium.

The C++ executor owns concrete Dawn handles, render targets, encoding, GPU
upload staging, submission and completion. It must consume each borrowed plan
before returning. Deferred resources and uniform rows are executor-owned. Short
compatible ordered runs may use a separately compiler-certified vertex-storage
variant. Readiness or admission failure leaves ordinary execution authoritative.
The fragment executable and row stay shared on that V-only path.
[ADR 016](016-two-stage-draw-runs.md) describes optional V+F execution
and the policies and fragment admission guard shared with BrowserHost.
Completion and caller-input
consumption are separate from submission. Synchronous pixel reads wait for a
covering copy and expose bottom-left rows to the facade.

The binding uses ordinary guarded V8 callbacks and per-environment cleanup.
Fixed setters pass numeric context/slot/generation fields after the facade has
checked the wrapper brand and normalized its value. The callbacks do not execute
JS property access while Rust holds a borrowed plan. No public V8 Fast API
overlay is installed. Task 138 stays buildable as a historical
closed-fixture comparator. Dynamic ANGLE/Dawn is a distinct verification route
with its own GLES compiler and state, not a fallback. Native builds are explicit
local commands against pinned components. Portable required CI imports no addon
and links no Dawn SDK.

## Initial scope

Task 175 starts with the default framebuffer and shader/program, buffer,
uniform, draw, clear and readback paths required for the two frozen Animometer
scenes. Unsupported valid features remain explicit. The task report distinguishes
verified behavior, unavailable evidence, and later compatibility work.

## Textured execution boundary

[Task 176](../tasks/176-native-textures-aquarium.md) extends the private
executor to ABI version 2. Draws carry split vertex and fragment uniform
spans, exact index metadata, raster state, and an ordered list of sampled
images and sampler parameters. Each image is identified by its context-owned
handle, face, level, storage generation and content version. An empty image
list identifies an incomplete 2D or cube sampler. The bridge can omit repeated
sampled descriptors only while the same core signature and preceding accepted
plan remain valid. Fragment adjacency is a reuse hint and does not revoke the
availability of the borrowed fragment bytes.

A platform image adapter can supply decoded, straight RGBA8 rows to the
shared facade. Node's PNG and JPEG sources are top-left and retain their
platform brand and origin checks. The Rust core consumes pixel spans within
the upload call and produces owned normalized pixels. In particular, it
applies WebGL unpack flags once, uses typed-view alignment only where required,
and does not borrow a live JavaScript view for GPU submission. Browser DOM
extraction remains on its own platform path.

The executor synchronously receives typed resource records for definitions,
subupdates, mip reads and writes, copies, and retirement. Their borrowed spans
exist only during publication. Earlier accepted work observes the previous
concrete image or geometry version, retained through its covering fence.
Preceding records publish before their draw or clear. Subsequent resource
versions publish after successful acceptance. A failure during already
committed resource publication loses the context instead of allowing logical
and concrete storage to diverge. WebGPU limits and float32 filterability enter
through context options and capability checks. Renderbuffer retirement and
texture write records provide the boundary for the subsequent offscreen pass
task. This task does not expose user framebuffer attachments on Node.

Native Rust recording tests validate the ordered contract without a GPU.
Required CI additionally links a standard-library-only C++ ABI checker
against the Rust static library. It compares version, size, alignment, and
field offsets without loading Node's addon or linking Dawn.

## Ordered offscreen targets

[Task 177](../tasks/177-native-rtt-cubemap.md) advances the private boundary to
ABI 3. A draw, clear, copy or read identifies its target by exact texture
image or color renderbuffer generation, with a separate depth/stencil storage
generation. The host resolves lazily allocated renderbuffers and attachment
views, keeping each cube face and mip level a canonical image under ADR 009.
A write advances that image in place. Copies and sampled-chain updates are
encoded after the source pass on the same encoder. Texture replacement, cache
invalidation, and final attachment release keep prior GPU references alive
through a covering fence.

Each successful clear or ordinary draw publishes its ordered writes after
host acceptance. A rejected clear rolls back the core's speculative write,
and a rejected draw never advances the version. Failure publishing committed
resource changes loses the context. A read plan carries clipped bounds and
the destination layout. Dawn synchronously returns the compact rectangle,
and the shared facade scatters rows without overwriting padding or clipped
pixels. The browser resource and readback protocols are unchanged.

## Vertex streams and shader capabilities

[Task 178](../tasks/178-native-three-scenes.md) advances the private native
ABI to version 4 for the normalized mat3 upload. Draw-plan layouts are
unchanged. VAOs, generic attributes, shader-extension enablement and primitive
validation reuse the Rust core. The shared facade checks the actual compiler
extension mask and the host's enabled float32 filtering feature.

Dawn uses the compiler's point entry points with per-instance packed
attributes. It gathers indexed points in element order and expands line
loops and triangle fans in bounded 8,192-primitive batches. The borrowed
plan remains valid through encoding all its batches. Converted streams
are keyed by exact buffer version, and indexed point streams also depend
on the exact element version and range. Covering prefixes and batch
buffers stay in a bounded executor cache and retire through the covering
fence. Only compiler-certified vertex-only triangle runs enter the
default fusion path.

## WebGL1 extensions, canvas snapshots and recovery

[Task 179](../tasks/179-native-webgl1-parity-cts.md) advances the private
ABI to 5. An ordered raster record includes the signed depth bias clamp.
Dawn requests depth-clip-control and float32-filterable only on adapters
that support them and reports what the device enabled. The Rust core retains
per-generation GL extension enablement. Shader translation queries resolve a
logical artifact through the existing compiler registry.

A default-target read does not modify framebuffer bindings. Node canvas
sources snapshot synchronously and normalize the canvas alpha representation
before applying the caller's unpack flags. Changing canvas dimensions
retires the previous default target through its covering fence. The GL
viewport and resource bindings remain in the core.

Loss releases the execution host while leaving the lost Rust generation
queryable. Simulated loss preserves the device and restores only with the
ratified extension sequence. A canceled native Dawn loss can recover by
constructing a new device and a fresh semantic generation. Device generations
remain individually observable by contexts from different Node factories.
The public context wrapper survives restoration. Browser device-loss policy
is unchanged.

## Task 180 release decisions

The public facade remains unchanged. An experimental build can install V8
`CFunction` callbacks on the private, receiver-signed native methods. The
estimated win is workload-specific and the build is opt-in. Node 24.14.0,
ABI 137 and V8 `13.6.233.17-node.41` are pinned. The Fast API header pin and
license are in [Third-party provenance](../../THIRD_PARTY.md). Neither Dawn nor
V8 links into the portable Rust and C++ ABI checks.

The default native Metal policy preserves physical draw boundaries for fragment
programs that may use implicit texture gradients. The V-only compiler proof
does not cover these fragment operations. Task 180's Aquarium captures
exclude uniform row addressing as the cause of the material pixel deltas.
The fallback leaves the ordinary shader, GL state and thresholds unchanged.
[Task 188](../tasks/188-implicit-gradient-run-switch.md) makes that veto
explicitly opt-out via `allowImplicitGradientDrawRuns: true` on
`prepareNodeContextFactory`, matching BrowserHost. The option stays in the
addon and Dawn host, outside the Rust C ABI. `runPolicy: 'ordinary'`
still prevents all fusion.

`runPolicy: 'two-stage'` selects the optional independent V+F executable
certified by the shared compiler. The executor holds a bounded owned slab,
validates the optional pipeline, and uses aligned V and F ranges in a shared
storage page. Unencoded rows have both original uniform stages available
for ordinary replay. Core semantics and the native ABI version are unchanged.

## Task 183 range and geometry references

Native ABI 6 gives the repeat callback the current array range, a borrowed
vertex row and a vertex-change flag. The most recent accepted full plan
supplies the remaining state. Indexed repeats retain identical operands.
Executors may decline without consuming a draw. The ordinary callback then
receives a full plan, including live source bytes even when the geometry
adjacency hint is set. The hint does not certify the size of a packed GPU
buffer. Native ABI layout verification still uses only Rust and C++.
Measurements and limitations are in the [Task 180 report](../tasks/180-native-fast-bindings-release.md).

## Task 184 native command transport

Native ABI 7 adds a Node-only FIFO of normalized commands. One fixed,
non-shared ArrayBuffer per context is bound to the addon, then drained by
byte length. Rust borrows that prefix synchronously and invokes the same
core and executor paths as direct calls. A drain consumes the command bytes
without submitting or waiting for GPU work. The facade drains before every
direct native call and before changing the default target. The executor
vtable layout and browser Wasm protocol are unchanged. See
[Task 184](../tasks/184-native-command-batch.md) for the wire and evidence.

## Task 185 stage-local native uniforms

The native host can move the pinned ANGLE fragment uniform declaration
to slot 3 while leaving it in uniform address space. Its ordinary and
V-only pipelines then share a fragment layout separate from slot 0.
Unrecognized shader output keeps the combined layout. The certified
two-stage executable still uses two storage bindings in slot 0. The
Node FIFO adds state records without changing the executor layout.

Default `auto` remains V-only. `auto-two-stage` opts into requesting
the certified two-stage pipeline after observing a compatible changing
fragment row. [Task 185](../tasks/185-batch-split-vf-auto.md) records the
timing guard, correctness checks and decision.

## Task 189 compact local scalar record

Native ABI 8 adds opcode 40, a 16-byte little-endian `uniform1f`
record containing the opcode, location slot, location generation and
the normalized f32 value. Two zero location words represent null.
The decoder supplies the receiver's context ID. A foreign location
keeps the full owner in opcode 1 and takes the same ordered validation
path as before. The Node bundle checks the ABI version before using the
new opcode. No C layout, link dependency or Wasm ABI changes. See
[Task 189](../tasks/189-facade-flatten-and-vf-gate.md).
