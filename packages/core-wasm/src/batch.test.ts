import { expect, it, vi } from 'vitest';
import type { DrawingSurface } from '@refral/core-api';
import { Reader, createCommandBatch } from './batch';

function setup(version: number | undefined = 1, exportsToOmit: string[] = [], offset = 8) {
  const bytes = new Uint8Array(128 * 1024 + offset);
  const stateRun = vi.fn(() => 0);
  const finish = vi.fn();
  const regularRun = vi.fn(() => 0);
  const exports: Record<string, WebAssembly.ExportValue> = {
    rf_batch_protocol_version: () => 1,
    rf_batch_input_pointer: () => offset,
    rf_batch_run: regularRun,
    rf_batch_output_pointer: () => 0,
    rf_batch_state_opcodes: () => version,
    rf_batch_numeric_opcode_max: () => 28,
    rf_batch_uniform1f_opcode: () => 29,
    rf_batch_uniform1f_local_opcode: () => 64,
    rf_batch_run_state: stateRun,
    rf_batch_finish_state_reply: finish,
  };
  for (const name of exportsToOmit) delete exports[name];
  const batch = createCommandBatch(exports, (start, length) => bytes.subarray(start, start + length),
    () => {}, { width: 2, height: 3 }, 18)!;
  return { batch, stateRun, regularRun, finish, wire: new DataView(bytes.buffer, offset) };
}

it('writes exact u32, i32, Boolean, f64 and generational bind records without eliding repeats', () => {
  const { batch, wire, stateRun, finish } = setup();
  const handle = { kind: 'buffer', contextId: 18, slot: 5, generation: 8 };
  const wideOffset = -0x1_0000_0002;
  expect(batch.bindBuffer(0x8892, handle)).toBe(true);
  expect(batch.enqueue('vertexAttribPointer', [0xffff_ffff, -1, 0x1406, true, -4, wideOffset])).toBe(true);
  expect(batch.enqueue('colorMask', [true, false, true, false])).toBe(true);
  expect(batch.enqueue('clearDepth', [-0])).toBe(true);
  expect(batch.enqueue('clearDepth', [-0])).toBe(true);
  expect(batch.enqueue('bindFramebuffer', [0x8d40, null])).toBe(true);
  expect(batch.enqueue('clearStencil', [-1])).toBe(true);
  expect([0, 4, 8, 12, 16].map(i => wire.getUint32(i, true))).toEqual([30, 0x8892, 18, 5, 8]);
  expect([20, 24, 28, 32, 36, 40].map(i => wire.getUint32(i, true))).toEqual([35, 0xffff_ffff, 0xffff_ffff, 0x1406, 1, 0xffff_fffc]);
  expect(wire.getFloat64(44, true)).toBe(wideOffset);
  expect([52, 56, 60, 64, 68].map(i => wire.getUint32(i, true))).toEqual([37, 1, 0, 1, 0]);
  expect(wire.getUint32(72, true)).toBe(46);
  expect(wire.getFloat64(76, true)).toBe(-0);
  expect(wire.getUint32(84, true)).toBe(46);
  expect(wire.getFloat64(88, true)).toBe(-0);
  expect([96, 100, 104, 108, 112, 116, 120].map(i => wire.getUint32(i, true)))
    .toEqual([32, 0x8d40, 0, 0, 0, 47, 0xffff_ffff]);
  expect(stateRun).not.toHaveBeenCalled();
  batch.drain();
  expect(stateRun).toHaveBeenCalledExactlyOnceWith(124, 2, 3, 15);
  expect(finish).toHaveBeenCalledTimes(1);
  expect(batch.stats).toMatchObject({ batches: 1, commands: 7, inputBytes: 124 });
});

it.each([
  [1, ['rf_batch_state_opcodes']],
  [1, ['rf_batch_run_state']],
  [1, ['rf_batch_finish_state_reply']],
  [2, []],
] as const)('falls back when the state capability is incomplete or unknown (%s, %j)', (version, omit) => {
  const { batch, regularRun, stateRun, finish } = setup(version, [...omit]);
  expect(batch.enqueue('viewport', [0, 0, 1, 1])).toBe(true);
  expect(batch.bindBuffer(0x8892, null)).toBe(false);
  expect(batch.enqueue('colorMask', [true, false, true, false])).toBe(false);
  batch.drain();
  expect(regularRun).toHaveBeenCalledTimes(1);
  expect(stateRun).not.toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
});

