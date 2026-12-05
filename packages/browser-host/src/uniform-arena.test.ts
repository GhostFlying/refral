import { expect, it, vi } from 'vitest';
import { UniformArena } from './uniform-arena.js';

const pageBytes = 256 * 1024;
const layout = () => ({} as GPUBindGroupLayout);
const bytes = (...values: number[]) => new Uint8Array(values);

function fixture() {
  const createBindGroup = vi.fn((descriptor: GPUBindGroupDescriptor) => ({ descriptor }));
  const device = { limits: { minUniformBufferOffsetAlignment: 256, maxUniformBufferBindingSize: 65536 }, createBindGroup };
  const allocate = vi.fn((_size: number) => ({} as GPUBuffer));
  const arena = new UniformArena(device as unknown as GPUDevice, allocate, vi.fn());
  const retire = vi.fn();
  const upload = () => {
    const writes: { buffer: GPUBuffer; data: Uint8Array }[] = [];
    arena.upload((buffer, data, size) => writes.push({ buffer, data: data.slice(0, size) }), retire);
    return writes;
  };
  return { arena, createBindGroup, allocate, upload, retire };
}

it('owns both stages on separate buffers and omits only the inactive binding', () => {
  const { arena, createBindGroup, allocate, upload } = fixture();
  const inactive = layout(), active = layout();
  const vertex = bytes(99, 1, 2, 3, 99).subarray(1, 4);
  const fragment = bytes(99, 8, 99).subarray(1, 2);
  const first = arena.stage(inactive, vertex, null);
  vertex[0] = 7;
  const second = arena.stage(active, vertex, fragment);
  expect([...new Uint8Array(fragment.buffer)]).toEqual([99, 8, 99]);
  fragment[0] = 9;
  const third = arena.stage(inactive, vertex, null);
  expect([first.offsets, second.offsets, third.offsets]).toEqual([[0], [256, 0], [512]]);
  expect(first.group).toBe(third.group);
  const [vb, fb] = allocate.mock.results.map(r => r.value);
  expect(createBindGroup.mock.calls.map(([group]) => group.entries)).toEqual([
    [{ binding: 0, resource: { buffer: vb, size: 4 } }],
    [{ binding: 0, resource: { buffer: vb, size: 4 } }, { binding: 1, resource: { buffer: fb, size: 4 } }],
  ]);
  const [vertexWrite, fragmentWrite] = upload();
  expect(vertexWrite!.data.length).toBe(516);
  expect([...vertexWrite!.data.subarray(0, 4)]).toEqual([1, 2, 3, 0]);
  expect([...vertexWrite!.data.subarray(256, 260)]).toEqual([7, 2, 3, 0]);
  expect([...vertexWrite!.data.subarray(512)]).toEqual([7, 2, 3, 0]);
  expect(fragmentWrite!.data).toEqual(bytes(8, 0, 0, 0));
});

