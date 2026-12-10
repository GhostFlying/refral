import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ExecutionResources, GL, createRasterState } from '@refral/core-api';
import type { AttributeSnapshot, DrawOperation, DrawRunPolicy, LinkedProgram, TargetSnapshot, TextureParameters, TextureStorage,
  TextureVersion } from '@refral/core-api';
import { BrowserHost } from './index.js';
import { chunkDrawTesting, drawRunTesting } from './draw-runs.js';
import type { DrawRunTestOptions } from './draw-runs.js';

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
  vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, STORAGE: 128, VERTEX: 32, INDEX: 16, COPY_DST: 8, COPY_SRC: 4 });
  vi.stubGlobal('GPUMapMode', { READ: 1 });
  vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 16 });
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
  vi.stubGlobal('navigator', { userAgent: 'host unit test' });
});
afterEach(() => vi.unstubAllGlobals());

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture(float32Filterable = true, canvas: object = { width: 4, height: 4 },
  options?: DrawRunTestOptions, runPolicy?: DrawRunPolicy, allowImplicitGradientDrawRuns?: boolean,
  separateImplicitGradientDrawRuns?: boolean) {
  if (options) drawRunTesting.set(canvas as OffscreenCanvas, options);
  const pass = {
    end: vi.fn(), setPipeline: vi.fn(), setViewport: vi.fn(), setScissorRect: vi.fn(), setBlendConstant: vi.fn(),
    setBindGroup: vi.fn((_slot: number, _group: GPUBindGroup, _offsets?: number[] | Uint32Array,
      _start?: number, _length?: number) => {}), setStencilReference: vi.fn(), setVertexBuffer: vi.fn(), setIndexBuffer: vi.fn(), draw: vi.fn(), drawIndexed: vi.fn(),
  };
  const encoder = {
    beginRenderPass: vi.fn((_descriptor: GPURenderPassDescriptor) => pass),
    copyTextureToTexture: vi.fn((_source: GPUTexelCopyTextureInfo, _destination: GPUTexelCopyTextureInfo, _size: GPUExtent3D) => {}),
    copyBufferToTexture: vi.fn((_source: GPUTexelCopyBufferInfo, _destination: GPUTexelCopyTextureInfo, _size: GPUExtent3D) => {}),
    copyTextureToBuffer: vi.fn((_source: GPUTexelCopyTextureInfo, _destination: GPUTexelCopyBufferInfo, _size: GPUExtent3D) => {}),
    finish: vi.fn(),
  };
  const texture = (descriptor: GPUTextureDescriptor) => ({
    ...descriptor.size, format: descriptor.format, mipLevelCount: descriptor.mipLevelCount,
    createView: vi.fn((view?: GPUTextureViewDescriptor) => ({ view })), destroy: vi.fn(),
  });
  const createBindGroup = vi.fn((descriptor: GPUBindGroupDescriptor) => ({ descriptor }));
  const features = new Set(float32Filterable ? ['float32-filterable'] : []);
  const hasFeature = vi.spyOn(features, 'has');
  const loss = deferred<void>();
  const device = {
    lost: loss.promise, features, limits: { maxBufferSize: 1 << 24, maxTextureDimension2D: 1024,
      minUniformBufferOffsetAlignment: 256, maxUniformBufferBindingSize: 65536,
      maxStorageBuffersInVertexStage: 1, maxStorageBuffersInFragmentStage: 1, maxStorageBuffersPerShaderStage: 8,
      maxInterStageShaderVariables: 16, maxVertexBufferArrayStride: 2048, maxStorageBufferBindingSize: 65536, minStorageBufferOffsetAlignment: 256,
      maxBindGroups: 4, maxBindingsPerBindGroup: 16, maxDynamicUniformBuffersPerPipelineLayout: 8,
      maxDynamicStorageBuffersPerPipelineLayout: 4,
      maxUniformBuffersPerShaderStage: 8, maxSamplersPerShaderStage: 16, maxSampledTexturesPerShaderStage: 16,
      maxVertexBuffers: 8, maxVertexAttributes: 16 },
    queue: { writeBuffer: vi.fn(), submit: vi.fn(), onSubmittedWorkDone: vi.fn(async () => {}) },
    addEventListener: vi.fn(), removeEventListener: vi.fn(), destroy: vi.fn(),
    createTexture: vi.fn(texture), createCommandEncoder: vi.fn(() => encoder),
    createBuffer: vi.fn(({ size }: GPUBufferDescriptor): { size: number; destroy: ReturnType<typeof vi.fn>;
      mapAsync?: () => Promise<void>; getMappedRange?: () => ArrayBuffer } => ({ size, destroy: vi.fn(),
      mapAsync: async () => {}, getMappedRange: () => new ArrayBuffer(size) })),
    createBindGroup, createBindGroupLayout: vi.fn((descriptor: GPUBindGroupLayoutDescriptor) => ({ descriptor })),
    createPipelineLayout: vi.fn((descriptor: GPUPipelineLayoutDescriptor) => ({ descriptor })),
    createShaderModule: vi.fn((_descriptor: GPUShaderModuleDescriptor) => ({ getCompilationInfo: vi.fn(async () => ({ messages: [] })) })),
    pushErrorScope: vi.fn(), popErrorScope: vi.fn(async (): Promise<GPUError | null> => null),
    createRenderPipelineAsync: vi.fn(async (_descriptor: GPURenderPipelineDescriptor) => ({ instanced: true })) ,
    createRenderPipeline: vi.fn((_descriptor: GPURenderPipelineDescriptor) => ({ getBindGroupLayout: () => ({}) })), createSampler: vi.fn(() => ({})),
  };
  const context = { configure: vi.fn(), unconfigure: vi.fn(), getCurrentTexture: vi.fn(() =>
    texture({ size: { width: 4, height: 4 }, format: 'bgra8unorm', usage: 16 })) };
  const MockHost = BrowserHost as unknown as new (...args: unknown[]) => BrowserHost;
  const createHost = (surface = canvas, ownsDevice = true, alpha = true, depth = false, stencil = false, retained: object | null = null) =>
    new MockHost(surface, device, context, 'bgra8unorm',
      { info: {}, features: new Set() }, alpha, depth, stencil, true, retained, ownsDevice, undefined, runPolicy,
      allowImplicitGradientDrawRuns, separateImplicitGradientDrawRuns);
  const host = createHost();
  return { host, createHost, loss, device, pass, encoder, context, createBindGroup, hasFeature };
}

function attribute(bufferVersion = 'v1', vertices = 64): AttributeSnapshot {
  return { location: 0, shaderType: GL.FLOAT, type: GL.FLOAT, size: 1, offset: 0, stride: 0,
    normalized: false, data: new Uint8Array(vertices * 4), bufferVersion, constant: [0, 0, 0, 1] };
}

function chunkCanvas(threshold: number) {
  const canvas = { width: 4, height: 4 };
  chunkDrawTesting.set(canvas as OffscreenCanvas, threshold);
  return canvas;
}

function chunkDraw(): DrawOperation {
  return { ...pairedOperation(), attributes: [attribute()], indices: {
    bufferVersion: 'chunk-indices', data: Uint8Array.of(0, 1, 2), type: GL.UNSIGNED_BYTE, offset: 0,
  } };
}

it('splits without publishing, aging run prediction, or fencing retired resources', async () => {
  vi.stubGlobal('MutationObserver', class {
    observe() {}
    takeRecords() { return []; }
    disconnect() {}
  });
  const canvas = Object.assign(chunkCanvas(2), { ownerDocument: { timeline: { currentTime: 1 } } });
  const { createHost, context, device, pass, encoder } = fixture(true, canvas, { windowDraws: 3 });
  const host = createHost(canvas, true, true, true, true);
  const present = vi.spyOn(host as unknown as { present: typeof host['present'] }, 'present');
  const op = chunkDraw();
  const presentation = context.getCurrentTexture() as unknown as GPUTexture;
  context.getCurrentTexture.mockClear();
  host['lastPresentedTexture'] = presentation;
  host['domDiscardCheckedThisTurn'] = true;
  host['lastPresentationTime'] = 7;
  const retire = host['allocateBuffer'](16, GPUBufferUsage.UNIFORM);
  host['transientBuffers'].add(retire);

  host.draw(op);
  host['runWindow'] = true;
  host['runMisses'] = 4;
  host['runBackoff'] = 8;
  host['nextRunBackoff'] = 512;
  host.draw(op);
  expect(host.stats).toMatchObject({ draws: 2, physicalDraws: 2, submits: 1, chunkSubmits: 1 });
  expect(host['defaultDirty']).toBe(true);
  expect([host['lastPresentedTexture'], host['domDiscardCheckedThisTurn'], host['lastPresentationTime']])
    .toEqual([presentation, true, 7]);
  expect([host['runWindow'], host['submittedDraws'], host['runMisses'], host['runBackoff'], host['nextRunBackoff']])
    .toEqual([true, 0, 4, 7, 512]);
  expect([host['encoder'], host['pass'], host['passTarget'], host['lastPassDraw'], host['runSeed'], host['runLayoutActive']])
    .toEqual([null, null, null, null, undefined, false]);
  expect(host['chunkPhysicalDraws']).toBe(0);
  expect(present).not.toHaveBeenCalled();
  expect(context.getCurrentTexture).not.toHaveBeenCalled();
  expect(device.queue.onSubmittedWorkDone).not.toHaveBeenCalled();
  expect(retire.destroy).not.toHaveBeenCalled();
  expect(host['completion'].isIdle).toBe(false);
  expect(pass.end.mock.invocationCallOrder[0]).toBeLessThan(encoder.finish.mock.invocationCallOrder[0]!);

  host.draw(op);
  const [initial, resumed] = encoder.beginRenderPass.mock.calls.map(([desc]) => desc);
  const [firstColor] = Array.from(initial!.colorAttachments);
  expect(firstColor).toMatchObject({ loadOp: 'clear', storeOp: 'store' });
  expect(Array.from(resumed!.colorAttachments)).toMatchObject([{ view: firstColor!.view, loadOp: 'load', storeOp: 'store' }]);
  expect(resumed!.depthStencilAttachment).toMatchObject({ view: initial!.depthStencilAttachment!.view,
    depthLoadOp: 'load', depthStoreOp: 'store', stencilLoadOp: 'load', stencilStoreOp: 'store' });
  host.flush();
  expect(host.stats).toMatchObject({ draws: 3, submits: 2, chunkSubmits: 1 });
  expect([host['runWindow'], host['submittedDraws'], host['runMisses'], host['runBackoff'], host['nextRunBackoff']])
    .toEqual([true, 3, 0, 0, 128]);
  expect(host['chunkPhysicalDraws']).toBe(0);
  expect(present).toHaveBeenCalledOnce();
  expect(device.queue.onSubmittedWorkDone).toHaveBeenCalledOnce();
  await host['completion'].observe();
  expect(retire.destroy).toHaveBeenCalledOnce();
  await host.dispose();
});

it.each([false, true])('rewinds V and F uploads on a repeat split (combined uniforms: %s)', combinedUniforms => {
  const { host, device, pass } = fixture(true, chunkCanvas(2), { combinedUniforms }, 'ordinary');
  const op = chunkDraw();
  op.program = { ...op.program, fragmentWGSL: angleFragmentDeclaration };
  const v = (n: number) => new Uint8Array(16).fill(n);
  const writes: { buffer: GPUBuffer; submit: number; bytes: Uint8Array }[] = [];
  device.queue.writeBuffer.mockImplementation((buffer, _offset, bytes: Uint8Array, start, size) => {
    writes.push({ buffer, submit: device.queue.submit.mock.calls.length, bytes: bytes.slice(start, start + size) });
  });
  host.draw({ ...op, vertexUniforms: v(1), fragmentUniforms: v(3) });
  // Establish an anchor with a nonzero F offset. The repeat triggers a split.
  host.flush();
  writes.length = 0;
  op.vertexUniforms.fill(2);
  op.fragmentUniforms.fill(7);
  host.draw(op);
  expect(host.drawRepeatUniforms(op, v(4), v(9), false)).toBe(true);
  expect(host.stats.chunkSubmits).toBe(1);
  expect(host.drawRepeatUniforms(op, v(5), v(9), true)).toBe(false);
  pass.setBindGroup.mockClear();
  host.draw({ ...op, vertexUniforms: v(5), fragmentUniforms: v(9), fragmentUniformUnchanged: true });
  const uniformBinds = pass.setBindGroup.mock.calls.filter(([slot]) => slot === 0 || slot === 3);
  expect(uniformBinds.map(([slot, , offsets]) => [slot, Array.from(offsets!)]))
    .toEqual(combinedUniforms ? [[0, [0, 0]]] : [[0, [0]], [3, [0]]]);
  host.flush();
  const [firstV, firstF, secondV, secondF] = writes;
  expect(writes.map(({ bytes, submit }) => [bytes.length, bytes[0], submit]))
    .toEqual([[272, 2, 1], [272, 7, 1], [16, 5, 2], [16, 9, 2]]);
  expect(firstV!.bytes[256]).toBe(4);
  expect(firstF!.bytes[256]).toBe(9);
  expect(secondV!.buffer).toBe(firstV!.buffer);
  expect(secondF!.buffer).toBe(firstF!.buffer);
});

it('rebinds a transport slab after each split without dropping or keeping borrowed rows', () => {
  const { host, pass, device } = fixture(true, chunkCanvas(2), undefined, 'ordinary');
  const op = chunkDraw();
  op.vertexUniforms.fill(1);
  op.fragmentUniforms.fill(7);
  const extra = new Uint8Array(64);
  for (let i = 0; i < 4; i++) extra.fill(i + 2, i * 16, (i + 1) * 16);
  const uploads: [number, number, number | undefined][] = [];
  device.queue.writeBuffer.mockImplementation((_buffer, _offset, data: Uint8Array, _start, bytes) => {
    if (bytes !== undefined) uploads.push([device.queue.submit.mock.calls.length, data[0]!, bytes > 256 ? data[256] : undefined]);
  });
  host.drawRun(op, extra, 16, 4);
  expect(host['lastPassDraw']?.anchor?.vertexUniforms.byteLength).toBe(0);
  expect(pass.drawIndexed).toHaveBeenCalledTimes(5);
  expect(host.stats).toMatchObject({ draws: 5, physicalDraws: 5, chunkSubmits: 2, submits: 2 });
  extra.fill(255);
  host.flush();
  expect(uploads).toEqual([[0, 1, 2], [0, 7, undefined], [1, 3, 4], [1, 7, undefined], [2, 5, undefined], [2, 7, undefined]]);
});

