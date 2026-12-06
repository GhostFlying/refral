# ADR 017 · Node native Rust/Dawn execution

Status: proposed for [Task 175](../tasks/175-native-dawn-foundation.md).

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
as exact u64 values. For this slice, buffer uploads change owned Rust storage and
the executor resolves the exact borrowed bytes on the first use of each packed
geometry version. Image and offscreen resource publication are subsequent ABI
extensions. The bridge can be built and tested without Dawn, Node or Chromium.

The C++ executor owns concrete Dawn handles, render targets, encoding, GPU
upload staging, submission and completion. It must consume each borrowed plan
before returning. Deferred resources and uniform rows are executor-owned. Short
compatible ordered runs may use a separately compiler-certified vertex-storage
variant. Readiness or admission failure leaves ordinary execution authoritative.
The fragment executable and row stay shared. Completion and caller-input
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
