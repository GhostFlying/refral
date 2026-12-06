# Third-party provenance

## ANGLE and Emscripten

The compiler package pins upstream revisions and the Emscripten SDK version in `packages/compiler/dependencies.json`. Its third-party notice documents compiler source selection, license, and local build adaptations. Acquired sources and SDK distributions live under `artifacts/compiler`.

## WebGL Fundamentals

`fixtures.lock.json` pins the render-to-texture example and helper resources from gfxfundamentals/webgl-fundamentals. The original source is fetched under `third_party/demo`, including `webgl/license.html`. The deterministic adapter changes context/canvas acquisition and frame scheduling. It preserves shader and rendering code. Generated adapter provenance is included in its header and `artifacts/fixtures/manifest.json`.

## Khronos WebGL CTS

`fixtures.lock.json` pins KhronosGroup/WebGL, licensed under MIT. `tools/deps-fixtures.mjs` fetches selected original test HTML, original test utilities, styles, and `LICENSE.txt` under `third_party/cts`. The iframe-scoped context bootstrap and assertion-result collection are project code. Original test identity, scripts, and assertions are retained.

## JavaScript dependencies

Exact direct versions are recorded in `package.json`. `pnpm-lock.yaml` pins the dependency graph and integrity values. Installed packages retain their upstream license notices.

## Rust binding dependencies

The semantic crate remains dependency-free. The Wasm binding pins serde 1.0.228 and serde_json 1.0.145 for command and compiler metadata. Cargo.lock records registry provenance and checksums for their complete graph. Cargo registry source packages retain upstream license files. The following expressions were read from the locked Cargo metadata.

| Packages | License expression |
| --- | --- |
| serde, serde_core, serde_derive, serde_json, itoa, proc-macro2, quote, syn | MIT OR Apache-2.0 |
| memchr | Unlicense OR MIT |
| ryu | Apache-2.0 OR BSL-1.0 |
| unicode-ident | (MIT OR Apache-2.0) AND Unicode-3.0 |

## Three.js large-scene benchmarks

The scene code in `benchmarks/three-large.ts` adapts the separate-mesh path from the Three.js instancing-performance example and the interactive-cubes example. Both use Three.js r162. The example code's MIT license is retained at `examples/three-shapes/LICENSE`. The example paths, revision and original Suzanne geometry checksum are recorded in `fixtures.lock.json`. The optional benchmark fetches that model into `artifacts/three-scene-assets/`.

## External WebGL1 benchmarks

The acquisition script pins Git revisions and retains the upstream files under ignored `artifacts/external-benchmarks/sources/`. The Refral runner supplies the context selection, clock and measurement code. The WebGL Samples repository specifies BSD-3-Clause with per-file exceptions. The Animometer extraction identifies its WebKit provenance in its README. Mozilla's AreWeFastYet license explicitly distinguishes the bundled third-party benchmarks from its MPL-2.0 harness. Unity player binaries and assets are fetched from that pinned upstream checkout. [WebGL Samples](https://github.com/WebGLSamples/WebGLSamples.github.io) · [Animometer extraction](https://github.com/kenrussell/webgl-animometer) · [Mozilla AreWeFastYet](https://github.com/mozilla/arewefastyet)

## Native Animometer comparison

The optional Mini benchmark links the local Chromium component build of ANGLE and Dawn. Their source checkouts retain their licenses and third-party notices. The benchmark uses Node 24.14.0 headers and obtains the matching V8 Fast API header from the Node distribution source under its original V8 license. The native build script pins and verifies its SHA-256 and the Chromium, ANGLE and Dawn revisions. The benchmark's isolated Cargo lock records the serde_json graph. [Build and revisions](benchmarks/native-dawn/build.sh)

## Native Node image service

The local native addon links libjpeg-turbo 3.1.0 (revision
`20ade4dea9589515a69793e447a6c6220b464535`, IJG and BSD-3-Clause) and
skcms from the same pinned Chromium component build as Dawn. The Chromium
checkout retains the respective notices under
`third_party/libjpeg_turbo/LICENSE.md.chromium` and
`third_party/skia/modules/skcms/LICENSE`. ImageIO supplies EXIF orientation on
macOS. The PNG path uses the existing pinned pngjs package. None of the native
components are needed by the package import or the Linux required checks.
See [Task 176](docs/tasks/176-native-textures-aquarium.md) for decoder verification.

The optional `REFRAL_V8_FAST_API=1` native build uses the BSD-licensed
`deps/v8/include/v8-fast-api-calls.h` from the Node.js `v24.14.0` source
distribution, with upstream V8 terms in `deps/v8/LICENSE`. The locked Node
ABI is 137 and V8 is `13.6.233.17-node.41`. The header checksum is
`c6c8b22ebf8014ef5b1cb04bec2af7549754cede52b745474aae1762e060b842`.
The arm64 binary headers did not ship this file. The build verifies the
checksum for either a supplied or fetched source header. The normal native
build does not fetch it, and portable builds do not use it.

## Node CTS platform fixtures

The Node CTS command uses pinned jsdom for HTML parsing, script/include
ordering and DOM realms, and `@napi-rs/canvas` for an actual Skia Canvas2D
raster surface. They are test dependencies, not substitutes for Dawn WebGL.
The locked versions and transitive packages are in `pnpm-lock.yaml`.
Khronos sources remain unchanged under the existing WebGL CTS license.
