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
  const stage = (active: GPUBindGroupLayout, vertex: Uint8Array, fragment: Uint8Array | null, unchanged = false) => {
    const group = arena.stage(active, vertex, fragment, unchanged);
    return { group, offsets: Array.from(arena.dynamicOffsets(!!fragment)) };
  };
  return { arena, stage, createBindGroup, allocate, upload, retire };
}

it('owns both stages on separate buffers and omits only the inactive binding', () => {
  const { stage, createBindGroup, allocate, upload } = fixture();
  const inactive = layout(), active = layout();
  const vertex = bytes(99, 1, 2, 3, 99).subarray(1, 4);
  const fragment = bytes(99, 8, 99).subarray(1, 2);
  const first = stage(inactive, vertex, null);
  vertex[0] = 7;
  const second = stage(active, vertex, fragment);
  expect([...new Uint8Array(fragment.buffer)]).toEqual([99, 8, 99]);
  fragment[0] = 9;
  const third = stage(inactive, vertex, null);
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
  const { arena, stage, allocate, createBindGroup, upload, retire } = fixture();
  const active = layout();
  const vertex = new Uint8Array(65536).fill(0xff), fragment = bytes(4, 5, 6);
  const first = stage(active, vertex, fragment);
  const seen: { group: GPUBindGroup; offsets: number[]; scratch: Uint32Array }[] = [];
  const observe = () => {
    const group = arena.stage(active, vertex, fragment, true);
    const scratch = arena.dynamicOffsets(true);
    seen.push({ group, offsets: Array.from(scratch), scratch });
  };
  for (let i = 1; i <= 5; i++) observe();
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
  expect(retire).not.toHaveBeenCalled();
  observe();
  expect(seen[5]).toMatchObject({ group: first.group, offsets: [0, 0] });
  expect(upload().map(w => w.data.length)).toEqual([65536, 4]);
  expect(allocate).toHaveBeenCalledTimes(3);
});

it('does not reuse after absent, changed layout, changed length, clipped or cleared draws', () => {
  const { arena, stage, upload } = fixture();
  const a = layout(), b = layout(), absent = layout();
  const vertex = bytes(1);
  expect(stage(a, vertex, bytes(1)).offsets).toEqual([0, 0]);
  expect(stage(a, vertex, bytes(2), true).offsets).toEqual([0, 0]);
  expect(stage(b, vertex, bytes(3), true).offsets).toEqual([256, 256]);
  expect(stage(a, vertex, bytes(4), true).offsets).toEqual([512, 512]);
  expect(stage(a, vertex, bytes(5, 6), true).offsets).toEqual([512, 768]);
  expect(stage(absent, vertex, null, true).offsets).toEqual([768]);
  expect(stage(a, vertex, bytes(7, 8), true).offsets).toEqual([1024, 1024]);
  arena.invalidateFragment();
  const last = stage(a, vertex, bytes(9, 10), true);
  expect(last.offsets).toEqual([1024, 1280]);
  const fragment = upload()[1]!.data;
  expect([0, 256, 512, 768, 1024, 1280].map(i => [...fragment.subarray(i, i + 4)]))
    .toEqual([[1, 0, 0, 0], [3, 0, 0, 0], [4, 0, 0, 0], [5, 6, 0, 0], [7, 8, 0, 0], [9, 10, 0, 0]]);
  arena.clear();
  const fresh = stage(a, vertex, bytes(11), true);
  expect(fresh.offsets).toEqual([0, 0]);
  expect(fresh.group).not.toBe(last.group);
  expect(upload()[1]!.data).toEqual(bytes(11, 0, 0, 0));
});