it('reuses one fragment offset across vertex page rollovers and re-stages after upload', () => {
  const { arena, allocate, createBindGroup, upload, retire } = fixture();
  const active = layout();
  const vertex = new Uint8Array(65536).fill(0xff), fragment = bytes(4, 5, 6);
  const first = arena.stage(active, vertex, fragment);
  const seen: { group: GPUBindGroup; offsets: number[]; scratch: Uint32Array }[] = [];
  const pass = { setBindGroup(slot: number, group: GPUBindGroup, scratch: Uint32Array, start: number, length: number) {
    expect([slot, start, length]).toEqual([0, 0, 2]);
    seen.push({ group, offsets: Array.from(scratch), scratch });
  } } as unknown as GPURenderPassEncoder;
  for (let i = 1; i <= 5; i++) arena.stageBind(pass, active, vertex, fragment, true);
  expect(first.offsets).toEqual([0, 0]);
  expect(seen.map(s => s.offsets)).toEqual([[65536, 0], [131072, 0], [196608, 0], [0, 0], [65536, 0]]);
  expect(seen[0]!.group).toBe(first.group);
  expect(seen[0]!.scratch).toBe(seen[4]!.scratch);
  expect(seen[3]!.group).not.toBe(first.group);
  expect(seen[3]!.group).toBe(seen[4]!.group);
  expect(createBindGroup).toHaveBeenCalledTimes(2);
  expect(allocate.mock.calls).toEqual([[pageBytes], [pageBytes], [pageBytes]]);
  const [v0, f0, v1] = allocate.mock.results.map(r => r.value);
  const writes = upload();
  expect(writes.map(w => [w.buffer, w.data.length])).toEqual([[v0, pageBytes], [v1, 131072], [f0, 4]]);
  expect(writes[2]!.data).toEqual(bytes(4, 5, 6, 0));
  expect(retire).toHaveBeenCalledExactlyOnceWith(v1);
  arena.stageBind(pass, active, vertex, fragment, true);
  expect(seen[5]).toMatchObject({ group: first.group, offsets: [0, 0] });
  expect(upload().map(w => w.data.length)).toEqual([65536, 4]);
  expect(allocate).toHaveBeenCalledTimes(3);
});

it('does not reuse after absent, changed layout, changed length, clipped or cleared draws', () => {
  const { arena, upload } = fixture();
  const a = layout(), b = layout(), absent = layout();
  const vertex = bytes(1);
  expect(arena.stage(a, vertex, bytes(1)).offsets).toEqual([0, 0]);
  expect(arena.stage(a, vertex, bytes(2), true).offsets).toEqual([256, 0]);
  expect(arena.stage(b, vertex, bytes(3), true).offsets).toEqual([512, 256]);
  expect(arena.stage(a, vertex, bytes(4), true).offsets).toEqual([768, 512]);
  expect(arena.stage(a, vertex, bytes(5, 6), true).offsets).toEqual([1024, 768]);
  expect(arena.stage(absent, vertex, null, true).offsets).toEqual([1280]);
  expect(arena.stage(a, vertex, bytes(7, 8), true).offsets).toEqual([1536, 1024]);
  arena.invalidateFragment();
  const last = arena.stage(a, vertex, bytes(9, 10), true);
  expect(last.offsets).toEqual([1792, 1280]);
  const fragment = upload()[1]!.data;
  expect([0, 256, 512, 768, 1024, 1280].map(i => [...fragment.subarray(i, i + 4)]))
    .toEqual([[1, 0, 0, 0], [3, 0, 0, 0], [4, 0, 0, 0], [5, 6, 0, 0], [7, 8, 0, 0], [9, 10, 0, 0]]);
  arena.clear();
  const fresh = arena.stage(a, vertex, bytes(11), true);
  expect(fresh.offsets).toEqual([0, 0]);
  expect(fresh.group).not.toBe(last.group);
  expect(upload()[1]!.data).toEqual(bytes(11, 0, 0, 0));
});

it('retires excess fragment pages independently and clears old binding padding', () => {
  const { arena, upload, retire, allocate } = fixture();
  const active = layout(), large = new Uint8Array(65536).fill(0xff);
  const first = arena.stage(active, bytes(1, 2, 3, 4), large);
  for (let i = 1; i <= 4; i++) arena.stage(active, bytes(1), large);
  const secondPage = arena.stage(active, bytes(1), large, true);
  expect(secondPage.group).not.toBe(first.group);
  expect(secondPage.offsets).toEqual([1280, 0]);
  expect(upload().map(w => w.data.length)).toEqual([1284, pageBytes, 65536]);
  expect(retire).toHaveBeenCalledExactlyOnceWith(allocate.mock.results[2]!.value);
  arena.stage(layout(), bytes(6), bytes(7), true);
  expect(upload().map(w => w.data)).toEqual([bytes(6, 0, 0, 0), bytes(7, 0, 0, 0)]);
  expect(allocate).toHaveBeenCalledTimes(3);
});
