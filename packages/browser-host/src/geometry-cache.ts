import { GL, componentCount, vertexComponentBytes } from '@refral/core-api';
import type { AttributeSnapshot, DrawOperation } from '@refral/core-api';

function samePacking(a: AttributeSnapshot, b: AttributeSnapshot): boolean {
  return a.bufferVersion === b.bufferVersion && a.type === b.type && a.size === b.size &&
    a.normalized === b.normalized && a.stride === b.stride && a.offset === b.offset;
}

export interface VertexPrefix {
  attribute: AttributeSnapshot;
  vertices: number;
  components: number;
}

/** Grow versioned array streams only when their whole draw can still be cached. */
export class VertexPrefixPlanner {
  private previousEnd = -1;
  private readonly previousVersions: (string | undefined)[] = [];

  constructor(private readonly byteLimit: number, private readonly entryLimit: number,
    private readonly maxBufferBytes: number) {}

  plan({ indices, mode, attributes, first, vertexCount }: Pick<DrawOperation,
    'indices' | 'mode' | 'attributes' | 'first' | 'vertexCount'>): (VertexPrefix | undefined)[] | undefined {
    if (indices || mode === GL.POINTS) {
      this.previousEnd = -1;
      return;
    }
    const plans = first > 0 && first === this.previousEnd
      ? this.planContiguous(attributes, vertexCount) : undefined;
    this.rememberStreams(attributes, vertexCount);
    return plans;
  }

  rememberStreams(attributes: AttributeSnapshot[], vertexCount: number): void {
    this.advanceResident(vertexCount);
    for (let i = 0; i < attributes.length; i++) this.previousVersions[i] = attributes[i]!.bufferVersion;
    this.previousVersions.length = attributes.length;
  }

  /** The resident set already proved that the ordered stream versions did not change. */
  advanceResident(vertexCount: number): void {
    this.previousEnd = vertexCount;
  }

  private planContiguous(attributes: AttributeSnapshot[], requested: number): (VertexPrefix | undefined)[] | undefined {
    const bucketSize = 16384;
    const prefixLimit = requested <= bucketSize ? 2 ** Math.ceil(Math.log2(requested))
      : Math.ceil(requested / bucketSize) * bucketSize;
    if (prefixLimit <= requested) return;

    // Every keyed stream starts at the same requested length. Group by the
    // packing identity so duplicate attributes cannot split into two
    // buffers, even when only one ordinal has a matching previous version.
    const streams: (VertexPrefix & { limit: number })[] = [];
    const plans: (VertexPrefix | undefined)[] = new Array(attributes.length);
    let minDrawBytes = 0;
    for (const [i, attribute] of attributes.entries()) {
      if (!attribute.bufferVersion) continue;
      const components = componentCount(attribute.shaderType);
      const width = components * Float32Array.BYTES_PER_ELEMENT;
      let limit = requested;
      if (attribute.bufferVersion === this.previousVersions[i] && attribute.data) {
        const elementBytes = attribute.size * vertexComponentBytes(attribute.type);
        const stride = attribute.stride || elementBytes;
        const available = 1 + Math.floor((attribute.data.byteLength - attribute.offset - elementBytes) / stride);
        limit = Math.max(requested, Math.min(prefixLimit, available, Math.floor(this.maxBufferBytes / width)));
      }
      let stream = streams.find(item => item.components === components && samePacking(item.attribute, attribute));
      if (stream) {
        stream.limit = Math.min(stream.limit, limit);
      } else {
        minDrawBytes += Math.max(1, requested) * width;
        if (minDrawBytes > this.byteLimit || streams.length >= this.entryLimit) return;
        stream = { attribute, vertices: requested, components, limit };
        streams.push(stream);
      }
      plans[i] = stream;
    }

    let remainingBudget = this.byteLimit - minDrawBytes;
    for (const stream of streams) {
      const width = stream.components * Float32Array.BYTES_PER_ELEMENT;
      stream.vertices += Math.min(stream.limit - requested, Math.floor(remainingBudget / width));
      remainingBudget -= (stream.vertices - requested) * width;
    }
    return plans;
  }

  clear(): void {
    this.previousEnd = -1;
    this.previousVersions.length = 0;
  }
}

interface Entry {
  version: string;
  buffer: GPUBuffer;
  type: number;
  vertices: number;
  components: number;
  size: number;
  stride: number;
  offset: number;
  normalized: boolean;
  resident: boolean;
  epoch: number;
  older: Entry | null;
  newer: Entry | null;
}

/** Retain immutable geometry for whole draw working sets under a per-context budget. */
export class GeometryCache {
  // Buffer versions are the core's existing identities. Compare the numeric
  // packing fields in that bucket without serializing them on each lookup.
  private readonly resident = new Map<string, Entry[]>();
  private readonly byBuffer = new WeakMap<GPUBuffer, Entry>();
  private readonly added: Entry[] = [];
  private last: Entry | null = null;
  private oldest: Entry | null = null;
  private newest: Entry | null = null;
  private residentBytes = 0;
  private residentCount = 0;
  private drawBytes = 0;
  private drawCount = 0;
  private addedBytes = 0;
  private epoch = 0;