it('does not truncate malformed inputs, coerce handle kinds, or enqueue foreign handles', () => {
  const { batch, stateRun } = setup();
  const texture = { kind: 'texture', contextId: 18, slot: 1, generation: 2 };
  for (const object of [
    { ...texture, kind: 'framebuffer' }, { ...texture, contextId: 19 },
    { ...texture, slot: 1 + 0x1_0000_0000 }, { ...texture, generation: 0 },
    { ...texture, contextId: 0, slot: 0, generation: 0 },
  ]) {
    expect(batch.enqueue('bindTexture', [0x0de1, object])).toBe(false);
  }
  expect(batch.enqueue('vertexAttribPointer', [0, -0x1_0000_0001, 0x1406, true, 0, 0])).toBe(false);
  expect(batch.enqueue('colorMask', [1, 0, 1, 0])).toBe(false);
  expect(batch.enqueue('depthRange', [0])).toBe(false);
  expect(batch.bindBuffer(0x1_0000_8892, null)).toBe(false);
  batch.drain();
  expect(stateRun).not.toHaveBeenCalled();
  expect(batch.stats.commands).toBe(0);
});

it('finishes a failed new reply exactly once', () => {
  const { batch, stateRun, finish } = setup();
  stateRun.mockReturnValue(0xffff_ffff);
  expect(batch.bindBuffer(0x8892, null)).toBe(true);
  expect(() => batch.drain()).toThrow('Rust rejected a command batch.');
  expect(finish).toHaveBeenCalledTimes(1);
  batch.drain();
  expect(finish).toHaveBeenCalledTimes(1);
});

it('scopes reply application after polling on each drain and exits even when a nested reply throws', () => {
  const events: string[] = [];
  let depth = 0;
  const surface: DrawingSurface = {
    width: 2, height: 3,
    bindResizeBarrier: () => () => events.push(`poll ${depth}`),
    runBatchReplay(consume) {
      events.push(`enter ${++depth}`);
      try { return consume(); } finally { events.push(`exit ${depth--}`); }
    },
  };
  const input = new Uint8Array(128 * 1024);
  const reply = new Uint8Array(16);
  const view = new DataView(reply.buffer);
  const run = vi.fn(() => {
    events.push(`run ${depth}`);
    view.setUint32(0, 1, true);
    view.setUint32(8, 2, true);
    return reply.length;
  });
  const exports = {
    rf_batch_protocol_version: () => 1, rf_batch_input_pointer: () => 8, rf_batch_output_pointer: () => 0,
    rf_batch_run: run, rf_batch_run_state: run, rf_batch_state_opcodes: () => 1,
    rf_batch_finish_state_reply: () => events.push(`finish ${depth}`),
  };
  const batch = createCommandBatch(exports, (pointer, length) => (pointer ? input : reply).subarray(0, length),
    kind => {
      events.push(`apply ${kind} at ${depth}`);
      if (depth === 2) throw new Error('nested decode failure');
      if (kind === 1) {
        expect(batch.enqueue('drawArrays', [4, 0, 3])).toBe(true);
        expect(() => batch.drain()).toThrow('nested decode failure');
        expect(depth).toBe(1);
      }
    }, surface, 1)!;
  expect(batch.enqueue('drawArrays', [4, 0, 3])).toBe(true);
  batch.drain();
  expect(depth).toBe(0);
  expect(events).toEqual(['poll 0', 'run 0', 'enter 1', 'apply 1 at 1', 'poll 1', 'run 1', 'enter 2',
    'apply 1 at 2', 'exit 2', 'finish 1', 'apply 2 at 1', 'exit 1', 'finish 0']);
});

