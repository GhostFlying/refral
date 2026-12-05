import { expect, it, vi } from 'vitest';
import { UniformArena } from './uniform-arena.js';

function fixture() {
  const createBindGroup = vi.fn((descriptor: GPUBindGroupDescriptor) => ({ descriptor }));
  const device = { limits: { minUniformBufferOffsetAlignment: 256, maxUniformBufferBindingSize: 65536 }, createBindGroup };
  const allocate = vi.fn(() => ({} as GPUBuffer));
  const arena = new UniformArena(device as unknown as GPUDevice, allocate, vi.fn());
  return { arena, createBindGroup, allocate };
}

it('uses one offset only for a statically absent fragment block and owns both active stages', () => {
  const { arena, createBindGroup } = fixture();
  const inactive = {} as GPUBindGroupLayout, active = {} as GPUBindGroupLayout;
  const source = new Uint8Array([99, 1, 2, 3, 99]).subarray(1, 4);
  const fragment = new Uint8Array([99, 8, 99]).subarray(1, 2);
  const first = arena.stage(inactive, source, null);
  source[0] = 7;
  const second = arena.stage(active, source, fragment);
  expect([...new Uint8Array(source.buffer)]).toEqual([99, 7, 2, 3, 99]);
  expect([...new Uint8Array(fragment.buffer)]).toEqual([99, 8, 99]);
  fragment[0] = 9;
  const third = arena.stage(inactive, source, null);
  expect([first.offsets, second.offsets, third.offsets]).toEqual([[0], [256, 512], [768]]);
  expect(first.group).toBe(third.group);
  expect(createBindGroup.mock.calls.map(([group]) => Array.from(group.entries, entry => entry.binding))).toEqual([[0], [0, 1]]);
  arena.upload((_buffer, data, used) => {
    expect(used).toBe(772);
    expect([...data.subarray(0, 4)]).toEqual([1, 2, 3, 0]);
    expect([...data.subarray(256, 260)]).toEqual([7, 2, 3, 0]);
    expect([...data.subarray(512, 516)]).toEqual([8, 0, 0, 0]);
    expect([...data.subarray(768, 772)]).toEqual([7, 2, 3, 0]);
  }, vi.fn());
  expect(arena.stage(active, source, new Uint8Array(0)).offsets).toEqual([0, 256]);
});

it('rolls over with a mixed final page and clears the cursor and cached groups', () => {
  const { arena, allocate } = fixture();
  const inactive = {} as GPUBindGroupLayout, active = {} as GPUBindGroupLayout;
  const large = new Uint8Array(65536).fill(0xff);
  const small = new Uint8Array([6]);
  const first = arena.stage(inactive, large, null);
  arena.stage(inactive, large, null);
  expect(arena.stage(active, large, small).offsets).toEqual([131072, 196608]);
  expect(arena.stage(inactive, large, null).offsets).toEqual([0]);
  arena.clear();

  const staged = arena.stage(active, small, small);
  expect(staged.offsets).toEqual([0, 256]);
  expect(staged.group).not.toBe(first.group);
  expect(arena.stage(active, small, small)).toEqual({ group: staged.group, offsets: [512, 768] });
  expect(allocate).toHaveBeenCalledTimes(3);
  const write = vi.fn();
  arena.upload(write, vi.fn());
  expect(write.mock.calls.map(call => call[2])).toEqual([772]);
});

it('zeros binding padding when a retained page is overwritten by a shorter layout', () => {
  const { arena } = fixture();
  const large = new Uint8Array(8).fill(0xff);
  const small = new Uint8Array([6]);
  arena.stage({} as GPUBindGroupLayout, large, large);
  arena.upload(vi.fn(), vi.fn());
  arena.stage({} as GPUBindGroupLayout, small, small);
  const write = vi.fn((_buffer, data: Uint8Array, bytes: number) => {
    expect(bytes).toBe(260);
    expect([...data.subarray(0, 4)]).toEqual([6, 0, 0, 0]);
    expect([...data.subarray(256, 260)]).toEqual([6, 0, 0, 0]);
  });
  arena.upload(write, vi.fn());
  expect(write).toHaveBeenCalledOnce();
});

it('rolls pages using the single active binding and restarts after upload', () => {
  const { arena, allocate } = fixture();
  const layout = {} as GPUBindGroupLayout, bytes = new Uint8Array(65536);
  const first = arena.stage(layout, bytes, null);
  for (let index = 1; index < 4; index++) expect(arena.stage(layout, bytes, null).offsets).toEqual([index * 65536]);
  const next = arena.stage(layout, bytes, null);
  expect(next.offsets).toEqual([0]);
  expect(next.group).not.toBe(first.group);
  const write = vi.fn();
  arena.upload(write, vi.fn());
  expect(write.mock.calls.map(call => call[2])).toEqual([262144, 65536]);
  expect(arena.stage(layout, bytes, null).group).toBe(first.group);
  expect(allocate).toHaveBeenCalledTimes(2);
});

it('binds reusable offsets immediately without changing stage value semantics or page retention', () => {
  const { arena, allocate, createBindGroup } = fixture();
  const single = {} as GPUBindGroupLayout, dual = {} as GPUBindGroupLayout;
  const small = new Uint8Array([9, 8, 7]);
  const large = new Uint8Array(65536).fill(0xff);
  const seen: { group: GPUBindGroup; offsets: number[]; scratch: Uint32Array }[] = [];
  const pass = { setBindGroup(slot: number, group: GPUBindGroup, scratch: Uint32Array, start: number, length: number) {
    expect(slot).toBe(0);
    expect(start).toBe(0);
    expect(length).toBe(scratch.length);
    seen.push({ group, offsets: Array.from(scratch), scratch });
  } } as unknown as GPURenderPassEncoder;
  const first = arena.stage(single, small, null);
  arena.stageBind(pass, single, small, null);
  const second = arena.stage(dual, large, large);
  for (let i = 0; i < 4; i++) arena.stageBind(pass, dual, large, large);
  expect(first.offsets).toEqual([0]);
  expect(second.offsets).toEqual([512, 66048]);
  expect(seen.map(call => call.offsets)).toEqual([[256], [0, 65536], [131072, 196608], [0, 65536], [131072, 196608]]);
  expect(seen[0]!.group).toBe(first.group);
  expect(seen[1]!.group).toBe(seen[2]!.group);
  expect(seen[1]!.group).not.toBe(seen[3]!.group);
  expect(seen[1]!.scratch).toBe(seen[4]!.scratch);
  expect(createBindGroup).toHaveBeenCalledTimes(4);
  const writes = vi.fn(), retire = vi.fn();
  arena.upload(writes, retire);
  expect(writes.mock.calls.map(call => call[2])).toEqual([131584, 262144, 262144]);
  expect(retire).toHaveBeenCalledExactlyOnceWith(allocate.mock.results[2]!.value);
  arena.stageBind(pass, single, small, null);
  expect(seen[5]).toMatchObject({ group: first.group, offsets: [0] });
  expect(seen[5]!.scratch).toBe(seen[0]!.scratch);
  arena.upload((_buffer, data, length) => {
    expect(length).toBe(4);
    expect(Array.from(data.subarray(0, 4))).toEqual([9, 8, 7, 0]);
  }, retire);
  expect(allocate).toHaveBeenCalledTimes(3);
});
