import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ExecutionResources, GL, createRasterState } from '@refral/core-api';
import type { AttributeSnapshot, DrawOperation, LinkedProgram, TargetSnapshot, TextureParameters, TextureStorage,
  TextureVersion } from '@refral/core-api';
import { BrowserHost } from './index.js';

const parameters: TextureParameters = { minFilter: GL.NEAREST, magFilter: GL.NEAREST,
  wrapS: GL.CLAMP_TO_EDGE, wrapT: GL.CLAMP_TO_EDGE };
const storage = (width = 4): TextureStorage => ({ width, height: width, generation: 1 });
const target = (color: TextureStorage | null = null): TargetSnapshot => ({
  color, depth: null, depthGeneration: 0, width: color?.width ?? 4, height: color?.height ?? 4, isDefault: !color,
});
const program = (samplers: LinkedProgram['samplers'] = []): LinkedProgram => ({
  success: true, log: '', vertexWGSL: '', fragmentWGSL: '', vertexEntryPoint: 'vs', fragmentEntryPoint: 'fs',
  attributes: [], uniforms: [], samplers, vertexUniformBufferSize: 16, fragmentUniformBufferSize: 0, driverUniformBufferSize: 32,
});
const operation = (color: TextureStorage | null = null): DrawOperation => ({
  program: program(), mode: GL.TRIANGLES, target: target(color), state: createRasterState(4, 4),
  attributes: [], vertexCount: 3, count: 3, first: 0, indices: null,
  vertexUniforms: new Uint8Array(16), fragmentUniforms: new Uint8Array(0), textures: [],
});

beforeEach(() => {
  vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, VERTEX: 32, INDEX: 16, COPY_DST: 8, COPY_SRC: 4 });
  vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 16 });
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
  vi.stubGlobal('navigator', { userAgent: 'host unit test' });
});
afterEach(() => vi.unstubAllGlobals());

function fixture(float32Filterable = true, canvas: object = { width: 4, height: 4 }) {
  const pass = {
    end: vi.fn(), setPipeline: vi.fn(), setViewport: vi.fn(), setScissorRect: vi.fn(), setBlendConstant: vi.fn(),
    setBindGroup: vi.fn(), setVertexBuffer: vi.fn(), setIndexBuffer: vi.fn(), draw: vi.fn(), drawIndexed: vi.fn(),
  };
  const encoder = {
    beginRenderPass: vi.fn(() => pass), copyTextureToTexture: vi.fn(), copyBufferToTexture: vi.fn(), finish: vi.fn(),
  };
  const texture = (descriptor: GPUTextureDescriptor) => ({
    ...descriptor.size, format: descriptor.format, mipLevelCount: descriptor.mipLevelCount,
    createView: vi.fn(() => ({})), destroy: vi.fn(),
  });
  const createBindGroup = vi.fn((descriptor: GPUBindGroupDescriptor) => ({ descriptor }));
  const features = new Set(float32Filterable ? ['float32-filterable'] : []);
  const hasFeature = vi.spyOn(features, 'has');
  const device = {
    features, limits: { maxBufferSize: 1 << 24, maxTextureDimension2D: 1024,
      minUniformBufferOffsetAlignment: 256, maxUniformBufferBindingSize: 65536 },
    queue: { writeBuffer: vi.fn(), submit: vi.fn(), onSubmittedWorkDone: vi.fn(async () => {}) },
    addEventListener: vi.fn(), removeEventListener: vi.fn(), destroy: vi.fn(),
    createTexture: vi.fn(texture), createCommandEncoder: vi.fn(() => encoder),
    createBuffer: vi.fn(({ size }: GPUBufferDescriptor) => ({ size, destroy: vi.fn() })),
    createBindGroup, createBindGroupLayout: vi.fn((descriptor: GPUBindGroupLayoutDescriptor) => ({ descriptor })),
    createPipelineLayout: vi.fn(() => ({})), createShaderModule: vi.fn(() => ({})),
    createRenderPipeline: vi.fn(() => ({ getBindGroupLayout: () => ({}) })), createSampler: vi.fn(() => ({})),
  };
  const context = { configure: vi.fn(), unconfigure: vi.fn(), getCurrentTexture: vi.fn(() =>
    texture({ size: { width: 4, height: 4 }, format: 'bgra8unorm', usage: 16 })) };
  const MockHost = BrowserHost as unknown as new (...args: unknown[]) => BrowserHost;
  const host = new MockHost(canvas, device, context, 'bgra8unorm',
    { info: {}, features: new Set() }, true, false, false, true, null);
  return { host, device, pass, encoder, createBindGroup, hasFeature };
}