it('uploads once and rewinds all run pages without aging or evicting the pool', async () => {
  const { host, device } = fixture(true, chunkCanvas(1), { pageBytes: 256 });
  const runs = host['runStorage'];
  runs.grow();
  await vi.waitFor(() => expect(runs['pages']).toHaveLength(1));
  runs.grow();
  await vi.waitFor(() => expect(runs['pages']).toHaveLength(2));
  runs['idle'] = 15;
  const [first, second] = runs['pages'];
  const row = new Uint8Array(16);
  expect(runs.stage(row.fill(7), 0, 16)).toBe(first!.buffer);
  expect(runs.available(16, 2)).toBe(16);
  expect(runs.stage(row.fill(9), 0, 16)).toBe(second!.buffer);
  const writes: [GPUBuffer, number, number][] = [];
  device.queue.writeBuffer.mockImplementation((buffer, _offset, data: Uint8Array, _start, bytes) => {
    if (buffer === first!.buffer || buffer === second!.buffer)
      writes.push([buffer, data[0]!, bytes]);
  });
  const submitted = vi.spyOn(runs, 'submitted');
  host.draw(chunkDraw());
  expect(writes).toEqual([[first!.buffer, 7, 16], [second!.buffer, 9, 16]]);
  expect(submitted).not.toHaveBeenCalled();
  expect(runs['idle']).toBe(15);
  expect(runs['current']).toBe(0);
  expect(runs['pages']).toEqual([first, second]);
  expect(runs['pages'].map(page => page.used)).toEqual([0, 0]);
  expect(runs.stage(row.fill(11), 0, 16)).toBe(first!.buffer);
  expect(runs.vertexOffset).toBe(0);
  host.flush();
  expect(submitted).toHaveBeenCalledOnce();
  expect(writes.at(-1)).toEqual([first!.buffer, 11, 16]);
  await host.dispose();
});

it('waits for a clean ordinary draw after short run replay crosses the threshold', async () => {
  const ready = deferred<string>();
  const { host, device, pass } = fixture(true, chunkCanvas(3), { mode: 'ready', cutoff: 2, pipeline: ready.resolve });
  const op = chunkDraw();
  host.draw(op); host.draw(op);
  expect(await ready.promise).toBe('ready');
  host.draw(op);
  expect(host['pendingRun']?.count).toBe(1);
  host.orderedDrawBarrier();
  expect(pass.drawIndexed).toHaveBeenCalledTimes(3);
  expect(device.queue.submit).not.toHaveBeenCalled();
  const next = { ...op, program: program(), fragmentUniforms: new Uint8Array(0) };
  host.draw(next);
  expect(device.queue.submit).toHaveBeenCalledOnce();
  expect(pass.drawIndexed).toHaveBeenCalledTimes(4);
  expect(host['pendingRun']).toBeUndefined();
  await host.dispose();
});

it('does not split below threshold, on offscreen draws, or on the short tail of a new frame', async () => {
  const { host, device, loss } = fixture(true, chunkCanvas(3));
  const fbo = operation(storage()), op = chunkDraw();
  for (let i = 0; i < 6; i++) host.draw(fbo);
  host.draw(op); host.draw(op);
  expect(host['chunkPhysicalDraws']).toBe(2);
  expect(host.stats).toMatchObject({ physicalDraws: 8, submits: 0, chunkSubmits: 0 });
  host.flush();
  host.draw(op); host.draw(op);
  expect(host.stats).toMatchObject({ submits: 1, chunkSubmits: 0 });
  loss.resolve();
  await loss.promise;
  expect(host['chunkPhysicalDraws']).toBe(0);
  await host.dispose();
  expect(device.queue.submit).toHaveBeenCalledTimes(2);
  expect(host['chunkPhysicalDraws']).toBe(0);
});

it('closes a run-discovery window that ends on a chunk without a presentation encoder', () => {
  const canvas = chunkCanvas(2);
  canvas.width = 1025; // The device can draw, but cannot configure this swapchain.
  const { host, device } = fixture(true, canvas, { windowDraws: 2 });
  const op = chunkDraw();
  op.target = { ...op.target, width: host.surface.width };
  host.draw(op); host.draw(op);
  expect(host['encoder']).toBeNull();
  expect(host['submittedDraws']).toBe(0);
  expect(host['runWindow']).toBe(false);
  host.flush();
  expect(host['submittedDraws']).toBe(2);
  expect(host['runWindow']).toBe(true);
  expect(device.queue.submit).toHaveBeenCalledOnce();
  expect(host['frameHasChunks']).toBe(false);
});

it('publishes to the offscreen discard tracker only at a normal flush', () => {
  const { host, context } = fixture(true, chunkCanvas(1));
  const tracker = { published: vi.fn(), discarded: vi.fn(() => false), forget: vi.fn() };
  Object.defineProperty(host, 'offscreenDiscard', { value: tracker });
  host.draw(chunkDraw());
  expect(host.stats).toMatchObject({ submits: 1, chunkSubmits: 1 });
  expect(tracker.published).not.toHaveBeenCalled();
  expect(context.getCurrentTexture).not.toHaveBeenCalled();
  host.flush();
  expect(tracker.published).toHaveBeenCalledOnce();
  expect(context.getCurrentTexture).toHaveBeenCalledOnce();
});

it('orders masked clear parameter reuse and synchronous readback without a mid-frame bitmap transfer', () => {
  const canvas = chunkCanvas(2);
  const { createHost, context, pass, device } = fixture(true, canvas);
  const bitmap = {};
  const producer = { width: 4, height: 4, transferToImageBitmap: vi.fn(() => bitmap) };
  const destination = { transferFromImageBitmap: vi.fn() };
  const host = createHost(canvas, true, true, true, true, { producer, destination });
  const getImageData = vi.fn(() => ({ data: Uint8ClampedArray.of(17, 34, 51, 255, 68, 0, 0, 255) }));
  const drawImage = vi.fn();
  // Give the actual CanvasReadback transport a distinct, opaque surface.
  const readbackContext = { ...context, getCurrentTexture: vi.fn(context.getCurrentTexture.getMockImplementation()) };
  vi.stubGlobal('OffscreenCanvas', class {
    getContext(kind: string) { return kind === 'webgpu' ? readbackContext : { drawImage, getImageData }; }
  });
  vi.stubGlobal('navigator', { userAgent: 'host unit test', gpu: { getPreferredCanvasFormat: () => 'bgra8unorm' } });
  const op = chunkDraw();
  const masked: DrawOperation['state'] = { ...op.state, colorMask: [true, false, true, false] };
  const writes: { buffer: GPUBuffer; red: number; submit: number }[] = [];
  device.queue.writeBuffer.mockImplementation((buffer, _offset, data: Uint8Array, start, size) => {
    if (size === 32) writes.push({ buffer, red: new Float32Array(data.buffer, start, 1)[0]!,
      submit: device.queue.submit.mock.calls.length });
  });
  host.draw(op);
  host.clear(op.target, masked, GL.COLOR_BUFFER_BIT, [0.25, 0.5, 1, 1], 1);
  host.draw(op);
  expect(host.stats).toMatchObject({ draws: 2, chunkSubmits: 1, submits: 1 });
  expect(writes).toEqual([{ buffer: expect.anything(), red: 0.25, submit: 0 }]);
  expect(pass.drawIndexed.mock.invocationCallOrder[0]).toBeLessThan(pass.draw.mock.invocationCallOrder[0]!);
  expect(pass.draw.mock.invocationCallOrder[0]).toBeLessThan(pass.drawIndexed.mock.invocationCallOrder[1]!);
  expect(producer.transferToImageBitmap).not.toHaveBeenCalled();
  expect(destination.transferFromImageBitmap).not.toHaveBeenCalled();
  host.clear(op.target, masked, GL.COLOR_BUFFER_BIT, [0.75, 0.5, 1, 1], 1);
  host.draw(op);
  const pixels = host.captureCanvas(op.target, { x: 1, y: 2, width: 1, height: 1 });
  expect(pixels).toEqual({ width: 1, height: 1, data: Uint8Array.of(17, 34, 51, 68) });
  expect(writes[1]).toEqual({ buffer: writes[0]!.buffer, red: 0.75, submit: 1 });
  expect(host.stats).toMatchObject({ draws: 3, chunkSubmits: 1, submits: 2 });
  expect(host['chunkPhysicalDraws']).toBe(0);
  expect(device.queue.submit.mock.invocationCallOrder[1]).toBeLessThan(drawImage.mock.invocationCallOrder[0]!);
  expect(drawImage.mock.invocationCallOrder[0]).toBeLessThan(getImageData.mock.invocationCallOrder[0]!);
  expect(producer.transferToImageBitmap).toHaveBeenCalledOnce();
  expect(destination.transferFromImageBitmap).toHaveBeenCalledExactlyOnceWith(bitmap);
});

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
  expect(pass.draw.mock.calls).toEqual([[3, 1, 0], [3, 1, 3], [2, 1, 6], [1, 1, 8], [3, 1, 9, 0], [3, 1, 12],
    [1, 1, 15], [3, 1, 16, 0], [13, 1, 19], [1, 1, 32]]);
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
  expect(encoder.copyTextureToTexture).toHaveBeenCalledTimes(3);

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

