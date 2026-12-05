const pageBudget = 256 * 1024;
const maxPages = 16;
export const drawRunCutoff = 16;
// Keep short windows on the existing ordinary cache. Hardware measurements
// found the extra bindings and storage access uneconomic on the small scenes.
export const drawRunWindowDraws = 1024;

export interface DrawRunTestOptions {
  mode?: 'ordinary' | 'ready';
  cutoff?: number;
  pageBytes?: number;
  bindingBytes?: number;
  storageSlots?: number;
  /** Receives the verdict once an optional pipeline request settles. */
  pipeline?: (status: 'ready' | 'failed' | 'shader' | 'limits') => void;
}

export const drawRunTesting = new WeakMap<HTMLCanvasElement | OffscreenCanvas, DrawRunTestOptions>();

/** Issue and pop synchronously. No scope is left open across unrelated device work. */
export async function scopedOptional<T>(device: GPUDevice, issue: () => T | Promise<T>): Promise<T | null> {
  device.pushErrorScope('out-of-memory');
  device.pushErrorScope('validation');
  let value: T | Promise<T> | null = null;
  let settled: Promise<Awaited<T> | null>;
  try { value = issue(); } catch { /* Optional work must not fail the ordinary route. */ }
  finally {
    settled = Promise.resolve(value).catch(() => null);
    const validation = device.popErrorScope().catch(() => true);
    const memory = device.popErrorScope().catch(() => true);
    const [result, invalid, oom] = await Promise.all([settled, validation, memory]);
    value = invalid || oom ? null : result;
  }
  return value;
}

export interface StorageSlice { buffer: GPUBuffer; offset: number; size: number }
interface Page { buffer: GPUBuffer; used: number }

/** Maintains one CPU slab and a bounded pool of prevalidated GPU pages.
 * Each submitted encoder owns its ranges until queue.submit orders the reads
 * before the next frame's writes. Removed pages use ordinary fenced retirement.
 */
export class DrawRunStorage {
  readonly bindingBytes: number;
  readonly alignment: number;
  readonly pageBytes: number;
  private data?: Uint8Array<ArrayBuffer>;
  private readonly pages: Page[] = [];
  private readonly outstanding = new Set<GPUBuffer>();
  private current = 0;
  private growing = false;
  private failed = false;
  private idle = 0;

  constructor(private readonly device: GPUDevice, options: DrawRunTestOptions | undefined,
    private readonly allocate: (size: number) => GPUBuffer,
    private readonly destroy: (buffer: GPUBuffer) => void,
    private readonly live: () => boolean,
    private readonly retire: (buffer: GPUBuffer) => void) {
    const { maxBufferSize, maxStorageBufferBindingSize, minStorageBufferOffsetAlignment } = device.limits;
    const alignment = minStorageBufferOffsetAlignment;
    this.alignment = Number.isSafeInteger(alignment) && alignment >= 4 && Number.isInteger(Math.log2(alignment)) ? alignment : 0;
    const bytes = Math.min(pageBudget, options?.pageBytes ?? Infinity, maxBufferSize);
    const binding = Math.min(maxStorageBufferBindingSize, options?.bindingBytes ?? Infinity);
    this.pageBytes = Number.isSafeInteger(bytes) && bytes > 0 ? Math.floor(bytes / 4) * 4 : 0;
    this.bindingBytes = Number.isSafeInteger(binding) && binding > 0 ? binding : 0;
  }

  capacity(stride: number, available = this.pageBytes): number {
    if (!this.alignment || !Number.isSafeInteger(stride) || stride <= 0 || stride % 4) return 0;
    return Math.min(0xffffffff, Math.floor(Math.min(this.bindingBytes, available, this.pageBytes) / stride));
  }

  // Request up to double the current working set. Fulfillment cannot admit a
  // draw until all buffer creations have passed both optional error scopes.
  grow(): void {
    if (this.failed || this.growing || !this.pageBytes || !this.live() || this.outstanding.size >= maxPages) return;
    this.growing = true;
    const count = Math.min(maxPages - this.outstanding.size, Math.max(1, this.pages.length));
    const allocated: GPUBuffer[] = [];
    let ok = false;
    void scopedOptional(this.device, () => {
      for (let i = 0; i < count; i++) {
        const buffer = this.allocate(this.pageBytes);
        allocated.push(buffer);
        this.outstanding.add(buffer);
      }
      ok = true;
      return true;
    }).then(valid => {
      if (!valid || !ok) this.failed = true;
      if (!valid || !ok || !this.live()) {
        for (const buffer of allocated) this.destroy(buffer);
        return;
      }
      for (const buffer of allocated) this.pages.push({ buffer, used: 0 });
    }).finally(() => { this.growing = false; });
  }

  available(stride: number, cutoff: number): number {
    let page = this.pages[this.current];
    let capacity = page ? this.capacity(stride, this.pageBytes - this.offset(page)) : 0;
    if (capacity < cutoff && (page = this.pages[this.current + 1])) {
      this.current++;
      capacity = this.capacity(stride, this.pageBytes - this.offset(page));
    }
    if (capacity < cutoff) this.grow();
    return capacity >= cutoff ? capacity : 0;
  }

  staging(): Uint8Array<ArrayBuffer> {
    return this.data ??= new Uint8Array(this.pageBytes);
  }

  private offset(page: Page): number {
    return Math.ceil(page.used / this.alignment) * this.alignment;
  }

  reserve(size: number): StorageSlice | null {
    const page = this.pages[this.current];
    if (!page) return null;
    const offset = this.offset(page);
    if (!Number.isSafeInteger(size) || size <= 0 || size % 4 || size > this.bindingBytes || size + offset > this.pageBytes) return null;
    page.used = offset + size;
    return { buffer: page.buffer, offset, size };
  }

  submitted(): void {
    const used = this.pages[this.current]?.used ? this.current + 1 : this.current;
    if (used * 2 >= this.pages.length || this.growing) this.idle = 0;
    else if (++this.idle === 16) {
      this.idle = 0;
      for (const page of this.pages.splice(used)) this.retire(page.buffer);
      if (!used) this.data = undefined;
    }
    for (const page of this.pages) page.used = 0;
    this.current = 0;
  }

  released(buffer: GPUBuffer): void { this.outstanding.delete(buffer); }

  clear(): void { this.pages.length = 0; this.outstanding.clear(); this.data = undefined; }
}