function attribute(bufferVersion = 'v1', vertices = 64): AttributeSnapshot {
  return { location: 0, shaderType: GL.FLOAT, type: GL.FLOAT, size: 1, offset: 0, stride: 0,
    normalized: false, data: new Uint8Array(vertices * 4), bufferVersion, constant: [0, 0, 0, 1] };
}

it('hits packed capacity without cache access and advances contiguous growth through both hit paths', () => {
  const { host, pass } = fixture();
  const op = { ...operation(), attributes: [attribute()] };
  const plan = vi.spyOn(host['vertexPrefixes'], 'plan');
  const get = vi.spyOn(host['geometryCache'], 'get');
  const geometry = vi.spyOn(host as unknown as { drawGeometry: typeof host['drawGeometry'] }, 'drawGeometry');
  const resident = () => host['residentGeometry'];
  // Change raster identity for the first capacity hit, exercising the resident
  // geometry path independently of the later uniform-only hits.
  const raster = { ...op.state };
  let first = 0;
  function advance(end: number, state = raster) {
    host.draw({ ...op, state, first, count: end - first, vertexCount: end });
    first = end;
  }
  advance(3, op.state);
  advance(6, op.state);
  expect(resident()).toMatchObject({ kind: 'array', capacityVertices: 8 });
  advance(8);
  expect([geometry.mock.calls.length, plan.mock.calls.length, get.mock.calls.length]).toEqual([3, 2, 2]);
  advance(9);
  expect(resident()).toMatchObject({ kind: 'array', capacityVertices: 16 });
  for (const end of [12, 15, 16]) advance(end);
  expect([geometry.mock.calls.length, plan.mock.calls.length, get.mock.calls.length]).toEqual([4, 3, 3]);
  advance(19);
  expect(resident()).toMatchObject({ kind: 'array', capacityVertices: 32 });
  advance(32);
  expect([geometry.mock.calls.length, plan.mock.calls.length, get.mock.calls.length]).toEqual([5, 4, 4]);
  advance(33);
  expect(resident()).toMatchObject({ kind: 'array', capacityVertices: 64 });
  expect(pass.draw.mock.calls).toEqual([[3, 1, 0], [3, 1, 3], [2, 1, 6], [1, 1, 8], [3, 1, 9], [3, 1, 12],
    [1, 1, 15], [3, 1, 16], [13, 1, 19], [1, 1, 32]]);
});

