#!/bin/bash
set -euo pipefail
root=$(git rev-parse --show-toplevel)
cd "$root"
src=${CHROMIUM_SRC:-"$HOME/WORKSPACE/chromium/src"}
out="$src/out/Default"
build="$root/artifacts/node-dawn"
mkdir -p "$build"
test "$(uname -s)-$(uname -m)" = Darwin-arm64
test "$(node -v)" = v24.14.0
test "$(git -C "$src" rev-parse HEAD)" = 77a6c69fa3d914688d149bfa4f427f9be4bcc1cb
test "$(git -C "$src/third_party/angle" rev-parse HEAD)" = d1c0f87e4626e19a4803cda526afa7eeffbe109a
test "$(git -C "$src/third_party/dawn" rev-parse HEAD)" = 922930e3193753e58591f14a96ab116e5d630964
export TMPDIR="$build/tmp/"
mkdir -p "$TMPDIR"
cargo build --locked --release -p refral-native --target-dir "$build/target"
common=(-O3 -std=c++20 -fno-rtti -bundle -undefined dynamic_lookup
  -I"$(dirname "$(command -v node)")/../include/node"
  -Inative/include -Inative/dawn-host
  -I"$src/third_party/dawn/include" -I"$out/gen/third_party/dawn/include"
  -L"$out" -ldawn_native -ldawn_proc -Wl,-rpath,"$out")
jpeg="$out/obj/third_party/libjpeg_turbo"
clang++ "${common[@]}" -DMANGLE_JPEG_NAMES -I"$src/third_party/libjpeg_turbo/src" \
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
