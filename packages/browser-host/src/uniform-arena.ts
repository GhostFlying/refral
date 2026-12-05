const pageBytes = 256 * 1024;
const retainedPages = 2;

function align(size: number, multiple: number): number {
  return Math.ceil(size / multiple) * multiple;
}

interface UniformPage {
  buffer: GPUBuffer;
  data: Uint8Array<ArrayBuffer>;
  groups: WeakMap<GPUBindGroupLayout, GPUBindGroup>;
  used: number;
  next: number;
}

export class UniformArena {
  private readonly pages: UniformPage[] = [];
  private current = 0;
  private readonly alignment: number;
  private readonly pageSize: number;
  private sizing?: {
    layout: GPUBindGroupLayout; vertexLength: number; fragmentLength: number;
    vertexSize: number; fragmentSize: number; fragmentStart: number; required: number; stride: number;
  } | undefined;
  private lastGroup?: { page: UniformPage; layout: GPUBindGroupLayout; group: GPUBindGroup } | undefined;
  private readonly vertexOffset = new Uint32Array(1);
  private readonly stageOffsets = new Uint32Array(2);

  constructor(private readonly device: GPUDevice, private readonly allocate: (size: number) => GPUBuffer,
    private readonly countGroup: () => void) {
    this.alignment = device.limits.minUniformBufferOffsetAlignment;
    const limit = device.limits.maxUniformBufferBindingSize;
    this.pageSize = Math.max(pageBytes, align(limit, this.alignment) + limit);
  }

  stage(layout: GPUBindGroupLayout, vertex: Uint8Array, fragment: Uint8Array | null) {
    const group = this.stageData(layout, vertex, fragment);
    return { group, offsets: fragment ? [this.stageOffsets[0]!, this.stageOffsets[1]!] : [this.vertexOffset[0]!] };
  }

  stageBind(pass: GPURenderPassEncoder, layout: GPUBindGroupLayout, vertex: Uint8Array,
    fragment: Uint8Array | null): void {
    const group = this.stageData(layout, vertex, fragment);
    const offsets = fragment ? this.stageOffsets : this.vertexOffset;
    // WebGPU consumes the dynamic offsets synchronously.
    pass.setBindGroup(0, group, offsets, 0, offsets.length);
  }

  private stageData(layout: GPUBindGroupLayout, vertex: Uint8Array, fragment: Uint8Array | null): GPUBindGroup {
    const vertexLength = vertex.byteLength;
    const fragmentLength = fragment?.byteLength ?? -1;
    let sizing = this.sizing;
    if (sizing?.layout !== layout || sizing.vertexLength !== vertexLength || sizing.fragmentLength !== fragmentLength) {
      const vertexSize = Math.max(4, align(vertexLength, 4));
      const fragmentSize = fragment ? Math.max(4, align(fragmentLength, 4)) : 0;
      const fragmentStart = fragment ? align(vertexSize, this.alignment) : vertexSize;
      const required = fragmentStart + fragmentSize;
      this.sizing = sizing = { layout, vertexLength, fragmentLength, vertexSize, fragmentSize, fragmentStart,
        required, stride: align(required, this.alignment) };
    }
    const { vertexSize, fragmentSize, fragmentStart, required, stride } = sizing;
    let page: UniformPage | undefined = this.pages[this.current];
    let start = page?.next ?? 0;
    if (start + required > this.pageSize) {
      page = this.pages[++this.current];
      start = 0;
    }
    if (!page) {
      page = { buffer: this.allocate(this.pageSize), data: new Uint8Array(this.pageSize), groups: new WeakMap(), used: 0, next: 0 };
      this.pages.push(page);
    }
    const fragmentOffset = start + fragmentStart;
    // Clear only padding within a binding. Unbound alignment gaps are never read by shaders.
    page.data.set(vertex, start);
    if (vertexLength !== vertexSize) page.data.fill(0, start + vertexLength, start + vertexSize);
    if (fragment) {
      page.data.set(fragment, fragmentOffset);
      if (fragmentLength !== fragmentSize) page.data.fill(0, fragmentOffset + fragmentLength, start + required);
      this.stageOffsets[0] = start;
      this.stageOffsets[1] = fragmentOffset;
    } else this.vertexOffset[0] = start;
    page.used = start + required;
    page.next = start + stride;
    const last = this.lastGroup;
    if (last?.page === page && last.layout === layout) return last.group;
    let group = page.groups.get(layout);
    if (!group) {
      group = this.device.createBindGroup({ layout, entries: [
        { binding: 0, resource: { buffer: page.buffer, size: vertexSize } },
        ...(fragment ? [{ binding: 1, resource: { buffer: page.buffer, size: fragmentSize } }] : []),
      ] });
      this.countGroup();
      page.groups.set(layout, group);
    }
    this.lastGroup = { page, layout, group };
    return group;
  }

  upload(write: (buffer: GPUBuffer, data: Uint8Array<ArrayBuffer>, bytes: number) => void,
    retire: (buffer: GPUBuffer) => void): void {
    for (const page of this.pages) {
      if (page.used) write(page.buffer, page.data, page.used);
      page.used = page.next = 0;
    }
    // Queue writes for the next encoder follow the submission that consumes these ranges.
    while (this.pages.length > retainedPages) {
      const page = this.pages.pop()!;
      if (this.lastGroup?.page === page) this.lastGroup = undefined;
      retire(page.buffer);
    }
    this.current = 0;
  }

  clear(): void {
    this.pages.length = 0;
    this.current = 0;
    this.sizing = undefined;
    this.lastGroup = undefined;
  }
}
