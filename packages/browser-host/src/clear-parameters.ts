const recordBytes = 32;
const pageRecords = 16;

interface ClearPage {
  buffer: GPUBuffer;
  group: GPUBindGroup;
  data: Uint8Array<ArrayBuffer>;
  floats: Float32Array;
  used: number;
}

/** Each clear owns an aligned range until its encoder is submitted. Only page zero is retained. */
export class ClearParameters {
  private readonly pages: ClearPage[] = [];
  private readonly stride: number;
  private readonly offset = new Uint32Array(1);

  constructor(private readonly device: GPUDevice, private readonly layout: GPUBindGroupLayout,
    private readonly allocate: (size: number) => GPUBuffer,
    private readonly countGroup: () => void) {
    const alignment = device.limits.minUniformBufferOffsetAlignment;
    this.stride = Math.ceil(recordBytes / alignment) * alignment;
  }

  stage(pass: GPURenderPassEncoder, color: readonly number[], depth: number): void {
    let page = this.pages[this.pages.length - 1];
    if (!page || page.used === pageRecords) {
      const size = (pageRecords - 1) * this.stride + recordBytes;
      const buffer = this.allocate(size);
      const group = this.device.createBindGroup({ layout: this.layout,
        entries: [{ binding: 0, resource: { buffer, size: recordBytes } }] });
      this.countGroup();
      const data = new Uint8Array(size);
      page = { buffer, group, data, floats: new Float32Array(data.buffer), used: 0 };
      this.pages.push(page);
    }
    const offset = page.used++ * this.stride;
    const word = offset / 4;
    const floats = page.floats;
    floats[word] = color[0]!;
    floats[word + 1] = color[1]!;
    floats[word + 2] = color[2]!;
    floats[word + 3] = color[3]!;
    floats[word + 4] = depth;
    // The page's last three words per record and the alignment gaps stay zero.
    this.offset[0] = offset;
    pass.setBindGroup(0, page.group, this.offset, 0, 1);
  }

  upload(write: (buffer: GPUBuffer, data: Uint8Array<ArrayBuffer>, bytes: number) => void): void {
    for (const page of this.pages) {
      if (page.used) write(page.buffer, page.data, (page.used - 1) * this.stride + recordBytes);
    }
  }

  submitted(retire: (buffer: GPUBuffer) => void): void {
    const first = this.pages[0];
    if (!first) return;
    // Subsequent queue writes are ordered after the reads just submitted.
    first.used = 0;
    for (let i = 1; i < this.pages.length; i++) retire(this.pages[i]!.buffer);
    this.pages.length = 1;
  }

  clear(): void { this.pages.length = 0; }
}
