# Documentation map

Current direction is parallel JS/TypeScript and Rust/Wasm semantic cores sharing the WebGL facade, compiler, browser host, and verification fixtures. The explicit Node Rust/Dawn route reuses the Rust core and the same facade and compiler.

| Document | Responsibility |
| --- | --- |
| [Engineering rules](../AGENTS.md) | Repository-wide agent execution, ownership, and verification rules |
| [Architecture](architecture.md) | Module boundaries, target layout, and data ownership |
| [Roadmap](roadmap.md) | Stages, implementation order, and acceptance |
| [Support matrix](support.json) | Actual implementation scope and evidence |
| [WebGL1 extension coverage](validation/webgl1-extensions.md) | The pinned extension inventory, enabled coverage and WebGPU feasibility |
| [Actions and PR delivery](ci.md) | Required checks, optional runs, and repository integration constraints |
| [Browser performance baseline v1](tasks/139-browser-performance-baseline.md) | Frozen eight-scene suite, local A/A controls and performance-change acceptance |
| [Chrome .108 baseline and hot-path profiles](tasks/158-chrome-108-baseline.md) | Post-task-157 Mini A/A calibration, native headroom, CDP CPU profiles, and WebGPU call audits |
| [Performance investigation](tasks/140-performance-investigation.md) | On-demand Mini experiments, paired validation and candidate review queue |
| [Shared core contract](core-api.md) | Object handles, shader/program state, draw snapshots, validation, and lifecycle |
| [Specification map](spec-map.md) | Pinned WebGL/IDL/GLES sources, semantic assertions, and original CTS identities |
| [Architecture decisions](adr/) | Decisions, proposals and their recorded status |
| [Agent tasks](tasks/) | Bounded implementation plans, dependencies, acceptance, and results |
| [Initial Chrome validation](validation.md) | Dated prototype verification and measurements |
| [Dual-core Buffer validation](validation/2026-11-13-dual-core-buffers.md) | Current shared Buffer acceptance, JS regression, and remaining Rust parity |
| [Dual-core drawing validation](validation/2026-11-14-dual-core-drawing.md) | Unified cores, original CTS, three-path pixels, built examples, and remaining Rust scope |
| [Three-path RTT validation](validation/2026-11-15-three-path-rtt.md) | Current shared texture/FBO profile, sequential demo, eleven original CTS files, deployment and repeated performance |
| [Synchronous readback feasibility](validation/2026-11-15-readback-feasibility.md) | Experimental caller/GPU-worker placements, shared-memory conditions, synchronous image checks and integration work |
| [Canvas2D and worker comparison](validation/2026-11-15-readback-comparison.md) | Actual-core RGBA/ordering corpus, ordinary-page Canvas capture and matched latency/process CPU evidence |
| [Public synchronous readPixels](validation/2026-11-16-public-readpixels.md) | Accepted Canvas2D public path, per-core semantics, original CTS, deployment and completed-read timings |
| [Chrome external-image alpha investigation](references/chrome-external-image-alpha.md) | Headless ICC/cICP controls, source-derived alpha mismatch and synchronous HTMLImage extraction implications |
| [DOM upload stage validation](validation/2026-11-16-dom-uploads.md) | Current ImageData/Canvas/image acceptance, eighteen original CTS files, built DOM verification and repeated call-interval samples |
| [CTS readback dependencies](references/cts-readback-dependencies.md) | Pinned original pixel helper, context-brand, texture/input and state/query prerequisites |
| [Mini browser performance candidate review](validation/2026-11-29-mini-performance-candidates.md) | Eight-scene native/JS/Rust controls, candidate trade-offs, fixed-draw costs and measured uniform staging opportunities |
| [Scalar delivery and Aquarium cache attribution](tasks/146-scalar-delivery-mip-attribution.md) | Accepted Rust dispatch and same-build JS cache on/off crossover; previous guard and memory trade-off retained |
| [Shared uniform stage offset investigation](tasks/147-stage-uniform-offsets.md) | Mini full-suite comparisons, measured arena traffic, frame tails and actual-Wasm/CTS validation; review only |
| [Fragment no-write uniform offsets](tasks/148-fragment-no-write.md) | Measured host upload reuse without byte scans; frozen browser suite and same-build controls |
| [Mini performance candidate archive](tasks/153-mini-candidate-archive.md) | Merged changes, promotion queue, held and dropped candidates, and Mini evidence locations |
| [Native Dawn textures and Aquarium](tasks/176-native-textures-aquarium.md) | Node image/texture execution, frozen scene parity, and Apple M6 measurements |
| [Native Dawn offscreen rendering and Dynamic Cubemap](tasks/177-native-rtt-cubemap.md) | Node framebuffer execution, regional readback, six-face comparison and hardware receipts |
| [Native Dawn Three.js r162 scenes](tasks/178-native-three-scenes.md) | Native vertex inputs and primitives, all eight frozen scenes, differential pixels and hardware timings |
| [Native WebGL1 parity and CTS](tasks/179-native-webgl1-parity-cts.md) | Node Rust/Dawn API, fourteen extension gates, original CTS and the three-route support matrix |
| [Native three-backend release report](tasks/180-native-fast-bindings-release.md) | Aquarium pixel diagnosis, measured V8 bindings and V+F, and the eight-scene hardware scorecard |
| [Native ANGLE/Metal comparison](tasks/181-native-angle-metal-comparison.md) | Frozen-scene Node Metal and Dawn comparisons, Chrome pixel controls, and native hot-path attribution |
| [Native hot facade and addon dispatch](tasks/182-native-hot-facade-addon.md) | Typed dispatch across all three backends, receiver and view handling, and paired Apple M6 measurements |
| [Repeat draw ranges and native host caches](tasks/183-repeat-range-host-caches.md) | Rust validation and stage-owned uniforms, Dawn range execution, and paired Apple M6 measurements |
| [Native shared-memory command batching](tasks/184-native-command-batch.md) | Node command slab, FIFO barriers, original CTS parity, and paired Apple M6 measurements |
| [Native hot state batching and stage-local uniforms](tasks/185-batch-split-vf-auto.md) | Node FIFO coverage, independent Dawn uniform slots, guarded two-stage crossover and Apple M6 measurements |
| [Browser stage-local uniforms and varying ranges](tasks/186-browser-sync-split-range.md) | Browser JS and Wasm synchronization, Chrome hardware timings and pixel evidence |
| [Three-backend draw policy and uniform parity](tasks/187-three-backend-policy-parity.md) | Shared fragment guard, guarded V+F, JS float storage and the eight-scene hardware comparison |
| [Opt-in implicit-gradient draw runs](tasks/188-implicit-gradient-run-switch.md) | Shared admission switch and paired Aquarium 20K Metal measurements |
| [Facade flattening and guarded V+F admission](tasks/189-facade-flatten-and-vf-gate.md) | Shared hot dispatch, Node FIFO compaction and the paired eight-scene Metal campaign |
| [Browser host IPC and triangle-range coalescing](tasks/190-browser-host-ipc-overhaul.md) | Shared BrowserHost caches, ordered cube refresh, symmetric Dawn range execution, and paired three-backend hardware results |
| [Browser JS and Wasm core hot loops](tasks/191-core-js-wasm-hotloops.md) | Typed stage and command writes, direct repeat staging, cross-drain fusion, and the five-route Apple M6 scorecard |
| [Browser unpaced throughput control](tasks/192-browser-unpaced-throughput.md) | Eight-scene Apple M6 comparison of rAF pacing, unpaced Chrome, and native Node controls |
| [Storage-backed first instance and fast repeat staging](tasks/193-first-instance-and-vf-fastpath.md) | Three-backend Metal pixel gate, per-turn DOM discard check and paired pacing and policy measurements |
| [Browser mid-frame chunked submission](tasks/194-browser-chunked-submit.md) | Apple M6 threshold sweep, default-buffer continuity, and paired eight-scene timing and call audit |
| [Browser Wasm direct reply decoding](tasks/195-wasm-direct-reply-decoding.md) | Borrowed batch replies, ordinary repeat dispatch, and ABI7-compatible fixed uniform records |
| [Direct cubemap face-slice rendering](tasks/196-direct-cubemap-slice-rtt.md) | Copy-free warm cubemap rendering, per-face ownership, and paired browser and Node hardware verification |

