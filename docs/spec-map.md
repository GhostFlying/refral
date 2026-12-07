# Specification and verification map

## ImageBitmap upload assertions

Task051 uses the intrinsic dimensions of the created bitmap, including crop and resize. The source's construction options determine its orientation and alpha representation. The core consumes the owned, tightly packed RGBA capture at call time and preserves that version across later close, transfer and texture updates. Closed or transferred-away bitmaps produce INVALID_VALUE. An origin-unclean bitmap throws SecurityError before destination mutation. [Pinned upload rules](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#TEXTURE_UPLOAD_SIZE), [origin rules](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#ORIGIN_RESTRICTIONS), [HTML ImageBitmap](https://html.spec.whatwg.org/multipage/imagebitmap-and-animations.html#imagebitmap)

The pinned WebGL upload text includes ImageBitmap in target-space conversion. The pixel-storage section separately lists the three legacy unpack flags as ignored for ImageBitmap. The native source upload supplies Chrome's conversion policy at the default target gamut. Flip and premultiply options are applied at bitmap creation, and the selected core performs only destination-format conversion on the captured bytes. [Pinned texImage2D](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#TEXIMAGE2D), [pixel storage](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#PIXEL_STORAGE_PARAMETERS)

## HTMLVideoElement upload assertions

Task050 maps the WebGL1 DOM overloads to the current decoded video frame. The uploaded frame determines the definition or update extent. Chrome reports INVALID_VALUE for a missing frame. The rotation and pixel-aspect-ratio originals observed an uploadable frame while the video reported HAVE_METADATA. Native extraction tests decoder availability directly. Cross-origin video without CORS permission throws SecurityError before texture mutation. [Pinned overload and origin rules](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#ORIGIN_RESTRICTIONS), [frame sizing](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#TEXTURE_UPLOAD_SIZE), [media readiness](https://html.spec.whatwg.org/multipage/media.html#ready-states)

The source starts at its upper-left corner unless UNPACK_FLIP_Y_WEBGL reverses row order. UNPACK_PREMULTIPLY_ALPHA_WEBGL applies the source alpha once. NONE preserves the source RGB encoding after YUV-to-RGB conversion. The upload consumes the current frame synchronously. Later playback or seeking cannot change an earlier texture version. Destination checks use the same level, format, face, extent, and storage rules as other DOM sources. [Pinned pixel storage rules](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#PIXEL_STORAGE_PARAMETERS), [pinned video generator](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/sdk/tests/js/tests/tex-image-and-sub-image-2d-with-video.js)

## CubeMap texture and sampler assertions

Tasks034–037 follow pinned GLES2.0.25 sections2.10.4–5,3.7.1–4,3.7.10–13 and the pinned WebGL texture/query/uniform rules. First successful binding fixes texture target. Each unit independently retains TEXTURE_2D and TEXTURE_CUBE_MAP. Binding/parameter targets use the whole cube, while image APIs use one face. Invalid target types and rejected object rebinding preserve prior state.

Cube face texImage2D definitions require square dimensions. Typed/null0×0 definitions succeed and remain incomplete. Definitions with different face sizes or logical formats succeed individually and make aggregate sampling incomplete. texSubImage2D accepts rectangular regions within its selected defined face. Completeness requires six matching positive square images. Six1×1 faces satisfy the full mip chain even with default mip filtering. Larger level-zero-only cubes need non-mip filtering, and NPOT additionally needs S/T clamp. Incomplete sampling produces opaque black. Active sampler2D and samplerCube using the same unit cause INVALID_OPERATION on drawing and fail program validation. Uniform assignment itself remains valid. [GLES2.0.25](https://registry.khronos.org/OpenGL/specs/es/2.0/es_full_spec_2.0.pdf), [pinned WebGL texture rules](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#L2631), [pinned uniform rules](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#L3378)

Image identity includes the complete handle, imageTarget and level, with independent storage/content versions. Defaulting omitted fields to TEXTURE_2D/0 preserves old records. Define/update/write/retire operations remain within that image. Upload input is consumed before returning, every draw retains the versions and parameters observed at its call, and queued GPU resources outlive GL-visible deletion. ADR009 records the contract. Compiler tests compare six axes and24 off-axis palette texels to explicit GLES cube mapping and native WebGL. [Resource decision](adr/009-texture-image-subresources.md), [pinned array upload original](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/sdk/tests/conformance/textures/misc/tex-image-and-sub-image-2d-with-array-buffer-view.html)

Task037 targets the unchanged image_data/canvas/image RGBA UBYTE files. Their original generators execute both2D and cube paths. Complete-file results retain original assertions, shader helpers, asynchronous completion, resource provenance and selected-core evidence. Cube framebuffer attachment acceptance, nonzero levels, mipmap generation and packed types have separate scoped tasks. [ImageData generator](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/sdk/tests/js/tests/tex-image-and-sub-image-2d-with-image-data.js), [Canvas generator](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/sdk/tests/js/tests/tex-image-and-sub-image-2d-with-canvas.js), [Image generator](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/sdk/tests/js/tests/tex-image-and-sub-image-2d-with-image.js)

## Canvas and HTMLImage upload assertions

Task032 extends the same pinned DOM overloads and pixel-store rules to sRGB Canvas/OffscreenCanvas and decoded HTMLImage. Source dimensions, intrinsic brands, CORS/origin-clean checks, return-time consumption, NONE source encoding and current default drawing-buffer selection precede destination mutation. Generic Canvas origin checks use discarded1×1 reads. Destination preflight precedes full capture. A known lost source produces INVALID_OPERATION after source availability checks. Tests retain the native broken-image/bad-target error order separately from the cores' source-first order for that multiple-invalid combination.

Nine public groups retain explicit expected bytes and native/JS/Rust captures. They cover alpha0/1/127/255, flip/PMA, upload/subimage, source mutation and resize, default versus bound FBO, same-context canvas source, source loss, PNG/SVG/srcset sizing, brands/realms, taint/CORS and ICC NONE/default. Browser-default ICC conversion records native policy. The private native image helper verifies actual framebuffer extent, preserving SVG element sizing and raster density behavior. The [DOM extraction ADR](adr/008-dom-image-extraction.md) records source snapshots, dimension probes, source registrations and the accepted runtime dependency.

The headless canvas GL alpha probe observes Canvas2D losing alpha-zero RGB and changing premultiplied low-alpha values. WebGPU external copy plus opaque Canvas2D readback matches the native source transfer. Evidence is in artifacts/dom-input/probes/canvas-gl-alpha.json. Source-context ordering/loss acceptance currently uses same-module Refral sources. Independent realm/module Refral coordination and unregistered native-source loss retain explicit follow-up coverage.

## ImageData DOM upload assertions

Task031 uses the pinned DOM source overloads, TEXTURE_UPLOAD_SIZE, PIXEL_STORAGE_PARAMETERS and WebIDL source union. Six/seven-argument DOM calls convert scalar arguments in order before inspecting a genuine platform source. ImageData dimensions/data come from intrinsic getters, including cross-realm sources and objects with shadowing properties. Detached source data produces INVALID_VALUE. The pure core preflight preserves bindings, storage and versions on failure.

Unorm8 sRGB ImageData supplies tightly packed RGBA independently of UNPACK_ALIGNMENT. Each core applies flip and alpha premultiplication once using the source alpha, then maps to RGBA, RGB, ALPHA, LUMINANCE or LUMINANCE_ALPHA. Pixel consumption completes before the upload returns. Palette, two-draw mutation/update, subimage/reallocation, brand/WebIDL, scalar-side-effect, five-format and loss fixtures compare native/JS/Rust with exact bytes through public synchronous readPixels. Additional ImageData encodings report an explicit profile diagnostic. [Pinned DOM uploads](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#TEXTURE_UPLOAD_SIZE), [pixel storage](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#PIXEL_STORAGE_PARAMETERS)

Canvas and HTMLImage fidelity have separate acceptance in task029. The [Chrome external-image investigation](references/chrome-external-image-alpha.md) records the ICC/cICP control, extra alpha premultiplication and pinned Chromium/Skia source explanation.

## Node native texture transport

[Task 176](tasks/176-native-textures-aquarium.md) uses the same normalized DOM
preflight, unpack, mip completeness and indexed draw rules described here.
The Node service recognizes only its own image objects and supplies
origin-checked straight RGBA8, with an optional sRGB conversion from the
source encoding. The Rust core consumes the view before returning and
publishes exact image subresource versions. Validation and difference
reporting remain independent of Dawn's concrete texture and sampler caches.

## Original state and Buffer CTS expansion

Task030 uses the pinned WebGL/IDL/GLES sources and complete original state/gl-geterror, state/gl-getstring, state/gl-initial-state and buffers/buffer-data-and-buffer-sub-data files. Their assertions cover supported enum/value/operation errors, error draining, required version-string prefixes, initial blend factors, Buffer overload conversion, allocation/update bounds and nullable inputs.

The original getError script permits first-error or multiple-error implementations. Results record its branch and actual assertion count independently. The Buffer script also runs on an isolated page with fixed shared storage exposed, preserving its original optional assertions. Native contexts created on detached helper canvases are captured in environment evidence. Task030 records actual run counts and the headless configuration.

## Queue completion

A successful WebGL1 finish requires completed effects for all previously issued GL work. A fresh context has no preceding GPU commands. A resolved queue-wide fence certifies preceding writes and submissions up to its captured epoch. Later uploads and draws require a later fence. A successful framebuffer read establishes the observed pixels. Both cores consult the common host for queue completion. The browser host reports a capability diagnostic when earlier work is still unconfirmed. [GLES 2.0.25 §5.1](https://registry.khronos.org/OpenGL/specs/es/2.0/es_full_spec_2.0.pdf), [task 079 and WebGPU synchronization evidence](tasks/079-synchronous-queue-completion.md)

## Public readPixels assertions

Task028 selects the Canvas2D host path for synchronous RGBA/UNSIGNED_BYTE reads. The pinned readPixels clause defines return-time visibility, typed destination compatibility, null/short-buffer errors and current-framebuffer reads. GLES 4.3.1 supplies row order and PACK_ALIGNMENT. The pinned READS_OUTSIDE_FRAMEBUFFER clause leaves corresponding destination bytes untouched, including fully outside rectangles. Row padding and unrelated view bytes are retained. Implementation read format/type getters reject incomplete framebuffers with INVALID_OPERATION. Each semantic core emits the same validated clipped read/packing plan.

Acceptance uses shared public-entry fixtures plus original program-handling, feedback-loop and read-pixels-pack-alignment scripts/assertions. The CTS adapter records iframe-local prototype branding explicitly. [Pinned readPixels](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#L3517), [outside reads](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#L4171)

## Reference versions

`fixtures.lock.json` fixes the WebGL HTML, IDL, original CTS, and reference tests to commit `39443210f7f81db4773eb104facadfb85d05dfa4`. `node tools/deps-fixtures.mjs` fetches their unmodified bytes into ignored `third_party/cts/` and records the revision and paths in `artifacts/fixtures/manifest.json`.

| Reference | Version and location |
| --- | --- |
| WebGL1 | Editor's draft at the fixed CTS commit, acquired as `third_party/cts/specs/latest/1.0/index.html`. [Pinned HTML](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html) |
| WebGL IDL | Same commit, acquired as `third_party/cts/specs/latest/1.0/webgl.idl`. [Pinned IDL](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/webgl.idl) |
| OpenGL ES | Version 2.0.25, November 2, 2010. Sections 2.10.1–2.10.4 define shader/program and uniform behavior inherited by WebGL. [Specification](https://registry.khronos.org/OpenGL/specs/es/2.0/es_full_spec_2.0.pdf) |
| ESSL | Language version 1.00, revision 17, May 12, 2009. Sections 3.1–3.5 cover source processing, and 4.3.5 covers varyings. [Specification](https://registry.khronos.org/OpenGL/specs/es/2.0/GLSL_ES_Specification_1.00.pdf) |
| Web IDL | Integer conversion, overload resolution, DOMString, and buffer-source conversion algorithms. The WebGL declaration types come from the pinned IDL. [JavaScript binding](https://webidl.spec.whatwg.org/#js-type-mapping) |

The fixed WebGL draft supplies the applicable WebGL differences to GLES. Its current-program rule invalidates drawing immediately after unsuccessful relink. [Pinned difference](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#L4654)

## PR1 behavior mapping

Paths in the verification column identify project test cases or original upstream assertions. Browser fixtures select the native context or shared facade using the same source and inputs. `refral` identifies the JS core in these PR1 artifacts.

| API or condition | Required observation | Specification | Verification |
| --- | --- | --- | --- |
| Failed relink of current program | `LINK_STATUS` false, current wrapper retained, old uniform location and draw produce `INVALID_OPERATION` | WebGL `linkProgram` and `CURRENT_PROGRAM_INVALIDATED`, GLES 2.10.3 | `failed-current-program-relink`, derived from original `program-handling.html::testProgramInvalidation` |
| Earlier draw before failed relink | Orange pixels remain after rejected green draw | WebGL current-program invalidation | `failed-current-program-relink`, full 64×64 orange region |
| Successful relink | Uniform values reset to zero, new location obtained, old location rejected | GLES 2.10.4, printed page 35, PDF page 45 | `successful-relink-reset`, queried zero uniform and red/black/green regions |
| `shaderSource` and `compileShader` | Installed executable and link status remain usable until linking | WebGL `linkProgram`, GLES 2.10.3 | `shader-source-compile-executable`, draws after source replacement, successful compile, and failed compile |
| `detachShader` and `deleteShader` | Linked executable remains drawable | WebGL `linkProgram`, GLES 2.10.3 | `detached-deleted-shader-executable`, original `testProgramShaderRemoval` source |
| `shaderSource` and `getShaderSource` | Preserve DOMString code units | WebGL `CHARACTERS_OUTSIDE_VALID_SET`, pinned IDL `DOMString` | Original `programs/gl-getshadersource.html`, project `shader-source-code-units` with lone surrogates, NUL, supplementary character, and CRLF |
| Buffer target lifetime | Rebinding one object to the other target produces `INVALID_OPERATION` | WebGL Buffer objects and `BUFFER_OBJECT_BINDING` | Original `buffers/buffer-bind-test.html` |
| Buffer overloads and input ownership | Apply pinned IDL conversion and buffer-source rules before semantic validation | Pinned IDL `long long`, `AllowSharedBufferSource`, Web IDL overload/conversion algorithms | Shared Buffer fixtures and facade unit regressions |
| Null uniform location | Null calls produce no GL error with invalid matrix transpose or vector length | WebGL uniform methods, original null-location CTS | Original `uniforms/null-uniform-location.html`, native boundary probe |

The WebGL lifecycle and source clauses above are defined alongside shader/program operations, uniform operations, and source-character handling. [Program clauses](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#L3167), [uniform clauses](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#L3378), [source characters](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#L4294), [buffer clauses](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#L2380)

Task 183 caches the Rust planner's range check for nonempty draws. WebGL
converts `first` and `count` to signed integers. Negative values are
`INVALID_VALUE`. The range checks bound the highest addressed vertex
without wrapping and use Refral's `INVALID_OPERATION` choice for consumed
enabled streams that cannot supply it. A bound but inactive attribute does
not reduce the limit. Zero count still goes through ordinary validation
without a vertex fetch. A mapped float uniform's query reconstructs its
GL scalar order from the linked array and matrix strides, excluding padding.
[Pinned range checking](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#ATTRIBS_AND_RANGE_CHECKING)

Task 187 gives JS the same mapped-float storage as Rust. GLES 2.0.25
§2.10.4 resets values on successful link and allows querying a different
linked program. WebGL validates type, array length and matrix transpose before
writing, consumes inputs within the call and returns one scalar, vector or
matrix element from the location. Queries exclude physical column padding.
Unmapped numeric state, integers, booleans and sampler queries keep their
existing representation. Original uniform CTS identities below are unchanged.

## Original CTS and derived regressions

Task 185 extends the native FIFO without adding GL semantics. WebGL/IDL
converts attribute indices, enum and mask operands to unsigned words, sizes,
strides and clearStencil to signed words, and the pointer offset to a signed
64-bit WebIDL number. GLES 2.0.25 §§2.5, 3.5, 4.1, 4.2.3 and 4.4 still
govern the selected attribute array and buffer, raster state, clear state and
framebuffer binding. The existing validators keep their error order and
rejected-state behavior. Draw and clear consume earlier setters, and a
query, upload, readback or resource lifetime operation consumes older
commands before its own validation. The native Rust tests compare the
batched and direct executor events, queries and error sequence, and the
Node full inventory retains the original framebuffer, attribute, and state
assertions described below.

The executable original CTS set is listed in fixtures.lock.json. The first eleven files established shader/program/uniform acceptance. Task037 expands the complete set to21 files. The harness prepares the compiler/device asynchronously, injects the selected context factory inside an iframe, and executes original scripts and assertions unchanged. Results retain each upstream path, assertion, backend, and fixed revision in `artifacts/cts/results.json`.

- `glsl/misc/shader-with-invalid-identifier.frag.html`
- `glsl/misc/shader-without-precision.frag.html`
- `glsl/misc/shaders-with-mis-matching-varyings.html`
- `uniforms/null-uniform-location.html`
- `programs/gl-get-active-attribute.html`
- `buffers/buffer-bind-test.html`
- `programs/gl-getshadersource.html`
- `uniforms/gl-uniformmatrix4fv.html`
- `uniforms/gl-uniform-arrays.html`
- `uniforms/gl-uniform-bool.html`
- `uniforms/gl-get-uniform-non-current-program.html`

Original `programs/program-handling.html` uses synchronous `readPixels` through `checkCanvas`. Task028 activates it in `cts.tests` with the original invalidation and shader-removal assertions and the recorded iframe-realm prototype adapter. [Original program test](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/sdk/tests/conformance/programs/program-handling.html), [upstream readback helper](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/sdk/tests/js/webgl-test-utils.js#L1320)

Project regressions derive state transitions and expected colors from those two original functions. They use deterministic adjacent viewport regions to preserve earlier output and use `getTestingHooks().capture()` for asynchronous JS readback. `program-spec.spec.ts` checks explicit state/error expectations, all pixels in each declared region, and native/JS observation parity. JSON contains shader sources, runtime configuration, adapter information, expected regions, raw pixels, and mismatch counts. PNGs preserve each backend output under `artifacts/program-spec/<case>/`.

## Verified scope

On 2026-11-14, headed Chrome `157.0.8103.51` passed all seven selected original files on native and JS, with 100 assertions per backend. Five project program specification cases passed on both paths. Every expected pixel region had zero mismatched channels and zero maximum difference. The JS WebGPU adapter reported vendor `apple`, architecture `metal-3`, and `isFallbackAdapter: false`. Task 015 records the commands and evidence paths. Rust program/drawing acceptance follows the subsequent shared-contract tasks.

Task 013 subsequently passed the same seven original files against native, JS and Rust, with 100 assertions per path. Sixteen common drawing scenes passed explicit expected regions and native comparisons with zero maximum byte difference. These include retained deleted shaders/programs and their final retirement. GLES 2.0.25 sections 2.10.1, 2.10.3 and appendix C.1.3 define the retained-name behavior. The final report is [dual-core drawing validation](validation/2026-11-14-dual-core-drawing.md).

Chrome 157 has a recorded query deviation after rejected vertexAttribPointer calls. It can expose the rejected stride/size/type/offset through queries while continuing to render with the earlier valid state. GLES 2.0.25 section 2.5 requires these errors to leave state unchanged. The common fixtures preserve the native observation, assert normative state for JS/Rust, and continue comparing errors and pixels on all three paths. Evidence is under `artifacts/dual-core-drawing/native-attribute-validation.json`.

## Task 020 resource and RTT mapping

Implementation proceeds from these pinned requirements. Task records distinguish implemented and verified progress for each core.

| Behavior | Source and required observation | Verification |
| --- | --- | --- |
| Uniform type and packing | GLES 2.10.4 and WebGL uniform API rules define scalar/vector/array/matrix updates, bool conversion, transpose and length errors. Complete excess array values follow the specified truncation rules. | Four original uniform CTS files and shared typed/packing regressions |
| Typed pixel inputs | Pinned WebGL TEXIMAGE2D requires Uint8Array or Uint8ClampedArray for UNSIGNED_BYTE. IDL view conversion precedes GL validation. | Shared view-kind, offset, fixed SharedArrayBuffer and invalid-source tests |
| Pixel storage | WebGL PIXEL_STORAGE_PARAMETERS and texture upload APIs define alignment, flip and premultiplication. Mutable source bytes are consumed synchronously. | Five-format, row alignment, alpha, zero initialization and source mutation scenes |
| Sampling completeness | GLES 3.7 and WebGL NPOT restrictions define texture completeness and incomplete sampling behavior. Sampler uniforms select texture units. | NPOT/filter/wrap, multiple units and draw-separated update scenes |
| Framebuffer relations | GLES 4.4 and WebGL framebuffer APIs define attachment identities, dimensions, completeness, deletion and storage replacement. | Bound/unbound attachment, resize, deleted references and error-state regressions |
| Feedback | WebGL Feedback Loops Between Textures and the Framebuffer requires INVALID_OPERATION for a sampled rendering feedback loop. An incomplete sampler supplies the GLES opaque-black fallback, so it does not read the attachment. | Explicit error and unchanged output checks |
| Raster state | GLES 3.5, 4.1 and WebGL raster APIs define culling, depth, blend, masks, scissor and clear. | Shared state/error queries and deterministic pixel regions |

The resource bridge's define/update/write/retire sequence is an implementation contract for ordered GL behavior. GPU-write versions alias the rendered allocation. CPU subimage updates encode a copy from that allocation before its retirement. This preserves FBO-produced content and earlier encoded operations.

Task 020's uniform slice passed all eleven original files with 243 assertions on each of native, JS and Rust. Texture/FBO original cases retain their synchronous-readback, CubeMap, mipmap, packed-format, copy-image or renderbuffer-format prerequisites in `fixtures.lock.json`. Their asynchronous project scenes retain separate identities and explicit source references.

The pinned texture IDL declares a nullable pixel view for texSubImage2D. A null input reaches semantic validation and produces INVALID_VALUE. Framebuffer attachment queries use GLES 6.1.3 and the WebGL query table. An empty attachment returns NONE for OBJECT_TYPE and INVALID_ENUM for OBJECT_NAME, TEXTURE_LEVEL and CUBE_MAP_FACE. A renderbuffer attachment rejects the latter two texture-specific queries with INVALID_ENUM. Native observations are retained under `artifacts/rtt/native-attachment-queries.json`.

## Complete original DOM texture acceptance

Task037 executes unchanged image_data/canvas/image RGBA UBYTE originals at the pinned revision through native, JS and actual Rust. Per backend they pass226/1570/122 assertions, including2D and six-face CubeMap paths and the exposed OffscreenCanvas branch. The whole21-file set passes2433 assertions per backend. Source provenance, actual-core/context metadata, original messages and resource/Promise/GPU diagnostics are recorded under artifacts/cubemap/pr3/cts. [CubeMap report](validation/2026-11-18-cubemap.md)

## Official runner bootstrap

Task038 executes the pinned original webgl-conformance-tests.html and its own list parser/report scheduler. HTMLCanvas context bootstrap preserves receiver-brand checks, a single contextId DOMString conversion, repeated acquisition and context mode conflicts before calling the already initialized selected factory. Selected-core worker/Offscreen acquisition gaps retain explicit provenance. Original scripts and assertions are served unchanged. Native completion metadata leaves the original context-loss/restoration sequence under test control. [Official runner decision](adr/010-official-conformance-adapter.md)

## WebGL1 interface and vertex input

Task 039 follows the pinned WebGL1 IDL operations and constants for facade detection, with explicit capability errors for unsupported core operations and absent optional properties in the current profile. The CTS adapter provides iframe-local instanceof identity without routing reads or writes to a native WebGL prototype. [Pinned IDL](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/webgl.idl)

GLES 2.0.25 sections 2.1.2, 2.6 and 2.8 define primitive assembly, vertex array element layout and conversion. WebGL accepts BYTE, UNSIGNED_BYTE, SHORT, UNSIGNED_SHORT and FLOAT. Valid sizes are 1–4. Stride zero uses the element size. Offset and stride use byte units and must be multiples of the component size. Negative offsets or strides and stride above 255 produce INVALID_VALUE. Misalignment and a nonzero offset with no bound ARRAY_BUFFER produce INVALID_OPERATION. A rejected pointer update retains the earlier state. [Pinned vertex pointer](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#L3412)

An enabled array with no buffer produces INVALID_OPERATION at draw, including an array unused by the active program. An enabled, bound array consumed by the program must cover the selected vertex indices. An unused bound array may be short. Integer input converts to float directly or through normalized conversion. The implementation uses WebGL1's permitted zero-preserving signed rule, max(c / (2^(bits-1) - 1), -1), and unsigned c / (2^bits - 1). Triangle strips alternate winding, and their indexed path treats 65535 as a valid WebGL1 index. WebGPU reserves the all-ones value of the strip index format for restart. [Pinned range checking](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#ATTRIBS_AND_RANGE_CHECKING) · [Pinned signed conversion](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#L4585) · [WebGPU index format](https://www.w3.org/TR/webgpu/#enumdef-gpuindexformat)

Task 058 follows GLES 2.0.25 §§2.7, 2.8, 3.4 and 3.5 for line pairs, strips, loop closure, triangle fan winding and polygon culling. An indexed draw always validates the element type and offset alignment/sign. WebGL1’s No Client Side Arrays clause requires a bound element buffer for every indexed draw. Positive count requires that its storage cover every requested index. Zero count fetches no index bytes; other draw-state checks still apply. The selected index 65535 is an ordinary WebGL1 vertex for every topology. [Pinned WebGL1 draw validation](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#DRAW_OPERATIONS) · [GLES 2.0.25](https://registry.khronos.org/OpenGL/specs/es/2.0/es_full_spec_2.0.pdf)


## ESSL 1.00 expression and depth-range lowering

Task 040 maps ESSL 1.00 sections 5.9, 7.3 and 8.3–8.5 to typed WGSL output. Equal vectors compare all components and unequal vectors differ in any component. Matrices and structures compare their components recursively. A helper takes operand values once before inspecting members, and matrix component multiplication multiplies corresponding column vectors. Scalar geometric builtins follow the ESSL formulas. Mixed overloads splat only the scalar arguments required by WGSL, preserving evaluation order. Floating-point mod uses the ESSL floor formula, with integer remainder retaining the existing arithmetic. The built-in depth range reads the near/far snapshot and computes far minus near from the existing driver uniform. Active built-in fields appear in program reflection under GLES 2.10.4, and their reserved names have no writable uniform location. Original OGLES pixel and shader assertions remain unchanged. [ESSL 1.00](https://registry.khronos.org/OpenGL/specs/es/2.0/GLSL_ES_Specification_1.00.pdf) · [WGSL builtins and expressions](https://www.w3.org/TR/WGSL/#builtin-functions)

## Packed typed texture input

Task 041 follows WebGL1's texImage2D/texSubImage2D rules and GLES 3.7.1–3.7.2 and 3.7.10. RGB accepts 5_6_5 and RGBA accepts 4_4_4_4 and 5_5_5_1. Packed input requires Uint16Array. Each word uses two bytes in the row span, with UNPACK_ALIGNMENT padding between rows. Null definitions produce zero logical channels and a null subimage produces INVALID_VALUE. A recognized but incompatible format/type or a wrong/short view produces INVALID_OPERATION. Subimages and cube completeness use the originally specified type along with format. Decode from the most significant component toward the least significant, normalize by component bit width, and stage RGBA8 using GLES' implementation-selected internal component resolution. Unpack transforms and caller mutation preserve the existing ordered snapshot contract. [WebGL1 texture definitions](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#L2750) · [GLES 2.0.25](https://registry.khronos.org/OpenGL/specs/es/2.0/es_full_spec_2.0.pdf)

## Packed DOM texture input

Task 042 applies the pinned WebGL1 DOM overload and GLES packed component rules to the accepted ImageData, Canvas and HTMLImage profiles. Use the captured unorm8 RGBA rows independently of UNPACK_ALIGNMENT. Apply the existing source colorspace conversion, row flip and alpha premultiplication once, then reduce channel precision to the requested 565, 4444 or 5551 representation. RGB uses opaque alpha after premultiplication. Pass the normalized channels to the existing RGBA8 executor storage. A rejected DOM subimage type mismatch produces INVALID_OPERATION and preserves the prior image. Preserve source validation and synchronous consumption. [DOM upload and conversion](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#TEXIMAGE2D_HTML) · [GLES 2.0.25 packed formats](https://registry.khronos.org/OpenGL/specs/es/2.0/es_full_spec_2.0.pdf)

## Explicit mip-level definitions and sampling

Task 043 follows GLES 2.0.25 sections 3.7.1–3.7.2, 3.7.7–3.7.10 and 3.8.2. An explicit level may be defined before level zero. Bounds use the advertised target limit shifted by the requested level. Nonzero definitions require power-of-two dimensions and cube faces require square images. Texture completeness uses positive base dimensions and all required levels through 1×1 with matching format/type, matching cube faces and the prescribed size at each level. NPOT level-zero sampling requires a non-mip min filter and clamp on S/T. Incomplete textures sample opaque black. A subimage update validates the specified image and preserves earlier queued draws. [Pinned WebGL1 uploads](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#TEXIMAGE2D) · [GLES texture rules](https://registry.khronos.org/OpenGL/specs/es/2.0/es_full_spec_2.0.pdf#page=91)

## Ordered mipmap generation

Task 044 follows GLES 2.0.25 section 3.7.11 and the pinned WebGL1 generateMipmap clause. Validate the target and binding, positive power-of-two base dimensions and cube completeness. Derive levels 1 through q from level zero with the same logical format/type and replace existing images in that range. The shared host uses box reduction. Every derived image reads its predecessor at the point of the GL command, including prior framebuffer writes. [GLES 2.0.25 mipmap generation](https://registry.khronos.org/OpenGL/specs/es/2.0/es_full_spec_2.0.pdf#page=94)

## Cube face framebuffer attachments

Task 045 applies GLES 2.0.25 sections 4.4.3 and 4.4.5 and WebGL1's cube map attachment completeness rule. A level-zero RGBA face is identified by its texture and cube target. All six base faces must have matching square images for the attachment to be complete. Mipmap and sampler completeness are independent. Changing the face preserves the texture reference and content outside the selected image. The query returns the attached face enum, and writes version that single canonical image. Feedback checks retain the texture object identity across cube faces. [Pinned cube map attachment rule](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#L4543-L4549) · [GLES 2.0.25](https://registry.khronos.org/OpenGL/specs/es/2.0/es_full_spec_2.0.pdf)

## Color renderbuffers and framebuffer-to-texture copies

Task 046 applies GLES 2.0.25 sections 4.4.3 and 3.7.2 (tables 4.5 and 3.9) and the pinned WebGL1 read and feedback rules. Color renderbuffers attach to COLOR_ATTACHMENT0, expose their allocated component sizes and retain a single storage generation across attachment identities. A texture copy uses GL lower-left coordinates. The destination channels must be available in the source color format, so an RGB source can supply RGB and LUMINANCE. The exact attached image cannot be the destination. Incomplete framebuffer reads generate INVALID_FRAMEBUFFER_OPERATION. WebGL clips the source rectangle, preserving the corresponding destination texels or leaving zero-initialized texels when defining a new image. The GL unpack state does not apply to framebuffer pixels. [Pinned WebGL1 copies](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#READ_OPERATIONS) · [GLES 2.0.25](https://registry.khronos.org/OpenGL/specs/es/2.0/es_full_spec_2.0.pdf)

## Stencil attachment formats and raster validation

Tasks 047–048 apply GLES 2.0.25 sections 4.1.4, 4.2.2–4.2.3 and 4.4.3–4.4.5 and WebGL1's framebuffer and stencil-specific validation. Model depth, stencil and packed depth-stencil attachment points independently. Incompatible image aspects make the attachment incomplete in the original framebuffer-object-attachment assertions. Concurrent depth/stencil attachment points are unsupported. Validate framebuffer state before draw, clear and reads. Stencil storage initializes to zero, clear uses the front write mask and scissor independently of test enablement, and draws with an enabled test and a stencil attachment compare effective front/back write masks, comparison masks and clamped references. [Pinned attachment rules](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#FBO_ATTACHMENTS) · [Pinned stencil limits](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#STENCIL_SEPARATE_LIMIT) · [WebGPU depth/stencil state](https://www.w3.org/TR/webgpu/#depth-stencil-state)

The default framebuffer uses the actual allocated drawing buffer dimensions, with one pixel as the minimum and the WebGPU device's texture dimension limit as the maximum. The facade reports the actual dimensions and retains the requested canvas dimensions. The WebGPU canvas swapchain follows the requested canvas size, so presentation is constrained by the device size limit independently of the canonical drawing buffer. [WebGL1 drawing buffer](https://registry.khronos.org/webgl/specs/latest/1.0/#THE_DRAWING_BUFFER) · [WebGPU canvas sizing](https://www.w3.org/TR/webgpu/#canvas-context-sizing)

## RGB texture framebuffer targets

Task 049 accepts the implementation-dependent RGB color target combination under GLES 2.0.25 sections 4.1.6, 4.3 and 4.4.5 and the pinned WebGL1 framebuffer and copy rules. The texture storage has implicit opaque alpha. Logical alpha bits are zero, while blending and RGBA readback see destination alpha one. Clear and draw preserve the backing alpha, and texture copies validate the RGB source channels before changing the destination. [GLES 2.0.25](https://registry.khronos.org/OpenGL/specs/es/2.0/es_full_spec_2.0.pdf) · [WebGL1 read operations](https://registry.khronos.org/webgl/specs/latest/1.0/#READ_OPERATIONS)

Task 054 maps location validation to the WebGL1 256-character limit, ESSL 1.00 section 3.1 character set and reserved binding prefixes. Validate the program and link state before query names. A valid, inactive name returns -1 or null. Failure to bind a name preserves existing bindings. [WebGL rules](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#MAX_LOCATION_LENGTHS) · [Source character set](https://registry.khronos.org/OpenGL/specs/es/2.0/GLSL_ES_Specification_1.00.pdf#page=15)

Task 055 covers compressed uploads before enabling any compressed format. The two WebGL1 overloads convert scalar arguments in order and require a fixed-length AllowShared ArrayBufferView. Both cores return a fresh zero-length Uint32Array for COMPRESSED_TEXTURE_FORMATS, validate image targets and bindings, and reject unavailable formats with INVALID_ENUM. Invalid calls preserve existing image storage and contents. The original extension scripts may exercise additional branches on native Chrome when they enable a supported extension. [Compressed texture support](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#COMPRESSED_TEXTURE_SUPPORT) · [Upload binding and format errors](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#COMPRESSEDTEXIMAGE2D)

## Hint and line width state

GLES 2.0.25 §5.2 starts GENERATE_MIPMAP_HINT at DONT_CARE and accepts DONT_CARE, FASTEST and NICEST. An invalid target or mode raises INVALID_ENUM with the stored hint unchanged. With OES_standard_derivatives unavailable, its derivative hint target also raises INVALID_ENUM. GLES §3.4 and §6.2 distinguish the requested line width from the rasterized width. A positive out-of-range request is queryable as the original GLfloat. Zero, negative values and NaN raise INVALID_VALUE and preserve the previous request. The supported aliased raster width range is [1, 1], returned as a fresh two-element Float32Array. [Pinned WebGL NaN rule](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#NAN_LINE_WIDTH) · [Original hint test](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/sdk/tests/conformance/misc/hint.html) · [Original width test](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/sdk/tests/conformance/limits/gl-line-width.html)

### ESSL 1.00 varying arrays

WebGL 1.0 packing restrictions apply GLSL ES 1.00 Appendix A §7 to the full declared extent of a statically used varying array. Scalar/vector elements each occupy one row in a single array. A matrix element occupies one row per column. Both stages must agree on the base type, array shape and length, including arrays of length one. Task 059 preserves the ESSL array in private stage storage, then passes each element or matrix column through a matching WGSL location. Its compiler fixtures cover reversed declaration order, loop indexing and rejection when only element zero of an oversized array is accessed. Packing several independent variables into different components of a shared row remains a separate linker capability. [WebGL packing restrictions](https://registry.khronos.org/webgl/specs/latest/1.0/#PACKING_RESTRICTIONS)

### WebGL1 uniform register limits

Task 060 applies GLSL ES 1.00 §4.3.5 and Appendix A §7 to ANGLE's statically used numeric uniforms in each stage. The configured uniform-vector count determines the register grid. Declared array extents, matrix dimensions, structure fields and component sharing participate in the packing test. The GLES sampler budget and the WGSL physical uniform buffer layout use their own accounting. The WebGL linker rejects an over-limit stage and identifies the affected limit in its info log. [ESSL 1.00](https://registry.khronos.org/OpenGL/specs/es/2.0/GLSL_ES_Specification_1.00.pdf) · [WebGL packing restrictions](https://registry.khronos.org/webgl/specs/latest/1.0/#PACKING_RESTRICTIONS)

## Window-thread OffscreenCanvas context acquisition

Task 061 exposes the existing WebGL1 factory for an OffscreenCanvas owned by the same Window. The drawing buffer and canvas identity belong to that surface. For the official runner's synchronous acquisition, an existing WebGL1 context returns the same object and a different occupied context mode returns null. The OffscreenRenderingContextId enum specifies the accepted strings, while HTMLCanvasElement additionally supports the legacy experimental-webgl alias. A texture upload from a registered rendering context consumes its drawing buffer at the call. [HTML OffscreenCanvas](https://html.spec.whatwg.org/multipage/canvas.html#the-offscreencanvas-interface) · [Pinned WebGL drawing buffer](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#THE_DRAWING_BUFFER)

## Dedicated worker canvas and messages

Task 064 uses an OffscreenCanvas's owning worker and navigator GPU adapter for its WebGL state and drawing buffer. Structured serialization copies an input at postMessage time and detaches transferred buffers immediately. The dedicated worker executes its original classic entry with worker-relative importScripts resolution. Each context record comes from that worker's own core. [HTML dedicated workers](https://html.spec.whatwg.org/multipage/workers.html#dedicated-workers-and-the-worker-interface) · [HTML transferable objects](https://html.spec.whatwg.org/multipage/structured-data.html#transferable-objects)

## Synchronous canvas image observation

The WebGL1 drawing buffer is the image source for same-task Canvas2D drawing and canvas serialization. Task 066 publishes default color writes in GL call order. When premultipliedAlpha is false the compositor consumes the product of stored color and alpha. GL pixel reads retain the unmultiplied RGBA8 values. At small nonzero alpha the browser host uses a floating-point presentation surface to retain channel precision through export. [WebGL drawing buffer](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#THE_DRAWING_BUFFER)

### WebGL1 shader identifier spelling

Task 067 applies the WebGL1 rule permitting consecutive underscores in shader identifiers to the ANGLE WebGL1 parser. Name lookup, distinct bindings and reflection preserve the ESSL spelling. GLSL ES 1.00 §4.3.3 limits attribute declarations to vertex shaders. Section 4.5.4 defines fragment default precision and requires an explicit float precision for the fragment declaration in this original. The pinned double-underscore test exercises all three rules. [WebGL identifier rule](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#DOUBLE_UNDERSCORE_IN_SHADER_IDENTIFIERS) · [ESSL 1.00](https://registry.khronos.org/OpenGL/specs/es/2.0/GLSL_ES_Specification_1.00.pdf)

Task 065 maps polygon offset factor and units and the three enable flags (POLYGON_OFFSET_FILL, SAMPLE_COVERAGE and SAMPLE_ALPHA_TO_COVERAGE) to queryable context state. Polygon offset contributes a slope-dependent term and a format-dependent constant to polygon depth. The public getters retain the requested floats. A one-sample target with SAMPLE_BUFFERS equal to zero bypasses multisample fragment operations. SUBPIXEL_BITS reports the GLES minimum of four for this WebGPU profile. Pinned ANGLE also initializes Caps::subPixelBits to four for its Metal/WebGPU paths. [GLES 2.0.25, sections 3.5.2, 4.1.3 and state tables](https://registry.khronos.org/OpenGL/specs/es/2.0/es_full_spec_2.0.pdf) · [WebGPU depth bias](https://www.w3.org/TR/webgpu/#depth-bias)

### Canvas source before rendering-context selection

HTML’s canvas bitmap starts as transparent black. A texture upload snapshots its current bitmap and leaves the source’s context mode available for the caller. Task 075 uses a private Canvas2D copy when the direct WebGPU external copy reports OperationError. The source origin and the WebGL unpack plan apply to the fallback. [Canvas bitmap](https://html.spec.whatwg.org/multipage/canvas.html#the-canvas-element) · [WebGL texture upload](https://registry.khronos.org/webgl/specs/latest/1.0/#TEXTURE_UPLOAD_SIZE)

### Numeric structure uniforms

GLES 2.0 §2.10.4 exposes basic leaves of uniform structures, including names such as lights[1].color and the first element of lights[0].weights[0]. A basic array leaf carries its own element count and stride. GLSL ES 1.00 §4.2.4 and §4.3.5 require shared structure uniforms to have matching type names, declaration order, field names, types, precision and array shape in both stages. Task 062 retains the original declarations for compatibility checks and uses each stage’s ANGLE layout for writes. [GLES 2.0](https://registry.khronos.org/OpenGL/specs/es/2.0/es_full_spec_2.0.pdf) · [ESSL 1.00](https://registry.khronos.org/OpenGL/specs/es/2.0/GLSL_ES_Specification_1.00.pdf)

### ESSL 1.00 stage linkage and invariance

A statically read fragment varying requires a matching vertex declaration, including reads that later optimization removes. A declared vertex output can remain unwritten. Its value is undefined in ESSL. Refral supplies matching zero-initialized WGSL outputs for these fragment inputs, using ANGLE's emitted scalar/vector types and per-column locations. ESSL 1.00 requires equivalent invariance on user varying pairs. Invariant gl_FragCoord and gl_PointCoord require invariant gl_Position and gl_PointSize respectively. The compiler reflects ANGLE’s qualifier, including the stage-specific pragma and separate invariant declarations, and preserves invariant position on the WGSL vertex output. [ESSL 1.00 §§4.3.6 and 4.6](https://registry.khronos.org/OpenGL/specs/es/2.0/GLSL_ES_Specification_1.00.pdf)

Task 078 maps ESSL 1.00 §4.1.7, §4.3.5 and Appendix A §5 to opaque structure/array fields, constant-index expressions including loop indices and WebGL1 sampler2D/samplerCube texture functions. GLES 2.0 §2.10 and §3.7 assign one integer unit per active sampler element, initialize all units to zero on successful link, and count shared stage usage in the combined limit. Query an array through its base name or an individual index, and a structure through a qualified field name. Set array elements in order with uniform1iv, validate unit range before publishing an update, and check all sampled elements for texture-target conflicts and framebuffer feedback at draw time. [ESSL 1.00](https://registry.khronos.org/OpenGL/specs/es/2.0/GLSL_ES_Specification_1.00.pdf) · [GLES 2.0.25](https://registry.khronos.org/OpenGL/specs/es/2.0/es_full_spec_2.0.pdf) · [Pinned WebGL uniforms](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#L3378)

### WebCodecs frame texture sources

Task 077 covers the VideoFrame member of TexImageSource in WebGL1. Open frames pass through the existing native image extractor using the frame's upload extent and the current WebGL unpack state. Snapshot ownership is independent of later close or transfer. Closed frames have no media resource. The Chrome profile reports INVALID_OPERATION on upload and preserves the destination. [Pinned texture upload sizes](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#TEXTURE_UPLOAD_SIZE) · [WebCodecs VideoFrame rendering](https://www.w3.org/TR/webcodecs/#videoframe-rendering)

### WebGL object interfaces

Task 074 associates resources and query records with their Web IDL interface prototypes in the canvas realm. The private handle registry checks object provenance at conversion. The opaque object’s prototype and extensibility do not supply a logical handle. The context exposes its own WebGL1 implementation methods. [Pinned WebGL1 IDL](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/webgl.idl) · [Web IDL interfaces](https://webidl.spec.whatwg.org/#es-interfaces)


Task 073 maps GL_POINTS to single-sample square sprites. Point size clamps to the implementation range [1, 64]. ESSL gl_PointCoord runs from left to right and top to bottom in the square; non-point draws keep their normal shader entry. The WebGL wide-point clipping clause permits a center beyond the horizontal/vertical volume to contribute covered fragments. Both cores select this GLES behavior and clip before expansion against near and far depth. Polygon culling and polygon depth bias do not affect points. [WebGL1 wide point primitive clipping](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#L4628) · [GLES point rasterization, section 3.3](https://registry.khronos.org/OpenGL/specs/es/2.0/es_full_spec_2.0.pdf)

## Transfer of an OffscreenCanvas rendering result

Task 068 publishes the default drawing buffer before the canvas's transferToImageBitmap call and returns the platform ImageBitmap. Successful transfer discards the default attachment contents. Their next use starts with transparent black (opaque black for an alpha-less context), depth one and stencil zero. Framebuffer bindings, scissor, channel masks and the configured context attributes survive. Worker blob scripts and ImageBitmaps are transferred using browser platform operations. [HTML OffscreenCanvas transfer](https://html.spec.whatwg.org/multipage/canvas.html#dom-offscreencanvas-transfertoimagebitmap-dev) · [Original color/depth/stencil and context-attribute assertions](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/sdk/tests/js/tests/offscreencanvas-transfer-image-bitmap.js)

For a nonpreserved default drawing buffer, composition discards its color, depth and stencil. A standalone OffscreenCanvas has no HTML placeholder to consume its image. Task 094 verifies the transferred and standalone cases with the actual color and a draw dependent on the previous depth or stencil. Its host probe compares the usability of two presentation textures from one publication. A browser can expire both. That observation leaves the semantic attachments intact. [Pinned WebGL drawing buffer](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#THE_DRAWING_BUFFER) · [WebGPU canvas texture expiry](https://www.w3.org/TR/webgpu/#abstract-opdef-expire-the-current-texture) · [Original OffscreenCanvas compositing case](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/sdk/tests/conformance/offscreencanvas/context-attribute-preserve-drawing-buffer.html)

## Simulated WebGL context loss

Task 069 maps the ratified loss extension to the owning semantic core's GL error queue, fresh logical resource namespace and WebGPU host resources. Loss invalidates resource wrappers immediately, including newly created shader/program wrappers. The lost event is queued and cancelable. A subsequent restore requires that the event completed with cancellation and that the extension caused the loss. Two valid pending restore calls queue one restoration. The restored event observes initialized state and fresh handles. The same extension and public context objects survive. Hardware device loss remains independent and does not authorize simulation-based restore. [Pinned loss extension](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/extensions/WEBGL_lose_context/extension.xml) · [Pinned WebGL context events](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#CONTEXT_LOST)

Task 082 applies ESSL 1.00 expression statements, short circuiting, right-associative assignments and non-void return semantics to WGSL lowering. A discarded result can still mutate live state. A taken explicit return preserves its value. Exhausting a non-void function without a return leaves the value undefined. Vector components are writable ESSL l-values and a nested assignment yields the assigned value. [ESSL 1.00](https://registry.khronos.org/OpenGL/specs/es/2.0/GLSL_ES_Specification_1.00.pdf) · [WGSL statements](https://www.w3.org/TR/WGSL/#statements)

Task 080 maps realm interface inheritance and receiver validation to the Web IDL interface prototype and regular-operation rules. Reading an operation from the Refral prototype and applying it to a compatible context uses that receiver's state. Context attributes and constants use the pinned WebGL1 IDL. The initial effective drawing buffer format is RGB8 for an opaque target and RGBA8 otherwise. [Web IDL operations](https://webidl.spec.whatwg.org/#es-operations) · [WebGL drawingBufferFormat](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#DOM-WebGLRenderingContext-drawingBufferFormat)

## OES vertex array object state

Task 083 assigns the element buffer and vertex array pointer/enable descriptors to the bound VAO. Generic vertex attribute values and ARRAY_BUFFER are context-wide. A deleted buffer detaches from the active VAO on its first deletion and remains available through references held by other arrays. isVertexArrayOES returns false for a foreign object without setting an error. Foreign bind/delete and binding an already deleted array generate INVALID_OPERATION. Context restoration resets enabled extension queries and object namespaces. [Ratified extension and deletion rules](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/extensions/OES_vertex_array_object/extension.xml) · [Original WebGL1 extension case](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/sdk/tests/conformance/extensions/oes-vertex-array-object.html)


## Floating-point texture extension

Task 084 maps Float32Array/null and DOM uploads to each base format's component count, row alignment and GLES component expansion. Float textures preserve IEEE 32-bit component range, require nearest magnification and either nearest or nearest-mipmap-nearest minification, and use the incomplete sampling result for the other filters. The sample-only profile rejects float framebuffer attachments and framebuffer copies into float images. Enabling the extension belongs to each context generation and preserves extension object identity for repeated calls. [Ratified WebGL extension](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/extensions/OES_texture_float/extension.xml) · [GLES floating-point textures](https://registry.khronos.org/OpenGL/extensions/OES/OES_texture_float.txt)

Task 089 maps matrix vertex attributes to contiguous generic attribute locations in column order. BindAttribLocation and GetAttribLocation use the first column. Every column independently reads its enabled array or its current generic attribute value, including pointer format, stride and offset. Range checks cover each enabled active column before a draw. WebGL1 core draws advance arrays per vertex. Nonzero divisors are an operation of the optional ANGLE_instanced_arrays extension. [GLES 2.0 vertex arrays and vertex shaders](https://registry.khronos.org/OpenGL/specs/es/2.0/es_full_spec_2.0.pdf) · [WebGL attribute range checking](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#ATTRIBS_AND_RANGE_CHECKING)

Task 090 enables the expression and call-depth checks used by the pinned ANGLE WebGL configuration. Compile failures return shader status and diagnostics through the ordinary public API. [ANGLE WebGL options](https://github.com/google/angle/blob/a03f7cbe9746a577b50629b78f10505744a40291/src/libANGLE/Shader.cpp#L637)

## sRGB textures and attachments

Task 091 uses encoded RGB bytes for SRGB_EXT and SRGB_ALPHA_EXT UNSIGNED_BYTE image uploads. Sampling decodes RGB, and writable SRGB_ALPHA_EXT textures and SRGB8_ALPHA8_EXT renderbuffers encode the linear fragment color after blending. Alpha remains linear. The source color space, pixel store conversion and drawing-buffer color space are separate from an image's internal format. WebGL 1's extension adds texture upload and renderbuffer formats, attachment encoding queries and the generateMipmap restriction. The framebuffer copy entry points retain the legacy valid formats. [WebGL EXT_sRGB](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/extensions/EXT_sRGB/extension.xml) · [GLES EXT_sRGB](https://registry.khronos.org/OpenGL/extensions/EXT/EXT_sRGB.txt)

## Equal-size HTML canvas assignment

Task 100 verifies the unchanged color, depth and stencil at equal size with original 41. A change to the WebGPU canvas texture can also result from assigning an HTML width or height attribute before any compositor update. The WebGL attachment clear rules apply on real resize and after a nonpreserved drawing buffer is consumed. Canvas dimension changes leave the current GL viewport, bindings and error queue intact. The hardware regression also records same-stack Canvas2D and microtask observations. [Pinned WebGL drawing buffer and viewport](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#THE_DRAWING_BUFFER) · [Original resize, depth, stencil and scissor assertions](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/sdk/tests/conformance/canvas/render-after-resize-test.html) · [HTML canvas dimension changes](https://html.spec.whatwg.org/multipage/canvas.html#the-canvas-element)

## Texture upload destination color space

Task 108 exposes the per-context `unpackColorSpace` attribute with the sRGB default and Display P3 selection. Convert DOM source RGB into that encoding before format packing. The legacy NONE flag preserves source RGB encoding. ImageBitmap ignores the three legacy unpack flags, retains its creation-time orientation and alpha handling, and still uses the selected destination encoding. Preserve straight ImageData alpha through conversion. TypedArray pixels retain their uploaded values. Keep useful spec-derived NONE checks even where Chrome natively converts Canvas and ImageData. [Pinned upload rule](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#TEXIMAGE2D_HTML) · [Pixel storage](https://github.com/KhronosGroup/WebGL/blob/39443210f7f81db4773eb104facadfb85d05dfa4/specs/latest/1.0/index.html#PIXEL_STORAGE_PARAMETERS) · [Task 108](tasks/108-unpack-color-space.md)

## Core extensions mapped to WebGPU

Task 109 makes the uint index type, min/max blend equations and nonzero framebuffer texture levels available after enabling their corresponding WebGL1 extensions. Validate range, alignment and element data before drawing. Map min/max to unit-factor blend components and retain the stored GL factor values. Use the attached level for framebuffer queries, target dimensions and version updates. Sampling feedback is limited to the levels the complete sampler can reach. [Index extension](https://registry.khronos.org/webgl/extensions/OES_element_index_uint/) · [Blend extension](https://registry.khronos.org/webgl/extensions/EXT_blend_minmax/) · [Framebuffer mip extension](https://registry.khronos.org/webgl/extensions/OES_fbo_render_mipmap/)

## GLSL extensions backed by WGSL

Task 110 gates each ESSL extension by the enabled context extensions at compile time. Derivative operations lower to WGSL derivatives. The derivative hint accepts the GLES hint modes and starts at DONT_CARE. The fragment-depth extension maps gl_FragDepthEXT to frag_depth. Explicit LOD and gradient builtins select WebGPU sampling operations while retaining projection and sampler-array semantics. [Derivatives](https://registry.khronos.org/webgl/extensions/OES_standard_derivatives/) · [Fragment depth](https://registry.khronos.org/webgl/extensions/EXT_frag_depth/) · [Texture LOD](https://registry.khronos.org/webgl/extensions/EXT_shader_texture_lod/) · [WGSL sampling](https://www.w3.org/TR/WGSL/#texture-builtin-functions)

## Polygon offset clamp and translated source

Task 111 sets the factor, units and signed clamp together and clears the clamp with the unextended polygonOffset call. The extension's pname is accepted only after enablement. The signed clamp bounds the offset in the appropriate direction. Task 112 returns the latest successful translation owned by the shader's context. A source update keeps the existing compilation until recompile. Uncompiled or failed shaders return an empty string. [Polygon offset clamp](https://registry.khronos.org/webgl/extensions/EXT_polygon_offset_clamp/) · [Translated shader source](https://registry.khronos.org/webgl/extensions/WEBGL_debug_shaders/)

Task 113 makes float textures with linear filters complete when the float-linear extension is enabled and all other requirements hold. The device must provide float32-filterable. Before enablement the existing float filter restrictions remain in force. [Float linear filtering](https://registry.khronos.org/webgl/extensions/OES_texture_float_linear/) · [WebGPU device feature](https://www.w3.org/TR/webgpu/#float32-filterable)

Task 114 treats DEPTH_CLAMP_EXT as a validated capability only after enabling the extension. Clipping along the Z planes is disabled through the WebGPU primitive state while side-plane clipping remains active. Both core snapshots carry the per-draw state, and the facade gates exposure on the required WebGPU device feature. [WebGL depth clamp](https://registry.khronos.org/webgl/extensions/EXT_depth_clamp/) · [WebGPU primitive state](https://www.w3.org/TR/webgpu/#primitive-state)

## Node native WebGL1 parity

Task 179 reuses the pinned Buffer, program, raster, texture and readback
validation above in the native Rust adapter. Compressed upload overloads
reach the same binding and format validation as Browser Rust. Depth clamp
state and signed polygon bias clamp are ordered with the consuming draw,
and device capability is separate from extension enablement. A Node canvas
snapshot observes its default framebuffer without changing the source's
current binding. The snapshot supplies straight RGBA8 using the source
context's premultiplication setting and the upload applies the destination
unpack flags once. Node does not perform compositor-driven default-buffer
discard. Real Dawn loss can recreate a device after a canceled loss event,
whereas a simulated loss still requires the extension's asynchronous
restore. [Task 179](tasks/179-native-webgl1-parity-cts.md)

[Task 184](tasks/184-native-command-batch.md) changes only the Node
transport. Fixed float lists are consumed by value at the public call.
Logical handle ownership, linked uniform types, matrix transpose, and
draw range and mode errors are still validated by the core in FIFO
order. Queries, resource updates, context loss and resize cannot overtake
that FIFO. A queued draw retains the program, bindings and default target
dimensions at its position in the API sequence. Original uniform, VAO,
draw and error CTS identities remain unchanged.
