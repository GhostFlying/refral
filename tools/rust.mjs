import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, mkdir, copyFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { findTool } from './environment.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const toolchain = await readFile(resolve(root, 'rust-toolchain.toml'), 'utf8');
const channel = toolchain.match(/^channel\s*=\s*"([^"]+)"/m)?.[1];
if (!channel) throw new Error('The root Rust toolchain requires a pinned channel.');
const rustup = process.env.REFRAL_RUSTUP ?? await findTool('rustup');
if (!rustup) throw new Error('Install rustup and the toolchain specified in rust-toolchain.toml.');

function cargo(args, extraEnv = {}) {
  const result = spawnSync(rustup, ['run', channel, 'cargo', ...args], {
    cwd: root,
    env: { ...process.env, ...extraEnv },
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const operation = process.argv[2];
if (operation === 'check') {
  cargo(['fmt', '--all', '--', '--check']);
  cargo(['clippy', '--workspace', '--all-targets', '--locked', '--', '-D', 'warnings']);
} else if (operation === 'test') {
  cargo(['test', '--workspace', '--locked']);
} else if (operation === 'abi') {
  const target = await mkdtemp(resolve(tmpdir(), 'refral-native-abi-'));
  try {
    const run = (command, args, capture = false) => {
      const result = spawnSync(command, args, {
        cwd: root, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      });
      if (result.error) throw result.error;
      if (capture && result.stderr) process.stderr.write(result.stderr);
      if (result.status !== 0) throw new Error(`${command} failed with status ${result.status}`);
      return result.stderr;
    };
    // Ask the active Rust toolchain for platform-specific staticlib dependencies.
    const log = run(rustup, ['run', channel, 'cargo', 'rustc', '--locked', '-p', 'refral-native',
      '--lib', '--target-dir', target, '--', '--print=native-static-libs'], true);
    const nativeLibs = log.match(/^note: native-static-libs: +(.+)$/m)?.[1]?.trim().split(/\s+/);
    if (!nativeLibs) throw new Error('Could not determine the Rust static library linker arguments.');
    const output = resolve(target, 'check-abi');
    run(process.env.CXX || 'c++', ['-std=c++20', '-Inative/include', 'native/dawn-host/abi.cc',
      'native/dawn-host/abi-test.cc', resolve(target, 'debug/librefral_native.a'), ...nativeLibs, '-o', output]);
    run(output, []);
    console.log('Native C++/Rust ABI sizes, alignments, and offsets agree.');
  } finally {
    await rm(target, { force: true, recursive: true });
  }
} else if (operation === 'build') {
  const flags = [process.env.RUSTFLAGS ?? '', '-C link-arg=--export-memory'].filter(Boolean).join(' ');
  cargo(['build', '--release', '--target', 'wasm32-unknown-unknown', '-p', 'refral-wasm', '--locked'], { RUSTFLAGS: flags });
  const source = resolve(root, 'target/wasm32-unknown-unknown/release/refral_wasm.wasm');
  const output = resolve(root, 'artifacts/core-wasm/refral_core.wasm');
  await mkdir(dirname(output), { recursive: true });
  await copyFile(source, output);
  const binary = await readFile(output);
  const bytes = binary.byteLength;
  const module = await WebAssembly.compile(binary);
  const imports = WebAssembly.Module.imports(module);
  if (imports.length) throw new Error('The formal Rust module requires unexpected host imports.');
  const exports = new WebAssembly.Instance(module, {}).exports;
  const abi = exports.rf_abi_version?.();
  const resourceProtocol = exports.rf_resource_protocol_version?.();
  const readbackProtocol = exports.rf_readback_protocol_version?.();
  const domUploadProtocol = exports.rf_dom_upload_protocol_version?.();
  const directCommandProtocol = exports.rf_direct_command_protocol_version?.();
  const batchProtocol = exports.rf_batch_protocol_version?.();
  if (typeof exports.rf_draw_buffer_pointer !== 'function')
    throw new Error('The formal Rust module requires a draw Buffer resolver.');
  if (abi !== 7 || resourceProtocol !== 8 || readbackProtocol !== 1 || domUploadProtocol !== 2)
    throw new Error('The formal Rust module requires ABI7/resource8/readback1/DOM upload2.');
  if (directCommandProtocol !== 1 || ['rf_direct_scalar', 'rf_direct_list_prepare', 'rf_direct_list_commit']
    .some(name => typeof exports[name] !== 'function'))
    throw new Error('The formal Rust module requires direct command protocol v1.');
  const batchNumericOpcodeMax = exports.rf_batch_numeric_opcode_max?.();
  if (batchNumericOpcodeMax < 28 || batchNumericOpcodeMax === undefined)
    throw new Error('The release module must accept batched frontFace.');
  const compactDraws = typeof exports.rf_batch_run_compact === 'function';
  if (!compactDraws) throw new Error('The release module must support compact draw replies.');
  if (batchProtocol !== 1 || ['rf_batch_run', 'rf_batch_input_pointer', 'rf_batch_output_pointer']
    .some(name => typeof exports[name] !== 'function'))
    throw new Error('The formal Rust module requires batch protocol v1.');
  await writeFile(resolve(dirname(output), 'build.json'), JSON.stringify({
    channel, target: 'wasm32-unknown-unknown', profile: 'release', bytes,
    sha256: createHash('sha256').update(binary).digest('hex'), abi, resourceProtocol, readbackProtocol, domUploadProtocol,
    directCommandProtocol, batchProtocol, batchNumericOpcodeMax, compactDraws, imports,
  }, null, 2) + '\n');
  console.log(`Built formal semantic core Wasm (${bytes} bytes).`);
} else {
  throw new Error('Use node tools/rust.mjs check, test, abi, or build.');
}