it('uses the shortest stream capacity and rejects changed versions, formats and sparse misses', () => {
  const { host } = fixture();
  const op = operation();
  const draw = (attributes: AttributeSnapshot[], first: number, vertexCount: number) =>
    host.draw({ ...op, attributes, first, vertexCount, count: vertexCount - first });
  const a = attribute(), b = { ...attribute('b1', 7), location: 1 };
  draw([a, b], 0, 3);
  draw([a, b], 3, 6);
  const grown = host['residentGeometry'];
  expect(grown).toMatchObject({ capacityVertices: 7 });
  draw([a, b], 6, 7);
  expect(host['residentGeometry']).toBe(grown);
  const newVersion = { ...a, bufferVersion: 'v2' };
  draw([newVersion, b], 0, 7);
  const exact = host['residentGeometry'];
  expect(exact).toMatchObject({ capacityVertices: 7 });
  expect(exact?.vertexBuffers[0]).not.toBe(grown?.vertexBuffers[0]);
  const newFormat = { ...newVersion, type: GL.SHORT, stride: 4, normalized: true };
  draw([newFormat, b], 0, 7);
  expect(host['residentGeometry']?.vertexBuffers[0]).not.toBe(exact?.vertexBuffers[0]);
  draw([newFormat], 12, 15);
  expect(host['residentGeometry']).toBeNull();
  draw([newFormat], 12, 15);
  expect(host['residentGeometry']).toMatchObject({ capacityVertices: 15 });
  draw([{ ...newFormat, bufferVersion: undefined }], 12, 15);
  expect(host['residentGeometry']).toBeNull();
  draw([{ ...newFormat, bufferVersion: undefined, data: null }], 12, 15);
  expect(host['lastPassDraw']).toBeNull();
});

it('drops the resident set before an incompatible working set can evict its buffers', async () => {
  const { host } = fixture();
  const op = { ...operation(), attributes: [attribute()] };
  host.draw(op);
  host.draw(op);
  const original = host['residentGeometry']!.vertexBuffers[0]!;
  // One entry per stream, so 512 distinct streams after v1 must evict it.
  for (let i = 2; i <= 513; i++) host.draw({ ...op, attributes: [attribute(`v${i}`)] });
  expect(original.destroy).not.toHaveBeenCalled();
  host.flush();
  await host['completion'].observe();
  expect(original.destroy).toHaveBeenCalledOnce();
  host.draw(op);
  expect(host['residentGeometry']!.vertexBuffers[0]).not.toBe(original);
  await host.dispose();
  expect(host['residentGeometry']).toBeNull();
  expect(host['lastPassDraw']).toBeNull();
});

it('restores the draw pipeline after a same-pass clear and does not reuse across end or flush', () => {
  const { host, pass, encoder } = fixture();
  const op = { ...operation(), attributes: [attribute()] };
  host.draw(op);
  host.draw(op);
  const slow = vi.spyOn(host as unknown as { programResources: typeof host['programResources'] }, 'programResources');
  const resources = vi.spyOn(host as unknown as { sampledGroup: typeof host['sampledGroup'] }, 'sampledGroup');
  const draws = pass.draw.mock.calls.length;
  const calls = [pass.setPipeline, pass.setViewport, pass.setScissorRect, pass.setVertexBuffer, pass.setBindGroup]
    .map(mock => mock.mock.calls.length);
  host.draw({ ...op, attributes: op.attributes.map(a => ({ ...a })), vertexUniforms: new Uint8Array(16).fill(7) });
  expect(slow).not.toHaveBeenCalled();
  expect(resources).not.toHaveBeenCalled();
  expect(pass.draw).toHaveBeenCalledTimes(draws + 1);
  expect([pass.setPipeline, pass.setViewport, pass.setScissorRect, pass.setVertexBuffer, pass.setBindGroup]
    .map(mock => mock.mock.calls.length)).toEqual([...calls.slice(0, 4), calls[4]! + 1]);
  expect(pass.setBindGroup.mock.lastCall?.[0]).toBe(0);

  const pipeline = pass.setPipeline.mock.lastCall?.[0];
  host.clear(op.target, op.state, GL.COLOR_BUFFER_BIT, [1, 0, 0, 1], 1);
  expect(host['lastPassDraw']).toBeNull();
  expect(host['residentGeometry']).toBeNull();
  expect(pass.setPipeline.mock.lastCall?.[0]).not.toBe(pipeline);
  host.draw(op);
  expect(slow).toHaveBeenCalledOnce();
  expect(pass.setPipeline.mock.lastCall?.[0]).toBe(pipeline);
  expect(encoder.beginRenderPass).toHaveBeenCalledOnce();

  host['endPass']();
  expect(host['lastPassDraw']).toBeNull();
  host.draw(op);
  expect(slow).toHaveBeenCalledTimes(2);
  host.flush();
  expect(host['lastPassDraw']).toBeNull();
  host.draw(op);
  expect(slow).toHaveBeenCalledTimes(3);
});

