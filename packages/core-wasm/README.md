# Rust semantic core adapter

`createRustBufferCore(options, wasmURL?)` implements the shared Buffer contract with an independent Rust/Wasm instance per context. Its default module URL is `/artifacts/core-wasm/refral_core.wasm`; run `pnpm rust:build` before browser verification.

The `refral-core` crate owns the semantic state and native unit tests. `refral-wasm` exports a private version 7 `rf_*` ABI. The standalone Buffer adapter validates exports and ABI version before initialization, shares only the compiled module across contexts, and copies inspection output into owned JavaScript bytes. Prepared drawing factories use one Wasm instance with context-specific Rust state and transport storage as described in [ADR 014](../../docs/adr/014-prepared-wasm-contexts.md).

An upload calls a prepare export, copies its exact view into Rust-owned staging memory, then calls `rf_upload_commit` synchronously. The core validates metadata before staging allocation and validates again when consuming the staged bytes. No export accepts an arbitrary input pointer. Staging and core storage currently each copy the input; measurement must include both copies. Arena views are recreated after prepare/inspection so Wasm memory growth cannot leave the adapter using a detached view. Snapshot storage remains valid independently of later uploads and deletion.

The output of Cargo package `refral-wasm` is `target/wasm32-unknown-unknown/release/refral_wasm.wasm`. The repository build entry copies it to the default URL. The public context uses createRustDrawingCore with one instance for Buffer, shader/program, uniform, vertex and default-framebuffer drawing state. Valid operations beyond the declared profile report explicit diagnostics. The Buffer-only helper remains available for direct contract verification.

Run `pnpm --filter @refral/core-wasm test:wasm` after building to execute the adapter against the actual binary. These CPU tests use a fetch stub serving the compiled bytes; they instantiate real Wasm exports. They run separately from the fast unit suite and require a built artifact. The shared browser Buffer suite also exercises this adapter in Chrome.

## Private ABI version 7

The module exports `memory` and the following functions, with no host imports. Integer arguments/results are Wasm i32 values interpreted as unsigned by Rust; sizes, offsets, host budget, query results, and semantic versions crossing as floating values are f64. The adapter verifies every required function and `rf_abi_version() === 7`.

| Export | Arguments and result |
| --- | --- |
| `rf_abi_version` | No arguments; returns `7`. |
| `rf_init` | `(context_id: u32, max_buffer_bytes: f64) -> u32`; one for successful initialization, zero for invalid options. Context ID must be positive; budget is a nonnegative safe integer. |
| `rf_create_buffer` | Returns the new slot, or zero. |
| `rf_result_generation` | Returns the generation associated with the latest successful create/binding-query result, or zero. |
| `rf_bind_buffer` | `(target, context_id, slot, generation)`; records GL validation errors. |
| `rf_buffer_data_size` | `(target: u32, size: f64, usage: u32)`; validates and allocates zeroed storage. |
| `rf_buffer_data_null` | `(target, usage)`; validates the null allocation call and records its GL error. |
| `rf_buffer_data_prepare` | `(target: u32, byte_length: f64, usage: u32) -> u32`; validates metadata and prepares an input arena. |
| `rf_buffer_sub_data_prepare` | `(target: u32, offset: f64, byte_length: f64) -> u32`; validates the destination range and prepares an input arena. |
| `rf_input_pointer`, `rf_input_length` | Return the current Rust-owned input range. Pointer is usable only after a successful prepare, before another allocation or commit. |
| `rf_upload_commit` | Synchronously consumes the prepared input into semantic storage; without preparation records INVALID_OPERATION. |
| `rf_get_buffer_parameter` | `(target, parameter) -> f64`; size/usage or `-1` for the contract's null result. |
| `rf_get_binding` | `(parameter) -> u32`; slot or zero, followed immediately by `rf_result_generation`. |
| `rf_delete_buffer` | `(context_id, slot, generation)`; clears live bindings and releases semantic storage. |
| `rf_is_buffer` | `(context_id, slot, generation) -> u32`; one/zero, preserving GL errors. |
| `rf_get_error` | Returns and consumes the next GL error flag. |
| `rf_mark_lost` | Returns one for the first transition, zero thereafter. |
| `rf_is_context_lost` | Returns one/zero. |
| `rf_inspect_buffer` | `(context_id, slot, generation) -> u32`; copies an owned Rust snapshot and returns one, or clears the snapshot and returns zero for an invalid handle. |
| `rf_draw_buffer_pointer` | Resolve a draw Buffer handle, storage generation, content version and byte length to its current Rust-owned bytes. A mismatch returns zero. |
| `rf_snapshot_pointer`, `rf_snapshot_length`, `rf_snapshot_usage` | Return the current snapshot's byte range and usage. |
| `rf_snapshot_storage_generation`, `rf_snapshot_content_version` | Return exact safe-integer versions as f64. |
| `rf_dispose` | Marks loss and releases buffers, slots, staging, and snapshot allocations. Repeated calls are harmless. |