ADR 003 records the current [parallel-core direction](adr/003-parallel-cores.md). ADR 001 records the earlier [small-core experiment and initial JS implementation choice](adr/001-runtime-core.md). ADR 002 documents the [ANGLE Wasm compiler](adr/002-compiler.md).

ADR 004 records the first [Buffer contract and Rust Wasm boundary](adr/004-buffer-core-boundary.md).

Dated reports live under `docs/validation/`. The initial JS report remains `docs/validation.md`. Source/reference material belongs under `docs/references/` when needed. Each report identifies the tested implementation and revision. Support entries record JS and Rust progress independently through the current shared RTT profile.

ADR 005 records the [unified drawing core and compiler-artifact boundary](adr/005-drawing-core-boundary.md) introduced by task 013.

ADR 006 records [resource versions and shared execution](adr/006-resource-execution.md), including typed targets and the ABI3/resource-protocol2 boundary.

ADR 007 accepts the [synchronous readback integration](adr/007-synchronous-readback.md) using task025's worker feasibility and task027's Canvas2D comparison. Task028 records public readPixels acceptance through the Canvas2D backend.

ADR 008 accepts [synchronous DOM extraction](adr/008-dom-image-extraction.md), including the private native WebGL HTMLImage dependency, WebGPU/opaque-Canvas transfer for Canvas sources and source-context coordination.

ADR 009 records [texture image subresources and CubeMap sampling](adr/009-texture-image-subresources.md). Task034 tracks the compiler/contract, dual-core runtime and original DOM CTS PRs.

The [CubeMap and original DOM CTS report](validation/2026-11-18-cubemap.md) records task034 acceptance, the21-file original set, resource capability3 and built CubeMap verification.

ADR 010 records the [official conformance runner adapter](adr/010-official-conformance-adapter.md), full pinned source acquisition, per-file core initialization and resumable baseline execution. [Task 038](tasks/038-official-conformance-baseline.md) tracks the 971-entry, three-backend baseline and its failure dependencies.

ADR 011 records [vertex component formats, triangle strips and the ABI4 draw snapshot](adr/011-vertex-input-and-topology.md) introduced by task 039.

[ADR 012](adr/012-ordered-texture-mipmaps.md) records ordered texture mip chains, GPU generation and the resource5 protocol.

[ADR 013](adr/013-framebuffer-color-copies.md) records color renderbuffer storage, ordered framebuffer-to-texture copies and the resource6 protocol.

ADR 015 records [optional validated Rust draw-run replies](adr/015-validated-rust-draw-runs.md) and their shared host consumption.

ADR 016 proposes [compiler-certified two-stage draw runs](adr/016-two-stage-draw-runs.md) and records how they coexist with the V-only executable.

ADR 017 proposes [Node native Rust/Dawn execution](adr/017-native-dawn-backend.md) for [Task 175](tasks/175-native-dawn-foundation.md).
