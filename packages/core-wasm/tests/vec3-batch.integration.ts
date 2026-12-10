import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { createCommandBatch } from '../src/batch';

it('preserves vec3 wire bits across caller mutation, memory growth and a reentrant capacity drain', async () => {
  const module = await WebAssembly.compile(await readFile(new URL(
    process.env.REFRAL_WASM_TEST_PATH ?? '../../../artifacts/core-wasm/refral_core.wasm', import.meta.url)));
  const raw = new WebAssembly.Instance(module).exports;
  expect((raw.rf_init as Function)(1, 1024 * 1024)).toBe(1);
  const memory = raw.memory as WebAssembly.Memory;
  const pointer = (raw.rf_batch_input_pointer as Function)() as number;
  const observed: number[][] = [];
  const wrapped = { ...raw };
  const name = typeof raw.rf_batch_run_state === 'function' ? 'rf_batch_run_state' :
    typeof raw.rf_batch_run_compact === 'function' ? 'rf_batch_run_compact' : 'rf_batch_run';
  const capability = raw.rf_batch_optional_capabilities;
  const localFixed = typeof capability === 'function' && !!(capability() & 64);
  const header = localFixed ? 12 : 24;
  const stride = header + 12;
  const capacity = (localFixed ? 512 : 128) * 1024;
  const run = raw[name] as (...args: number[]) => number;
  wrapped[name] = (...args: number[]) => {
    const packet = new DataView(memory.buffer, pointer, args[0]);
    for (let offset = 0; offset < packet.byteLength;) {
      const opcode = packet.getUint32(offset, true);
      if (opcode === 19) { offset += 16; continue; }
      expect(opcode).toBe(localFixed ? 65 : 10);
      if (!localFixed) expect(packet.getUint32(offset + 20, true)).toBe(3);
      observed.push([0, 4, 8].map(field => packet.getUint32(offset + header + field, true)));
      offset += stride;
    }
    return run(...args);
  };
  const batch = createCommandBatch(wrapped, (start, length) => new Uint8Array(memory.buffer, start, length),
    () => {}, { width: 1, height: 1 }, 1)!;
  const bits = [0x7fa12345, 0x80000000, 0xffc01234];
  const words = new Uint32Array([0, ...bits, 0]);
  const values = new Float32Array(words.buffer, 4, 3);
  let reentered = false;
  batch.bindVertexArray(null, () => {
    memory.grow(1);
    batch.enqueue('uniform3fv', [null, new Float32Array([1, 2, 3])]);
    reentered = true;
  });
  const count = Math.floor((capacity - 16) / stride);
  for (let index = 0; index < count + 1; index++) batch.enqueue('uniform3fv', [null, values]);
  expect(reentered).toBe(true);
  words.fill(0);
  batch.drain();
  expect(observed).toHaveLength(count + 2);
  expect(observed.slice(0, count)).toEqual(Array(count).fill(bits));
  expect(observed.slice(-2)).toEqual([[0x3f800000, 0x40000000, 0x40400000], bits]);
});
