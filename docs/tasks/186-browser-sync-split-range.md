# Task 186 · Browser stage-local uniforms and varying draw ranges

Base: `9484a29`. Synchronizes [Task 183](183-repeat-range-host-caches.md)
and [Task 185](185-batch-split-vf-auto.md) into both browser cores and their
shared BrowserHost. Node Rust/Dawn behavior is unchanged.

## Scope and acceptance

- BrowserHost owns the guarded WGSL relocation, independent page/pass
  bindings, and covering-prefix decline. Keep the existing combined
  and certified run layouts available.
- JS owns the repeat proof and invalidation. Wasm publishes ordered
  repeats only with a negotiated adapter. Follow the pinned
  [draw rules](../spec-map.md) and [draw reply contract](../adr/015-validated-rust-draw-runs.md).
  Invalid or unsupported ranges take ordinary validation, including
  negative arguments, invalid framebuffer, zero count, sampler feedback
  and out-of-range fetches. No repeat crosses a changed GL state.
- Verify deterministic checks, rebuilt actual Wasm, the named locked
  Chrome specs and Node parity smoke. Run the frozen eight scenes with
  paired base and candidate JS/Wasm plus Chrome WebGL, three rotations
  of 30 warmup and 120 timed frames. Save raw samples, pixels and
  off-clock binding/draw counters under `artifacts/browser-sync/task-186/`.