it('reuses only the identical indexed range, raster, executable, mode and vertex layout', () => {
  const { host, pass } = fixture();
  let op: DrawOperation = { ...operation(), attributes: [attribute()], indices: {
    data: new Uint8Array([0, 1, 2, 0, 1, 2]), bufferVersion: 'i1', offset: 0, type: GL.UNSIGNED_BYTE,
  } };
  host.draw(op);
  host.draw(op);
  const slow = vi.spyOn(host as unknown as { programResources: typeof host['programResources'] }, 'programResources');
  host.draw({ ...op, indices: { ...op.indices! } });
  expect(slow).not.toHaveBeenCalled();
  expect(pass.drawIndexed.mock.lastCall).toEqual([3, 1, 0]);
  const changes: Partial<DrawOperation>[] = [
    { indices: { ...op.indices!, offset: 3 } },
    { count: 2 },
    { indices: { ...op.indices!, type: GL.UNSIGNED_SHORT, offset: 0 } },
    { indices: { ...op.indices!, bufferVersion: 'i2' } },
    { state: { ...op.state, scissorTest: true } },
    { program: program() },
    { attributes: [{ ...op.attributes[0]!, location: 1 }] },
    { mode: GL.TRIANGLE_STRIP },
    { target: { ...op.target, width: 5 } },
    { indices: null },
  ];
  for (const change of changes) {
    slow.mockClear();
    op = { ...op, ...change };
    host.draw(op);
    expect(slow).toHaveBeenCalledOnce();
  }
});

it('does not reuse a sampled pass across ordered FBO writes, epoch changes, replacement or retirement', () => {
  const { host, encoder } = fixture();
  const resources = new ExecutionResources(1, host);
  const version: TextureVersion = { texture: { kind: 'texture', contextId: 1, slot: 1, generation: 1 },
    level: 1, storageGeneration: 1, contentVersion: 1 };
  resources.apply({ kind: 'define-texture', version, width: 2, height: 2, data: new Uint8Array(16) });
  const level = resources.texture(version);
  const images = [storage(), level];
  const op = { ...operation(), attributes: [attribute()],
    program: program([{ name: 'tex', type: GL.SAMPLER_2D, size: 1, samplerBinding: 0, textureBinding: 1 }]),
    textures: [{ storage: null, parameters, mipImages: images }] };
  host.draw(op);
  host.draw(op);
  const sample = vi.spyOn(host as unknown as { sampledGroup: typeof host['sampledGroup'] }, 'sampledGroup');
  host.draw({ ...op, textures: [{ ...op.textures[0]!, parameters: { ...parameters }, mipImages: [...images] }] });
  expect(sample).not.toHaveBeenCalled();

  const fbo = operation(level);
  host.clear(fbo.target, fbo.state, GL.COLOR_BUFFER_BIT, [1, 0, 0, 1], 1);
  const next = { ...version, contentVersion: 2 };
  resources.apply({ kind: 'write-texture', previous: version, version: next });
  host.draw(op);
  expect(sample).toHaveBeenCalledOnce();
  expect(encoder.copyTextureToTexture).toHaveBeenCalledTimes(4);

  host.draw({ ...op, textures: [{ ...op.textures[0]!, parameters: { ...parameters, wrapT: GL.REPEAT } }] });
  expect(sample).toHaveBeenCalledTimes(2);
  // The epoch itself guards the shortcut even if no pass binding was changed.
  host['textureWriteEpoch']++;
  host.draw({ ...op, textures: [{ ...op.textures[0]!, parameters: { ...parameters, wrapT: GL.REPEAT } }] });
  expect(sample).toHaveBeenCalledTimes(3);
  expect(host['lastPassDraw']).not.toBeNull();
  host.replaceStorage(null, storage());
  expect(host['lastPassDraw']).toBeNull();
  host.draw(op);
  expect(host['lastPassDraw']).not.toBeNull();
  host.retireStorage(level);
  expect(host['lastPassDraw']).toBeNull();
});

