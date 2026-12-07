const pageBytes = 256 * 1024;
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

interface StagedVertex {
  layout: GPUBindGroupLayout;
  byteLength: number;
  page: UniformPage;
  offset: number;
  generation: number;
}

function equalBytes(vertex: Uint8Array, { page, offset, byteLength }: StagedVertex): boolean {
  for (let i = 0; i < byteLength; i++) {
    if (vertex[i] !== page.data[offset + i]) return false;
  }
  return true;
}

interface Stream {
  pages: UniformPage[];
  current?: UniformPage | undefined;
}

export class UniformArena {
  private readonly vertex: Stream = { pages: [] };
  private readonly fragment: Stream = { pages: [] };
  private readonly alignment: number;
  private sizing?: {
    layout: GPUBindGroupLayout; vertexLength: number; fragmentLength: number;
    vertexSize: number; fragmentSize: number; vertexStride: number; fragmentStride: number;
  } | undefined;
  private lastGroup?: { vertex: UniformPage; fragment: UniformPage | undefined;
    layout: GPUBindGroupLayout; group: GPUBindGroup } | undefined;
  private lastFragmentGroup?: { page: UniformPage; layout: GPUBindGroupLayout; group: GPUBindGroup } | undefined;
  private uploadGeneration = 0;
  private lastVertex?: StagedVertex | undefined;
  private lastFragment?: { layout: GPUBindGroupLayout; page: UniformPage; offset: number; byteLength: number } | undefined;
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
    let page = stream.current;
    if (!page || page.next + size > page.data.byteLength) {
      const capacity = Math.max(pageBytes, size);
      page = { buffer: this.allocate(capacity), data: new Uint8Array(capacity), used: 0, next: 0 };
      stream.pages.push(page);
      stream.current = page;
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
    let sizing = this.sizing;
    if (sizing?.layout !== layout || sizing.vertexLength !== vertexLength || sizing.fragmentLength !== fragmentLength) {
      const vertexSize = Math.max(4, align(vertexLength, 4));
      const fragmentSize = fragment ? Math.max(4, align(fragmentLength, 4)) : 0;
      this.sizing = sizing = { layout, vertexLength, fragmentLength, vertexSize, fragmentSize,
        vertexStride: align(vertexSize, this.alignment), fragmentStride: align(fragmentSize, this.alignment) };
    }
    const { vertexSize, fragmentSize, vertexStride, fragmentStride } = sizing;
    let vertexPage: UniformPage;
    let vertexOffset: number;
    const previousVertex = this.lastVertex;
    if (previousVertex?.layout === layout && previousVertex.byteLength === vertexLength &&
        previousVertex.generation === this.uploadGeneration && equalBytes(vertex, previousVertex)) {
      vertexPage = previousVertex.page;
      vertexOffset = previousVertex.offset;
    } else {
      vertexPage = this.stagePage(this.vertex, vertex, vertexSize, vertexStride);
      vertexOffset = vertexPage.used - vertexSize;
      this.lastVertex = vertexLength <= smallVertexBytes
        ? { layout, page: vertexPage, offset: vertexOffset, byteLength: vertexLength, generation: this.uploadGeneration }
        : undefined;
    }
    let fragmentPage: UniformPage | undefined;
    if (fragment) {
      const previous = this.lastFragment;
      let fragmentOffset: number;
      const stageLayout = fragmentLayout ?? layout;
      const reuse = fragmentUnchanged && previous?.layout === stageLayout && previous.byteLength === fragmentLength;
      if (reuse) {
        fragmentPage = previous.page;
        fragmentOffset = previous.offset;
      } else {
        fragmentPage = this.stagePage(this.fragment, fragment, fragmentSize, fragmentStride);
        fragmentOffset = fragmentPage.used - fragmentSize;
        this.lastFragment = { layout: stageLayout, page: fragmentPage, offset: fragmentOffset, byteLength: fragmentLength };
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
    const last = this.lastGroup;
    if (last?.vertex === vertexPage && last.fragment === fragmentPage && last.layout === layout) return last.group;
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
    this.lastGroup = { vertex: vertexPage, fragment: fragmentPage, layout, group };
    return group;
  }

  private bindableFragment(layout: GPUBindGroupLayout, page: UniformPage, offset: number, size: number): void {
    const last = this.lastFragmentGroup;
    let group: GPUBindGroup;
    if (last?.page === page && last.layout === layout) group = last.group;
    else {
      const groups = page.groups ??= new WeakMap();
      const cached = groups.get(layout);
      if (cached) group = cached;
      else {
        group = this.device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: page.buffer, size } }] });
        this.countGroup();
        groups.set(layout, group);
      }
      this.lastFragmentGroup = { page, layout, group };
    }
    this.fragmentGroup = group;
    this.fragmentOffset[0] = offset;
  }

  /** Static record ranges, with a dynamic fragment uniform only on the V-only path. */
  stageRun(layout: GPUBindGroupLayout, vertex: GPUBufferBinding, fragment: Uint8Array | GPUBufferBinding | null,
    fragmentLayout?: GPUBindGroupLayout) {
    const entries: GPUBindGroupEntry[] = [{ binding: 0, resource: vertex }];
    let offsets: number[] = [];
    this.lastVertex = undefined;
    this.invalidateFragment();
    if (fragment instanceof Uint8Array) {
      const size = Math.max(4, align(fragment.byteLength, 4));
      const page = this.stagePage(this.fragment, fragment, size, align(size, this.alignment));
      if (fragmentLayout) this.bindableFragment(fragmentLayout, page, page.used - size, size);
      else {
        entries.push({ binding: 1, resource: { buffer: page.buffer, size } });
        offsets = [page.used - size];
      }
    } else if (fragment) entries.push({ binding: 1, resource: fragment });
    const group = this.device.createBindGroup({ layout, entries });
    this.countGroup();
    return { group, offsets, fragmentGroup: this.fragmentGroup };
  }

  /** An emitted draw can be clipped before staging, so its successor cannot assume adjacency here. */
  invalidateFragment(): void { this.lastFragment = this.fragmentGroup = undefined; }

  upload(write: (buffer: GPUBuffer, data: Uint8Array<ArrayBuffer>, bytes: number) => void,
    retire: (buffer: GPUBuffer) => void): void {
    this.uploadGeneration++;
    this.lastVertex = undefined;
    this.invalidateFragment();
    // Queue writes for the next encoder follow the submission that consumes these ranges.
    for (const stream of [this.vertex, this.fragment]) {
      const firstPage = stream.pages[0];
      const first = firstPage?.data.byteLength === pageBytes ? firstPage : undefined;
      for (const page of stream.pages) {
        if (page.used) write(page.buffer, page.data, page.used);
        if (page !== first) retire(page.buffer);
      }
      if (first) {
        first.used = first.next = 0;
      }
      stream.pages.length = first ? 1 : 0;
      stream.current = first;
    }
    const last = this.lastGroup;
    if (last && (last.vertex !== this.vertex.current || last.fragment && last.fragment !== this.fragment.current)) {
      this.lastGroup = undefined;
    }
    if (this.lastFragmentGroup?.page !== this.fragment.current) this.lastFragmentGroup = undefined;
  }

  clear(): void {
    this.vertex.pages.length = this.fragment.pages.length = 0;
    this.vertex.current = this.fragment.current = undefined;
    this.sizing = this.lastGroup = this.lastFragmentGroup = undefined;
    this.lastVertex = undefined;
    this.invalidateFragment();
  }
}
