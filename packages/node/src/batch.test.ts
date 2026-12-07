import { expect, it } from 'vitest';
import { BatchOp, createNativeBatch } from './batch.js';

const location = { kind: 'uniform-location', contextId: 19, slot: 73, generation: 2 } as const;

it('encodes aligned little-endian normalized operands and snapshots typed views', () => {
  let storage!: ArrayBuffer;
  const bytes: Uint8Array[] = [];
  const batch = createNativeBatch({
    setBatchBuffer(buffer) { storage = buffer; },
    drainBatch(n) { bytes.push(new Uint8Array(storage.slice(0, n))); },
  }, location.contextId, () => {}, true);
  const data = Float32Array.from({ length: 19 }, (_, i) => i - 1);
  const vector = data.subarray(2, 5);
  const matrix = data.subarray(2, 18);
  Object.defineProperty(vector, 'length', { get() { throw new Error('shadowed length'); } });
  batch.uniform1f(location, -0);
  batch.uniform1i(null, -29);
  batch.uniform3f(location, Infinity, 1 / 3, NaN);
  batch.fixedVector(BatchOp.Uniform3fv, location, vector);
  batch.fixedVector(BatchOp.Uniform4fv, location, data.subarray(1, 5));
  expect(batch.vector(BatchOp.Matrix3fv, location, data.subarray(2, 11), true)).toBe(true);
  expect(batch.vector(BatchOp.Matrix4fv, location, matrix)).toBe(true);
  expect(batch.vector(BatchOp.Uniform3fv, location, data)).toBe(false);
  data.fill(0);
  batch.drawArrays(4, -3, 5);
  batch.drawElements(4, -7, 0x1403, 2 ** 48 + 3);
  expect(bytes).toEqual([]);
  batch.drain();
  const view = new DataView(bytes[0]!.buffer);
  const u = (i: number) => view.getUint32(i, true);
  const s = (i: number) => view.getInt32(i, true);
  const d = (i: number) => view.getFloat64(i, true);
  const f = (p: number, n: number) => Array.from({ length: n }, (_, i) => view.getFloat32(p + i * 4, true));
  expect([u(0), u(4), u(8), view.getFloat32(12, true)]).toEqual([40, 73, 2, -0]);
  expect([u(16), u(20), u(24), u(28), s(32)]).toEqual([2, 0, 0, 0, -29]);
  expect([u(40), d(56), d(64), d(72)]).toEqual([3, Infinity, 1 / 3, NaN]);
  expect([u(80), ...f(96, 3)]).toEqual([4, 1, 2, 3]);
  expect([u(112), ...f(128, 4)]).toEqual([5, 0, 1, 2, 3]);
  expect([u(144), u(160), ...f(164, 9)]).toEqual([6, 1, ...Array.from({ length: 9 }, (_, i) => i + 1)]);
  expect([u(200), u(216), ...f(220, 16)]).toEqual([7, 0, ...Array.from({ length: 16 }, (_, i) => i + 1)]);
  expect([u(288), u(292), s(296), s(300)]).toEqual([8, 4, -3, 5]);
  expect([u(304), u(308), s(312), u(316), d(320)]).toEqual([9, 4, -7, 0x1403, 2 ** 48 + 3]);
  expect(batch.stats()).toEqual({ batch_commands: 9, batch_drains: 1, batch_bytes: 328, batch_fallbacks: 0 });
});

it('drains full slabs in FIFO order without reallocating and releases after the consuming drain', () => {
  let slab!: Uint32Array;
  const calls: unknown[] = [];
  const batch = createNativeBatch({
    setBatchBuffer(buffer) { slab = new Uint32Array(buffer); calls.push('bind'); },
    drainBatch(n) { calls.push([n, slab[0], slab[1], slab[n / 4 - 1]]); },
  }, location.contextId, () => calls.push('release'), true, 88);
  for (let i = 1; i <= 11; i++) batch.word(BatchOp.Clear, i);
  expect(calls).toEqual(['bind']);
  batch.useProgram(null);
  expect(calls).toEqual(['bind', [88, BatchOp.Clear, 1, 11]]);
  batch.word(BatchOp.Clear, 12);
  batch.fallback();
  calls.push('direct');
  batch.drain();
  expect(calls.slice(2)).toEqual([[24, BatchOp.UseProgram, 0, 12], 'release', 'direct']);
  expect(batch.stats()).toEqual({ batch_commands: 13, batch_drains: 2, batch_bytes: 112, batch_fallbacks: 1 });
});

it('keeps accepted VAO replies and does not replay a partial drain after a throw', () => {
  let slab!: Uint32Array;
  const acks: boolean[] = [];
  const lengths: number[] = [];
  const batch = createNativeBatch({
    setBatchBuffer(buffer) { slab = new Uint32Array(buffer); },
    drainBatch(n) {
      lengths.push(n);
      if (lengths.length === 1) {
        slab[4] = 1;
        throw new Error('Native command failure');
      }
    },
  }, location.contextId, () => {}, true, 88);
  const ack = (accepted: boolean) => acks.push(accepted);
  batch.bindVertexArray(null, ack);
  batch.bindVertexArray(null, ack);
  expect(() => batch.drain()).toThrow('Native command failure');
  expect(acks).toEqual([true, false]);
  batch.drain();
  batch.bindVertexArray(null, ack);
  batch.drain();
  expect(lengths).toEqual([48, 24]);
  expect(acks).toEqual([true, false, false]);
});