it('suppresses only replayed target polls, including nested replay and resize barriers', () => {
  const takeRecords = vi.fn<() => MutationRecord[]>(() => []);
  vi.stubGlobal('MutationObserver', class {
    takeRecords = takeRecords;
    observe = vi.fn();
  });
  const canvas = { width: 4, height: 4, ownerDocument: { timeline: { currentTime: null } }, isConnected: false,
    getAttribute: () => '4' };
  const { host } = fixture(true, canvas);
  const op = operation();
  const replay = host.surface.runBatchReplay!;
  const poll = host.surface.bindResizeBarrier!(() => {
    // Replay before a same-size republication, while the resize barrier is active.
    host.draw(op);
  });
  host.draw(op); // JS draws go directly to the host, outside the Rust scope.
  expect(takeRecords).toHaveBeenCalledTimes(1);
  poll();
  replay(() => {
    host.draw(op);
    poll(); // A nested drain still polls before consuming its own reply.
    expect(() => replay(() => {
      host.draw(op);
      throw new Error('nested reply failed');
    })).toThrow('nested reply failed');
    host.draw(op);
  });
  expect(takeRecords).toHaveBeenCalledTimes(3);
  takeRecords.mockReturnValueOnce([{ attributeName: 'width', oldValue: '4' } as MutationRecord]);
  poll();
  expect(takeRecords).toHaveBeenCalledTimes(4);
  host.draw(op);
  expect(takeRecords).toHaveBeenCalledTimes(5);
  expect(host.stats.draws).toBe(6);
});

function canvasResizeFixture() {
  let records: MutationRecord[] = [];
  let version = 0;
  let callback!: MutationCallback;
  const takeRecords = vi.fn(() => {
    const pending = records;
    records = [];
    return pending;
  });
  vi.stubGlobal('MutationObserver', class {
    constructor(cb: MutationCallback) { callback = cb; }
    takeRecords = takeRecords;
    observe() {}
    disconnect() {}
  });
  const canvas = {
    width: 4, height: 4, isConnected: false, getAttribute: () => String(canvas.width),
    ownerDocument: {
      timeline: { currentTime: null },
      createElement: () => ({ width: 300, setAttribute(_name: string, value: string) { this.width = +value; } }),
    },
  };
  const { host } = fixture(true, canvas);
  const guard = {
    arm: vi.fn(() => ({ version })),
    invalid(this: { version: number }) { return this.version !== version; },
  };
  Object.assign(host, { sizeGuard: guard });
  return {
    host, guard, takeRecords, canvas,
    mutate(width?: number) {
      version++;
      if (width !== undefined) {
        records.push({ attributeName: 'width', oldValue: String(canvas.width) } as MutationRecord);
        canvas.width = width;
      }
    },
    deliver() {
      const pending = records;
      records = [];
      callback(pending, host['sizeObserver']!);
    },
  };
}

it('takes two real queue reads for 20,000 stable observations on either host route', async () => {
  for (const route of ['direct', 'barrier'] as const) {
    const { host, takeRecords, guard } = canvasResizeFixture();
    const op = operation();
    const poll = host.surface.bindResizeBarrier!(() => {});
    for (let i = 0; i < 20_000; i++) {
      if (route === 'direct') host.draw(op);
      else poll();
    }
    expect(takeRecords).toHaveBeenCalledTimes(2);
    expect(guard.arm).toHaveBeenCalledOnce();
    expect(host.stats).toMatchObject({ canvasResizeGuardHits: 19_999, canvasResizePolls: 2,
      canvasResizeFalseInvalidations: 0, canvasResizeRearms: 1 });
    expect(host['canvasSizeToken']).not.toBeNull();
    await host.dispose();
    expect(host['canvasSizeToken']).toBeNull();
    poll();
    expect(takeRecords).toHaveBeenCalledTimes(2);
  }
});

