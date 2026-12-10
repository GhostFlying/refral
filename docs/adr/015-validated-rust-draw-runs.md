# ADR 015 · Optional validated Rust draw-run replies

Status: accepted for Task 170. ABI 7, resource protocol 8 (RFD8), and command batch 1 keep their existing versions. This is a private, optional reply capability. It does not add a WebGL operation or change the declared profile.

## Negotiation and framing

An adapter may request bit 4 (mask 16) from `rf_batch_optional_capabilities()` in `rf_batch_run_state`'s existing supported mask. Both sides require batch 1, the state entry and reply-completion bracket, and all four existing RFD8 reference bits (mask 15). An older module without the export, an older adapter, the non-state batch entries, and non-batch direct execution stay on their legacy wire. Bit 4 is not a legal RFD8 snapshot flag. Host bulk support is optional and independent of wire negotiation.

All words are little-endian. A kind-6 record is framed as follows.

| Field | Meaning |
| --- | --- |
| Kind and payload length (two u32 words) | Kind 6. Length excludes the eight-byte record header. |
| Template length (u32) and template | A complete RFD8 ordinary draw payload with flags zero, including row zero and the full fragment block. |
| Extra row count and row stride (two u32 words) | Count excludes the first row. Stride is nonzero, four-byte aligned, and exactly the certified RFD8 vertex block length. |
| Slab | Exactly `extraCount * stride` bytes, with no trailing bytes or row padding beyond the linked layout. |

A run has 2–4096 rows in total and an outer payload of at most 8 MiB. The template payload must finish at its own limit. RFD8 reserves a minimum of 16 wire bytes for each stage, even if the compiler exposes no active uniforms in that stage. A run requires an active vertex block. Its fragment block is decoded in full, even if it is the inactive wire placeholder. The adapter bounds the record, embedded frame, row count, stride, product, identities, layout-sized blocks, and variable geometry/texture ranges before the first host draw of the record. It does not roll back prior records already issued in FIFO order.

## Validation and references

The producer starts with an ordinary record and promotes it only when a second validated draw is compatible. Its immutable default target and raster state cannot change inside the run. Executable and link, arguments, geometry and exact index reference, texture signature, and fragment version agree, with saturation disabling speculative matches. The optional repeat proof applies only to a published run prefix inside the same drain. Numeric writes are still validated and sampled for every row. Any errored or skipped draw, state/resource command, renderer acknowledgment or release, or capacity boundary closes the prefix. Offscreen framebuffer writes retain the ordinary prepare, publish and version-advance order.

After kind 6 no RFD8 group, executable cache entry, or host fragment-adjacency token is available to the next ordinary draw. The writer can use previously owned descriptors as reconstruction scratch but emits that next draw with flags zero. A later ordinary draw can then reference this new anchor. References never cross a drain.

## Byte ownership and execution

For synchronous BrowserHost replay, the adapter borrows the Wasm reply
until the enclosing drain returns. The buffer-version resolver is a
read-only export and does not allocate. The adapter preserves a paused
reply before reentrant operations that can grow or replace Wasm memory,
including across contexts sharing an instance. Hosts without the borrow
contract still get an owned reply. Buffer-version bytes and texture
uploads are owned separately. Deferred Rust reclamation stays bracketed
through nested replies. A missing executable, unavailable buffer
version, or malformed frame rejects the record before issuing its draws.

`SemanticHost.drawRun` has the same ordering and resource semantics as the corresponding ordinary calls. An ordinary-only host sees row zero and each slab row in order. The browser host resolves the template once per compatible ready streak and copies its rows into bounded storage staging. Storage limits, pipeline readiness, and unsupported shapes can fall back to ordinary draws. An already encoded prefix is never replayed, and no code retains a borrowed slab in pending host state.

## Task 186 range-repeat reply

[Task 186](../tasks/186-browser-sync-split-range.md) reserves optional bit 5
(mask 32) under the same batch/state/reply and reference prerequisites. It
is independent of bit 4 and is not an RFD8 snapshot flag. Kind 7 carries
two little-endian u32 words (first and count). Exactly one complete V block
in the anchor's wire layout follows if V was written after the preceding
row. No trailing bytes means unchanged V. The outer length distinguishes
the two. A clean record occupies 16 bytes including the header.

The anchor is a published ordinary, default-target, nonindexed
`TRIANGLES` draw in the same drain. Varying range proof uses the earlier
GL validation and minimum addressable vertex count. An error, skipped
draw, invalidation, ordinary replacement or run boundary ends the
previous anchor. Kind 7 does not change the ordinary RFD8 references.
The adapter uses the same drain-local storage and remembers the newest V bytes
even when the host cannot reuse the bound pass or covering prefix.
An ordinary fallback extends the prefix with those bytes and identical
F, textures, raster and geometry. No host ever needs to accept a repeat.

## Task 191 input records and host accumulation

[Task 191](../tasks/191-core-js-wasm-hotloops.md) adds a separate input
capability, `rf_batch_uniform1f_local_opcode() == 64`. Its little-endian
record is four words: opcode 64, slot, generation, and binary32. A zero
slot and generation mean null. Rust takes the owner from the selected
core. The adapter never omits a foreign owner. Opcode 29 still carries
the full handle and binary64, and opcode 0 still carries four binary64
values. Batch v1, ABI7 and the RFD8 replies are unchanged.

A BrowserHost V-only run can now outlive one synchronous reply. A fresh
template must match the canonical target/pass, texture write epoch,
executable, exact geometry and draw range, raster values, sampled
resources and F bytes. The host copies all pending V rows and seed F
bytes to its own storage before returning. Capacity, a mismatched
draw or execution barrier finalizes the accumulated prefix. A short
or unavailable run executes its owned rows in order. This does not
extend RFD8 reference lifetimes or the Rust producer's proof across
drains.


## Task 195 · Borrowed replay and fixed local inputs

When `rf_batch_optional_capabilities() & 64` is nonzero and the state
batch protocol is available, the client can write up to 512 KiB to the
input slab and use the four fixed list records below. The advertised bit
is a client capability query, independent of the reply reference mask.
The producer accepts the new opcodes only in the state batch entry point.
An older client can still write its original 128 KiB records to a new
module. The new client keeps its 128 KiB limit and full-handle records
when the capability is absent.

| Opcode | WebGL setter | Payload after opcode | Total bytes |
| --- | --- | --- | ---: |
| 65 | uniform3fv | slot, generation, 3 binary32 words | 24 |
| 66 | uniform4fv | slot, generation, 4 binary32 words | 28 |
| 67 | uniformMatrix3fv | slot, generation, 9 binary32 words | 48 |
| 68 | uniformMatrix4fv | slot, generation, 16 binary32 words | 76 |

The selected core supplies the context ID. Slot and generation are
required to reject stale locations. Two zero words encode a null
location. Only the exact fixed lengths are compact, and false transpose
is implicit. Foreign handles, non-fixed lengths and true transpose use
the existing records and validation. Component words are consumed
synchronously. Output grows as needed and the existing per-run row
and payload bounds still apply.

An ordinary draw can reuse the previous materialized host anchor only
when raster/geometry reference bits and the decoded program, target,
mode, textures and range prove an exact match. A host decline invokes
the ordinary path and installs its new anchor. Non-ordinary records
and drain boundaries invalidate that proof independently of the existing
kind-7 range anchor. BrowserHost copies uniform bytes into the arena or
pending-run storage before returning. Pass and pending-run anchors are
cleared at borrowed replay exit, including on error. The cross-drain
seed separately owns fragment bytes and carries no vertex view.
