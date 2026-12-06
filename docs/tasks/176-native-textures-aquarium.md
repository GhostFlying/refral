# Task 176 · Native textures and Aquarium

Base `cde9364`. Depends on [Task 175](175-native-dawn-foundation.md), the
private native executor boundary in [ADR 017](../adr/017-native-dawn-backend.md),
the existing compiler artifacts and Rust texture/raster semantics, and the pinned
WebGLSamples sources. The browser reference lanes use the existing Wasm artifact.

## Scope and plan

1. The facade adds a per-runtime image-source adapter. The Node package owns
   image brand, origin, readiness, PNG and platform JPEG decoding, and the
   fixture DOM, asset loader, deterministic scheduler and scene entry points.
2. The Rust native bridge owns explicit C resource records, sampled bindings,
   call-time spans, resource publication order and recording-host coverage.
   The integrating changes own the ABI header, V8 adaptation and compiler
   layout metadata. No Dawn symbols are required for native Rust unit tests.
3. The Dawn host owns exact versions, sampled views, mip passes and fenced
   resources, default framebuffer raster and depth state, uniform arenas,
   index buffers and V-only execution. Offscreen render passes are Task 177.
4. The independent ANGLE control uses its own EGL context and GLES APIs with
   the same platform source inputs. Verification joins five routes and records
   exact pixel status separately from deltas and completed-frame timings.

## Specification mapping

The [pinned specification map](../spec-map.md) applies to both Rust transports.

| Operation | Required assertion |
| --- | --- |
| DOM image input and pixel storage | Check genuine source identity, origin and readiness, then validate the upload. Return-time consumption of straight, top-left RGBA does not apply typed row alignment. Apply flip/PMA once, before channel reduction. |
| Image definitions, subimages, mip generation and sampling | Validate exact face/level, format, type, extents and the current binding. POT mip generation reads the predecessor at the point of the command. NPOT restrictions and missing/incompatible cube faces or levels sample opaque black. Preserve earlier draw versions through redefinition, updates and retirement. |
| Buffer and indexed draws | Honor view offsets, alignment and exact version and range checks. Updates consume input synchronously. Queued draws retain the previous geometry version. |
| Uniform, raster and clear state | Rust validates locations/link generations and normalized values. A draw observes its own V row, F row, textures and raster state. Indexed draw runs preserve primitive and draw order. |

## Implementation

The Node runtime supplies a narrow branded image source to the existing facade.
PNG uses pngjs. JPEG uses the pinned Chromium libjpeg-turbo decoder with the
same accurate DCT and upsampling settings as Blink. skcms converts tagged RGB
when needed, and ImageIO reads EXIF orientation. The service retains straight,
top-left RGBA8, including transparent RGB for PNG. The Rust texture operation
owns the normalized data before the JavaScript call returns. The browser source
brands, extraction pipeline and Wasm wire protocol are unchanged.

Private native ABI v2 carries exact texture versions and ordered resource
operations, reflected sampled slots, index type/offset, V/F slices and F
adjacency. The host resolves immutable images into 2D or six-layer mip chains,
generates each mip from its predecessor in a box-reduction render pass, and
uses opaque-black fallbacks for incomplete samplers. Texture replacement
invalidates dependent sampled views and groups and retirement uses a covering
GPU fence. Sampled bindings use a last hit and a 64-entry LRU across layouts.
Float filtering is enabled only when the device enabled the Dawn feature.

The default target has tiled depth/stencil storage using
`Depth24PlusStencil8`, with depth and raster state applied on draw or clear.
Index caching widens u8 to u16, preserves u16 and u32, and keys on exact buffer
versions. V and F rows stream into separate 256 KiB arenas. F uses adjacent
version reuse, small V rows can reuse unchanged bytes, and pass bindings shadow
slot 0. V-only indexed runs use compiler certification and a 1,024-draw prior
submission window. Short-run backoff can no longer suppress all rows of a
subsequent compatible fish run. Aligned storage regions share the bounded page
budget.

The Node fixture loads the pinned original HTML, TDL, jQuery/UI, JSON models,
and image assets in one realm. It handles parser-inserted scripts and asynchronous
load events and applies the existing deterministic clock/seed and VR-disable
adaptation without altering the upstream checkout. The DOM is scoped to this
fixture and does not implement a browser compositor, general CORS fetching, or
Canvas2D sources. User-created offscreen framebuffer execution, stencil
operations and broader DOM/media parity remain subsequent work.

## Acceptance commands

- `cargo fmt --all -- --check`, `cargo test -p refral-native`,
  `pnpm run doctor`, `pnpm check`, `pnpm ci:check`, `pnpm rust:test:wasm`.
- `pnpm exec playwright test dom-imagedata.spec.ts host-sampled-images.spec.ts ordered-uniforms.spec.ts draw-run-fusion.spec.ts`.
- `pnpm native:build`, native pixel and mip probes, and
  `pnpm native:verify --scenes animometer,animometer-attrib-256,aquarium,aquarium-20k --routes rust-dawn,angle-dawn --measure`.
- Record independent raw and presented comparisons, required draw counts,
  errors, allocation and retention audits, and three 30+120 frame rounds
  under the Mini lock in `artifacts/node-dawn/task-176/`.

## Evidence and delivery

Verification in progress. Deliver on `p/luchengxuan/native-textures-aquarium`
as a PR to main. Wait for Linux `ci/required` and leave the PR unmerged.