function canvasResizeFixture(options?: DrawRunTestOptions) {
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
  const { host, pass } = fixture(true, canvas, options);
  const guard = {
    arm: vi.fn(() => ({ version })),
    invalid(this: { version: number }) { return this.version !== version; },
  };
  Object.assign(host, { sizeGuard: guard });
  return {
    host, pass, guard, takeRecords, canvas,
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

it('skips the mip scan on identical snapshots and refreshes only changed storage', () => {
  const { host, encoder } = fixture();
  let reads = 0;
  const images = [storage(), storage(2)];
  const chain = new Proxy(images, { get: (target, key, receiver) => {
    if (key === '1') reads++;
    return Reflect.get(target, key, receiver);
  } });
  const sample = (chain: readonly TextureStorage[]) => host['materializeSampledImages'](chain, 1);
  const first = sample(chain);
  expect(sample(chain)).toBe(first);
  expect(reads).toBe(1);

  host.replaceStorage(null, storage());
  expect(sample(chain)).toBe(first);
  expect(sample(chain)).toBe(first);
  expect(reads).toBe(2);
  expect(sample([...images])).toBe(first);
  expect(encoder.copyTextureToTexture).toHaveBeenCalledTimes(2);
  expect(sample([images[0]!, storage(2)])).toBe(first);
  expect(encoder.copyTextureToTexture).toHaveBeenCalledTimes(3);
  expect(encoder.copyTextureToTexture.mock.lastCall?.[1]).toMatchObject({ texture: first, mipLevel: 1 });
});

it('refreshes in place when ordered framebuffer writes advance a canonical reference', () => {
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
    expect(current).toBe(original);
    expect(sample()).toBe(current);
    previous = next;
  }
  expect(host.stats.draws).toBe(1);
  expect(encoder.copyTextureToTexture).toHaveBeenCalledTimes(5);
});

it('evicts aggregate and canonical backing on retirement and destroys both after submission', async () => {
  const { host } = fixture();
  const images = Array.from({ length: 6 }, () => storage());
  const aggregate = host['materializeSampledImages'](images, 6);
  const sibling = host['materializeTexture'](images[0]!).texture;
  expect(sibling).toBe(aggregate);
  host.retireStorage(images[5]!);
  expect(host['directCubeCache'].size).toBe(0);
  expect(aggregate.destroy).not.toHaveBeenCalled();
  host.flush();
  await host['completion'].observe();
  expect(sibling.destroy).not.toHaveBeenCalled();
  const replacement = [...images.slice(0, -1), storage()];
  expect(host['materializeSampledImages'](replacement, 6)).not.toBe(aggregate);
  host.flush();
  await host['completion'].observe();
  expect(aggregate.destroy).toHaveBeenCalledOnce();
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

it('reuses exact driver words across values, program switches, passes and submissions', async () => {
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
  expect(far).toMatchObject({ near: 0x3e800000, far: 0x3f400000 });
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
  const executable = op.program;
  const slot2 = () => pass.setBindGroup.mock.calls.filter(([slot]) => slot === 2);
  const bindingsBefore = slot2().length;
  op = { ...op, program: program() };
  expect(draw()).toBe(resizedTarget);
  expect(host['programResources'](op.program, []).groups[2]).toBe(host['programResources'](executable, []).groups[2]);
  expect(slot2()).toHaveLength(bindingsBefore);

  op = { ...op, program: { ...program(), driverUniformBufferSize: 48 } };
  const larger = draw();
  expect(larger.buffer.size).toBe(48);
  expect(larger).not.toBe(resizedTarget);
  op = { ...op, program: executable };
  expect(draw()).toBe(resizedTarget);

  host.flush();
  await host['completion'].observe();
  expect(resizedTarget.buffer.destroy).not.toHaveBeenCalled();
  expect(draw()).toBe(resizedTarget);
  await host.dispose();
  expect(host['lastDriverGroup']).toBeUndefined();
});

const certified = (fragmentUniformBufferSize = 16) => ({
  ...program(), fragmentUniformBufferSize, fragmentUsesImplicitGradients: false,
  buildVertexRunVariant: () => ({ wgsl: 'variant', entryPoint: 'vs', stride: 16 }),
});

it('keeps unresolved draws ordinary, owns row bytes, aligns the next binding and restores all groups', async () => {
  let ready!: (status: string) => void;
  const status = new Promise<string>(resolve => { ready = resolve; });
  const { host, device, pass, createBindGroup } = fixture(true, undefined, {
    mode: 'ready', cutoff: 2, bindingBytes: 1024, pipeline: ready,
  });
  const op: DrawOperation = { ...operation(), program: certified(), attributes: [attribute()],
    first: 2, vertexCount: 5, fragmentUniforms: new Uint8Array(16) };
  const storageWrites: { offset: number; bytes: number[] }[] = [];
  const storage = new Set();
  device.createBuffer.mockImplementation(({ size, usage }) => {
    const buffer = { size, destroy: vi.fn() };
    if (usage & GPUBufferUsage.STORAGE) storage.add(buffer);
    return buffer;
  });
  const write = device.queue.writeBuffer as ReturnType<typeof vi.fn>;
  write.mockImplementation((buffer, offset, data: Uint8Array, start = 0, size = data.byteLength) => {
    if (storage.has(buffer)) storageWrites.push({ offset, bytes: Array.from(data.subarray(start, start + size)) });
  });
  for (let i = 0; i < 4; i++) host.draw(op);
  expect(pass.draw.mock.calls).toEqual(Array.from({ length: 4 }, () => [3, 1, 2]));
  expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(1);
  expect(device.pushErrorScope).toHaveBeenCalledTimes(4);
  expect(device.popErrorScope).toHaveBeenCalledTimes(4);
  expect(await status).toBe('ready');
  const variant = device.createRenderPipelineAsync.mock.calls[0]![0];
  expect(variant.vertex.entryPoint).toBe('vs');
  const [plainLayout, runLayout] = device.createPipelineLayout.mock.calls.map(call => Array.from(call[0].bindGroupLayouts));
  expect(runLayout![0]).not.toBe(plainLayout![0]);
  expect(runLayout!.slice(1)).toEqual(plainLayout!.slice(1));

  const scratch = new Uint8Array(16);
  const drawRow = (n: number) => {
    scratch.fill(n);
    host.draw({ ...op, vertexUniforms: scratch });
    scratch.fill(0xff); // Host admission must have consumed it.
  };
  pass.setBindGroup.mockClear();
  drawRow(1); drawRow(2);
  expect(host.stats.draws).toBe(6);
  expect(host.stats.physicalDraws).toBe(4);
  host.orderedDrawBarrier();
  expect(pass.draw.mock.lastCall).toEqual([3, 2, 2, 0]);
  expect(pass.setBindGroup.mock.calls.map(([slot]) => slot)).toEqual([0]);
  const firstGroup = pass.setBindGroup.mock.lastCall?.[1];
  expect(Array.from(pass.setBindGroup.mock.lastCall![2]!)).toEqual([0, 1024]);
  expect(storageWrites).toEqual([]);

  pass.setBindGroup.mockClear();
  drawRow(9); drawRow(3); drawRow(4);
  host.orderedDrawBarrier();
  expect(pass.setBindGroup.mock.calls.map(([slot]) => slot)).toEqual([0, 0]);
  expect(pass.setBindGroup.mock.lastCall?.[1]).toBe(firstGroup);
  expect(Array.from(pass.setBindGroup.mock.lastCall![2]!)).toEqual([256, 1536]);
  const member = createBindGroup.mock.results.find(result => result.value === firstGroup)!.value as { descriptor: GPUBindGroupDescriptor };
  expect(Array.from(member.descriptor.entries)[0]!.resource).toEqual({ buffer: [...storage][0], size: 32 });
  host.flush();
  expect(storageWrites).toEqual([{ offset: 0, bytes: [...new Array(16).fill(1), ...new Array(16).fill(2),
    ...new Array(224).fill(0), ...new Array(16).fill(3), ...new Array(16).fill(4)] }]);
  expect(write.mock.invocationCallOrder[0]).toBeLessThan(device.queue.submit.mock.invocationCallOrder[0]!);
  await host.dispose();
});

it('splits on changed fragment bytes and index starts, replays a short suffix once and drops pending draws on loss', async () => {
  let ready!: (status: string) => void;
  const status = new Promise<string>(resolve => { ready = resolve; });
  const { host, pass } = fixture(true, undefined, { mode: 'ready', cutoff: 2, pipeline: ready });
  const op: DrawOperation = { ...operation(), program: certified(), attributes: [attribute()],
    indices: { data: new Uint8Array([5, 5, 0, 1, 2, 0, 1, 2]), type: GL.UNSIGNED_BYTE, offset: 2, bufferVersion: 'indices' },
    fragmentUniforms: new Uint8Array(16) };
  host.draw(op); host.draw(op);
  expect(await status).toBe('ready');
  host.draw(op); host.draw(op);
  const red = { ...op, fragmentUniforms: Uint8Array.of(1, ...new Array(15).fill(0)) };
  host.draw(red);
  host.draw(red); // pending short row
  const shifted = { ...red, indices: { ...red.indices!, offset: 5 } };
  host.draw(shifted);
  host.draw(shifted); host.draw(shifted);
  host.orderedDrawBarrier();
  expect(pass.drawIndexed.mock.calls).toEqual([
    [3, 1, 2], [3, 1, 2], [3, 2, 2, 0, 0], [3, 1, 2], [3, 1, 2], [3, 1, 5], [3, 2, 5, 0, 0],
  ]);
  host.draw(shifted); host.draw(shifted); host.draw(shifted);
  host.discardDrawRun();
  host.flush();
  expect(pass.drawIndexed.mock.calls).toHaveLength(8);
  expect(host.stats).toMatchObject({ draws: 12, fusedDraws: 4, physicalDraws: 8 });
  await host.dispose();
});

it('isolates optional pipeline errors and never asks for a pipeline with no granted vertex storage', async () => {
  let ready!: (status: string) => void;
  const status = new Promise<string>(resolve => { ready = resolve; });
  const { host, device, pass } = fixture(true, undefined, { mode: 'ready', pipeline: ready });
  device.createRenderPipelineAsync.mockRejectedValueOnce(new Error('optional failure'));
  const op = { ...operation(), program: certified(0), attributes: [attribute()] };
  host.draw(op); host.draw(op);
  expect(await status).toBe('failed');
  host.draw(op); host.draw(op);
  expect(host.errors).toEqual([]);
  expect(pass.draw.mock.calls).toEqual(Array.from({ length: 4 }, () => [3, 1, 0]));
  expect(device.popErrorScope.mock.calls.length).toBe(device.pushErrorScope.mock.calls.length);
  await host.dispose();

  const limited = fixture(true, undefined, { mode: 'ready', storageSlots: 0 });
  limited.host.draw(op); limited.host.draw(op);
  expect(limited.device.createRenderPipelineAsync).not.toHaveBeenCalled();
  expect(limited.pass.draw.mock.calls).toEqual([[3, 1, 0], [3, 1, 0]]);
  await limited.host.dispose();
});

it('falls back only for the failing prepared chunk, after an already encoded prefix', async () => {
  let ready!: (status: string) => void;
  const status = new Promise<string>(resolve => { ready = resolve; });
  const { host, pass } = fixture(true, undefined, { mode: 'ready', cutoff: 2, bindingBytes: 32, pipeline: ready });
  const op = { ...operation(), program: certified(0), attributes: [attribute()] };
  host.draw(op); host.draw(op);
  expect(await status).toBe('ready');
  let binds = 0;
  const stageRun = host['uniforms'].stageRun.bind(host['uniforms']);
  vi.spyOn(host['uniforms'], 'stageRun').mockImplementation((...args) => {
    if (++binds === 2) throw new Error('synthetic bind allocation failure');
    return stageRun(...args);
  });
  host.draw(op); host.draw(op); // First chunk encoded at its capacity.
  host.draw(op); host.draw(op); // Second chunk fails before encoding and replays.
  host.draw(op);
  host.flush();
  expect(pass.draw.mock.calls.filter(args => args.length > 1)).toEqual([
    [3, 1, 0], [3, 1, 0], [3, 2, 0, 0], [3, 1, 0], [3, 1, 0], [3, 1, 0],
  ]);
  expect(host.stats).toMatchObject({ draws: 7, physicalDraws: 6, fusedDraws: 2, fusedRuns: 1 });
  expect(host.drawRunFallbacks.storage).toBe(1);
  await host.dispose();
});

it('does not publish a ready optional pipeline to a lost generation', async () => {
  const verdict = vi.fn();
  const { host, device } = fixture(true, undefined, { mode: 'ready', pipeline: verdict });
  let release!: (value: { instanced: boolean }) => void;
  device.createRenderPipelineAsync.mockImplementation(() => new Promise(resolve => { release = resolve; }));
  const op = { ...operation(), program: certified(0), attributes: [attribute()] };
  host.draw(op); host.draw(op);
  expect(device.createRenderPipelineAsync).toHaveBeenCalledOnce();
  host.discardDrawRun();
  release({ instanced: true });
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  expect(verdict).not.toHaveBeenCalled();
  expect(device.popErrorScope.mock.calls).toHaveLength(device.pushErrorScope.mock.calls.length);
  expect(host.stats.fusedDraws).toBe(0);
  await host.dispose();
});

it('scouts only after a busy submitted window in automatic mode', () => {
  const { host, device } = fixture();
  const op = { ...operation(), program: certified(0), attributes: [attribute()] };
  for (let i = 0; i < 610; i++) host.draw(op);
  host.flush();
  expect(device.createRenderPipelineAsync).not.toHaveBeenCalled();
  for (let i = 0; i < 1024; i++) host.draw(op);
  expect(device.createRenderPipelineAsync).not.toHaveBeenCalled();
  host.flush();
  for (let i = 0; i < 16; i++) host.draw(op);
  expect(device.createRenderPipelineAsync).toHaveBeenCalledOnce();
  host.discardDrawRun();
});

it('bounds fragment churn and resumes fusion after backoff', async () => {
  let ready!: (status: string) => void;
  const status = new Promise<string>(resolve => { ready = resolve; });
  const { host, device } = fixture(true, undefined, { mode: 'ready', cutoff: 2, pipeline: ready });
  const op = { ...operation(), program: certified(96), attributes: [attribute()], fragmentUniforms: new Uint8Array(96) };
  host.draw(op);
  host.draw(op);
  expect(await status).toBe('ready');
  host.orderedDrawBarrier();
  const seed = vi.spyOn(host as unknown as { seedDrawRun: typeof host['seedDrawRun'] }, 'seedDrawRun');
  const churn = () => {
    for (let i = 0; i < 9; i++) host.draw({ ...op, fragmentUniforms: new Uint8Array(96).fill(i) });
  };
  churn();
  expect(seed).toHaveBeenCalledTimes(8);
  expect(host['runBackoff']).toBe(128);
  for (let i = 0; i < 128; i++) host.draw(op);
  expect(seed).toHaveBeenCalledTimes(8);
  expect(host.stats.fusedDraws).toBe(0);
  churn();
  expect(seed).toHaveBeenCalledTimes(16);
  expect(host['runBackoff']).toBe(256);
  for (let i = 0; i < 256; i++) host.draw(op);
  for (let i = 0; i < 3; i++) host.draw(op);
  host.orderedDrawBarrier();
  expect(seed).toHaveBeenCalledTimes(17);
  expect(host.stats.fusedDraws).toBe(2);
  expect(device.createRenderPipelineAsync).toHaveBeenCalledOnce();
  churn();
  expect(host['runBackoff']).toBe(128);
  host.flush();
  expect(host['runBackoff']).toBe(0);
  expect(host['runMisses']).toBe(0);
  await host.dispose();
});

it('continues a live run by identity without resolving the target, but observes synchronous resize', async () => {
  let ready!: (status: string) => void;
  const status = new Promise<string>(resolve => { ready = resolve; });
  const { host, pass, takeRecords, mutate } = canvasResizeFixture({ mode: 'ready', cutoff: 2, pipeline: ready });
  const op = { ...operation(), program: certified(0), attributes: [attribute()] };
  host.draw(op);
  host.draw(op);
  expect(await status).toBe('ready');
  host.draw(op);
  const resolveTarget = vi.spyOn(host as unknown as { resolveTarget: typeof host['resolveTarget'] }, 'resolveTarget');
  const polls = takeRecords.mock.calls.length;
  const guardHits = host.stats.canvasResizeGuardHits;
  const vertex = new Uint8Array(16).fill(7);
  expect(host.drawRepeatUniforms({ ...op }, vertex, op.fragmentUniforms, true)).toBe(false);
  expect(host.drawRepeatUniforms(op, vertex, op.fragmentUniforms, true)).toBe(true);
  vertex.fill(9);
  expect([...host['pendingRun']!.data.subarray(16, 32)]).toEqual(new Array(16).fill(7));
  expect(resolveTarget).not.toHaveBeenCalled();
  expect(takeRecords).toHaveBeenCalledTimes(polls);
  expect(host.stats.canvasResizeGuardHits).toBe(guardHits + 1);
  expect(host['pendingRun']?.count).toBe(2);

  // The final TargetSnapshot is still identical. The intervening canvas
  // assignments must nevertheless drain the old rows before drawing again.
  mutate(5);
  mutate(4);
  expect(host.drawRepeatUniforms(op, vertex, op.fragmentUniforms, true)).toBe(false);
  host.draw(op);
  expect(takeRecords.mock.calls.length).toBeGreaterThan(polls);
  expect(host['pendingRun']).toBeUndefined();
  expect(host.stats).toMatchObject({ draws: 5, ordinaryDraws: 3, fusedDraws: 2 });
  expect(pass.draw.mock.calls).toEqual([[3, 1, 0], [3, 1, 0], [3, 2, 0, 0], [3, 1, 0]]);
  await host.dispose();
});

it('polls a presented DOM texture only once per turn and discards all attachments after a swap', async () => {
  vi.stubGlobal('MutationObserver', class {
    takeRecords() { return []; }
    observe() {}
    disconnect() {}
  });
  let current = { createView: vi.fn(() => ({})) };
  const canvas = { width: 4, height: 4, isConnected: true, checkVisibility: vi.fn(() => true),
    ownerDocument: { timeline: { currentTime: 0 } } };
  const { createHost, context, encoder } = fixture(true, canvas);
  const host = createHost(canvas, true, true, true, true);
  context.getCurrentTexture.mockImplementation(() => current as ReturnType<typeof context.getCurrentTexture>);
  const reset = vi.spyOn(host, 'resetDefaultDrawingBuffer');
  const op = { ...operation(), attributes: [attribute()] };
  host.draw(op);
  host.draw(op);
  host.flush();
  expect(host['domDiscardCheckedThisTurn']).toBe(false);
  context.getCurrentTexture.mockClear();
  expect(host.drawRepeatUniforms(op, op.vertexUniforms, op.fragmentUniforms, true, true)).toBe(false);
  host.draw(op);
  for (let i = 0; i < 7; i++) {
    expect(host.drawRepeatUniforms(op, op.vertexUniforms, op.fragmentUniforms, true, true)).toBe(true);
    host.draw(op);
  }
  expect(canvas.checkVisibility).toHaveBeenCalledExactlyOnceWith({ visibilityProperty: true });
  expect(context.getCurrentTexture).toHaveBeenCalledOnce();
  expect(reset).not.toHaveBeenCalled();
  expect(host.stats.draws).toBe(17);

  // A swap cannot interleave synchronous JS. The next turn must check again
  // before appending to the old pass and clear all default attachments.
  await Promise.resolve();
  current = { createView: vi.fn(() => ({})) };
  expect(host.drawRepeatUniforms(op, op.vertexUniforms, op.fragmentUniforms, true, true)).toBe(false);
  host.draw(op);
  expect(canvas.checkVisibility).toHaveBeenCalledTimes(2);
  expect(context.getCurrentTexture).toHaveBeenCalledTimes(2);
  expect(reset).toHaveBeenCalledOnce();
  expect(encoder.beginRenderPass.mock.lastCall![0]).toMatchObject({
    colorAttachments: [{ loadOp: 'clear' }], depthStencilAttachment: {
      depthLoadOp: 'clear', depthClearValue: 1, stencilLoadOp: 'clear', stencilClearValue: 0,
    },
  });
  expect(host.drawRepeatUniforms(op, op.vertexUniforms, op.fragmentUniforms, true, true)).toBe(true);
  host.flush();
  expect(host['domDiscardCheckedThisTurn']).toBe(false);
  await host.dispose();
});

it('stages ordinary indexed repeats across arena pages and declines stale or malformed inputs', async () => {
  const { host, device, pass, loss } = fixture(true, undefined, undefined, 'ordinary');
  const op = { ...pairedOperation(), attributes: [attribute()],
    indices: { bufferVersion: 'indices', data: new Uint8Array(new Uint16Array([9, 0, 1, 2]).buffer),
      type: GL.UNSIGNED_SHORT, offset: 2 } };
  const vertex = new Uint8Array(16), fragment = new Uint8Array(16);
  const repeat = (unchanged: boolean) => host.drawRepeatUniforms(op, vertex, fragment, unchanged);
  host.draw(op);
  host.draw(op);
  expect(host.drawRepeatUniforms(op, new Uint8Array(15), fragment, false)).toBe(false);
  expect(host.drawRepeatUniforms(op, vertex, new Uint8Array(17), false)).toBe(false);
  expect(host.drawRepeatUniforms({ ...op }, vertex, fragment, false)).toBe(false);
  const resolveTarget = vi.spyOn(host as unknown as { resolveTarget: typeof host['resolveTarget'] }, 'resolveTarget');
  for (let i = 1; i <= 1025; i++) {
    vertex.fill(i % 253);
    fragment.fill(7);
    expect(repeat(i !== 1)).toBe(true);
  }
  expect(resolveTarget).not.toHaveBeenCalled();
  expect(pass.drawIndexed).toHaveBeenCalledTimes(1027);
  expect(pass.drawIndexed).toHaveBeenLastCalledWith(3, 1, 1);
  expect(host.stats).toMatchObject({ draws: 1027, physicalDraws: 1027, ordinaryDraws: 1027 });
  host['textureWriteEpoch']++;
  expect(repeat(true)).toBe(false);
  const uploaded: Uint8Array[] = [];
  device.queue.writeBuffer.mockImplementation((_buffer, _offset, bytes, start, size) => {
    uploaded.push((bytes as Uint8Array).slice(start, start + size));
  });
  vertex.fill(99);
  fragment.fill(99);
  host.flush();
  expect(uploaded.some(bytes => bytes.length === 272 && bytes[0] === 12 && bytes[256] === 13)).toBe(true);
  expect(uploaded.some(bytes => bytes.length === 528 && bytes[0] === 0 && bytes[256] === 0 && bytes[512] === 7)).toBe(true);
  expect(repeat(true)).toBe(false);
  host.draw(op);
  loss.resolve();
  await Promise.resolve();
  expect(repeat(true)).toBe(false);
  await host.dispose();
});

it('copies live V+F rows and rejects dirty fragment bytes in a V-only run', async () => {
  for (const policy of ['two-stage', 'auto-two-stage', 'auto'] as const) {
    const verdict = deferred<string>();
    const { host } = fixture(true, undefined, { mode: 'ready', cutoff: 2, pipeline: verdict.resolve }, policy);
    const op = pairedOperation();
    const first = policy === 'auto' ? op : { ...op, fragmentUniforms: new Uint8Array(16).fill(2) };
    host.draw(op);
    host.draw(first);
    expect(await verdict.promise).toBe('ready');
    host.draw(first);
    const pending = host['pendingRun']!;
    const vertex = new Uint8Array(16).fill(7), fragment = new Uint8Array(16).fill(8);
    expect(host.drawRepeatUniforms(first, vertex, fragment, false)).toBe(policy !== 'auto');
    if (policy === 'auto') expect(host.drawRepeatUniforms(first, vertex, first.fragmentUniforms, true)).toBe(true);
    vertex.fill(9);
    fragment.fill(9);
    expect(pending.count).toBe(2);
    expect(pending.data.slice(16, 32)).toEqual(new Uint8Array(16).fill(7));
    if (policy !== 'auto') expect(pending.data.slice(pending.fragmentStart + 16, pending.fragmentStart + 32))
      .toEqual(new Uint8Array(16).fill(8));
    host.finishBorrowedDraws();
    expect(host['pendingRun']).toBe(pending);
    expect(pending.anchor).toBeUndefined();
    expect(host['lastPassDraw']?.anchor ?? null).toBeNull();
    expect(host.drawRepeatUniforms(first, vertex, fragment, true)).toBe(false);
    host.orderedDrawBarrier();
    expect(host.stats.twoStageRows).toBe(policy === 'auto' ? 0 : 2);
    await host.dispose();
  }
});

it('does not reuse an older combined F snapshot after a zero-copy ordinary repeat changes it', async () => {
  const { host } = fixture(true, undefined, { combinedUniforms: true }, 'ordinary');
  const op = { ...pairedOperation(), attributes: [attribute()] };
  host.draw(op);
  host.draw(op);
  expect(host.drawRepeatUniforms(op, op.vertexUniforms, new Uint8Array(16).fill(2), false)).toBe(true);
  expect(host.drawRangeRepeat(op, 0, 3, new Uint8Array(16).fill(3))).toBe(false);
  await host.dispose();
});

it('does not replace a deferred ordinary range when replaying a transport slab', () => {
  const { host, pass } = fixture(true, undefined, undefined, 'ordinary');
  const op = { ...operation(), attributes: [attribute()] };
  host.draw({ ...op, count: 8, vertexCount: 8 });
  host.draw({ ...op, first: 8, vertexCount: 11 });
  expect(host['residentGeometry']).toMatchObject({ capacityVertices: 16 });
  host.orderedDrawBarrier();
  pass.draw.mockClear();
  host.drawRun(op, new Uint8Array(3 * 16), 16, 3);
  host.orderedDrawBarrier();
  expect(pass.draw.mock.calls).toEqual(Array.from({ length: 4 }, () => [3, 1, 0, 0]));
});

it('stages indexed slab rows directly on the bound pass without keeping the reply view', () => {
  const { host, pass } = fixture(true, undefined, undefined, 'ordinary');
  const op = { ...pairedOperation(), attributes: [attribute()], indices: {
    data: new Uint8Array(new Uint16Array([0, 0, 1, 2]).buffer), bufferVersion: 'slab-index',
    type: GL.UNSIGNED_SHORT, offset: 2,
  } };
  host.draw(op);
  host.draw(op);
  const encode = vi.spyOn(host as unknown as { encodeSingleDraw: typeof host['encodeSingleDraw'] }, 'encodeSingleDraw');
  const arena = host['uniforms'];
  const stage = vi.spyOn(arena, 'stage');
  const slab = new Uint8Array(64).subarray(8, 56);
  for (let row = 0; row < 3; row++) slab.fill(row + 1, row * 16, (row + 1) * 16);
  pass.drawIndexed.mockClear();
  host.drawRun(op, slab, 16, 3);
  expect(encode).toHaveBeenCalledOnce();
  expect(pass.drawIndexed.mock.calls).toEqual(Array.from({ length: 4 }, () => [3, 1, 1]));
  expect(stage.mock.calls.map(([, v, f, unchanged]) => [v[0], f, unchanged])).toEqual([
    [0, op.fragmentUniforms, false], [1, op.fragmentUniforms, true],
    [2, op.fragmentUniforms, true], [3, op.fragmentUniforms, true],
  ]);
  for (const [row, [, v]] of stage.mock.calls.slice(1).entries()) {
    expect(v.buffer).toBe(slab.buffer);
    expect(v.byteOffset).toBe(slab.byteOffset + row * 16);
  }
  expect(host['lastPassDraw']?.anchor?.vertexUniforms.byteLength).toBe(0);
});

it('consumes transport views before returning from two-stage admission', async () => {
  const verdict = deferred<string>();
  const { host } = fixture(true, undefined, { mode: 'ready', cutoff: 2, pipeline: verdict.resolve }, 'two-stage');
  const op = pairedOperation();
  op.fragmentUniforms.fill(9);
  host.draw(op);
  host.draw(op);
  expect(await verdict.promise).toBe('ready');
  const slab = new Uint8Array(48);
  for (let row = 0; row < 3; row++) slab.fill(row + 1, row * 16, (row + 1) * 16);
  host.drawRun(op, slab, 16, 3);
  const pending = host['pendingRun']!;
  expect(pending.count).toBe(4);
  expect(pending.anchor?.vertexUniforms.byteLength).toBe(0);
  slab.fill(255);
  op.fragmentUniforms.fill(255);
  expect([0, 16, 32, 48].map(offset => pending.data[offset])).toEqual([0, 1, 2, 3]);
  expect(pending.data.slice(pending.fragmentStart, pending.fragmentStart + 64)).toEqual(new Uint8Array(64).fill(9));
  host.orderedDrawBarrier();
  expect(host.stats.twoStageRows).toBe(4);
  await host.dispose();
});

it('uploads a validated slab in chunks, including row zero exactly once and an ordinary tail', async () => {
  let ready!: (status: string) => void;
  const status = new Promise<string>(resolve => { ready = resolve; });
  const { host, device, pass } = fixture(true, undefined, { mode: 'ready', cutoff: 2, bindingBytes: 32, pipeline: ready });
  const op = { ...operation(), program: certified(0), attributes: [attribute()], vertexUniforms: new Uint8Array(16).fill(1) };
  const slab = new Uint8Array(80).subarray(16);
  for (let i = 0; i < 4; i++) slab.subarray(i * 16, (i + 1) * 16).fill(i + 2);
  const storage = new Set();
  device.createBuffer.mockImplementation(({ size, usage }) => {
    const buffer = { size, destroy: vi.fn() };
    if (usage & GPUBufferUsage.STORAGE) storage.add(buffer);
    return buffer;
  });
  const upload: number[][] = [];
  (device.queue.writeBuffer as ReturnType<typeof vi.fn>).mockImplementation(
    (buffer, _offset, data: Uint8Array, start = 0, size = data.byteLength) => {
      if (storage.has(buffer)) upload.push(Array.from(data.subarray(start, start + size)));
    });
  host.drawRun(op, slab, 16, 4);
  expect(pass.draw.mock.calls).toEqual(Array.from({ length: 5 }, () => [3, 1, 0]));
  expect(await status).toBe('ready');
  pass.draw.mockClear();
  host.drawRun(op, slab, 16, 4);
  expect(pass.draw.mock.calls).toEqual([[3, 2, 0, 0], [3, 2, 0, 0]]);
  expect(upload).toEqual([]);
  host.flush();
  expect(pass.draw.mock.calls.slice(0, 3)).toEqual([[3, 2, 0, 0], [3, 2, 0, 0], [3, 1, 0]]);
  expect(upload).toEqual([[...new Array(16).fill(1), ...new Array(16).fill(2),
    ...new Array(224).fill(0), ...new Array(16).fill(3), ...new Array(16).fill(4)]]);
  expect(host.stats).toMatchObject({ draws: 10, physicalDraws: 8, fusedDraws: 4, fusedRuns: 2, ordinaryDraws: 6 });
  await host.dispose();
});

it('packs owned rows from distinct replies into one run and closes it before a fragment change', async () => {
  const ready = deferred<string>();
  const { host, pass } = fixture(true, undefined, { mode: 'ready', cutoff: 2, bindingBytes: 64, pipeline: ready.resolve });
  const op = { ...operation(), program: certified(), fragmentUniforms: new Uint8Array(16).fill(5) };
  const row = (n: number) => new Uint8Array(16).fill(n);
  host.drawRun(op, row(0), 16, 1);
  expect(await ready.promise).toBe('ready');
  host.flush();
  pass.draw.mockClear();

  const submit = (first: number, second: number, fragment = 5) => {
    const template = { ...op, target: { ...op.target }, state: { ...op.state },
      vertexUniforms: row(first), fragmentUniforms: row(fragment) };
    const extra = row(second);
    host.drawRun(template, extra, 16, 1);
    template.vertexUniforms.fill(99);
    template.fragmentUniforms.fill(99);
    extra.fill(99);
  };
  submit(1, 2);
  expect(pass.draw).not.toHaveBeenCalled();
  expect([...host['pendingRun']!.data.slice(0, 32)]).toEqual([...row(1), ...row(2)]);
  submit(3, 4);
  expect(pass.draw.mock.calls).toEqual([[3, 4, 0, 0]]);
  submit(5, 6);
  submit(7, 8, 9);
  expect(pass.draw.mock.calls).toEqual([[3, 4, 0, 0], [3, 2, 0, 0]]);
  expect(host['pendingRun']!.seed.operation.fragmentUniforms).toEqual(row(9));
  host.orderedDrawBarrier();
  expect(pass.draw.mock.calls).toEqual([[3, 4, 0, 0], [3, 2, 0, 0], [3, 2, 0, 0]]);
  expect(host.stats).toMatchObject({ draws: 10, fusedDraws: 8, physicalDraws: 5 });
  await host.dispose();
});

it('observes dimension getters only when the DOM resize guard misses', async () => {
  const { host, canvas, mutate, guard } = canvasResizeFixture();
  let width = canvas.width;
  const getter = vi.fn(() => width);
  Object.defineProperty(canvas, 'width', { get: getter, set(value: number) { width = value; } });
  const read = host.surface.readSize!;
  expect(read()).toMatchObject({ width: 4, height: 4 });
  getter.mockClear();
  for (let i = 0; i < 20_000; i++) expect(read().width).toBe(4);
  expect(getter).not.toHaveBeenCalled();
  mutate(5);
  expect(read().width).toBe(5);
  expect(getter).toHaveBeenCalled();
  guard.arm.mockReturnValueOnce(null as never);
  mutate();
  read();
  const reads = getter.mock.calls.length;
  read();
  expect(getter.mock.calls.length).toBeGreaterThan(reads);
  await host.dispose();
});

it('keys driver bindings by uploaded f32/u32 words, exact layout and binding size', async () => {
  const { host, device } = fixture();
  const a = host['programResources'](program(), []).groups[2];
  const b = device.createBindGroupLayout({ entries: [] }) as unknown as GPUBindGroupLayout;
  const get = (layout = a, near = 0, far = 1, size = 32) => host['driverGroup'](layout, size, near, far, 5, 6, 7, 8);
  const initial = get();
  expect(get(b)).not.toBe(initial);
  expect(get()).toBe(initial);
  const signed = get(a, -0);
  expect(signed).not.toBe(initial);
  expect(get(a, -0, 1 + 2 ** -25)).toBe(signed);
  const nan = get(a, NaN);
  expect(get(a, NaN)).toBe(nan);
  const padded = get(a, -0, 1, 40);
  expect(padded).not.toBe(signed);
  const words = (index: number) => {
    const data = device.queue.writeBuffer.mock.calls[index]![2] as Uint8Array;
    return Array.from(new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4));
  };
  expect(words(0)).toEqual([0, 0x3f800000, 0x60005, 0x817f7f7f, 1 << 20, 0, 7, 8]);
  expect(words(2)[0]).toBe(0x80000000);
  expect(words(3)[0]).toBe(new Uint32Array(new Float32Array([NaN]).buffer)[0]);
  expect(words(4)).toEqual([...words(2), 0, 0]);
  await host.dispose();
});

it('fences driver LRU eviction between encodes and bounds resident bytes independently of pending bytes', async () => {
  const { host, device } = fixture();
  const op = operation();
  const layout = host['programResources'](op.program, []).groups[2];
  const get = (near: number, size = 32) => {
    const group = host['driverGroup'](layout, size, near, 1, 4, 4, 0, 0);
    return (group as unknown as { descriptor: { entries: { resource: GPUBufferBinding }[] } })
      .descriptor.entries[0]!.resource.buffer;
  };
  const one = deferred<void>(), two = deferred<void>();
  device.queue.onSubmittedWorkDone.mockReturnValueOnce(one.promise).mockReturnValueOnce(two.promise);
  host.draw(op);
  const evicted = get(0);
  const kept = get(1);
  for (let i = 2; i < 32; i++) get(i);
  expect(get(1)).toBe(kept);
  void host.waitForSubmittedWork();
  for (let i = 32; i < 34; i++) get(i);
  host.draw({ ...op, state: { ...op.state, depthRange: [1, 1] } });
  host['submitEncoded']();
  expect(host['driverCache'].size).toBe(32);
  expect(host['driverBytes']).toBe(1024);
  one.resolve();
  await one.promise;
  await Promise.resolve();
  expect(evicted.destroy).not.toHaveBeenCalled();
  two.resolve();
  await host['completion'].observe();
  expect(evicted.destroy).toHaveBeenCalledOnce();
  expect(kept.destroy).not.toHaveBeenCalled();

  const half = get(4, 32 * 1024);
  get(5, 32 * 1024);
  expect(host['driverCache'].size).toBe(2);
  expect(host['driverBytes']).toBe(64 * 1024);
  const oversized = get(6, 64 * 1024 + 4);
  expect(host['driverCache'].size).toBe(2);
  host.flush();
  await host['completion'].observe();
  expect(oversized.destroy).toHaveBeenCalledOnce();
  expect(half.destroy).not.toHaveBeenCalled();
  await host.dispose();
  expect(kept.destroy).toHaveBeenCalledOnce();
  expect(half.destroy).toHaveBeenCalledOnce();
  expect(host.stats.allocatedBufferBytes).toBe(0);
});

it('drains distinct clear snapshots on internal submit, rewinds after submit and fences overflow', async () => {
  const { host, device, pass } = fixture();
  const op = operation(storage());
  const masked: DrawOperation['state'] = { ...op.state, colorMask: [true, false, true, false] };
  const offsets: number[] = [];
  pass.setBindGroup.mockImplementation((_slot, _group, values) => offsets.push(values![0]!));
  const fence1 = deferred<void>(), fence2 = deferred<void>();
  device.queue.onSubmittedWorkDone.mockReturnValueOnce(fence1.promise).mockReturnValueOnce(fence2.promise);
  const color = [0, 0.5, 1, -0];
  const writes: { buffer: GPUBuffer; data: Uint8Array; order: number }[] = [];
  device.queue.writeBuffer.mockImplementation((buffer, _offset, data: Uint8Array, _start, bytes) => {
    writes.push({ buffer, data: data.slice(0, bytes), order: device.queue.submit.mock.calls.length });
  });
  for (let i = 0; i < 17; i++) {
    color[0] = i / 16;
    host.clear(op.target, i === 0 || i & 1 ? masked : op.state, GL.COLOR_BUFFER_BIT, color, i & 1 ? 0.25 : 0.75);
  }
  color.fill(77);
  expect(writes).toHaveLength(0);
  host['submitEncoded']();
  expect(offsets).toEqual([...Array.from({ length: 16 }, (_, i) => i * 256), 0]);
  expect(writes.map(({ data, order }) => [data.length, order])).toEqual([[3872, 0], [32, 0]]);
  for (let i = 0; i < 17; i++) {
    const { data } = writes[i < 16 ? 0 : 1]!;
    expect(Array.from(new Float32Array(data.buffer, (i % 16) * 256, 8)))
      .toEqual([i / 16, 0.5, 1, -0, i & 1 ? 0.25 : 0.75, 0, 0, 0]);
  }
  const [firstPipeline, secondPipeline] = device.createRenderPipeline.mock.calls.map(([desc]) => desc);
  expect(firstPipeline!.layout).toBe(secondPipeline!.layout);
  expect(firstPipeline!.vertex.module).toBe(secondPipeline!.vertex.module);
  expect(device.createBindGroupLayout.mock.calls[0]![0].entries).toEqual([
    { binding: 0, visibility: 3, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 32 } },
  ]);

  host.clear(op.target, masked, GL.COLOR_BUFFER_BIT, [0, 0, 0, 1], 1);
  host.flush();
  expect(offsets.at(-1)).toBe(0);
  expect(writes.at(-1)).toMatchObject({ buffer: writes[0]!.buffer, order: 1 });
  expect(writes[1]!.buffer.destroy).not.toHaveBeenCalled();
  // The earlier submission can complete while the rewound page is still in use.
  fence1.resolve();
  await fence1.promise;
  await Promise.resolve();
  expect(writes[0]!.buffer.destroy).not.toHaveBeenCalled();
  expect(writes[1]!.buffer.destroy).toHaveBeenCalledOnce();
  fence2.resolve();
  await host.dispose();
  expect(writes[0]!.buffer.destroy).toHaveBeenCalledOnce();
  expect(host.stats.allocatedBufferBytes).toBe(0);
});

it('keeps rejected retirements owned through retry, device loss and disposal', async () => {
  const { host, device, loss } = fixture();
  const one = deferred<void>(), two = deferred<void>(), three = deferred<void>();
  device.queue.onSubmittedWorkDone.mockReturnValueOnce(one.promise)
    .mockReturnValueOnce(two.promise).mockReturnValueOnce(three.promise);
  const original = storage();
  host.draw(operation(original));
  const a = host['materializeTexture'](original).texture;
  host.retireStorage(original);
  host.flush();
  one.reject(new Error('no fence proof'));
  await host['completion'].observe().catch(() => {});
  expect(a.destroy).not.toHaveBeenCalled();
  host.flush(); // Retry with no new GPU work.
  two.resolve();
  await host['completion'].observe();
  expect(a.destroy).toHaveBeenCalledOnce();

  const replacement = storage(8);
  host.draw(operation(replacement));
  const b = host['materializeTexture'](replacement).texture;
  host.retireStorage(replacement);
  host.flush();
  three.reject(new Error('device loss pending'));
  await host['completion'].observe().catch(() => {});
  expect(b.destroy).not.toHaveBeenCalled();
  loss.resolve();
  await loss.promise;
  expect(b.destroy).toHaveBeenCalledOnce();
  await host.dispose();
  expect(a.destroy).toHaveBeenCalledOnce();
  expect(b.destroy).toHaveBeenCalledOnce();
  expect(host.stats.allocatedTextureBytes).toBe(0);
});

it('keeps clear, driver and sampled state isolated on a shared device and waits for a valid disposal fence', async () => {
  const { createHost, device } = fixture();
  const a = createHost({ width: 4, height: 4 }, false);
  const b = createHost({ width: 4, height: 4 }, false);
  const op = operation(storage());
  a.draw(op); b.draw(op);
  a.clear(op.target, op.state, GL.COLOR_BUFFER_BIT, [1, 0, 0, 1], 1);
  b.clear(op.target, op.state, GL.COLOR_BUFFER_BIT, [0, 0, 1, 1], 1);
  a.flush(); b.flush();
  const driverA = a['lastDriverGroup']!;
  const driverB = b['lastDriverGroup']!;
  expect(driverA.layout).not.toBe(driverB.layout);
  expect(driverA.buffer).not.toBe(driverB.buffer);
  expect(a['clearResources']!.layout).not.toBe(b['clearResources']!.layout);

  const executable = program([{ name: 'tex', type: GL.SAMPLER_2D, size: 1, samplerBinding: 0, textureBinding: 1 }]);
  const bindings = [{ storage: null, parameters }];
  const aGroup = a['sampledGroup'](a['programResources'](executable, bindings), bindings);
  const bResources = b['programResources'](executable, bindings);
  const bGroup = b['sampledGroup'](bResources, bindings);
  expect(aGroup).not.toBe(bGroup);
  device.queue.onSubmittedWorkDone.mockRejectedValueOnce(new Error('transient failure'));
  const fence = deferred<void>();
  device.queue.onSubmittedWorkDone.mockReturnValueOnce(fence.promise);
  const disposing = a.dispose();
  expect(driverA.buffer.destroy).not.toHaveBeenCalled();
  fence.resolve();
  await disposing;
  expect(driverA.buffer.destroy).toHaveBeenCalledOnce();
  expect(driverB.buffer.destroy).not.toHaveBeenCalled();
  expect(device.destroy).not.toHaveBeenCalled();
  expect(b['sampledGroup'](bResources, bindings)).toBe(bGroup);
  await b.dispose();
  expect(b.stats.allocatedBufferBytes).toBe(0);
  expect(b.stats.allocatedTextureBytes).toBe(0);
});

it('bounds sampled tuple LRU across relinks and keeps view, dimension, order and fallback identities', async () => {
  const { host, device } = fixture();
  const executable = program([{ name: 'tex', type: GL.SAMPLER_2D, size: 2, samplerBinding: 0, textureBinding: 1 }]);
  const image = storage();
  const bindings = [{ storage: image, parameters }, { storage: null, parameters }];
  const resources = host['programResources'](executable, bindings);
  const group = (input = bindings) => host['sampledGroup'](resources, input);
  const first = group();
  const reversed = group([bindings[1]!, bindings[0]!]);
  expect(reversed).not.toBe(first);
  expect(group()).toBe(first);
  const concrete = host['materializeTexture'](image).texture;
  expect(concrete.createView).toHaveBeenCalledExactlyOnceWith({ dimension: '2d' });
  const cubeExecutable = program([{ name: 'cube', type: GL.SAMPLER_CUBE, size: 1, samplerBinding: 0, textureBinding: 1 }]);
  const cube = [{ storage: null, dimension: 'cube' as const, parameters }];
  const cubeResources = host['programResources'](cubeExecutable, cube);
  const cubeGroup = host['sampledGroup'](cubeResources, cube);
  expect(host['sampledGroup'](cubeResources, cube)).toBe(cubeGroup);
  expect(host['blackCubeTexture']!.createView).toHaveBeenCalledExactlyOnceWith({ dimension: 'cube' });
  expect(host['blackCubeTexture']).not.toBe(host['blackTexture']);

  for (let i = 0; i < 64; i++) {
    const res = host['programResources']({ ...executable }, bindings);
    host['sampledGroup'](res, bindings);
  }
  expect(host['sampledGroupCache'].size).toBe(64);
  expect(group()).not.toBe(first);
  expect(concrete.createView).toHaveBeenCalledOnce(); // Group eviction is not view invalidation.
  expect(device.createTexture).toHaveBeenCalledTimes(3); // One real 2D, one fallback per dimension.
  host.retireStorage(image);
  expect(host['sampledGroupCache'].size).toBe(0); // All remaining tuples referenced that concrete image.
  expect(host['lastSampledGroup']).toBeUndefined();
  expect(host['sampledViews2D'].has(concrete)).toBe(false);
  expect(concrete.destroy).not.toHaveBeenCalled();
  host.flush();
  await host['completion'].observe();
  expect(concrete.destroy).toHaveBeenCalledOnce();
  await host.dispose();
});

it('reuses sampled groups across RTT writes in place but invalidates replacements and reused handles', async () => {
  const { host } = fixture();
  const registry = new ExecutionResources(1, host);
  const version: TextureVersion = { texture: { kind: 'texture', contextId: 1, slot: 7, generation: 1 },
    storageGeneration: 1, contentVersion: 1 };
  const data = new Uint8Array(16);
  const define = (version: TextureVersion) => registry.apply({ kind: 'define-texture', version, width: 2, height: 2, data });
  define(version);
  const executable = program([{ name: 'tex', type: GL.SAMPLER_2D, size: 1, samplerBinding: 0, textureBinding: 1 }]);
  const sampled = (version: TextureVersion) => {
    const bindings = [{ storage: registry.texture(version), parameters }];
    return host['sampledGroup'](host['programResources'](executable, bindings), bindings);
  };
  const first = sampled(version);
  const image = registry.texture(version);
  const op = operation(image);
  host.clear(op.target, op.state, GL.COLOR_BUFFER_BIT, [1, 0, 0, 1], 1);
  const written = { ...version, contentVersion: 2 };
  registry.apply({ kind: 'write-texture', previous: version, version: written });
  expect(sampled(written)).toBe(first);
  const oldTexture = host['materializeTexture'](image).texture;
  const updated = { ...version, contentVersion: 3 };
  registry.apply({ kind: 'update-texture', previous: written, version: updated, x: 1, y: 1,
    width: 1, height: 1, data: new Uint8Array([5, 9, 10, 255]) });
  expect(host['lastSampledGroup']).toBeUndefined();
  const second = sampled(updated);
  expect(second).not.toBe(first);
  const defined = { ...updated, storageGeneration: 2, contentVersion: 4 };
  define(defined);
  expect(host['lastSampledGroup']).toBeUndefined();
  const third = sampled(defined);
  expect(third).not.toBe(second);
  registry.apply({ kind: 'retire-texture', version: defined });
  expect(host['sampledGroupCache'].size).toBe(0);
  const reused = { ...version, texture: { ...version.texture, generation: 2 } };
  define(reused);
  expect(sampled(reused)).not.toBe(third);
  expect(oldTexture.destroy).not.toHaveBeenCalled();
  registry.dispose();
  await host.dispose();
  expect(oldTexture.destroy).toHaveBeenCalledOnce();
});

it('elides group 0 across slow and fast draws but snapshots both offsets and respects clear and pass epochs', () => {
  const { host, pass, encoder } = fixture();
  const op = { ...operation(), program: { ...program(), fragmentUniformBufferSize: 16 },
    attributes: [attribute()], fragmentUniforms: new Uint8Array(16) };
  const offsets: number[][] = [];
  pass.setBindGroup.mockImplementation((slot, _group, values) => {
    if (slot === 0) offsets.push(Array.from(values ?? []));
  });
  host.draw(op);
  host.draw({ ...op, fragmentUniformUnchanged: true });
  host.draw({ ...op, state: { ...op.state }, fragmentUniformUnchanged: true }); // Slow path, same pipeline.
  host.draw({ ...op, fragmentUniformUnchanged: true });
  expect(offsets).toEqual([[0, 0]]);

  const next = new Uint8Array(16).fill(9);
  host.draw({ ...op, vertexUniforms: next, fragmentUniformUnchanged: true });
  host.draw({ ...op, vertexUniforms: next, fragmentUniforms: next });
  host.draw({ ...op, vertexUniforms: next, fragmentUniforms: next, fragmentUniformUnchanged: true });
  host.draw({ ...op, fragmentUniforms: next,
    state: { ...op.state, viewport: [4, 0, 4, 4] } }); // A clipped operation did not stage its bytes.
  host.draw({ ...op, vertexUniforms: next, fragmentUniforms: next, fragmentUniformUnchanged: true });
  expect(offsets).toEqual([[0, 0], [256, 0], [256, 256], [256, 512]]);

  host.clear(op.target, op.state, GL.COLOR_BUFFER_BIT, [0, 0, 1, 1], 1);
  host.draw({ ...op, vertexUniforms: next, fragmentUniforms: next, fragmentUniformUnchanged: true });
  expect(offsets.slice(-2)).toEqual([[0], [256, 512]]);
  expect(encoder.beginRenderPass).toHaveBeenCalledOnce();

  host['endPass']();
  host.draw({ ...op, vertexUniforms: next, fragmentUniforms: next, fragmentUniformUnchanged: true });
  expect(offsets.at(-1)).toEqual([256, 512]);
  expect(encoder.beginRenderPass).toHaveBeenCalledTimes(2);
  host.flush();
  host.flush();
  host.draw(op);
  expect(offsets.at(-1)).toEqual([0, 0]);
});

it('uses one slot-0 bind and one 16-byte vertex upload for 256 ordinary rows, including fallback rows', () => {
  const { host, device, pass } = fixture(true, undefined, { mode: 'ordinary' });
  const op = { ...operation(), attributes: [attribute()] };
  const inputs = new Uint8Array(16).fill(8);
  host.draw(op);
  host.flush(); // Warm the driver, vertex and present resources.
  device.queue.writeBuffer.mockClear();
  pass.setBindGroup.mockClear();
  pass.draw.mockClear();
  const before = host.stats.uploadedBytes;
  for (let row = 0; row < 128; row++) {
    const bytes = row % 2 ? inputs : inputs.slice();
    host.drawRun({ ...op, vertexUniforms: bytes }, bytes, 16, 1);
    bytes.fill(0xff);
    inputs.fill(8);
  }
  expect(pass.draw.mock.calls).toHaveLength(256);
  expect(pass.setBindGroup.mock.calls.filter(([slot]) => slot === 0)).toHaveLength(1);
  host.flush();
  expect(host.stats.uploadedBytes - before).toBe(16);
  const [[, , write, , count]] = device.queue.writeBuffer.mock.calls;
  expect(count).toBe(16);
  expect(Array.from((write as Uint8Array).subarray(0, 16))).toEqual(Array(16).fill(8));
});

it('recovers the shortest warm capacity after clear, including duplicates, without a second owning cache', async () => {
  const { host, device, pass } = fixture();
  const op = operation();
  const a = attribute(), b = { ...attribute('short', 7), location: 2 };
  const attributes = [a, { ...a, location: 1 }, b];
  const draw = (first: number, end: number, input = attributes) =>
    host.draw({ ...op, attributes: input, first, count: end - first, vertexCount: end });
  draw(0, 3);
  draw(3, 6);
  const grown = host['residentGeometry']!;
  expect(grown).toMatchObject({ capacityVertices: 7 });
  expect(grown.vertexBuffers[0]).toBe(grown.vertexBuffers[1]);
  host.flush();
  host.clear(op.target, op.state, GL.COLOR_BUFFER_BIT, [0, 0, 0, 1], 1);
  device.createBuffer.mockClear();
  pass.setVertexBuffer.mockClear();
  const get = vi.spyOn(host['geometryCache'], 'getCovering');
  draw(0, 3);
  draw(3, 6);
  draw(6, 7);
  expect(get).toHaveBeenCalledOnce();
  expect(host['residentGeometry']).toMatchObject({ capacityVertices: 7, vertexBuffers: grown.vertexBuffers });
  expect(pass.setVertexBuffer).toHaveBeenCalledTimes(3);
  expect(device.createBuffer).not.toHaveBeenCalled();

  for (const changed of [{ ...b, location: 3 }, { ...b, bufferVersion: 'new' },
    { ...b, type: GL.SHORT, normalized: true }, { ...b, offset: 4 }, { ...b, stride: 8 },
    { ...b, bufferVersion: undefined, data: null }, { ...b, data: new Uint8Array(8) }]) {
    host.clear(op.target, op.state, GL.COLOR_BUFFER_BIT, [0, 0, 0, 1], 1);
    draw(0, 3, [a, attributes[1]!, changed]);
    expect(host['residentGeometry']).not.toMatchObject({ capacityVertices: 7 });
  }
  expect(get).toHaveBeenCalledOnce();

  // Evict both warmed keys with distinct versions. No owner besides the
  // cache may keep the old GPU buffers alive after the queued fence.
  for (let i = 0; i < 512; i++) draw(0, 3, [attribute(`evict-${i}`)]);
  host.flush();
  await host['completion'].observe();
  expect(grown.vertexBuffers[0]!.destroy).toHaveBeenCalledOnce();
  host.clear(op.target, op.state, GL.COLOR_BUFFER_BIT, [0, 0, 0, 1], 1);
  draw(0, 3);
  expect(get).toHaveBeenCalledTimes(2);
  expect(get.mock.results[1]!.value).toBe(false);
  expect(host['coveringGeometry']).toBeNull();
  expect(host['residentGeometry']?.vertexBuffers[0]).not.toBe(grown.vertexBuffers[0]);
});

function pairedOperation(): DrawOperation {
  return { ...operation(), program: {
    ...certified(), buildTwoStageRunVariant: () => ({
      vertex: { wgsl: 'vertex run', entryPoint: 'vs', stride: 16 },
      fragment: { wgsl: 'fragment run', entryPoint: 'fs', stride: 16 },
      location: 0, locationLimit: 1, variables: 1, components: 1,
    }),
  }, fragmentUniforms: new Uint8Array(16) };
}

it.each(['auto', 'ordinary', 'two-stage', 'auto-two-stage'] as const)(
  '%s selects the allowed layouts for constant and changing fragment rows', async policy => {
    const reports: string[] = [];
    const { host, device } = fixture(true, undefined, { cutoff: 2, windowDraws: 2,
      pipeline: (status, mode) => reports.push(`${mode}:${status}`) }, policy);
    const op = pairedOperation();
    // Rewriting the same value reports a new snapshot, not a byte change.
    const drawConstant = () => host.draw({ ...op, fragmentUniforms: op.fragmentUniforms.slice() });
    const drawChanging = (i: number) => host.draw({ ...op, fragmentUniforms: new Uint8Array(16).fill(i) });
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    for (let frame = 0; frame < 3; frame++) {
      for (let i = 0; i < 4; i++) drawConstant();
      host.flush();
      await settle();
    }
    expect(reports).toEqual(policy === 'ordinary' ? [] : [policy === 'two-stage' ? 'both:ready' : 'vertex:ready']);
    expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(reports.length);
    const before = host.stats.twoStageRows;
    expect(before > 0).toBe(policy === 'two-stage');
    if (policy === 'auto-two-stage') expect(host.stats.fusedDraws).toBeGreaterThan(0);
    for (let frame = 0; frame < 2; frame++) {
      for (let i = 1; i <= 4; i++) drawChanging(i);
      host.flush();
      await settle();
    }
    expect(reports).toEqual(policy === 'ordinary' ? [] : policy === 'auto' ? ['vertex:ready'] :
      policy === 'two-stage' ? ['both:ready'] : ['vertex:ready', 'both:ready']);
    expect(host.stats.twoStageRows > before).toBe(policy === 'two-stage' || policy === 'auto-two-stage');
    await host.dispose();
  });

it.each(['auto', 'two-stage', 'auto-two-stage'] as const)(
  '%s keeps ordinary and transport rows separate for an implicit-gradient fragment', async policy => {
    const { host, device } = fixture(true, undefined, { mode: 'ready', cutoff: 2 }, policy);
    const op = pairedOperation();
    op.program = { ...op.program, fragmentUsesImplicitGradients: true };
    host.draw(op);
    host.draw({ ...op, fragmentUniforms: new Uint8Array(16).fill(1) });
    host.drawRun(op, new Uint8Array(8 * 16), 16, 8);
    host.flush();
    expect(device.createRenderPipelineAsync).not.toHaveBeenCalled();
    expect(host.stats).toMatchObject({ draws: 11, physicalDraws: 11, fusedDraws: 0, twoStageRows: 0 });
    await host.dispose();
  });

it.each([
  { gradient: true, allow: undefined, policy: 'auto', fuses: false },
  { gradient: true, allow: false, policy: 'auto', fuses: false },
  { gradient: true, allow: true, policy: 'auto', fuses: true },
  { gradient: true, allow: true, policy: 'ordinary', fuses: false },
  { gradient: false, allow: false, policy: 'auto', fuses: true },
  { gradient: false, allow: true, policy: 'auto', fuses: true },
  { gradient: undefined, allow: true, policy: 'auto', fuses: false },
] as const)('admits certified V-only rows (gradient=$gradient allow=$allow policy=$policy)', async ({
  gradient, allow, policy, fuses,
}) => {
  const { host, device } = fixture(true, undefined, { mode: 'ready', cutoff: 2 }, policy, allow);
  const op = { ...pairedOperation(), program: { ...certified(), fragmentUsesImplicitGradients: gradient } };
  for (let i = 0; i < 4; i++) host.draw(op);
  host.flush();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(fuses ? 1 : 0);

  const before = { ...host.stats };
  for (let i = 0; i < 4; i++) host.draw(op);
  host.flush();
  expect(host.stats.physicalDraws - before.physicalDraws).toBe(fuses ? 2 : 4);
  expect(host.stats.fusedDraws - before.fusedDraws).toBe(fuses ? 3 : 0);

  const beforeBulk = { ...host.stats };
  host.drawRun(op, new Uint8Array(3 * 16), 16, 3);
  host.flush();
  expect(host.stats.physicalDraws - beforeBulk.physicalDraws).toBe(fuses ? 1 : 4);
  expect(host.stats.fusedDraws - beforeBulk.fusedDraws).toBe(fuses ? 4 : 0);
  expect(host.stats.twoStageRows).toBe(0);
  await host.dispose();
});

it.each([false, true])('opts into separate storage draws with exact increasing firstInstance (indexed=%s)', async indexed => {
  const verdict = deferred<string>();
  const { host, pass } = fixture(true, undefined, { mode: 'ready', cutoff: 2, pipeline: verdict.resolve }, 'auto', true, true);
  const op = { ...pairedOperation(), program: { ...certified(), fragmentUsesImplicitGradients: true },
    attributes: [attribute()], first: indexed ? 0 : 2, vertexCount: indexed ? 3 : 5,
    indices: indexed ? { bufferVersion: 'index', type: GL.UNSIGNED_SHORT, offset: 2,
      data: new Uint8Array(new Uint16Array([0, 0, 1, 2]).buffer) } : null };
  const slab = new Uint8Array(3 * 16);
  host.drawRun(op, slab, 16, 3);
  host.flush();
  expect(await verdict.promise).toBe('ready');
  pass.draw.mockClear();
  pass.drawIndexed.mockClear();
  pass.setBindGroup.mockClear();
  const before = { ...host.stats };
  host.drawRun(op, slab, 16, 3);
  host.orderedDrawBarrier();
  expect(indexed ? pass.drawIndexed.mock.calls : pass.draw.mock.calls).toEqual(Array.from({ length: 4 },
    (_, i) => indexed ? [3, 1, 1, 0, i] : [3, 1, 2, i]));
  expect(pass.setBindGroup.mock.calls.filter(([slot]) => slot === 0)).toHaveLength(1);
  expect(host.stats.physicalDraws - before.physicalDraws).toBe(4);
  expect(host.stats.firstInstanceDraws - before.firstInstanceDraws).toBe(4);
  expect(host.stats.fusedDraws - before.fusedDraws).toBe(0);
  await host.dispose();
});

it('keeps all firstInstance prefix rows and falls back at the BrowserHost page cap', async () => {
  const verdict = deferred<string>();
  const { host, device, pass } = fixture(true, undefined, { mode: 'ready', cutoff: 2, pageBytes: 32,
    pipeline: verdict.resolve }, 'auto', true, true);
  const op = { ...pairedOperation(), program: { ...certified(), fragmentUsesImplicitGradients: true } };
  host.drawRun(op, new Uint8Array(16), 16, 1);
  host.flush();
  expect(await verdict.promise).toBe('ready');
  for (let i = 0; i < 5; i++) {
    host['runStorage'].grow();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  const storagePages = () => device.createBuffer.mock.calls.filter(([d]) => d.usage & GPUBufferUsage.STORAGE).length;
  expect(storagePages()).toBe(16);
  const before = { ...host.stats };
  pass.draw.mockClear();
  host.drawRun(op, new Uint8Array(34 * 16), 16, 34);
  host.orderedDrawBarrier();
  expect(pass.draw.mock.calls.slice(0, 32)).toEqual(Array.from({ length: 32 }, (_, i) => [3, 1, 0, i % 2]));
  expect(pass.draw.mock.calls.slice(32)).toEqual([[3, 1, 0], [3, 1, 0], [3, 1, 0]]);
  expect(host.stats.physicalDraws - before.physicalDraws).toBe(35);
  expect(host.stats.firstInstanceDraws - before.firstInstanceDraws).toBe(32);
  expect(storagePages()).toBe(16);
  await host.dispose();
});

it('gates guarded V+F on the previous draw window and backs off after short replays', async () => {
  const verdict = deferred<string>();
  const { host, device } = fixture(true, undefined, { windowDraws: 16, cutoff: 4,
    pipeline: (status, mode) => { if (mode === 'both') verdict.resolve(status); } }, 'auto-two-stage');
  const op = pairedOperation();
  const row = (n: number) => host.draw({ ...op, fragmentUniforms: new Uint8Array(16).fill(n) });
  const burst = (count: number) => {
    for (let i = 0; i < count; i++) row(i);
    host.orderedDrawBarrier();
  };
  burst(12);
  host.flush();
  burst(16);
  expect(device.createRenderPipelineAsync).not.toHaveBeenCalled();
  expect(host.stats).toMatchObject({ twoStageRows: 0, ordinaryDraws: 28 });
  host.flush();
  row(1); row(2);
  expect(await verdict.promise).toBe('ready');
  host.orderedDrawBarrier();
  const before = host.drawRunFallbacks.short ?? 0;
  for (let i = 0; i < 12; i++) burst(3);
  expect((host.drawRunFallbacks.short ?? 0) - before).toBe(8);
  // The entire suffix fits in the cooldown. A long eligible streak stays ordinary.
  burst(8);
  expect(host.stats.twoStageRows).toBe(0);
  host.flush();
  burst(8);
  expect(host.stats.twoStageRows).toBe(7);
  await host.dispose();
});

it('promotes on a varying fragment streak, snapshots both rows and falls back once after a fused prefix', async () => {
  const verdict = deferred<string>();
  const { host, device, pass } = fixture(true, undefined, { mode: 'ready', twoStage: true, cutoff: 2, bindingBytes: 32,
    pipeline: (status, mode) => { if (mode === 'both') verdict.resolve(status); } });
  const op = pairedOperation();
  const stage = host['uniforms'].stage.bind(host['uniforms']);
  const ordinary = vi.spyOn(host['uniforms'], 'stage');
  const vertex = new Uint8Array(16), fragment = new Uint8Array(16);
  const row = (i: number) => {
    vertex.fill(i);
    fragment.fill(i + 100);
    host.draw({ ...op, vertexUniforms: vertex, fragmentUniforms: fragment });
    vertex.fill(0xff);
    fragment.fill(0xff);
  };
  row(1); row(2);
  expect(await verdict.promise).toBe('ready');
  expect(device.createRenderPipelineAsync).toHaveBeenCalledOnce();
  expect(ordinary).toHaveBeenCalledTimes(2);
  const replayed: number[][] = [];
  ordinary.mockImplementation((layout, v, f, ...rest) => {
    replayed.push([v[0]!, f![0]!]);
    return stage(layout, v, f, ...rest);
  });
  let pairs = 0;
  const stageRun = host['uniforms'].stageRun.bind(host['uniforms']);
  vi.spyOn(host['uniforms'], 'stageRun').mockImplementation((...args) => {
    if (++pairs === 2) throw Error('second two-stage group allocation failed');
    return stageRun(...args);
  });
  row(3); row(4); row(5); row(6); row(7);
  host.flush();
  expect(replayed).toEqual([[5, 105], [6, 106], [7, 107]]);
  expect(pass.draw.mock.calls.filter(args => args.length > 1)).toEqual([
    [3, 1, 0], [3, 1, 0], [3, 2, 0, 0], [3, 1, 0], [3, 1, 0], [3, 1, 0],
  ]);
  expect(host.stats).toMatchObject({ draws: 7, fusedDraws: 2, physicalDraws: 6, runStorageBytes: 64 });
  expect(host.drawRunFallbacks.storage).toBe(1);
  expect(device.createShaderModule.mock.calls.map(([descriptor]) => descriptor.code))
    .toEqual(['', '', 'vertex run', 'fragment run', expect.any(String)]);
  expect(device.popErrorScope.mock.calls).toHaveLength(device.pushErrorScope.mock.calls.length);
  await host.dispose();
  expect(host.stats.allocatedBufferBytes).toBe(0);
});

it.each(['fragment slots', 'binding cap', 'validation', 'oom', 'module diagnostics', 'lost'] as const)(
  'leaves V-only independent when the two-stage verdict is %s', async failure => {
    const settled = deferred<string>();
    const reports: string[] = [];
    const { host, device, pass, loss } = fixture(true, undefined, {
      mode: 'ready', twoStage: true, cutoff: 2,
      ...(failure === 'binding cap' ? { bindingBytes: 32, pageBytes: 272 } : {}),
      pipeline: (status, mode) => {
        reports.push(`${mode}:${status}`);
        if (mode === 'both') settled.resolve(status);
      },
    });
    const op = pairedOperation();
    host.draw(op); host.draw(op);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(reports).toEqual(['vertex:ready']);
    if (failure === 'fragment slots') {
      // Device limits are captured when making the host (including an explicit 0).
      const limitedFixture = fixture(true, undefined, { mode: 'ready', twoStage: true, cutoff: 2,
        pipeline: (status, mode) => reports.push(`${mode}:${status}`) });
      limitedFixture.device.limits.maxStorageBuffersInFragmentStage = 0;
      const limited = limitedFixture.createHost();
      limited.draw(op);
      limited.draw({ ...op, fragmentUniforms: new Uint8Array(16).fill(1) });
      expect(reports).toEqual(['vertex:ready', 'both:limits']);
      expect(limitedFixture.device.createRenderPipelineAsync).not.toHaveBeenCalled();
      await limited.dispose(); await limitedFixture.host.dispose(); await host.dispose();
      return;
    }
    if (failure === 'validation' || failure === 'oom') {
      // Two scopes validate newly requested pool pages before the pipeline.
      device.popErrorScope.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      if (failure === 'oom') device.popErrorScope.mockResolvedValueOnce(null);
      device.popErrorScope.mockResolvedValueOnce({ message: failure });
    }
    if (failure === 'module diagnostics') {
      device.createShaderModule
        .mockImplementationOnce(() => ({ getCompilationInfo: vi.fn(async () => ({ messages: [] })) }))
        .mockImplementationOnce(() => ({
          getCompilationInfo: vi.fn(async () => ({ messages: [{ type: 'error' }] as never[] })),
        }));
    }
    const pending = deferred<{ instanced: boolean }>();
    if (failure === 'lost') device.createRenderPipelineAsync.mockReturnValueOnce(pending.promise);
    host.draw({ ...op, fragmentUniforms: new Uint8Array(16).fill(1) });
    if (failure === 'lost') {
      loss.resolve();
      pending.resolve({ instanced: true });
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(reports).toEqual(['vertex:ready']);
    } else {
      expect(await settled.promise).toBe(failure === 'binding cap' ? 'limits' : 'failed');
      host.flush();
      host.draw(op); host.draw(op); host.draw(op); host.flush();
      expect(pass.draw.mock.calls).toContainEqual([3, 2, 0, 0]);
    }
    expect(device.popErrorScope.mock.calls).toHaveLength(device.pushErrorScope.mock.calls.length);
    expect(host.errors).toEqual([]);
    await host.dispose();
  });

it('admits only the configured validated bulk length outside the ordinary predictor window', async () => {
  const ready = deferred<string>();
  const { host, device } = fixture(true, undefined, { bulkMinRows: 64, pipeline: ready.resolve });
  const op = { ...operation(), program: certified(0) };
  host.drawRun(op, new Uint8Array(62 * 16), 16, 62);
  expect(device.createRenderPipelineAsync).not.toHaveBeenCalled();
  host.drawRun(op, new Uint8Array(63 * 16), 16, 63);
  expect(await ready.promise).toBe('ready');
  host.flush();
  host.drawRun(op, new Uint8Array(63 * 16), 16, 63);
  expect(host.stats).toMatchObject({ draws: 191, fusedDraws: 0, physicalDraws: 127 });
  host.flush();
  expect(host.stats).toMatchObject({ draws: 191, fusedDraws: 64, physicalDraws: 128 });
  await host.dispose();
});

const angleFragmentDeclaration =
  '@group(0) @binding(1) var<uniform> ANGLE_defaultUniformBlock : ANGLE_DefaultUniformBlock;';

it.each([
  [angleFragmentDeclaration, true],
  ['/* outer /* nested */\n' + angleFragmentDeclaration + '\n*/\n' + angleFragmentDeclaration, true],
  ['/* outer /* nested */\n' + angleFragmentDeclaration + '\n*/', false],
  [angleFragmentDeclaration.replace(' @binding', '  @binding'), false],
  [angleFragmentDeclaration + '\n' + angleFragmentDeclaration, false],
  [angleFragmentDeclaration + '\n@group( 3u ) @binding(0) var<uniform> other : vec4f;', false],
] as const)('chooses the safe uniform layout for generated fragment %s', (fragmentWGSL, split) => {
  const { host, device, pass } = fixture();
  const op = { ...operation(), program: { ...program(), fragmentUniformBufferSize: 16, fragmentWGSL },
    attributes: [attribute()], fragmentUniforms: new Uint8Array(16) };
  const offsets: [number, number[]][] = [];
  pass.setBindGroup.mockImplementation((slot, _group, values) => {
    if (slot === 0 || slot === 3) offsets.push([slot, Array.from(values ?? [])]);
  });
  host.draw(op);
  expect(device.createShaderModule.mock.calls[1]![0].code).toBe(split
    ? fragmentWGSL.slice(0, fragmentWGSL.lastIndexOf(angleFragmentDeclaration)) +
      angleFragmentDeclaration.replace('@group(0) @binding(1)', '@group(3) @binding(0)')
    : fragmentWGSL);
  expect(offsets.splice(0)).toEqual(split ? [[0, [0]], [3, [0]]] : [[0, [0, 0]]]);
  const next = new Uint8Array(16).fill(9);
  host.draw({ ...op, vertexUniforms: next, fragmentUniformUnchanged: true });
  host.draw({ ...op, vertexUniforms: next, fragmentUniforms: next });
  expect(offsets.splice(0)).toEqual(split ? [[0, [256]], [3, [256]]] : [[0, [256, 0]], [0, [256, 256]]]);

  host['endPass']();
  host.draw({ ...op, vertexUniforms: next, fragmentUniforms: next, fragmentUniformUnchanged: true });
  expect(offsets.splice(0)).toEqual(split ? [[0, [256]], [3, [256]]] : [[0, [256, 256]]]);
  host.flush();
  const groups = host.stats.bindGroups;
  for (let i = 0; i < 3; i++) {
    host.draw(op);
    host.draw({ ...op, vertexUniforms: next, fragmentUniformUnchanged: true });
    host.flush();
  }
  expect(host.stats.bindGroups).toBe(groups);
});

it('declines a wider prefix, reuses covered ranges, and stages only dirty V', () => {
  const { host, pass } = fixture(true, undefined, { mode: 'ordinary' });
  const op = { ...operation(), program: { ...program(), fragmentUniformBufferSize: 16, fragmentWGSL: angleFragmentDeclaration },
    attributes: [attribute()], fragmentUniforms: new Uint8Array(16) };
  const stage = vi.spyOn(host['uniforms'], 'stage');
  host.draw(op);
  host.draw(op); // Admit the exact three-vertex prefix before asking for more.
  expect(host.drawRangeRepeat(op, 3, 3)).toBe(false);
  expect(pass.draw).toHaveBeenCalledTimes(2);
  const expanded = { ...op, first: 3, count: 3, vertexCount: 6, fragmentUniformUnchanged: true };
  host.draw(expanded);
  pass.setBindGroup.mockClear();
  stage.mockClear();
  expect(host.drawRangeRepeat(expanded, 0, 3)).toBe(true);
  expect(stage).not.toHaveBeenCalled();
  expect(pass.setBindGroup).not.toHaveBeenCalled();
  expect(pass.draw).not.toHaveBeenLastCalledWith(3, 1, 0, 0);
  expect(host.drawRangeRepeat(expanded, 1, 4, new Uint8Array(16).fill(2))).toBe(true);
  expect(pass.draw.mock.calls.slice(-2)).toEqual([[3, 1, 0, 0], [4, 1, 1, 0]]);
  expect(pass.setBindGroup.mock.calls.map(call => call[0])).toEqual([0]);
  expect(host.stats).toMatchObject({ rangeRepeats: 2, cleanRangeRepeats: 1, rangePrefixMisses: 1 });
  host.flush();
  expect(host.drawRangeRepeat(expanded, 1, 3)).toBe(false);
});

it('promotes six cube faces once and renders warm frames without copies or new bindings', async () => {
  const { host, device, encoder, pass } = fixture();
  const resources = new ExecutionResources(1, host);
  const handle = { kind: 'texture', contextId: 1, slot: 1, generation: 1 } as const;
  const versions: TextureVersion[] = Array.from({ length: 6 }, (_, i) => ({
    texture: handle, imageTarget: GL.TEXTURE_CUBE_MAP_POSITIVE_X + i, storageGeneration: 1, contentVersion: 1,
  }));
  for (const version of versions)
    resources.apply({ kind: 'define-texture', version, width: 4, height: 4, data: new Uint8Array(64) });
  const images = versions.map(v => resources.texture(v));
  const op = { ...operation(), attributes: [attribute()],
    program: program([{ name: 'sky', type: GL.SAMPLER_CUBE, size: 1, samplerBinding: 0, textureBinding: 1 }]),
    textures: [{ storage: null, dimension: 'cube' as const, cubeFaces: images, parameters }] };
  const faces = images.map(image => operation(image));
  faces.forEach(face => host.draw(face));
  const standalone = images.map(image => host['materializeTexture'](image).texture);
  host.draw(op);
  const aggregate = host['directCubeCache'].get(images[0]!)!.texture;
  expect(encoder.copyTextureToTexture.mock.calls.map(([from, to]) => [from.texture, to.texture, to.origin]))
    .toEqual(standalone.map((texture, z) => [texture, aggregate, { x: 0, y: 0, z }]));
  for (const texture of standalone) expect(texture.destroy).not.toHaveBeenCalled();
  host.flush();
  await host['completion'].observe();
  for (const texture of standalone) expect(texture.destroy).toHaveBeenCalledOnce();

  const sampled = host['lastSampledGroup'];
  faces.forEach(face => host.draw(face)); // First use of the six aliased attachment views.
  host.draw(op); host.flush();
  const views = vi.mocked(aggregate.createView).mock.calls.length;
  const copies = host.stats.copies;
  device.createTexture.mockClear();
  device.createBindGroup.mockClear();
  encoder.copyTextureToTexture.mockClear();
  const sameView = ([desc]: [GPURenderPassDescriptor]) => Array.from(desc.colorAttachments)[0]!.view;
  for (let frame = 0; frame < 3; frame++) {
    encoder.beginRenderPass.mockClear();
    for (const [i, face] of faces.entries()) {
      host.draw(face);
      const previous = versions[i]!;
      const version = versions[i] = { ...previous, contentVersion: previous.contentVersion + 1 };
      resources.apply({ kind: 'write-texture', previous, version });
    }
    expect(new Set(encoder.beginRenderPass.mock.calls.map(sameView)).size).toBe(6);
    const ended = pass.end.mock.calls.length;
    expect(host['materializeSampledImages'](images, 6)).toBe(aggregate);
    expect(pass.end.mock.calls.length).toBe(ended);
    host.draw(op); host.flush();
    expect(host['lastSampledGroup']).toBe(sampled);
  }
  expect(encoder.copyTextureToTexture).not.toHaveBeenCalled();
  expect(host.stats.copies).toBe(copies);
  expect(device.createTexture).not.toHaveBeenCalled();
  expect(device.createBindGroup).not.toHaveBeenCalled();
  expect(vi.mocked(aggregate.createView).mock.calls.length).toBe(views);
  expect(aggregate.destroy).not.toHaveBeenCalled();
  await host.dispose();
});

it('shadows new offscreen pass defaults and reuses warmed offscreen draw state', () => {
  const { host, pass } = fixture();
  const op = { ...operation(storage()), attributes: [attribute()] };
  host.draw(op); host.draw(op);
  const prepare = vi.spyOn(host as unknown as { prepareDraw: typeof host['prepareDraw'] }, 'prepareDraw');
  host.draw(op); host.draw({ ...op, vertexUniforms: new Uint8Array(16).fill(1) });
  expect(prepare).not.toHaveBeenCalled();
  expect(pass.setViewport).not.toHaveBeenCalled();
  expect(pass.setScissorRect).not.toHaveBeenCalled();
  expect(pass.setStencilReference).not.toHaveBeenCalled();
  expect(pass.setBlendConstant).not.toHaveBeenCalled();
  expect(pass.setPipeline).toHaveBeenCalledOnce();
  expect(pass.draw).toHaveBeenCalledTimes(4);
  host.draw({ ...op, state: { ...op.state, blendColor: [1, 0, 0, 0] } });
  expect(pass.setBlendConstant).not.toHaveBeenCalled();
  host.draw({ ...op, state: { ...op.state, blend: true, blendColor: [1, 0, 0, 0] } });
  expect(pass.setBlendConstant).toHaveBeenCalledOnce();
});

it('hardware-clears fresh opaque attachments and keeps the masked, scissored and mid-pass quad path', () => {
  const { createHost, pass, encoder, device } = fixture();
  const host = createHost(undefined, true, false, true, true);
  const op = operation();
  const flags = GL.COLOR_BUFFER_BIT | GL.DEPTH_BUFFER_BIT | GL.STENCIL_BUFFER_BIT;
  const state = { ...op.state, stencilClear: 17 };
  host.clear(op.target, state, flags, [0, 1, 0, 0.25], 0.5);
  const descriptor = encoder.beginRenderPass.mock.lastCall![0];
  expect(Array.from(descriptor.colorAttachments)[0]).toMatchObject({
    loadOp: 'clear', clearValue: { r: 0, g: 1, b: 0, a: 1 },
  });
  expect(descriptor.depthStencilAttachment).toMatchObject({
    depthLoadOp: 'clear', depthClearValue: 0.5, stencilLoadOp: 'clear', stencilClearValue: 17,
  });
  expect(pass.draw).not.toHaveBeenCalled();
  expect(device.createBindGroup).not.toHaveBeenCalled();
  host.clear(op.target, state, flags, [1, 0, 0, 1], 1);
  expect(pass.draw.mock.calls).toEqual([[3]]); // Mid-pass.
  host['endPass']();
  host.clear(op.target, { ...state, colorMask: [true, false, false, true] }, GL.COLOR_BUFFER_BIT, [1, 0, 0, 1], 1);
  expect(Array.from(encoder.beginRenderPass.mock.lastCall![0].colorAttachments)[0]).toMatchObject({ loadOp: 'load' });
  host['endPass']();
  host.clear(op.target, { ...state, scissorTest: true, scissor: [0, 0, 2, 2] }, GL.COLOR_BUFFER_BIT, [1, 0, 0, 1], 1);
  expect(pass.draw.mock.calls).toEqual([[3], [3], [3]]);
  expect(pass.setViewport).not.toHaveBeenCalled();
  expect(pass.setScissorRect.mock.calls).toEqual([[0, 0, 2, 2]]);
});

it('does not fence an idle-retirement flush but explicitly observes finish and waits', async () => {
  const { host, device } = fixture();
  host.clear(target(), createRasterState(4, 4), GL.COLOR_BUFFER_BIT, [1, 0, 0, 1], 1);
  host.flush();
  expect(device.queue.submit).toHaveBeenCalledOnce();
  expect(device.queue.onSubmittedWorkDone).not.toHaveBeenCalled();
  expect(() => host.finish()).toThrow('pending GPU queue work');
  expect(device.queue.onSubmittedWorkDone).toHaveBeenCalledOnce();
  await host.waitForSubmittedWork();
  expect(() => host.finish()).not.toThrow();
  expect(device.queue.onSubmittedWorkDone).toHaveBeenCalledOnce();
});

it.each([
  { first: 3, count: 3, extra: 6, dirty: false, expected: [[9, 1, 0, 0]] },
  { first: 6, count: 3, dirty: false, expected: [[3, 1, 0, 0], [3, 1, 6, 0]] },
  { first: 1, count: 3, dirty: false, expected: [[3, 1, 0, 0], [3, 1, 1, 0]] },
  { first: 4, count: 4, dirty: false, expected: [[4, 1, 0], [3, 1, 4, 0]] },
  { first: 3, count: 3, dirty: true, expected: [[3, 1, 0, 0], [3, 1, 3, 0]] },
])('joins only valid range repeats (%o)', ({ first, count, extra, dirty, expected }) => {
  const { host, pass } = fixture();
  const op = { ...operation(), attributes: [attribute()] };
  host.draw(op);
  host.draw({ ...op, first: 3, count: 6, vertexCount: 9 });
  host.flush();
  pass.draw.mockClear();
  const anchor = { ...op, count, vertexCount: count };
  host.draw(anchor);
  expect(host.drawRangeRepeat(anchor, first, 3, dirty ? new Uint8Array(16).fill(1) : undefined)).toBe(true);
  if (extra) expect(host.drawRangeRepeat(anchor, extra, 3)).toBe(true);
  if (dirty) expect(pass.draw.mock.invocationCallOrder[0]).toBeLessThan(pass.setBindGroup.mock.invocationCallOrder.at(-1)!);
  host.orderedDrawBarrier();
  expect(pass.draw.mock.calls).toEqual(expected);
});

it.each([false, true])('reuses run groups and uploads one aligned storage page when both is %s', async both => {
  const ready = deferred<string>();
  const { host, device } = fixture(true, undefined, { mode: 'ready', twoStage: both, cutoff: 2, bindingBytes: 32,
    pipeline: (status, mode) => { if ((mode === 'both') === both) ready.resolve(status); } });
  const op = both ? pairedOperation() : { ...operation(), program: certified(0), attributes: [attribute()] };
  host.draw(op);
  host.draw(both ? { ...op, fragmentUniforms: new Uint8Array(16).fill(1) } : op);
  expect(await ready.promise).toBe('ready');
  host.flush();
  const audit = () => {
    const before = host.stats.fusedDraws;
    for (let row = 0; row < 5; row++) host.draw({ ...op, vertexUniforms: new Uint8Array(16).fill(row),
      fragmentUniforms: both ? new Uint8Array(16).fill(row) : op.fragmentUniforms });
    host.flush();
    expect(host.stats.fusedDraws - before).toBe(4);
  };
  audit();
  device.createBindGroup.mockClear();
  device.queue.writeBuffer.mockClear();
  audit();
  expect(device.createBindGroup).not.toHaveBeenCalled();
  expect(device.queue.writeBuffer.mock.calls.filter(([buffer]) =>
    host['runStorage']['outstanding'].has(buffer as GPUBuffer))).toHaveLength(1);
});

it('emits a queued triangle prefix before a new primitive mode or a clear', () => {
  const { host, pass } = fixture();
  const op = { ...operation(), attributes: [attribute()] };
  host.draw(op);
  host.draw({ ...op, first: 3, count: 6, vertexCount: 9 });
  host.flush();
  pass.draw.mockClear();
  host.draw(op);
  expect(host.drawRangeRepeat(op, 3, 3)).toBe(true);
  host.draw({ ...op, mode: GL.LINES, first: 6, count: 2, vertexCount: 8 });
  expect(pass.draw.mock.calls).toEqual([[6, 1, 0, 0], [2, 1, 6]]);
  pass.draw.mockClear();
  host.draw(op);
  expect(host.drawRangeRepeat(op, 3, 3)).toBe(true);
  host.clear(op.target, op.state, GL.COLOR_BUFFER_BIT, [0, 0, 0, 1], 1);
  expect(pass.draw.mock.calls).toEqual([[6, 1, 0, 0], [3]]);
});

it('tracks initialized state and readback origins independently for six promoted slices', async () => {
  const { host, encoder } = fixture();
  const faces = Array.from({ length: 6 }, () => storage());
  const color = operation(faces[0]);
  host.clear(color.target, color.state, GL.COLOR_BUFFER_BIT, [1, 0, 0, 1], 1);
  const cube = host['materializeSampledImages'](faces, 6);
  encoder.beginRenderPass.mockClear();
  for (const [layer, face] of faces.entries()) {
    await host.capture(target(face));
    expect(encoder.copyTextureToBuffer.mock.lastCall![0])
      .toEqual({ texture: cube, mipLevel: 0, origin: { x: 0, y: 0, z: layer } });
  }
  expect(encoder.beginRenderPass.mock.calls.map(([d]) => Array.from(d.colorAttachments)[0]!.loadOp))
    .toEqual(['load', 'clear', 'clear', 'clear', 'clear', 'clear']);
  expect(vi.mocked(cube.createView).mock.calls.map(([d]) => d)).toEqual(faces.map((_, baseArrayLayer) =>
    ({ dimension: '2d', baseArrayLayer, arrayLayerCount: 1, baseMipLevel: 0, mipLevelCount: 1 })));
  await host.dispose();
});

it('uses explicitly sliced views for an in-place cube copy and mip generation', async () => {
  const { host, encoder, device } = fixture();
  const faces = Array.from({ length: 6 }, () => storage());
  const sample = () => host['materializeSampledImages'](faces, 6);
  const cube = sample();
  const update = { ...storage(), parent: faces[3]!, update: { x: 1, y: 1, width: 1, height: 1, data: new Uint8Array(4) } };
  host.replaceStorage(faces[3]!, update);
  faces[3] = update;
  expect(encoder.copyBufferToTexture.mock.lastCall![1])
    .toEqual({ texture: cube, mipLevel: 0, origin: { x: 1, y: 1, z: 3 } });
  const destination = { ...storage(), parent: faces[5]!, copy: {
    source: target(faces[3]), x: 0, y: 0, sourceX: 1, sourceY: 1, width: 1, height: 1,
    format: GL.RGBA, type: GL.UNSIGNED_BYTE,
  } };
  host.replaceStorage(faces[5]!, destination);
  faces[5] = destination;
  const view = (layer: number) => ({ view: { dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1,
    baseMipLevel: 0, mipLevelCount: 1 } });
  expect(Array.from(device.createBindGroup.mock.lastCall![0].entries)[0]!.resource).toEqual(view(3));
  expect(Array.from(encoder.beginRenderPass.mock.lastCall![0].colorAttachments)[0]!.view).toEqual(view(5));
  expect(sample()).toBe(cube);
  expect(encoder.copyTextureToTexture).toHaveBeenCalledTimes(6);

  const mips = faces.map(mipSource => {
    const mip = { ...storage(2), mipSource };
    host.replaceStorage(null, mip);
    expect(Array.from(device.createBindGroup.mock.lastCall![0].entries)[0]!.resource)
      .toEqual(view(faces.indexOf(mipSource)));
    return mip;
  });
  const full = host['materializeSampledImages']([...faces, ...mips], 6);
  expect(full).not.toBe(cube);
  expect(full.mipLevelCount).toBe(2);
  expect(encoder.copyTextureToTexture.mock.calls.slice(6, 12).map(([from, to]) =>
    [from.texture, from.origin, to.texture, to.mipLevel])).toEqual(faces.map((_, z) =>
    [cube, { x: 0, y: 0, z }, full, 0]));
  expect(host['resolveTarget'](target(mips[0])).color.texture).not.toBe(cube);
  expect(sample()).toBe(cube);
  expect(encoder.copyTextureToTexture).toHaveBeenCalledTimes(18);

  const replacement = storage(2);
  host.replaceStorage(faces[0]!, replacement);
  host.flush();
  await host['completion'].observe();
  expect(host['directCubeCache'].size).toBe(0);
  expect(cube.destroy).not.toHaveBeenCalled();
  expect(host['materializeTexture'](faces[5]!).texture).toBe(cube);
  expect(host['materializeTexture'](replacement).texture).not.toBe(cube);
  for (const face of faces.slice(1)) host.retireStorage(face);
  expect(cube.destroy).not.toHaveBeenCalled();
  host.flush();
  await host['completion'].observe();
  expect(cube.destroy).toHaveBeenCalledOnce();
});

it.each(['rgba8unorm', 'rgba8unorm-srgb'] as const)('keys CanvasReadback bindings by %s texture, layer and mip', async texelFormat => {
  const { host, device, context } = fixture();
  const cpu = { drawImage: vi.fn(), getImageData: () => ({ data: Uint8ClampedArray.of(9, 10, 11, 255, 12, 0, 0, 255) }) };
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(public width: number, public height: number) {}
    getContext(type: string) { return type === 'webgpu' ? context : cpu; }
  });
  vi.stubGlobal('navigator', { userAgent: 'host unit test', gpu: { getPreferredCanvasFormat: () => 'bgra8unorm' } });
  const faces: TextureStorage[] = Array.from({ length: 6 }, () =>
    texelFormat === 'rgba8unorm-srgb' ? { ...storage(), texelFormat } : storage());
  const cube = host['materializeSampledImages'](faces, 6);
  for (const face of [...faces, ...faces]) {
    expect(host.captureCanvas(target(face), { x: 1, y: 2, width: 1, height: 1 }).data)
      .toEqual(Uint8Array.of(9, 10, 11, 12));
  }
  const readViews = () => vi.mocked(cube.createView).mock.calls.map(([d]) => d).filter(d => d?.format);
  expect(readViews()).toEqual(faces.map((_, baseArrayLayer) => ({
    format: 'rgba8unorm', dimension: '2d', baseArrayLayer, arrayLayerCount: 1, baseMipLevel: 0, mipLevelCount: 1,
  })));
  const readback = host['canvasReadback']!;
  const multi = host['createTexture'](4, 4, texelFormat, 6, 2);
  const groups = device.createBindGroup.mock.calls.length;
  for (const level of [0, 1, 1, 0])
    readback.capture(multi, 1, 1, () => host['getEncoder'](), () => host.flush(), 0, 0, 4, level);
  expect(device.createBindGroup.mock.calls.length - groups).toBe(2);
  expect(vi.mocked(multi.createView).mock.calls.map(([d]) => [d?.baseArrayLayer, d?.baseMipLevel])).toEqual([[4, 0], [4, 1]]);
  await host.dispose();
});
