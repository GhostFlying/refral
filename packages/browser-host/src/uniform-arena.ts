const pageBytes = 256 * 1024;
const retainedPages = 64; // 16 MiB per stage, as in DawnHost.
const smallVertexBytes = 32;

function align(size: number, multiple: number): number {
  return Math.ceil(size / multiple) * multiple;
}

interface UniformPage {
  buffer: GPUBuffer;
  data: Uint8Array<ArrayBuffer>;
  groups?: WeakMap<GPUBindGroupLayout, GPUBindGroup>;
  fragmentGroups?: WeakMap<UniformPage, WeakMap<GPUBindGroupLayout, GPUBindGroup>>;
  used: number;
  next: number;
}

function equalBytes(vertex: Uint8Array, page: UniformPage, offset: number, byteLength: number): boolean {
  for (let i = 0; i < byteLength; i++) {
    if (vertex[i] !== page.data[offset + i]) return false;
  }
  return true;
}

interface Stream {
  pages: UniformPage[];
  index: number;
}
interface Sizing {
  vertexLength: number; fragmentLength: number;
  vertexSize: number; fragmentSize: number; vertexStride: number; fragmentStride: number;
}
interface StagedRecord {
  layout?: GPUBindGroupLayout | undefined; page?: UniformPage | undefined; offset: number; byteLength: number;
}
interface RunGroups {
  vertex: Map<number, GPUBindGroup>;
  both: Map<number, Map<number, GPUBindGroup>>;
  combined: WeakMap<UniformPage, Map<number, Map<number, GPUBindGroup>>>;
}

export class UniformArena {
  private readonly vertex: Stream = { pages: [], index: 0 };
  private readonly fragment: Stream = { pages: [], index: 0 };
  private readonly alignment: number;
  private readonly sizes = new WeakMap<GPUBindGroupLayout, Sizing[]>();
  private readonly lastVertex: StagedRecord = { offset: 0, byteLength: 0 };
  private readonly lastFragment: StagedRecord = { offset: 0, byteLength: 0 };
  private readonly runGroups = new WeakMap<GPUBuffer, WeakMap<GPUBindGroupLayout, RunGroups>>();
  private readonly vertexOffset = new Uint32Array(1);
  private readonly stageOffsets = new Uint32Array(2);
  readonly fragmentOffset = new Uint32Array(1);
  fragmentGroup: GPUBindGroup | undefined;

  constructor(private readonly device: GPUDevice, private readonly allocate: (size: number) => GPUBuffer,
    private readonly countGroup: () => void) {
    this.alignment = device.limits.minUniformBufferOffsetAlignment;
  }

  /** Scratch offsets for the most recent ordinary stage. Consume synchronously. */
  dynamicOffsets(hasFragment: boolean): Uint32Array<ArrayBuffer> {
    return hasFragment ? this.stageOffsets : this.vertexOffset;
  }

  private stagePage(stream: Stream, data: Uint8Array, size: number, stride: number): UniformPage {
    let page = stream.pages[stream.index];
    if (page && (page.next + size > page.data.byteLength)) page = stream.pages[++stream.index];
    if (!page || page.data.byteLength < size) {
      const capacity = Math.max(pageBytes, size);
      // An oversized retained device-limit outlier is never kept across frames.
      if (page) stream.pages.splice(stream.index, 0, page =
        { buffer: this.allocate(capacity), data: new Uint8Array(capacity), used: 0, next: 0 });
      else stream.pages[stream.index] = page =
        { buffer: this.allocate(capacity), data: new Uint8Array(capacity), used: 0, next: 0 };
    }
    const start = page.next;
    page.data.set(data, start);
    // Only padding inside the binding is visible to shaders.
    if (data.byteLength !== size) page.data.fill(0, start + data.byteLength, start + size);
    page.used = start + size;
    page.next = start + stride;
    return page;
  }