it('preserves normalized hot state operands and FIFO across capacity and observation barriers', () => {
  const framebuffer = { kind: 'framebuffer', contextId: 19, slot: 8, generation: 17 } as const;
  const work: [string, ...unknown[]][] = [
    ['bindFramebuffer', 0x8d40, framebuffer],
    ['clearColor', -0, Math.fround(1 / 3), Infinity, 1],
    ['clearDepth', Math.fround(1 / 7)],
    ['clearStencil', -257],
    ['stencilMask', 0xfabc_0000],
    ['vertexAttribPointer', 0xffff_ffff, -4, 0x1406, true, -12, -(2 ** 48 + 3)],
    ['enableVertexAttribArray', 7],
    ['disableVertexAttribArray', 4],
    ['blendEquation', 0x8006],
    ['blendFuncSeparate', 1, 0, 0x302, 0x303],
    ['blendEquationSeparate', 0x800a, 0x800b],
    ['depthRange', Math.fround(1 / 3), 1],
    ['polygonOffset', -Infinity, -0],
    ['blendColor', 1, -0, NaN, Math.fround(1 / 7)],
    ['bindFramebuffer', 0x8d40, null],
  ];
  const wire: Record<number, [string, number, string]> = {
    26: ['vertexAttribPointer', 32, 'uiubid'],
    27: ['enableVertexAttribArray', 8, 'u'], 28: ['disableVertexAttribArray', 8, 'u'],
    30: ['blendEquation', 8, 'u'], 31: ['blendFuncSeparate', 24, 'uuuu'],
    32: ['blendEquationSeparate', 16, 'uu'], 33: ['clearColor', 24, 'ffff'],
    34: ['clearDepth', 8, 'f'], 35: ['clearStencil', 8, 'i'], 36: ['stencilMask', 8, 'u'],
    37: ['polygonOffset', 16, 'ff'], 38: ['depthRange', 16, 'ff'], 39: ['blendColor', 24, 'ffff'],
  };
  let buffer!: ArrayBuffer;
  const decoded: unknown[][] = [];
  const batch = createNativeBatch({
    setBatchBuffer(slab) { buffer = slab; },
    drainBatch(bytes) {
      const v = new DataView(buffer, 0, bytes);
      for (let i = 0; i < bytes;) {
        expect(i % 8).toBe(0);
        const op = v.getUint32(i, true);
        if (op === 29) {
          const contextId = v.getUint32(i + 4, true);
          decoded.push(['bindFramebuffer', v.getUint32(i + 16, true), contextId ? {
            kind: 'framebuffer', contextId, slot: v.getUint32(i + 8, true), generation: v.getUint32(i + 12, true),
          } : null]);
          i += 24;
          continue;
        }
        const [name, size, signature] = wire[op]!;
        let p = i + 4;
        const args = Array.from(signature, field => {
          const at = p;
          p += field === 'd' ? 8 : 4;
          if (field === 'd') return v.getFloat64(at, true);
          if (field === 'f') return v.getFloat32(at, true);
          if (field === 'i') return v.getInt32(at, true);
          if (field === 'b') return v.getUint32(at, true) === 1;
          return v.getUint32(at, true);
        });
        decoded.push([name, ...args]);
        i += size;
      }
    },
  }, location.contextId, () => {}, true, 88);
  for (const [name, ...args] of work) expect(batch.state(name, args)).toBe(true);
  expect(batch.state('checkFramebufferStatus', [0x8d40])).toBe(false);
  expect(decoded.length).toBeLessThan(work.length);
  batch.drain();
  expect(decoded).toEqual(work);
  expect(batch.stats()).toMatchObject({ batch_commands: work.length, batch_fallbacks: 0 });
});


it('keeps a foreign uniform1f owner on the full-width FIFO path', () => {
  let slab!: ArrayBuffer;
  const seen: number[][] = [];
  const batch = createNativeBatch({
    setBatchBuffer(value) { slab = value; },
    drainBatch(length) {
      const view = new DataView(slab, 0, length);
      expect(length).toBe(56);
      const u = (at: number) => view.getUint32(at, true);
      seen.push([u(0), u(4), u(8), view.getFloat32(12, true)]);
      seen.push([u(16), u(20), u(24), u(28), view.getFloat64(32, true)]);
      seen.push([u(40), u(44), u(48), view.getFloat32(52, true)]);
    },
  }, location.contextId, () => {}, true);
  batch.uniform1f(location, Math.fround(1 / 3));
  batch.uniform1f({ ...location, contextId: 20 }, Infinity);
  batch.uniform1f(null, NaN);
  batch.drain();
  // Rust sees owner 20 even though slot and generation can alias local ones.
  expect(seen).toEqual([[40, 73, 2, Math.fround(1 / 3)], [1, 20, 73, 2, Infinity], [40, 0, 0, NaN]]);
  expect(batch.stats()).toMatchObject({ batch_bytes: 56, batch_commands: 3 });
});

it('consumes borrowed vector words before a capacity drain', () => {
  let slab!: Float32Array;
  const values = new Float32Array([1, -0, 3, 4]);
  const drained: number[][] = [];
  const batch = createNativeBatch({
    setBatchBuffer(value) { slab = new Float32Array(value); },
    drainBatch(n) {
      if (n === 88) values.fill(99);
      else drained.push(Array.from(slab.subarray(4, 8)));
    },
  }, location.contextId, () => {}, false, 88);
  for (let i = 0; i < 11; i++) batch.word(BatchOp.Clear, 0);
  batch.fixedVector(BatchOp.Uniform4fv, location, values);
  batch.drain();
  expect(drained).toEqual([[1, -0, 3, 4]]);
});
