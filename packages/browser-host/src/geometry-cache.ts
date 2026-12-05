import { GL, componentCount, vertexComponentBytes } from '@refral/core-api';
import type { AttributeSnapshot, DrawOperation } from '@refral/core-api';

export function vertexStreamKey(attribute: AttributeSnapshot, components: number): string {
  const { bufferVersion, type, normalized, size, stride, offset } = attribute;
  return `v/${bufferVersion}/${type}:${normalized}:${size}:${stride}:${offset}:${components}`;
}

export interface VertexPrefix {
  key: string;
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
    // actual cache key's stem so duplicate attributes cannot split into two
    // buffers, even when only one ordinal has a matching previous version.
    const streams = new Map<string, VertexPrefix & { limit: number }>();
    const plans: (VertexPrefix | undefined)[] = new Array(attributes.length);
    let minDrawBytes = 0;
    for (const [i, attribute] of attributes.entries()) {
      if (!attribute.bufferVersion) continue;
      const components = componentCount(attribute.shaderType);
      const key = vertexStreamKey(attribute, components);
      const width = components * Float32Array.BYTES_PER_ELEMENT;
      let limit = requested;
      if (attribute.bufferVersion === this.previousVersions[i] && attribute.data) {
        const elementBytes = attribute.size * vertexComponentBytes(attribute.type);
        const stride = attribute.stride || elementBytes;
        const available = 1 + Math.floor((attribute.data.byteLength - attribute.offset - elementBytes) / stride);
        limit = Math.max(requested, Math.min(prefixLimit, available, Math.floor(this.maxBufferBytes / width)));
      }
      let stream = streams.get(key);
      if (stream) {
        stream.limit = Math.min(stream.limit, limit);
      } else {
        minDrawBytes += Math.max(1, requested) * width;
        if (minDrawBytes > this.byteLimit || streams.size >= this.entryLimit) return;
        stream = { key, vertices: requested, components, limit };
        streams.set(key, stream);
      }
      plans[i] = stream;
    }

    let remainingBudget = this.byteLimit - minDrawBytes;
    for (const stream of streams.values()) {
      const width = stream.components * Float32Array.BYTES_PER_ELEMENT;
      stream.vertices += Math.min(stream.limit - requested, Math.floor(remainingBudget / width));
      remainingBudget -= (stream.vertices - requested) * width;
      stream.key += `:${stream.vertices}`;
    }
    return plans;
  }

  clear(): void {
    this.previousEnd = -1;
    this.previousVersions.length = 0;
  }
}

/** Retain immutable geometry for whole draw working sets under a per-context budget. */
export class GeometryCache {
  private readonly resident = new Map<string, GPUBuffer>();
  private readonly workingSet = new Map<string, GPUBuffer>();
  private residentBytes = 0;
  private newCount = 0;

  constructor(
    private readonly byteLimit: number,
    private readonly entryLimit: number,
    private readonly retain: (buffer: GPUBuffer) => void,
    private readonly retire: (buffer: GPUBuffer) => void,
  ) {}

  beginDraw(): void {
    this.workingSet.clear();
    this.newCount = 0;
  }

  get(key: string): GPUBuffer | undefined {
    const inDraw = this.workingSet.get(key);
    if (inDraw) return inDraw;
    const buffer = this.resident.get(key);
    if (buffer) {
      this.resident.delete(key);
      this.resident.set(key, buffer);
      this.workingSet.set(key, buffer);
    }
    return buffer;
  }

  /** Reacquire a complete covering set in draw order, including duplicate slots.
   * A stale key changes no LRU state. Call within a fresh draw working set. */
  getCovering(keys: readonly string[]): GPUBuffer[] | undefined {
    for (const key of keys) {
      if (!this.resident.has(key)) return;
    }
    return keys.map(key => this.get(key)!);
  }

  use(key: string, buffer: GPUBuffer): void {
    this.workingSet.set(key, buffer);
    this.newCount++;
  }

  /** Whether all keyed streams used by this draw are now resident. */
  endDraw(): boolean {
    if (!this.newCount) return true;
    if (this.workingSet.size > this.entryLimit) return false;
    let totalBytes = 0;
    let addedBytes = 0;
    for (const [key, buffer] of this.workingSet) {
      totalBytes += buffer.size;
      if (!this.resident.has(key)) addedBytes += buffer.size;
    }
    if (totalBytes > this.byteLimit) return false;

    // Hits were moved to the end. A fitting draw can evict only older,
    // unrelated streams until there is room for every newly used stream.
    while (this.residentBytes + addedBytes > this.byteLimit || this.resident.size + this.newCount > this.entryLimit) {
      const [key, buffer] = this.resident.entries().next().value!;
      this.resident.delete(key);
      this.residentBytes -= buffer.size;
      this.retire(buffer);
    }
    for (const [key, buffer] of this.workingSet) {
      if (this.resident.has(key)) continue;
      this.resident.set(key, buffer);
      this.residentBytes += buffer.size;
      this.retain(buffer);
    }
    return true;
  }

  clear(): void {
    this.resident.clear();
    this.residentBytes = 0;
    this.beginDraw();
  }
}