  stage(layout: GPUBindGroupLayout, vertex: Uint8Array, fragment: Uint8Array | null,
    fragmentUnchanged = false, fragmentLayout?: GPUBindGroupLayout, vertexOnly = false): GPUBindGroup {
    const vertexLength = vertex.byteLength;
    const fragmentLength = fragment?.byteLength ?? -1;
    let sizes = this.sizes.get(layout);
    if (!sizes) this.sizes.set(layout, sizes = []);
    let sizing: Sizing | undefined;
    for (const entry of sizes) {
      if (entry.vertexLength === vertexLength && entry.fragmentLength === fragmentLength) {
        sizing = entry;
        break;
      }
    }
    if (!sizing) {
      const vertexSize = Math.max(4, align(vertexLength, 4));
      const fragmentSize = fragment ? Math.max(4, align(fragmentLength, 4)) : 0;
      sizing = { vertexLength, fragmentLength, vertexSize, fragmentSize,
        vertexStride: align(vertexSize, this.alignment), fragmentStride: align(fragmentSize, this.alignment) };
      sizes.push(sizing);
    }
    const { vertexSize, fragmentSize, vertexStride, fragmentStride } = sizing;
    let vertexPage: UniformPage;
    let vertexOffset: number;
    const previousVertex = this.lastVertex;
    if (previousVertex.layout === layout && previousVertex.page && previousVertex.byteLength === vertexLength &&
        equalBytes(vertex, previousVertex.page, previousVertex.offset, vertexLength)) {
      vertexPage = previousVertex.page;
      vertexOffset = previousVertex.offset;
    } else {
      vertexPage = this.stagePage(this.vertex, vertex, vertexSize, vertexStride);
      vertexOffset = vertexPage.used - vertexSize;
      previousVertex.layout = vertexLength <= smallVertexBytes ? layout : undefined;
      previousVertex.page = vertexLength <= smallVertexBytes ? vertexPage : undefined;
      previousVertex.offset = vertexOffset;
      previousVertex.byteLength = vertexLength;
    }
    let fragmentPage: UniformPage | undefined;
    if (fragment) {
      const previous = this.lastFragment;
      let fragmentOffset: number;
      const stageLayout = fragmentLayout ?? layout;
      const reuse = fragmentUnchanged && previous.layout === stageLayout && previous.byteLength === fragmentLength;
      if (reuse) {
        fragmentPage = previous.page!;
        fragmentOffset = previous.offset;
      } else {
        fragmentPage = this.stagePage(this.fragment, fragment, fragmentSize, fragmentStride);
        fragmentOffset = fragmentPage.used - fragmentSize;
        previous.layout = stageLayout;
        previous.page = fragmentPage;
        previous.offset = fragmentOffset;
        previous.byteLength = fragmentLength;
      }
      if (fragmentLayout) {
        if (!reuse) this.bindableFragment(fragmentLayout, fragmentPage, fragmentOffset, fragmentSize);
        fragmentPage = undefined;
        this.vertexOffset[0] = vertexOffset;
      } else {
        this.stageOffsets[0] = vertexOffset;
        this.stageOffsets[1] = fragmentOffset;
      }
    } else {
      if (!vertexOnly) this.invalidateFragment();
      this.vertexOffset[0] = vertexOffset;
    }
    let groups: WeakMap<GPUBindGroupLayout, GPUBindGroup>;
    if (fragmentPage) {
      const pairs = vertexPage.fragmentGroups ??= new WeakMap();
      let pair = pairs.get(fragmentPage);
      if (!pair) pairs.set(fragmentPage, pair = new WeakMap());
      groups = pair;
    } else groups = vertexPage.groups ??= new WeakMap();
    let group = groups.get(layout);
    if (!group) {
      const entries: GPUBindGroupEntry[] = [{ binding: 0, resource: { buffer: vertexPage.buffer, size: vertexSize } }];
      if (fragmentPage) entries.push({ binding: 1, resource: { buffer: fragmentPage.buffer, size: fragmentSize } });
      group = this.device.createBindGroup({ layout, entries });
      this.countGroup();
      groups.set(layout, group);
    }
    return group;
  }