it('writes the exact v1 bytes for the fixed scalar, vec3 and draw records', () => {
  const { batch, wire, stateRun } = setup();
  const loc = { kind: 'uniform-location', contextId: 0x12345678, slot: 5, generation: 9 };
  const vec = new Float32Array(new Uint32Array([0, 0x80000000, 0x7fa12345, 0xffc01234]).buffer, 4, 3);
  expect(batch.uniform1f([loc, -0])).toBe(true);
  expect(batch.uniform3fv([null, vec])).toBe(true);
  expect(batch.drawArrays([4, -0, 5])).toBe(true);
  expect(batch.drawElements([4, 7, 0x1403, 0x2_0000_0004])).toBe(true);
  vec.fill(0);
  const expected = new Uint32Array([
    29, 0x12345678, 5, 9, 0, 0x80000000,
    10, 0, 0, 0, 0, 3, 0x80000000, 0x7fa12345, 0xffc01234,
    21, 0, 0x40100000, 0, 0x80000000, 0, 0x40140000, 0, 0,
    22, 0, 0x40100000, 0, 0x401c0000, 0, 0x40b40300, 0x00200000, 0x42000000,
  ]);
  expect(Array.from(expected, (_, index) => wire.getUint32(index * 4, true))).toEqual(Array.from(expected));
  expect(batch.uniform1f([loc, '-0'])).toBe(false);
  expect(batch.uniform3fv([loc, new Int32Array(3)])).toBe(false);
  expect(batch.drawArrays([4, 0, 3, 0])).toBe(false);
  expect(batch.drawElements([4, 3, 0x1403, null])).toBe(false);
  batch.drain();
  expect(stateRun).toHaveBeenCalledExactlyOnceWith(132, 2, 3, 15);
});

it.each([8, 4, 3])('encodes local and null scalars compactly, preserving the owner of foreign locations (offset %i)', offset => {
  const { batch, wire, stateRun } = setup(1, [], offset);
  const local = { kind: 'uniform-location', contextId: 18, slot: 7, generation: 8 };
  expect(batch.writeUniform1f(local, -0)).toBe(true);
  expect(batch.writeUniform1f(null, Infinity)).toBe(true);
  expect(batch.writeUniform1f({ ...local, contextId: 19 }, 1 / 3)).toBe(true);
  expect([0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44].map(i => wire.getUint32(i, true))).toEqual(
    [64, 7, 8, 0x80000000, 64, 0, 0, 0x7f800000, 29, 19, 7, 8],
  );
  expect(wire.getFloat64(48, true)).toBe(1 / 3);
  batch.drain();
  expect(stateRun).toHaveBeenCalledExactlyOnceWith(56, 2, 3, 15);
});

it('keeps legacy uniform1f and variable-length vec3 on the existing wire paths', () => {
  const { batch, wire, stateRun } = setup(1, ['rf_batch_uniform1f_opcode', 'rf_batch_uniform1f_local_opcode']);
  expect(batch.uniform1f([null, -0])).toBe(false);
  expect(batch.enqueue('uniform1f', [null, -0])).toBe(true);
  expect(batch.uniform3fv([null, new Float32Array([1, 2, 3, 4, 5, 6])])).toBe(true);
  batch.drain();
  expect(wire.getUint32(0, true)).toBe(0);
  expect(wire.getFloat64(16, true)).toBe(-0);
  expect(wire.getUint32(48, true)).toBe(10);
  expect(wire.getUint32(68, true)).toBe(6);
  expect(wire.getFloat32(92, true)).toBe(6);
  expect(stateRun).toHaveBeenCalledExactlyOnceWith(96, 2, 3, 15);
});

it('skips bounded length-prefixed fields and views owned bytes with a nonzero base offset', () => {
  const owned = new Uint8Array(40);
  const view = new DataView(owned.buffer, 4, 24);
  [1, 16, 4, 0x12345678, 4, 0xfedcba98].forEach((value, i) => view.setUint32(i * 4, value, true));
  const reader = new Reader(new Uint8Array(owned.buffer, 4, 24), true);
  expect(reader.nextRecord()).toBe(1);
  reader.skipBytes();
  const active = reader.bytes();
  expect(active.buffer).toBe(owned.buffer);
  expect(active.byteOffset).toBe(24);
  expect([...active]).toEqual([0x98, 0xba, 0xdc, 0xfe]);
  expect(reader.nextRecord()).toBeUndefined();

  view.setUint32(8, 13, true);
  const malformed = new Reader(new Uint8Array(owned.buffer, 4, 24), true);
  malformed.nextRecord();
  expect(() => malformed.skipBytes()).toThrow(/truncated/i);
});

