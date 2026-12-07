import { expect, it, vi } from 'vitest';
import { DrawRunStorage, scopedOptional, selectRunMode, supportsRunInterface } from './draw-runs.js';

it('admits guarded V+F only on fragment change and keeps constant F on V-only', () => {
  expect(selectRunMode('auto-two-stage', false, true, true)).toBeUndefined();
  expect(selectRunMode('auto-two-stage', true, true, true)).toBe('vertex');
  expect(selectRunMode('auto-two-stage', false, true, false)).toBe('both');
  expect(selectRunMode('auto-two-stage', true, false, false)).toBeUndefined();
  expect(selectRunMode('two-stage', true, true, true)).toBe('both');
  expect(selectRunMode('auto', true, true, false)).toBeUndefined();
  expect(selectRunMode('ordinary', true, true, true)).toBeUndefined();
});

function reserve(storage: DrawRunStorage, size: number) {
  const buffer = storage.stage(storage.staging(), 0, size);
  return buffer ? { buffer, offset: storage.vertexOffset, size } : null;
}
function reserveBoth(storage: DrawRunStorage, vertexBytes: number, fragmentBytes: number) {
  const buffer = storage.stage(storage.staging(), 0, vertexBytes, 0, fragmentBytes);
  return buffer ? {
    vertex: { buffer, offset: storage.vertexOffset, size: vertexBytes },
    fragment: { buffer, offset: storage.fragmentOffset, size: fragmentBytes },
  } : null;
}

const settled = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function fixture() {
  const stack: GPUErrorFilter[] = [];
  const device = {
    limits: { maxBufferSize: 2048, maxStorageBufferBindingSize: 1024, minStorageBufferOffsetAlignment: 256 },
    pushErrorScope: vi.fn((scope: GPUErrorFilter) => { stack.push(scope); }),
    popErrorScope: vi.fn(async () => { stack.pop(); return null; }),
  };
  return { stack, device, gpu: device as unknown as GPUDevice };
}

it('packs dense records into aligned ranges, moves to a new page and retires an unused page', async () => {
  const f = fixture();
  const allocate = vi.fn((size: number) => ({ size }) as GPUBuffer);
  const retire = vi.fn();
  const storage = new DrawRunStorage(f.gpu, undefined, allocate, () => {}, () => true, retire);
  expect(storage.capacity(32)).toBe(32);
  expect(storage.capacity(33)).toBe(0);
  expect(storage.capacity(Number.MAX_SAFE_INTEGER + 1)).toBe(0);
  expect(storage.capacity(4096)).toBe(0);
  expect(storage.available(32, 16)).toBe(0);
  expect(f.stack).toEqual([]);
  await settled();
  storage.grow();
  await settled();
  expect(allocate.mock.calls).toEqual([[2048], [2048]]);
  expect(reserve(storage, 33)).toBeNull();
  const first = reserve(storage, 33 * 4)!;
  expect(first.offset).toBe(0);
  const second = reserve(storage, 1024)!;
  expect(second).toMatchObject({ buffer: first.buffer, offset: 256, size: 1024 });
  expect(storage.available(32, 16)).toBe(24);
  expect(reserve(storage, 24 * 32)?.offset).toBe(1280);
  expect(storage.available(32, 16)).toBe(32);
  expect(reserve(storage, 1024)?.buffer).not.toBe(first.buffer);
  storage.submitted();
  expect(reserve(storage, 1024)?.offset).toBe(0);
  storage.submitted();
  for (let i = 0; i < 16; i++) storage.submitted();
  expect(retire).toHaveBeenCalledTimes(2);
  expect(storage.available(32, 16)).toBe(0);
});

it('pairs optional error scopes even on synchronous failures and suppresses late validated allocations', async () => {
  const f = fixture();
  const thrown = scopedOptional(f.gpu, () => { throw Error('allocation threw'); });
  expect(f.stack).toEqual([]);
  expect(await thrown).toBeNull();
  const destroy = vi.fn();
  let live = true;
  const storage = new DrawRunStorage(f.gpu, undefined, () => ({ size: 2048 } as GPUBuffer),
    destroy, () => live, () => {});
  storage.grow();
  live = false;
  await settled();
  expect(destroy).toHaveBeenCalledOnce();
  expect(storage.available(16, 2)).toBe(0);
  expect(f.stack).toEqual([]);
});

it('packs 962 two-stage rows and compacts a short chunk into two disjoint static ranges', async () => {
  const f = fixture();
  f.device.limits.maxBufferSize = 256 * 1024;
  f.device.limits.maxStorageBufferBindingSize = 256 * 1024;
  const storage = new DrawRunStorage(f.gpu, undefined, size => ({ size }) as GPUBuffer, () => {}, () => true, () => {});
  expect(storage.capacity(176, storage.pageBytes, 96)).toBe(962);
  expect(storage.capacity(176, storage.pageBytes, 95)).toBe(0);
  storage.grow();
  await settled();
  storage.grow();
  await settled();
  expect(reserveBoth(storage, 963 * 176, 963 * 96)).toBeNull();
  const full = reserveBoth(storage, 962 * 176, 962 * 96)!;
  expect(full.vertex).toMatchObject({ offset: 0, size: 169312 });
  expect(full.fragment).toMatchObject({ buffer: full.vertex.buffer, offset: 169472, size: 92352 });
  expect(storage.available(176, 16, 96)).toBe(962);
  const short = reserveBoth(storage, 3 * 176, 3 * 96)!;
  expect(short.vertex.buffer).not.toBe(full.vertex.buffer);
  expect(short.fragment).toMatchObject({ buffer: short.vertex.buffer, offset: 768, size: 288 });
  storage.submitted();
  expect(reserveBoth(storage, 176, 96)?.vertex.buffer).toBe(full.vertex.buffer);
});

it('checks each binding cap independently and does not consume a failed reservation', async () => {
  const f = fixture();
  const storage = new DrawRunStorage(f.gpu, { bindingBytes: 64 }, size => ({ size }) as GPUBuffer, () => {}, () => true, () => {});
  expect(storage.capacity(16, 2048, 32)).toBe(2);
  expect(storage.capacity(16, 300, 32)).toBe(1);
  storage.grow();
  await settled();
  expect(reserveBoth(storage, 16, 68)).toBeNull();
  expect(reserveBoth(storage, 68, 16)).toBeNull();
  expect(reserveBoth(storage, 16, 32)).toMatchObject({ vertex: { offset: 0 }, fragment: { offset: 256 } });
});

it('rejects sparse out-of-range locations, builtin-reserved slots and legacy component overflow', () => {
  const limits = (maxInterStageShaderVariables: number, maxInterStageShaderComponents?: number) =>
    ({ maxInterStageShaderVariables, maxInterStageShaderComponents }) as unknown as GPUSupportedLimits;
  const iface = { locationLimit: 6, variables: 4, components: 11 };
  expect(supportsRunInterface(limits(6), iface)).toBe(true);
  expect(supportsRunInterface(limits(5), iface)).toBe(false);
  expect(supportsRunInterface(limits(6, 10), iface)).toBe(false);
  expect(supportsRunInterface(limits(6, 11), iface)).toBe(true);
  expect(supportsRunInterface(limits(6), { ...iface, variables: 7 })).toBe(false);
});