  private bindableFragment(layout: GPUBindGroupLayout, page: UniformPage, offset: number, size: number): void {
    const groups = page.groups ??= new WeakMap();
    let group = groups.get(layout);
    if (!group) {
      group = this.device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: page.buffer, size } }] });
      this.countGroup();
      groups.set(layout, group);
    }
    this.fragmentGroup = group;
    this.fragmentOffset[0] = offset;
  }

  /** Exact binding sizes are cached per layout and page. Ranges move via offsets. */
  stageRun(layout: GPUBindGroupLayout, buffer: GPUBuffer, vertexSize: number, vertexOffset: number,
    fragmentSize: number, fragmentOffset: number, fragment: Uint8Array | null,
    fragmentLayout?: GPUBindGroupLayout): GPUBindGroup {
    this.lastVertex.layout = this.lastVertex.page = undefined;
    this.invalidateFragment();
    let layouts = this.runGroups.get(buffer);
    if (!layouts) this.runGroups.set(buffer, layouts = new WeakMap());
    let groups = layouts.get(layout);
    if (!groups) layouts.set(layout, groups = { vertex: new Map(), both: new Map(), combined: new WeakMap() });
    let uniformPage: UniformPage | undefined;
    if (fragment && !fragmentSize) {
      fragmentSize = Math.max(4, align(fragment.byteLength, 4));
      uniformPage = this.stagePage(this.fragment, fragment, fragmentSize, align(fragmentSize, this.alignment));
      fragmentOffset = uniformPage.used - fragmentSize;
      if (fragmentLayout) {
        this.bindableFragment(fragmentLayout, uniformPage, fragmentOffset, fragmentSize);
        uniformPage = undefined;
        fragmentSize = 0;
      }
    }
    let vertexGroups = groups.vertex;
    let key = vertexSize;
    if (fragmentSize) {
      let sizes = groups.both;
      if (uniformPage) {
        let combined = groups.combined.get(uniformPage);
        if (!combined) groups.combined.set(uniformPage, combined = new Map());
        sizes = combined;
      }
      let pair = sizes.get(vertexSize);
      if (!pair) sizes.set(vertexSize, pair = new Map());
      vertexGroups = pair;
      key = fragmentSize;
      this.stageOffsets[0] = vertexOffset;
      this.stageOffsets[1] = fragmentOffset;
    } else this.vertexOffset[0] = vertexOffset;
    let group = vertexGroups.get(key);
    if (!group) {
      const entries: GPUBindGroupEntry[] = [{ binding: 0, resource: { buffer, size: vertexSize } }];
      if (fragmentSize) entries.push({ binding: 1, resource: { buffer: uniformPage?.buffer ?? buffer, size: fragmentSize } });
      group = this.device.createBindGroup({ layout, entries });
      this.countGroup();
      vertexGroups.set(key, group);
    }
    return group;
  }

  /** An emitted draw can be clipped before staging, so its successor cannot assume adjacency here. */
  invalidateFragment(): void {
    this.lastFragment.layout = this.lastFragment.page = this.fragmentGroup = undefined;
  }

  upload(write: (buffer: GPUBuffer, data: Uint8Array<ArrayBuffer>, bytes: number) => void,
    retire: (buffer: GPUBuffer) => void): void {
    this.lastVertex.layout = this.lastVertex.page = undefined;
    this.invalidateFragment();
    this.uploadStream(this.vertex, write, retire);
    this.uploadStream(this.fragment, write, retire);
  }

  private uploadStream(stream: Stream, write: (buffer: GPUBuffer, data: Uint8Array<ArrayBuffer>, bytes: number) => void,
    retire: (buffer: GPUBuffer) => void): void {
    // Writes for the next encoder follow the submission that consumes these ranges.
    let kept = 0;
    const pages = stream.pages;
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i]!;
      if (page.used) write(page.buffer, page.data, page.used);
      if (kept < retainedPages && page.data.byteLength === pageBytes) {
        page.used = page.next = 0;
        pages[kept++] = page;
      } else retire(page.buffer);
    }
    pages.length = kept;
    stream.index = 0;
  }

  clear(): void {
    this.vertex.pages.length = this.fragment.pages.length = 0;
    this.vertex.index = this.fragment.index = 0;
    this.lastVertex.layout = this.lastVertex.page = undefined;
    this.invalidateFragment();
  }
}