it('retains overflow fragment pages independently and clears old binding padding', () => {
  const { stage, upload, retire, allocate } = fixture();
  const active = layout(), large = new Uint8Array(65536).fill(0xff);
  const first = stage(active, bytes(1, 2, 3, 4), large);
  for (let i = 1; i <= 4; i++) stage(active, bytes(1), large);
  const secondPage = stage(active, bytes(1), large, true);
  expect(secondPage.group).not.toBe(first.group);
  expect(secondPage.offsets).toEqual([256, 0]);
  expect(upload().map(w => w.data.length)).toEqual([260, pageBytes, 65536]);
  expect(retire).not.toHaveBeenCalled();
  stage(layout(), bytes(6), bytes(7), true);
  expect(upload().map(w => w.data)).toEqual([bytes(6, 0, 0, 0), bytes(7, 0, 0, 0)]);
  expect(allocate).toHaveBeenCalledTimes(3);
});

it('stages 256 equal 16-byte rows once, independently of caller identity and fragment activity', () => {
  const { arena, stage, upload, createBindGroup } = fixture();
  const active = layout();
  const scratch = new Uint8Array(18).subarray(1, 17);
  const canonical = bytes(0, 0, 0, 0x80, 2, 0, 0xc0, 0x7f, 8, 9, 10, 11, 12, 13, 14, 15);
  for (let i = 0; i < 256; i++) {
    scratch.set(canonical);
    const input = i % 2 ? scratch : canonical.slice();
    const fragment = bytes(i < 128 ? 5 : 6);
    if (i === 128) arena.invalidateFragment();
    expect(stage(active, input, fragment, i !== 0).offsets).toEqual([0, i < 128 ? 0 : 256]);
    input.fill(0xff);
  }
  expect(createBindGroup).toHaveBeenCalledOnce();
  const [vertex, fragment] = upload();
  expect(vertex!.data).toEqual(canonical);
  expect(fragment!.data.length).toBe(260);
  expect(fragment!.data[0]).toBe(5);
  expect(fragment!.data[256]).toBe(6);
  expect(upload()).toEqual([]);
  expect(stage(active, canonical, bytes(8), true).offsets).toEqual([0, 0]);
  expect(upload().map(w => w.data)).toEqual([canonical, bytes(8, 0, 0, 0)]);
});

it('compares all 32 bytes, distinguishes signed zero and NaN payloads, and only remembers the last row', () => {
  const { stage, upload } = fixture();
  const active = layout();
  const storage = new Uint8Array(33).subarray(1);
  const words = new DataView(storage.buffer, storage.byteOffset, storage.byteLength);
  const rows = [[0, 0x7fc00001, 7], [0x80000000, 0x7fc00001, 7], [0, 0x7fc00001, 7],
    [0, 0x7fc00002, 7], [0, 0x7fc00002, 8], [0, 0x7fc00002, 8]];
  const staged: Uint8Array[] = [];
  for (const [i, [zero, nan, tail]] of rows.entries()) {
    words.setUint32(0, zero!, true);
    words.setUint32(4, nan!, true);
    storage[31] = tail!;
    expect(stage(active, storage, null).offsets).toEqual([Math.min(i, 4) * 256]);
    staged.push(storage.slice());
  }
  const data = upload()[0]!.data;
  expect(data.length).toBe(4 * 256 + 32);
  expect(staged.slice(0, 5)).toEqual(staged.slice(0, 5).map((_, i) => data.slice(i * 256, i * 256 + 32)));
});

it('reuses the small record on a new page but never carries it across retirement, length changes or runs', () => {
  const { arena, stage, upload, retire } = fixture();
  const active = layout();
  const row = bytes(42, 0);
  for (let i = 0; i < 4; i++) stage(active, new Uint8Array(pageBytes / 4), null);
  const rolled = stage(active, row, null);
  expect(rolled.offsets).toEqual([0]);
  expect(stage(active, row.slice(), null)).toEqual(rolled);
  expect(upload().map(w => w.data.length)).toEqual([pageBytes, 4]);
  expect(retire).not.toHaveBeenCalled();
  const rewound = stage(active, row, null);
  expect(rewound.group).not.toBe(rolled.group);
  expect(rewound.offsets).toEqual([0]);
  expect(stage(active, bytes(42), null).offsets).toEqual([256]);
  arena.stageRun(layout(), {} as GPUBuffer, 32, 256, 0, 0, null);
  expect(Array.from(arena.dynamicOffsets(false))).toEqual([256]);
  expect(stage(active, bytes(42), null).offsets).toEqual([512]);
  expect(upload().map(w => w.data.length)).toEqual([516]);
});

