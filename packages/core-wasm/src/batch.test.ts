import { expect, it, vi } from 'vitest';
import type { DrawingSurface } from '@refral/core-api';
import { createCommandBatch } from './batch';

function setup(version: number | undefined = 1, exportsToOmit: string[] = []) {
  const bytes = new Uint8Array(128 * 1024 + 8);
  const stateRun = vi.fn(() => 0);
  const finish = vi.fn();
  const regularRun = vi.fn(() => 0);
  const exports: Record<string, WebAssembly.ExportValue> = {
    rf_batch_protocol_version: () => 1,
    rf_batch_input_pointer: () => 8,
    rf_batch_run: regularRun,
    rf_batch_output_pointer: () => 0,
    rf_batch_state_opcodes: () => version,
    rf_batch_run_state: stateRun,
    rf_batch_finish_state_reply: finish,
  };
  for (const name of exportsToOmit) delete exports[name];
  const batch = createCommandBatch(exports, (start, length) => bytes.subarray(start, start + length),
    () => {}, { width: 2, height: 3 }, 18)!;
  return { batch, stateRun, regularRun, finish, wire: new DataView(bytes.buffer, 8) };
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
  expect(stateRun).toHaveBeenCalledExactlyOnceWith(124, 2, 3, 7);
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