it('does not publish a token over nested replay writes or records arriving at the final drain', () => {
  const { host, canvas, mutate, deliver, takeRecords } = canvasResizeFixture();
  const op = operation();
  host.draw(op);
  const oldTarget = host['defaultTarget'];
  const poll = host.surface.bindResizeBarrier!(() => {
    expect(host['canvasSizeToken']).toBeNull();
    if (canvas.width === 4) {
      // An equal-size record starts this replay. A nested poll must not retire
      // the old attachments or steal the real resize from the outer poll.
      mutate(5);
      host.surface.runBatchReplay!(() => {
        poll();
        host.draw(op);
        expect(host['defaultTarget']).toBe(oldTarget);
      });
    }
  });
  mutate(4);
  deliver();
  expect(host['initialized'].has(oldTarget!.color)).toBe(false);
  expect(host['canvasSizeToken']).toBeNull();
  expect(takeRecords).toHaveBeenCalledTimes(3);
  poll();
  expect(host['canvasSizeToken']).not.toBeNull();
  // Still-valid tokens must also be cleared by a nested FIFO drain.
  host.surface.runBatchReplay!(() => poll());
  expect(host['canvasSizeToken']).toBeNull();
  expect(takeRecords).toHaveBeenCalledTimes(6);
});

it('never publishes a candidate invalidated during the final empty check', () => {
  const { host, mutate, takeRecords } = canvasResizeFixture();
  takeRecords.mockImplementationOnce(() => []).mockImplementationOnce(() => {
    mutate();
    return [];
  });
  const poll = host.surface.bindResizeBarrier!(() => {});
  poll();
  expect(host['canvasSizeToken']).toBeNull();
  poll();
  expect(host['canvasSizeToken']).not.toBeNull();
  expect(takeRecords).toHaveBeenCalledTimes(4);
});

it('bounds churn rearming, keeps the same attachments, and sees resize during backoff', () => {
  const { host, guard, mutate } = canvasResizeFixture();
  const op = operation();
  host.draw(op);
  const attachment = host['defaultTarget'];
  const poll = host.surface.bindResizeBarrier!(() => {});
  for (let i = 0; i < 4; i++) { mutate(); poll(); }
  expect(host['canvasSizeToken']).toBeNull();
  expect(host.stats.canvasResizeFalseInvalidations).toBe(4);
  mutate(5);
  mutate(4);
  poll();
  expect(host['initialized'].has(attachment!.color)).toBe(false);
  host.draw(op);
  expect(host['initialized'].has(attachment!.color)).toBe(true);
  for (let i = 0; i < 2_048; i++) { mutate(); poll(); }
  expect(host['defaultTarget']).toBe(attachment);
  expect(host['initialized'].has(attachment!.color)).toBe(true);
  expect(guard.arm.mock.calls.length).toBeLessThan(140);
  for (let i = 0; i < 70; i++) poll();
  expect(host['canvasSizeToken']).not.toBeNull();
  expect(host.stats.canvasResizeGuardHits).toBeGreaterThan(0);
});

it('skips the mip scan on identical snapshots and refreshes identity and epoch on a version match', () => {
  const { host, encoder } = fixture();
  const images = [storage(), storage(2)];
  const scan = vi.spyOn(images, 'every');
  const sample = (chain: readonly TextureStorage[]) => host['materializeSampledImages'](chain, 1);
  const first = sample(images);
  expect(sample(images)).toBe(first);
  expect(scan).not.toHaveBeenCalled();

  host.replaceStorage(null, storage());
  expect(sample(images)).toBe(first);
  expect(sample(images)).toBe(first);
  expect(scan).toHaveBeenCalledOnce();

  const equivalent = [...images];
  const equivalentScan = vi.spyOn(equivalent, 'every');
  expect(sample(equivalent)).toBe(first);
  expect(sample(equivalent)).toBe(first);
  expect(equivalentScan).toHaveBeenCalledOnce();
  expect(encoder.copyTextureToTexture).toHaveBeenCalledTimes(2);
  const changed = [images[0]!, storage(2)];
  expect(sample(changed)).not.toBe(first);
  expect(encoder.copyTextureToTexture).toHaveBeenCalledTimes(4);
});

