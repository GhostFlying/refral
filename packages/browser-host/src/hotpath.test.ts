import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ExecutionResources, GL, createRasterState } from '@refral/core-api';
import type { DrawOperation, LinkedProgram, TargetSnapshot, TextureParameters, TextureStorage, TextureVersion } from '@refral/core-api';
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
  vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8, COPY_SRC: 4 });
  vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 16 });
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
  vi.stubGlobal('navigator', { userAgent: 'host unit test' });
});
afterEach(() => vi.unstubAllGlobals());

function fixture(float32Filterable = true) {
  const pass = {
    end: vi.fn(), setPipeline: vi.fn(), setViewport: vi.fn(), setScissorRect: vi.fn(), setBlendConstant: vi.fn(),
    setBindGroup: vi.fn(), draw: vi.fn(),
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
  const host = new MockHost({ width: 4, height: 4 }, device, context, 'bgra8unorm',
    { info: {}, features: new Set() }, true, false, false, true, null);
  return { host, device, pass, encoder, createBindGroup, hasFeature };
}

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