  constructor(
    private readonly byteLimit: number,
    private readonly entryLimit: number,
    private readonly retain: (buffer: GPUBuffer) => void,
    private readonly retire: (buffer: GPUBuffer) => void,
  ) {}

  beginDraw(): void {
    if (this.last && !this.last.resident) this.last = null;
    this.added.length = 0;
    this.addedBytes = this.drawBytes = this.drawCount = 0;
    this.epoch++;
  }

  get(version: string, type = 0, vertices = 0, components = 0, size = 0, stride = 0, offset = 0,
    normalized = false): GPUBuffer | undefined {
    let entry = this.last;
    if (!entry || entry.version !== version || !this.matches(entry, type, vertices, components, size, stride, offset, normalized)) {
      entry = null;
      const bucket = this.resident.get(version);
      if (bucket) for (let i = 0; i < bucket.length; i++) {
        const candidate = bucket[i]!;
        if (this.matches(candidate, type, vertices, components, size, stride, offset, normalized)) {
          entry = candidate;
          break;
        }
      }
      if (!entry) for (let i = 0; i < this.added.length; i++) {
        const candidate = this.added[i]!;
        if (candidate.version === version && this.matches(candidate, type, vertices, components, size, stride, offset, normalized)) {
          entry = candidate;
          break;
        }
      }
      if (!entry) return;
      this.last = entry;
    }
    this.touch(entry);
    return entry.buffer;
  }

  private matches(entry: Entry, type: number, vertices: number, components: number, size: number, stride: number,
    offset: number, normalized: boolean): boolean {
    return entry.type === type && entry.vertices === vertices && entry.components === components &&
      entry.size === size && entry.stride === stride && entry.offset === offset && entry.normalized === normalized;
  }

  /** Check the exact retained buffers before refreshing any part of this set. */
  getCovering(buffers: readonly GPUBuffer[]): boolean {
    for (const buffer of buffers) if (!this.byBuffer.get(buffer)?.resident) return false;
    for (const buffer of buffers) this.touch(this.byBuffer.get(buffer)!);
    return true;
  }

  use(version: string, buffer: GPUBuffer, type = 0, vertices = 0, components = 0, size = 0, stride = 0, offset = 0,
    normalized = false): void {
    const entry: Entry = { version, buffer, type, vertices, components, size, stride, offset, normalized,
      resident: false, epoch: -1, older: null, newer: null };
    this.added.push(entry);
    this.addedBytes += buffer.size;
    this.last = entry;
    this.touch(entry);
  }

  private touch(entry: Entry): void {
    if (entry.epoch === this.epoch) return;
    entry.epoch = this.epoch;
    this.drawCount++;
    this.drawBytes += entry.buffer.size;
    if (entry.resident && entry !== this.newest) {
      this.unlink(entry);
      this.append(entry);
    }
  }

  private append(entry: Entry): void {
    entry.older = this.newest;
    if (this.newest) this.newest.newer = entry;
    else this.oldest = entry;
    this.newest = entry;
  }

  private unlink(entry: Entry): void {
    if (entry.older) entry.older.newer = entry.newer;
    else this.oldest = entry.newer;
    if (entry.newer) entry.newer.older = entry.older;
    else this.newest = entry.older;
    entry.older = entry.newer = null;
  }

  /** Whether all keyed streams used by this draw are now resident. */
  endDraw(): boolean {
    if (!this.added.length) return true;
    if (this.drawCount > this.entryLimit || this.drawBytes > this.byteLimit) return false;
    while (this.residentBytes + this.addedBytes > this.byteLimit ||
        this.residentCount + this.added.length > this.entryLimit) {
      const entry = this.oldest!;
      this.unlink(entry);
      const bucket = this.resident.get(entry.version)!;
      if (bucket.length === 1) this.resident.delete(entry.version);
      else bucket.splice(bucket.indexOf(entry), 1);
      entry.resident = false;
      this.byBuffer.delete(entry.buffer);
      this.residentBytes -= entry.buffer.size;
      this.residentCount--;
      this.retire(entry.buffer);
    }
    for (const entry of this.added) {
      let bucket = this.resident.get(entry.version);
      if (!bucket) this.resident.set(entry.version, bucket = []);
      bucket.push(entry);
      this.byBuffer.set(entry.buffer, entry);
      entry.resident = true;
      this.append(entry);
      this.residentBytes += entry.buffer.size;
      this.residentCount++;
      this.retain(entry.buffer);
    }
    return true;
  }

  clear(): void {
    for (const bucket of this.resident.values()) for (const entry of bucket) {
      entry.resident = false;
      this.byBuffer.delete(entry.buffer);
    }
    this.resident.clear();
    this.last = this.oldest = this.newest = null;
    this.residentCount = this.residentBytes = 0;
    this.beginDraw();
  }
}