it.each([true, false])('keeps typed and generic FIFO bytes identical with narrow scalar = %s', narrow => {
  const omit = narrow ? ['rf_batch_uniform1f_local_opcode'] :
    ['rf_batch_uniform1f_opcode', 'rf_batch_uniform1f_local_opcode'];
  const typed = setup(1, omit), generic = setup(1, omit);
  const loc = { kind: 'uniform-location', contextId: 18, slot: 7, generation: 42 };
  const values = new Float32Array(new Uint32Array([0x7fa12345, 0x80000000, 0xff800000]).buffer);
  const mat3 = new Float32Array(9);
  new Uint32Array(mat3.buffer).set([0x7f812345, 0x80000000, 0xff800000, 0, 1, 2, 3, 4, 5]);
  const offset = -(2 ** 63) + 4096;
  expect(typed.batch.writeUniform1f(loc, -0)).toBe(true);
  expect(typed.batch.writeUniform3fv(loc, values)).toBe(true);
  expect(typed.batch.writeDrawArrays(4, -1, 3)).toBe(true);
  expect(typed.batch.writeDrawElements(4, 3, 0x1403, offset)).toBe(true);
  expect(typed.batch.writeUniformMatrix3fv(loc, true, mat3)).toBe(true);
  expect(generic.batch.enqueue('uniform1f', [loc, -0])).toBe(true);
  expect(generic.batch.enqueue('uniform3fv', [loc, values])).toBe(true);
  expect(generic.batch.enqueue('drawArrays', [4, -1, 3])).toBe(true);
  expect(generic.batch.enqueue('drawElements', [4, 3, 0x1403, offset])).toBe(true);
  expect(generic.batch.enqueue('uniformMatrix3fv', [loc, true, mat3])).toBe(true);
  typed.batch.drain();
  generic.batch.drain();
  const byteLength = (narrow ? 24 : 48) + 3 * 36 + 60;
  const read = (wire: DataView) => new Uint8Array(wire.buffer, wire.byteOffset, byteLength);
  expect(read(typed.wire)).toEqual(read(generic.wire));
  expect(typed.wire.getFloat64(byteLength - 68, true)).toBe(offset);
  expect(typed.wire.getUint32(byteLength - 36, true)).toBe(0x7f812345);
  expect(typed.batch.stats).toMatchObject({ commands: 5, batches: 1, inputBytes: byteLength });
});

it('writes the same wire as generic dispatch for the promoted state and uniform operations', () => {
  const typed = setup(), generic = setup();
  const loc = { kind: 'uniform-location', contextId: 18, slot: 7, generation: 42 };
  const texture = { kind: 'texture', contextId: 18, slot: 3, generation: 8 };
  const program = { kind: 'program', contextId: 18, slot: 2, generation: 6 };
  const vec4 = new Float32Array([1, -0, 3, 4]);
  const mat4 = new Float32Array(16).fill(0.5);
  for (const [name, args, accepted] of [
    ['uniform1i', [loc, -1], typed.batch.writeUniform1i(loc, -1)],
    ['uniform3f', [loc, 1, -0, NaN], typed.batch.writeUniform3f(loc, 1, -0, NaN)],
    ['uniform4fv', [loc, vec4], typed.batch.writeUniform4fv(loc, vec4)],
    ['uniformMatrix4fv', [loc, false, mat4], typed.batch.writeUniformMatrix4fv(loc, false, mat4)],
    ['bindTexture', [0x0de1, texture], typed.batch.bindTexture(0x0de1, texture)],
    ['useProgram', [program], typed.batch.useProgram(program)],
    ['activeTexture', [0x84c1], typed.batch.activeTexture(0x84c1)],
    ['clear', [0x4000], typed.batch.clear(0x4000)],
    ['enable', [0x0b71], typed.batch.enable(0x0b71)],
    ['disable', [0x0b44], typed.batch.disable(0x0b44)],
    ['depthMask', [false], typed.batch.depthMask(false)],
    ['colorMask', [true, false, true, false], typed.batch.colorMask(true, false, true, false)],
    ['depthFunc', [0x0204], typed.batch.depthFunc(0x0204)],
    ['cullFace', [0x0405], typed.batch.cullFace(0x0405)],
    ['blendFunc', [1, 0], typed.batch.blendFunc(1, 0)],
    ['frontFace', [0x0900], typed.batch.frontFace(0x0900)],
    ['viewport', [-4, 0, 8, 16], typed.batch.viewport(-4, 0, 8, 16)],
    ['scissor', [0, -2, -8, 16], typed.batch.scissor(0, -2, -8, 16)],
  ] as [string, unknown[], boolean][]) {
    expect(accepted, name).toBe(true);
    expect(generic.batch.enqueue(name, args), name).toBe(true);
  }
  typed.batch.drain();
  generic.batch.drain();
  expect(typed.batch.stats).toEqual(generic.batch.stats);
  const read = (wire: DataView) => new Uint8Array(wire.buffer, wire.byteOffset, typed.batch.stats.inputBytes);
  expect(read(typed.wire)).toEqual(read(generic.wire));
});

