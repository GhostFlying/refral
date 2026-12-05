import { expect, it, vi } from 'vitest';
import { DrawRunStorage, scopedOptional } from './draw-runs.js';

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
  expect(storage.reserve(33)).toBeNull();
  const first = storage.reserve(33 * 4)!;
  expect(first.offset).toBe(0);
  const second = storage.reserve(1024)!;
  expect(second).toMatchObject({ buffer: first.buffer, offset: 256, size: 1024 });
  expect(storage.available(32, 16)).toBe(24);
  expect(storage.reserve(24 * 32)?.offset).toBe(1280);
  expect(storage.available(32, 16)).toBe(32);
  expect(storage.reserve(1024)?.buffer).not.toBe(first.buffer);
  storage.submitted();
  expect(storage.reserve(1024)?.offset).toBe(0);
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