it('reassembles cached images when ordered framebuffer writes advance a canonical reference', () => {
  const { host, encoder } = fixture();
  const resources = new ExecutionResources(1, host);
  const version: TextureVersion = { texture: { kind: 'texture', contextId: 1, slot: 1, generation: 1 },
    level: 1, storageGeneration: 1, contentVersion: 1 };
  resources.apply({ kind: 'define-texture', version, width: 2, height: 2, data: new Uint8Array(16) });
  const level = resources.texture(version);
  const images = [storage(), level];
  const sample = () => host['materializeSampledImages'](images, 1);
  const original = sample();
  const op = operation(level);
  let previous = version;
  let old = original;
  for (const write of [
    () => host.clear(op.target, op.state, GL.COLOR_BUFFER_BIT, [1, 0, 0, 1], 1),
    () => host.draw(op),
    // A core can advance the reference after the host rejects a clipped viewport.
    () => host.draw({ ...op, state: { ...op.state, viewport: [2, 2, 1, 1] } }),
  ]) {
    write();
    const next = { ...previous, contentVersion: previous.contentVersion + 1 };
    resources.apply({ kind: 'write-texture', previous, version: next });
    expect(resources.texture(next)).toBe(level);
    expect(level.reference).toBe(next);
    const current = sample();
    expect(current).not.toBe(old);
    expect(sample()).toBe(current);
    previous = next;
    old = current;
  }
  expect(host.stats.draws).toBe(1);
  expect(encoder.copyTextureToTexture).toHaveBeenCalledTimes(8);
});

it('evicts aggregate and canonical backing on retirement and destroys both after submission', async () => {
  const { host } = fixture();
  const images = Array.from({ length: 6 }, () => storage());
  const aggregate = host['materializeSampledImages'](images, 6);
  const oldFace = host['materializeTexture'](images[5]!);
  host.retireStorage(images[5]!);
  expect(host['sampledImageCache'].size).toBe(0);
  expect(aggregate.destroy).not.toHaveBeenCalled();
  const replacement = [...images.slice(0, -1), storage()];
  expect(host['materializeSampledImages'](replacement, 6)).not.toBe(aggregate);
  host.flush();
  await host['completion'].observe();
  expect(aggregate.destroy).toHaveBeenCalledOnce();
  expect(oldFace.destroy).toHaveBeenCalledOnce();
});

it('reuses sampled groups by layout and resolved bindings, retaining matched slots on a miss', () => {
  const { host, createBindGroup, hasFeature } = fixture();
  const executable = program([{ name: 'tex', type: GL.SAMPLER_2D, size: 2, samplerBinding: 0, textureBinding: 1 }]);
  const bindings = [{ storage: storage(), parameters }, { storage: storage(), parameters }];
  const resources = host['programResources'](executable, bindings);
  const first = host['sampledGroup'](resources, bindings);
  const elements = vi.spyOn(resources.sampledElements, 'entries');
  expect(host['sampledGroup'](resources, bindings.map(binding => ({ ...binding, parameters: { ...parameters } })))).toBe(first);
  expect(elements).not.toHaveBeenCalled();
  expect(host['programResources'](executable, bindings)).toBe(resources);
  expect(hasFeature).toHaveBeenCalledOnce();
  expect(createBindGroup).toHaveBeenCalledOnce();

  bindings[1] = { ...bindings[1]!, parameters: { ...parameters, wrapT: GL.REPEAT } };
  const resampled = host['sampledGroup'](resources, bindings);
  expect(resampled).not.toBe(first);
  const entries = createBindGroup.mock.calls.map(([descriptor]) => Array.from(descriptor.entries));
  expect(entries[1]![0]!.resource).toBe(entries[0]![0]!.resource);
  expect(entries[1]![2]!.resource).not.toBe(entries[0]![2]!.resource);
  bindings[1] = { ...bindings[1]!, storage: storage() };
  const retextured = host['sampledGroup'](resources, bindings);
  expect(retextured).not.toBe(resampled);
  expect(host['sampledGroup'](host['programResources']({ ...executable }, bindings), bindings)).not.toBe(retextured);
  expect(createBindGroup).toHaveBeenCalledTimes(4);

  const empty = host['programResources'](program(), []);
  const emptyGroup = host['sampledGroup'](empty, []);
  expect(host['sampledGroup'](empty, [])).toBe(emptyGroup);
  expect(createBindGroup).toHaveBeenCalledTimes(5);
});