it.each([3, 4] as const)('consumes vec%i words before capacity replay reenters, detaches the input and grows Wasm memory', width => {
  const memory = new WebAssembly.Memory({ initial: 3, maximum: 5 });
  const words = [0x7fa12345, 0x80000000, 0xffc01234, 0x7f800000].slice(0, width);
  const backing = new Uint32Array(words);
  const input = new Float32Array(backing.buffer);
  const actual: Uint8Array[] = [];
  const events: string[] = [];
  let reentered = false;
  const surface: DrawingSurface = {
    width: 2, height: 3,
    bindResizeBarrier: () => () => { events.push('poll'); },
    runBatchReplay(consume) { events.push('replay'); return consume(); },
  };
  const batch = createCommandBatch({
    rf_batch_protocol_version: () => 1,
    rf_batch_input_pointer: () => 8,
    rf_batch_output_pointer: () => 0,
    rf_batch_run(length: number) {
      actual.push(new Uint8Array(memory.buffer, 8, length).slice());
      new DataView(memory.buffer).setUint32(0, 1, true);
      return 8;
    },
  }, (pointer, length) => new Uint8Array(memory.buffer, pointer, length), () => {
    if (reentered) return;
    reentered = true;
    expect(batch.writeDrawArrays(4, 2, 3)).toBe(true);
    backing.fill(0xdeadbeef);
    structuredClone(backing.buffer, { transfer: [backing.buffer] });
    memory.grow(1);
  }, surface, 18)!;

  for (let i = 0; i < Math.floor(128 * 1024 / 36); i++) batch.writeDrawArrays(4, 1, 3);
  expect((width === 3 ? batch.writeUniform3fv : batch.writeUniform4fvFixed)(null, input)).toBe(true);
  batch.drain();
  expect(events).toEqual(['poll', 'replay', 'poll', 'replay']);
  expect(actual.map(bytes => bytes.length)).toEqual([131040, 60 + 4 * width]);
  const tail = new DataView(actual[1]!.buffer);
  expect(tail.getUint32(0, true)).toBe(21);
  expect(tail.getFloat64(12, true)).toBe(2);
  expect(Array.from({ length: 6 + width }, (_, i) => tail.getUint32(36 + 4 * i, true)))
    .toEqual([width + 7, 0, 0, 0, 0, width, ...words]);
});