The nullable handle is exactly `(0, 0, 0)`; other tuples are nonnull and undergo context, slot, and generation validation. JavaScript validates handle fields before passing them through i32 conversion, so malformed fields cannot wrap onto a live object. No function accepts a host-selected pointer. Prepare returns zero when semantic validation or allocation fails, leaving existing storage and bindings intact. Only a successful prepare may be followed by writing `rf_input_length()` bytes and committing. Input staging is private implementation memory and may be reused by the next prepare. Output snapshot bytes remain Rust-owned until the next inspection or disposal; the adapter copies them before returning.

The full host budget is retained even when it exceeds the Wasm32 address range. Such contexts still initialize; impossible or failed Wasm allocations report OUT_OF_MEMORY. Host GPU limits are a ceiling rather than a promise that CPU staging allocations will succeed.

## Drawing ABI and ownership

`prepareRustModule(wasmURL?)` caches the compiled module. `createRustDrawingCore(options, services, wasmURL?)` initializes an independent context asynchronously. The harness can call `createRustDrawingCoreFromModule` synchronously after its device/compiler preparation. Every required export and the version are checked before initialization.

`rf_command_prepare(metadata_length, binary_length)` reserves owned command arenas. The adapter writes the exact metadata and binary bytes through `rf_command_pointer` and `rf_command_binary_pointer`, then commits with `rf_command_commit`. Metadata is capped at 16 MiB. Binary arena lengths are validated against Wasm32 bounds and allocation availability. The binding validates every descriptor range before reading. No command accepts an arbitrary caller pointer.

`rf_reply_pointer`/`rf_reply_length` expose metadata, and `rf_reply_binary_pointer`/`rf_reply_binary_length` expose binary data. The adapter copies the binary reply before another operation can allocate or overwrite its storage. Numeric arguments use little-endian f64. Float uniform/attribute values use little-endian f32. Integer lists and query results use a distinct little-endian i32 payload. Boolean query values retain their scalar/array return types. Source and names use explicit UTF16 code units. Cold compiler/reflection metadata uses binding-only pinned serde dependencies.

Direct command protocol v1 routes scalar uniform setters, VAO binding and internal surface dimensions through typed exports. Uniform vectors and matrices copy little-endian f32 or i32 words into a Rust-owned arena between prepare and commit. Rust applies them through the existing semantic operations. These commands produce no resource or artifact retirement records. ABI7 modules with the general command transport can still serve these operations when the direct protocol is unavailable.

Rust drawing contexts select batch protocol v1 at initialization when the ABI7 module exports it. Modules that export `rf_batch_numeric_opcode_max() >= 28` also accept `frontFace` as a numeric command. With earlier modules the adapter drains preceding commands and invokes `frontFace` individually. The TypeScript writer uses aligned typed views to place little-endian u32 opcodes and operands directly in a 128 KiB per-context Wasm arena. A legacy f64 that is only 4-byte-aligned is written as two native words without changing packet framing. Handles carry the context, slot and generation. Numeric draw and legacy scalar uniform commands have four f64 argument slots. An optional `rf_batch_uniform1f_opcode() == 29` enables a 24-byte `uniform1f` record: opcode, full location handle, and one f64. The separately advertised `rf_batch_uniform1f_local_opcode() == 64` enables 16 bytes for local and null locations: opcode, slot, generation, and f32. Rust supplies the selected owner, and two zero handle words mean null. Foreign locations still use opcode 29. Without either capability the writer uses the 48-byte opcode 0, which new modules still accept. List and matrix uniforms copy the input view's f32 or i32 words at enqueue. For example, `drawArrays(TRIANGLES, 0, 6)` writes opcode 21 followed by four f64 values (4, 0, 6, 0), totaling 36 bytes.

