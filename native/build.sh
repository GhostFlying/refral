#!/bin/bash
set -euo pipefail
root=$(git rev-parse --show-toplevel)
cd "$root"
src=${CHROMIUM_SRC:-"$HOME/WORKSPACE/chromium/src"}
out="$src/out/Default"
build="$root/artifacts/node-dawn"
mkdir -p "$build"
fail() { printf 'refral native build: %s\n' "$*" >&2; exit 1; }
[[ $(uname -s)-$(uname -m) == Darwin-arm64 ]] || fail 'Apple arm64 macOS is required. Use pnpm check for portable verification.'
[[ $(node -p '[process.version, process.versions.modules, process.versions.v8, process.arch].join(" ")') == 'v24.14.0 137 13.6.233.17-node.41 arm64' ]] ||
  fail 'Use the locked arm64 Node 24.14.0 toolchain (ABI 137, V8 13.6.233.17-node.41).'
[[ $# == 0 || ( $# == 1 && $1 == --rust-only ) ]] || fail 'Usage: pnpm native:build [--rust-only]'
pin() {
  local dir=$1 expected=$2 observed
  observed=$(git -C "$dir" rev-parse HEAD 2>/dev/null) || fail "Missing checkout at $dir. Set CHROMIUM_SRC to the pinned source root."
  [[ $observed == "$expected" ]] || fail "$dir is at $observed; expected $expected."
}
pin "$src" 77a6c69fa3d914688d149bfa4f427f9be4bcc1cb
pin "$src/third_party/angle" d1c0f87e4626e19a4803cda526afa7eeffbe109a
pin "$src/third_party/dawn" 922930e3193753e58591f14a96ab116e5d630964
node_headers="$(dirname "$(command -v node)")/../include/node"
jpeg="$out/obj/third_party/libjpeg_turbo"
for file in "$node_headers/node.h" "$out"/lib{dawn_native,dawn_proc,skia}.dylib \
  "$out/gen/third_party/dawn/include/dawn/webgpu.h" "$jpeg"/{libjpeg,libjpeg12,libjpeg16,libsimd}.a; do
  [[ -r $file ]] || fail "Missing $file. Check the locked Node headers and build the pinned Chromium arm64 components under $out."
done
export TMPDIR="$build/tmp/"
mkdir -p "$TMPDIR"
cargo build --locked --release -p refral-native --target-dir "$build/target"
common=(-O3 -std=c++20 -fno-rtti -bundle -undefined dynamic_lookup
  -I"$node_headers"
  -Inative/include -Inative/dawn-host
  -I"$src/third_party/dawn/include" -I"$out/gen/third_party/dawn/include"
  -L"$out" -ldawn_native -ldawn_proc -Wl,-rpath,"$out")
if [[ ${REFRAL_V8_FAST_API:-0} == 1 ]]; then
  fast_header=${REFRAL_V8_FAST_HEADER:-"$node_headers/v8-fast-api-calls.h"}
  if [[ ! -f "$fast_header" && -z ${REFRAL_V8_FAST_HEADER:-} ]]; then
    fast_header="$build/v8-fast-api-calls.h"
  fi
  if [[ ! -f "$fast_header" && -z ${REFRAL_V8_FAST_HEADER:-} ]]; then
    curl -fsSL https://raw.githubusercontent.com/nodejs/node/v24.14.0/deps/v8/include/v8-fast-api-calls.h -o "$fast_header"
  fi
  echo "c6c8b22ebf8014ef5b1cb04bec2af7549754cede52b745474aae1762e060b842  $fast_header" | shasum -a 256 -c - ||
    fail 'V8 Fast API header missing or checksum mismatch. Use the exact Node v24.14.0 source header.'
  fast_flags=(-DREFRAL_V8_FAST_API -I"$(dirname "$fast_header")")
else
  fast_flags=()
fi
clang++ "${common[@]}" ${fast_flags[@]+"${fast_flags[@]}"} -DMANGLE_JPEG_NAMES -I"$src/third_party/libjpeg_turbo/src" \
  -I"$src/third_party/skia" -lskia -framework ImageIO -framework CoreFoundation \
  native/dawn-host/{device,abi,host}.cc native/node-addon/{addon,image-codec}.cc \
  "$build/target/release/librefral_native.a" \
  "$jpeg"/{libjpeg,libjpeg12,libjpeg16,libsimd}.a -o "$build/refral.node"
node -e 'console.log(require(process.argv[1]).prepare())' "$build/refral.node"
node native/build-node.mjs
if [[ "${1:-}" == "--rust-only" ]]; then exit 0; fi
python3 benchmarks/native-dawn/link-angle.py "$out" "$build/libprobe_angle.dylib"
clang++ "${common[@]}" -I"$src/third_party/angle/include" \
  native/dawn-host/device.cc native/node-addon/angle.cc -L"$build" -lprobe_angle \
  -Wl,-rpath,"$build" -o "$build/angle.node"