it('snapshots a borrowed matrix before a full arena replays and mutates the caller view', () => {
  const memory = new WebAssembly.Memory({ initial: 3, maximum: 5 });
  const matrix = Float32Array.from({ length: 16 }, (_, i) => i + 0.25);
  const input = Array.from(matrix);
  const packets: Uint8Array[] = [];
  const batch = createCommandBatch({
    rf_batch_protocol_version: () => 1,
    rf_batch_input_pointer: () => 8,
    rf_batch_output_pointer: () => 0,
    rf_batch_run(length: number) {
      packets.push(new Uint8Array(memory.buffer, 8, length).slice());
      if (packets.length === 1) {
        matrix.fill(-1);
        structuredClone(matrix.buffer, { transfer: [matrix.buffer] });
        memory.grow(1);
      }
      return 0;
    },
  }, (pointer, length) => new Uint8Array(memory.buffer, pointer, length), () => {}, { width: 2, height: 3 }, 18)!;
  for (let i = 0; i < Math.floor(128 * 1024 / 36); i++) batch.writeDrawArrays(4, 1, 3);
  expect(batch.writeUniformMatrix4fv(null, false, matrix)).toBe(true);
  batch.drain();
  expect(packets.map(bytes => bytes.length)).toEqual([131040, 88]);
  const wire = new DataView(packets[1]!.buffer);
  expect(wire.getUint32(0, true)).toBe(18);
  expect(wire.getUint32(20, true)).toBe(16);
  expect(Array.from({ length: 16 }, (_, i) => wire.getFloat32(24 + i * 4, true))).toEqual(input);
});

it('decodes signed values, floats and word-aligned u64s on aligned and unaligned replies', () => {
  for (const offset of [4, 5]) {
    const bytes = new Uint8Array(24);
    const wire = new DataView(bytes.buffer, offset, 16);
    wire.setInt32(0, -123, true);
    wire.setFloat32(4, -0, true);
    wire.setUint32(8, 0xfedcba98, true);
    wire.setUint32(12, 0x1234, true);
    const reader = new Reader(new Uint8Array(bytes.buffer, offset, 16));
    expect(reader.i32()).toBe(-123);
    expect(reader.f32()).toBe(-0);
    expect(reader.u64()).toBe(0x1234_fedc_ba98);
    expect(() => reader.u32()).toThrow(/truncated/i);
    reader.finish();
  }
});

it('writes negotiated fixed lists with the generation and preserves full-handle fallback', () => {
  const memory = new WebAssembly.Memory({ initial: 9 });
  const start = 8;
  const run = vi.fn(() => 0);
  const batch = createCommandBatch({
    memory, rf_batch_protocol_version: () => 1, rf_batch_input_pointer: () => start,
    rf_batch_run: run, rf_batch_run_state: run, rf_batch_state_opcodes: () => 1,
    rf_batch_finish_state_reply: () => {}, rf_batch_output_pointer: () => 0,
    rf_batch_optional_capabilities: () => 64,
  }, (at, length) => new Uint8Array(memory.buffer, at, length), () => {}, { width: 1, height: 1 }, 1)!;
  const local = { kind: 'uniform-location', contextId: 1, slot: 5, generation: 7 };
  const foreign = { ...local, contextId: 2 };
  const floatWords = new Uint32Array(16).fill(0x7fa12345);
  const f = new Float32Array(floatWords.buffer);
  batch.writeUniform3fv(local, f.subarray(0, 3));
  batch.writeUniform4fvFixed(null, f.subarray(0, 4));
  batch.writeUniformMatrix3fv(local, false, f.subarray(0, 9));
  batch.writeUniformMatrix4fv(local, false, f);
  batch.writeUniformMatrix3fv(local, true, f.subarray(0, 9));
  batch.writeUniformMatrix4fv(foreign, false, f);
  batch.writeUniform4fv(local, f.subarray(0, 8));
  floatWords.fill(0);
  batch.drain();
  const values = (n: number) => Array(n).fill(0x7fa12345);
  const expected = [65, 5, 7, ...values(3), 66, 0, 0, ...values(4),
    67, 5, 7, ...values(9), 68, 5, 7, ...values(16),
    17, 1, 5, 7, 1, 9, ...values(9), 18, 2, 5, 7, 0, 16, ...values(16),
    11, 1, 5, 7, 0, 8, ...values(8)];
  expect([...new Uint32Array(memory.buffer, start, expected.length)]).toEqual(expected);
  expect(run).toHaveBeenCalledExactlyOnceWith(expected.length * 4, 1, 1, 15);
});
