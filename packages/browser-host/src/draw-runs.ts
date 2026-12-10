import type { DrawRunPolicy } from '@refral/core-api';

const pageBudget = 256 * 1024;
const maxPages = 16;
export const drawRunCutoff = 16;
// Keep short windows on the existing ordinary cache. Hardware measurements
// found the extra bindings and storage access uneconomic on the small scenes.
export const drawRunWindowDraws = 1024;

export type DrawRunMode = 'vertex' | 'both';

/** Select a layout only after proving adjacency. A promoted streak keeps
 * its V+F layout until a barrier or a structural mismatch. */
export function selectRunMode(policy: DrawRunPolicy, vertex: boolean, both: boolean,
  unchangedFragment: boolean): DrawRunMode | undefined {
  if (policy === 'two-stage') return both ? 'both' : undefined;
  if (policy === 'ordinary') return undefined;
  if (unchangedFragment) return vertex ? 'vertex' : undefined;
  return policy === 'auto-two-stage' && both ? 'both' : undefined;
}

export interface DrawRunTestOptions {
  mode?: 'ordinary' | 'ready';
  cutoff?: number;
  twoStage?: boolean;
  bulkMinRows?: number;
  windowDraws?: number;
  pageBytes?: number;
  bindingBytes?: number;
  storageSlots?: number;
  fragmentStorageSlots?: number;
  /** Hold the pre-split ordinary layout for controlled comparisons. */
  combinedUniforms?: boolean;
  /** Receives the verdict once an optional pipeline request settles. */
  pipeline?: (status: 'ready' | 'failed' | 'shader' | 'limits', mode: DrawRunMode) => void;
}

export const drawRunTesting = new WeakMap<HTMLCanvasElement | OffscreenCanvas, DrawRunTestOptions>();
export const chunkDrawTesting = new WeakMap<HTMLCanvasElement | OffscreenCanvas, number>();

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

export function supportsRunInterface(limits: GPUSupportedLimits, required: {
  locationLimit: number; variables: number; components: number;
}): boolean {
  const modern = limits.maxInterStageShaderVariables;
  const legacy = (limits as GPUSupportedLimits & { maxInterStageShaderComponents?: number }).maxInterStageShaderComponents;
  return modern >= Math.max(required.locationLimit, required.variables) &&
    (legacy === undefined || legacy >= required.components);
}

interface Page { buffer: GPUBuffer; data?: Uint8Array<ArrayBuffer>; used: number }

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
  vertexOffset = 0;
  fragmentOffset = 0;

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

  aligned(bytes: number): number {
    return Math.ceil(bytes / this.alignment) * this.alignment;
  }

  capacity(stride: number, available = this.pageBytes, fragmentStride = 0): number {
    if (!this.alignment || !Number.isSafeInteger(stride) || stride <= 0 || stride % 4 ||
        !Number.isSafeInteger(fragmentStride) || fragmentStride < 0 || fragmentStride % 4) return 0;
    const bytes = Math.min(available, this.pageBytes);
    if (!fragmentStride) return Math.max(0, Math.floor(Math.min(this.bindingBytes, bytes) / stride));
    let low = 0, high = Math.max(0, Math.min(Math.floor(bytes / (stride + fragmentStride)),
      Math.floor(this.bindingBytes / Math.max(stride, fragmentStride))));
    while (low < high) {
      const n = Math.ceil((low + high) / 2);
      if (this.aligned(n * stride) + n * fragmentStride <= bytes) low = n;
      else high = n - 1;
    }
    return low;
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

  available(stride: number, cutoff: number, fragmentStride = 0): number {
    let page = this.pages[this.current];
    let capacity = page ? this.capacity(stride, this.pageBytes - this.offset(page), fragmentStride) : 0;
    if (capacity < cutoff && (page = this.pages[this.current + 1])) {
      this.current++;
      capacity = this.capacity(stride, this.pageBytes - this.offset(page), fragmentStride);
    }
    if (capacity < cutoff) this.grow();
    return capacity >= cutoff ? capacity : 0;
  }

  staging(): Uint8Array<ArrayBuffer> {
    return this.data ??= new Uint8Array(this.pageBytes);
  }

  private offset(page: Page): number {
    return this.aligned(page.used);
  }

  /** Copy the reusable run slab into a disjoint aligned range owned by this encoder. */
  stage(data: Uint8Array, start: number, vertexBytes: number, fragmentStart = 0, fragmentBytes = 0): GPUBuffer | null {
    const page = this.pages[this.current];
    if (!page) return null;
    const offset = this.offset(page);
    const fragmentOffset = fragmentBytes ? offset + this.aligned(vertexBytes) : 0;
    if (!this.fits(vertexBytes, offset) || (fragmentBytes && !this.fits(fragmentBytes, fragmentOffset))) return null;
    const staging = page.data ??= new Uint8Array(this.pageBytes);
    // Full-slab draws can copy without building a TypedArray view.
    // Fused ranges usually fill a page; the final and short chunks are exact.
    staging.set(start === 0 && vertexBytes === data.byteLength ? data : data.subarray(start, start + vertexBytes), offset);
    if (fragmentBytes) staging.set(data.subarray(fragmentStart, fragmentStart + fragmentBytes), fragmentOffset);
    page.used = fragmentBytes ? fragmentOffset + fragmentBytes : offset + vertexBytes;
    this.vertexOffset = offset;
    this.fragmentOffset = fragmentOffset;
    return page.buffer;
  }

  upload(write: (buffer: GPUBuffer, data: Uint8Array<ArrayBuffer>, bytes: number) => void): void {
    for (let i = 0; i <= this.current; i++) {
      const page = this.pages[i];
      if (page?.used) write(page.buffer, page.data!, page.used);
    }
  }

  private fits(size: number, offset: number): boolean {
    return this.alignment > 0 && Number.isSafeInteger(size) && size > 0 && size % 4 === 0 &&
      size <= this.bindingBytes && offset + size <= this.pageBytes;
  }

  submitted(): void {
    const used = this.pages[this.current]?.used ? this.current + 1 : this.current;
    if (used * 2 >= this.pages.length || this.growing) this.idle = 0;
    else if (++this.idle === 16) {
      this.idle = 0;
      for (const page of this.pages.splice(used)) this.retire(page.buffer);
      if (!used) this.data = undefined;
    }
    this.rewind();
  }

  /** Release submitted ranges without aging the frame-level working set. */
  rewind(): void {
    for (let i = 0; i <= this.current && i < this.pages.length; i++) this.pages[i]!.used = 0;
    this.current = 0;
  }

  released(buffer: GPUBuffer): void { this.outstanding.delete(buffer); }

  clear(): void { this.pages.length = 0; this.outstanding.clear(); this.data = undefined; }
}