it('retains a separate unfilterable layout variant only on devices that require it', () => {
  const { host, device, hasFeature } = fixture(false);
  const executable = program([{ name: 'tex', type: GL.SAMPLER_2D, size: 1, samplerBinding: 0, textureBinding: 1 }]);
  const ordinary = [{ storage: storage(), parameters }];
  const float = [{ storage: { ...storage(), texelFormat: 'rgba32float' as const }, parameters }];
  const base = host['programResources'](executable, ordinary);
  const variant = host['programResources'](executable, float);
  expect(variant.groups[1]).not.toBe(base.groups[1]);
  expect(host['programResources'](executable, float)).toBe(variant);
  expect(host['programResources'](executable, ordinary)).toBe(base);
  expect(Array.from(device.createBindGroupLayout.mock.calls[4]![0].entries)).toMatchObject([
    { sampler: { type: 'non-filtering' } }, { texture: { sampleType: 'unfilterable-float' } },
  ]);
  expect(hasFeature).toHaveBeenCalledOnce();
});

it('reuses driver groups only for identical fields and within the current submission', async () => {
  const { host, pass } = fixture();
  let op = operation();
  const draw = () => {
    host.draw(op);
    return host['lastDriverGroup']!;
  };
  const initial = draw();
  expect(draw()).toBe(initial);
  expect(pass.setBindGroup.mock.calls.filter(([slot]) => slot === 2)).toHaveLength(1);

  op = { ...op, state: { ...op.state, viewport: [1, 0, 3, 4] } };
  expect(draw()).toBe(initial); // Non-point viewport dimensions are not in the driver uniforms.
  op = { ...op, state: { ...op.state, depthRange: [0.25, 1] } };
  const near = draw();
  expect(near).not.toBe(initial);
  op = { ...op, state: { ...op.state, depthRange: [0.25, 0.75] } };
  const far = draw();
  expect(far).not.toBe(near);
  expect(far).toMatchObject({ near: 0.25, far: 0.75 });
  op = { ...op, mode: GL.POINTS };
  const points = draw();
  expect(points).not.toBe(far);
  expect(points).toMatchObject({ pointWidth: 3, pointHeight: 4 });
  op = { ...op, state: { ...op.state, viewport: [0, 1, 3, 4] } };
  expect(draw()).toBe(points); // Point dimensions, not origin.
  op = { ...op, state: { ...op.state, viewport: [0, 1, 3, 3] } };
  const resizedPoints = draw();
  expect(resizedPoints).not.toBe(points);
  op = { ...op, target: { ...op.target, width: 5 } };
  const resizedTarget = draw();
  expect(resizedTarget).not.toBe(resizedPoints);
  op = { ...op, program: program() };
  const newLayout = draw();
  expect(newLayout).not.toBe(resizedTarget);
  expect(draw()).toBe(newLayout);

  host.flush();
  expect(host['lastDriverGroup']).toBeUndefined();
  expect(draw().group).not.toBe(newLayout.group);
  await host.dispose();
  expect(host['lastDriverGroup']).toBeUndefined();
});