Rust replays the FIFO through its semantic core and returns records with a u32 kind, u32 payload size and binary payload. The reply contains draw and clear snapshots, resource operations, artifact releases and VAO acknowledgments. The adapter takes one owned copy before resolving resources or calling the shared host. Synchronous state/error queries, resource mutations, readback, explicit flush and the automatic microtask consume the preceding commands. Earlier draws replay before a canvas resize takes effect. Other operations and pre-batch ABI7 modules use their existing per-call routes. The [initial comparison](../../docs/tasks/122-rust-command-buffer.md) and [default rollout](../../docs/tasks/125-default-rust-command-buffer.md) record verification and measurement.

### Optional batch state opcodes v1

The adapter requires all three exports: `rf_batch_state_opcodes() == 1`, `rf_batch_run_state(length, width, height, supported)`, and `rf_batch_finish_state_reply()`. The new run export accepts the existing FIFO, plus the following little-endian records. Reply framing and compact draw flags are unchanged. Older ABI7 modules retain the existing per-call setters after draining. The original run exports still accept the original record set.

| Opcodes (in wire order) | Operations | Operands |
| --- | --- | --- |
| 30–32 | `bindBuffer`, `bindTexture`, `bindFramebuffer` | u32 target then context, slot, generation as u32 |
| 33–34 | `enableVertexAttribArray`, `disableVertexAttribArray` | u32 index |
| 35 | `vertexAttribPointer` | u32 index, i32 size, u32 type, u32 Boolean, i32 stride, f64 offset |
| 36–39 | `activeTexture`, `colorMask`, `depthMask`, `depthFunc` | One u32, four u32 Booleans, one u32 Boolean, one u32, respectively |
| 40–44 | `blendFunc`, `blendFuncSeparate`, `blendEquation`, `blendEquationSeparate`, `cullFace` | 2, 4, 1, 2, 1 u32 values, respectively |
| 45–49 | `clearColor`, `clearDepth`, `clearStencil`, `blendColor`, `polygonOffset` | 4 f64, 1 f64, 1 i32, 4 f64, 2 f64, respectively |
| 50–55 | `stencilFunc`, `stencilFuncSeparate`, `stencilMask`, `stencilMaskSeparate`, `stencilOp`, `stencilOpSeparate` | 3, 4, 1, 2, 3, 4 u32 words, respectively. Stencil function references are signed i32. |
| 56 | `depthRange` | 2 f64 |

Each record starts with a u32 opcode. Boolean words are 0 or 1. `frontFace` continues to use opcode 28. Bind opcodes encode the handle kind directly. Null uses the all-zero tuple. Foreign, malformed, or wrong-kind handles and operands that do not fit the wire format take the original path after draining, so neither invalid numbers nor nonnull handles can wrap or become null. Rust still validates the generation, target, and all other GL state at replay, and preserves errors and repeated calls in order.

State setters return no replies of their own. The old barrier rules still apply to synchronous observations and resource creation, deletion, uploads, copies, mip generation, and readback. Context-loss observation and transition also drain. Loss invalidates transport state without submitting new GPU work on its own. `rf_batch_finish_state_reply` pairs with every state run, even on failure, after the adapter has consumed the reply. Through the outermost reply, the core retains any already-deleted buffer whose last VAO reference was removed. This keeps earlier draw descriptors resolvable without copying or holding each buffer on every draw. The Buffer-only adapter has no FIFO.

Shader/program requests and commits include a request identifier and typed generational object handle. Core validation rejects a commit after the relevant source, link, object lifetime or context has changed. The common compiler registry keeps artifacts under numeric IDs. Reply metadata drains retired artifact IDs to the registry.

