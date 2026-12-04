import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { createCommandBatch } from '../src/batch';

it.each([false, true])('writes scalar records supported by the actual module (mask export: %s)', async mask => {
  const module = await WebAssembly.compile(await readFile(new URL(
    process.env.REFRAL_WASM_TEST_PATH ?? '../../../artifacts/core-wasm/refral_core.wasm', import.meta.url)));
  const raw = new WebAssembly.Instance(module).exports;
  expect((raw.rf_init as Function)(1, 1024 * 1024)).toBe(1);
  const wrapped = { ...raw };
  if (mask) delete wrapped.rf_batch_uniform1f_opcode;
  const narrow = typeof wrapped.rf_batch_uniform1f_opcode === 'function';
  const memory = raw.memory as WebAssembly.Memory;
  const pointer = (raw.rf_batch_input_pointer as Function)() as number;
  const batch = createCommandBatch(wrapped, (start, length) => new Uint8Array(memory.buffer, start, length),
    () => {}, { width: 1, height: 1 }, 1)!;
  const stride = narrow ? 24 : 48;
  const values = [-0, NaN, 1.0000000000000002];
  expect(batch.enqueue('uniform1f', [null, '0'])).toBe(false);
  expect(batch.enqueue('uniform1f', [null, 0, 0])).toBe(false);
  for (const value of values) expect(batch.enqueue('uniform1f', [null, value])).toBe(true);
  expect(batch.enqueue('uniform2f', [null, 1, 2])).toBe(true);
  const handle = { kind: 'uniform-location', contextId: 9, slot: 12, generation: 3 };
  expect(batch.enqueue('uniform1f', [handle, 7])).toBe(true);
  const wire = new DataView(memory.buffer, pointer);
  values.forEach((value, index) => {
    expect(wire.getUint32(index * stride, true)).toBe(narrow ? 29 : 0);
    expect(wire.getFloat64(index * stride + 16, true)).toBe(value);
  });
  const last = values.length * stride + 48;
  expect([4, 8, 12].map(offset => wire.getUint32(last + offset, true))).toEqual([9, 12, 3]);
  batch.drain();
  expect(batch.stats.inputBytes).toBe(last + stride);
  expect((raw.rf_get_error as Function)()).toBe(0x0502);
  expect((raw.rf_get_error as Function)()).toBe(0);
  if (narrow) {
    const packet = new DataView(memory.buffer, pointer);
    packet.setUint32(0, 29, true);
    expect((raw.rf_batch_run as Function)(23, 1, 1) >>> 0).toBe(0xffff_ffff);
  }
  expect((raw.rf_mark_lost as Function)()).toBe(1);
  expect((raw.rf_get_error as Function)()).toBe(0x9242);
  // Loss resets the Rust transport and invalidates the old arena pointer.
  const lost = createCommandBatch(wrapped, (start, length) => new Uint8Array(memory.buffer, start, length),
    () => {}, { width: 1, height: 1 }, 1)!;
  expect(lost.enqueue('uniform1f', [handle, 1])).toBe(true);
  expect(lost.enqueue('uniformMatrix2fv', [handle, true, new Float32Array([1, 2, 3])])).toBe(true);
  lost.drain();
  expect((raw.rf_get_error as Function)()).toBe(0);
});