it('caches two exact-size storage bindings while changing their dynamic offsets', () => {
  const { arena, allocate, createBindGroup, stage, upload } = fixture();
  const buffer = {} as GPUBuffer, runLayout = layout(), ordinaryLayout = layout();
  stage(ordinaryLayout, bytes(1, 2, 3, 4), bytes(11, 12, 13, 14));
  const group = arena.stageRun(runLayout, buffer, 48, 0, 96, 256, null);
  expect(Array.from(arena.dynamicOffsets(true))).toEqual([0, 256]);
  expect(arena.stageRun(runLayout, buffer, 48, 512, 96, 768, null)).toBe(group);
  expect(Array.from(arena.dynamicOffsets(true))).toEqual([512, 768]);
  expect(createBindGroup).toHaveBeenCalledTimes(2);
  expect(createBindGroup.mock.calls[1]?.[0].entries).toEqual([
    { binding: 0, resource: { buffer, size: 48 } }, { binding: 1, resource: { buffer, size: 96 } },
  ]);
  expect(allocate).toHaveBeenCalledTimes(2);
  const next = stage(ordinaryLayout, bytes(5, 6, 7, 8), bytes(15, 16, 17, 18), true);
  expect(next.offsets).toEqual([256, 256]);
  expect(upload()[1]!.data.slice(256)).toEqual(bytes(15, 16, 17, 18));
});

it('caches split stage pages independently across rollover and warmed uploads', () => {
  const { arena, createBindGroup, upload, retire } = fixture();
  const vLayout = layout(), fLayout = layout();
  const vertex = new Uint8Array(65536).fill(1), fragment = bytes(2);
  const firstV = arena.stage(vLayout, vertex, fragment, false, fLayout);
  const firstF = arena.fragmentGroup;
  for (let row = 1; row <= 4; row++) {
    const v = arena.stage(vLayout, vertex, fragment, true, fLayout);
    expect(v === firstV).toBe(row < 4);
    expect(arena.fragmentGroup).toBe(firstF);
    expect(Array.from(arena.dynamicOffsets(false))).toEqual([row % 4 * vertex.length]);
    expect(Array.from(arena.fragmentOffset)).toEqual([0]);
  }
  expect(createBindGroup.mock.calls.map(([descriptor]) => Array.from(descriptor.entries).map(entry => entry.binding)))
    .toEqual([[0], [0], [0]]);
  expect(upload().map(write => write.data.length)).toEqual([pageBytes, vertex.length, 4]);
  expect(retire).not.toHaveBeenCalled();

  for (let frame = 0; frame < 3; frame++) {
    expect(arena.stage(vLayout, vertex, fragment, false, fLayout)).toBe(firstV);
    expect(arena.fragmentGroup).toBe(firstF);
    arena.stage(vLayout, vertex, null, true, undefined, true);
    expect(arena.fragmentGroup).toBe(firstF); // A vertex-only range repeat cannot touch F.
    arena.stage(vLayout, vertex, fragment, true, fLayout);
    expect(upload().map(write => write.data.length)).toEqual([3 * vertex.length, 4]);
  }
  expect(createBindGroup).toHaveBeenCalledTimes(3);
});

it('retires only pages beyond the bounded per-stage retained pool', () => {
  const { stage, upload, retire, allocate } = fixture();
  const active = layout(), row = new Uint8Array(pageBytes / 4).fill(1);
  for (let i = 0; i < 65 * 4; i++) stage(active, row, null);
  expect(upload()).toHaveLength(65);
  expect(retire).toHaveBeenCalledExactlyOnceWith(allocate.mock.results[64]!.value);
  for (let i = 0; i < 64 * 4; i++) stage(active, row, null);
  expect(upload()).toHaveLength(64);
  expect(allocate).toHaveBeenCalledTimes(65);
});