Draw replies start with RFD8 magic and version 8. They contain executable and program identities, link generation, target size, raster state including polygon offset clamp, primitive mode, draw counts, typed and normalized attributes, constants, optional indices, and uniform bytes. Each Buffer reference contains a handle, storage generation, content version and byte length. Rust validates the version and length when resolving a reference. The adapter immediately copies a new reference into an owned snapshot before issuing another GL command. A repeated reference in the same or previous draw can reuse that owned snapshot. The decoder bounds-checks the reply and resolved memory range before emitting the common DrawOperation to BrowserHost.

Automatic microtask submission and explicit flush use the same host. The testing capture target is the current default framebuffer. ABI v7 represents line and triangle topologies with typed vertex input alongside uniform, raster and resource state. The selected original CTS can still inspect matrix attribute reflection and call unsupported uniform setters with null locations.

## Mip image chains

Resource capability 5 encodes the number of sampled levels per binding. Zero selects an incomplete texture, and positive counts carry one 2D image or six cube faces per level. The decoder verifies the image target, level and shared texture identity for the complete chain. Resource operation 6 carries destination and predecessor image versions, followed by the derived width and height as u32 values. The host records the derivation before the next GL command.

## Color renderbuffers and framebuffer copies

Resource capability 6 adds a color renderbuffer target variant with handle, storage generation and internal format. Resource operation 7 carries the destination image version, optional previous version, destination dimensions, source target, signed source coordinates, destination rectangle and texture format/type. The host encodes the copy in sequence and retires both color and depth renderbuffer storage by generation. The draw, readback and DOM capability numbers remain ABI4, readback1 and DOM upload2.

## Readback capability v1

The full drawing adapter additionally requires rf_readback_protocol_version() equal to one. Initialization reports stale modules with pnpm rust:build guidance before allocating context state. The prepareReadPixels command receives normalized coordinates, dimensions, enums, nullable view brand and destination byte length. Caller storage remains outside Wasm.

A read-pixels reply contains the existing target encoding, sourceX/sourceY/copyWidth/copyHeight as four u32 values, then destinationOffset/destinationStride/requiredBytes as three u64 values bounded by JavaScript's safe-integer range. The selected Rust core validates state and computes the plan. The common facade performs the completed host capture and destination copy. Actual-Wasm tests exercise clipping, packing, target versions, errors, stale modules, loss and independent result ownership.

## Compact batch replies

The optional `rf_batch_run_compact(length, width, height, supported)` entry point has the same input and record framing as `rf_batch_run`. The adapter passes the draw-reference bits it can decode (currently `15`); the producer only emits agreed bits and ignores unknown requests. Both the legacy entry point and individual commands always emit complete version-8 draw records. In compact replies the low byte of the version word is 8 and the upper bits mark omitted groups:

- Flag bit 0 references the preceding draw's raster group, including polygon offset.
- Flag bit 1 references the preceding draw's geometry group, from the attribute count through the optional index descriptor. Attribute order, format, offset, stride, constant bits and full buffer identities and versions must match; so must index format, offset and buffer version. Draw mode, first, count, vertex count, vertex uniforms and target are still sent per draw.
- Flag bit 2 references the preceding draw's ordered nonempty sampled bindings. Dimensions, completeness, every face and mip image identity and both versions, and all sampler parameters must match. A hit omits the texture count and binding payload.
- Flag bit 3 references the preceding draw's active fragment uniform block. It requires equal logical program, link generation and unexhausted numeric fragment write version. A hit omits both the fragment length and payload; the adapter supplies the previous immutable bytes. Absent blocks keep the previous full encoding. Adapters requesting mask `7` receive full fragment bytes, and older ABI7 modules ignore bit 3 in the requested mask.

Each drain starts with empty references and its first draw includes every field. Clear, resource and acknowledgment records are independent. Nested drains own separate histories and acknowledgments. When playback resumes after a nested draw or flush, the adapter may still resolve the outer wire reference but does not hint reuse of the host offset. Decoded geometry retains its owned buffer snapshots; a reference also renews the last-draw cache for buffers too large for the regular cache.
