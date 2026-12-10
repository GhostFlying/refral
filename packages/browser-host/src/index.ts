import { GL, BLEND_MINMAX, allowsFragmentDrawRuns, elementIndexBytes, readElementIndex, componentCount, stencilReference, vertexComponentBytes } from "@refral/core-api";
import { primitiveIndexBatches } from './primitive-indices.js';
import { OffscreenDiscard } from './offscreen-discard.js';
import { QueueCompletion } from './queue-completion.js';
import { CanvasReadback } from './canvas-readback.js';
import { GeometryCache, VertexPrefixPlanner } from './geometry-cache.js';
import type { VertexPrefix } from './geometry-cache.js';
import { UniformArena } from './uniform-arena.js';
import { ClearParameters } from './clear-parameters.js';
import { chunkDrawTesting, DrawRunStorage, drawRunCutoff, drawRunTesting, drawRunWindowDraws, scopedOptional, selectRunMode, supportsRunInterface } from './draw-runs.js';
import { splitFragmentUniforms } from './ordinary-uniforms.js';
import type { DrawRunMode, DrawRunTestOptions } from './draw-runs.js';
import { samplerKey } from './sampler-key.js';
import type {
  AttributeSnapshot, RasterState, StencilFaceState, TargetSnapshot, TextureCopy, TextureParameters, TextureStorage,
  LinkedProgram, DrawOperation, DrawRunOptions, DrawRunPolicy, DrawingSurface, SemanticHost, DomTextureCapturePlan, TextureVersion,
} from "@refral/core-api";

export type { TextureBinding, DrawOperation } from "@refral/core-api";

const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const geometryCacheBytes = 32 * 1024 * 1024;
const geometryCacheEntries = 512;
const driverCacheEntries = 32;
const driverCacheBytes = 64 * 1024;
const sampledCacheEntries = 64;

// Captured in the module's realm. Foreign documents, detached trees and shadow
// trees use the observer directly. No author DOM methods run on a clean hit.
function captureCanvasXPath() {
  if (typeof document === 'undefined' || !/\b(?:Headless)?Chrome\/\d+/.test(navigator.userAgent)) return null;
  const doc = document;
  const canvasPrototype = HTMLCanvasElement.prototype;
  const documentPrototype = Document.prototype;
  const evaluate = Object.getOwnPropertyDescriptor(documentPrototype, 'evaluate')?.value as Document['evaluate'] | undefined;
  const ownerDocument = Object.getOwnPropertyDescriptor(Node.prototype, 'ownerDocument')?.get;
  const getRootNode = Object.getOwnPropertyDescriptor(Node.prototype, 'getRootNode')?.value as Node['getRootNode'] | undefined;
  const xpathPrototype = globalThis.XPathResult?.prototype;
  const invalid = xpathPrototype && Object.getOwnPropertyDescriptor(xpathPrototype, 'invalidIteratorState')?.get;
  const native = (fn: unknown, name: string) => typeof fn === 'function' &&
    Function.prototype.toString.call(fn) === `function ${name}() { [native code] }`;
  if (!evaluate || !ownerDocument || !getRootNode || !invalid || !native(evaluate, 'evaluate') ||
      !native(ownerDocument, 'get ownerDocument') || !native(getRootNode, 'getRootNode') ||
      !native(invalid, 'get invalidIteratorState')) return null;

  // UNORDERED_NODE_ITERATOR_TYPE. Evaluate a constant-size expression without
  // walking the document or collecting any unrelated nodes.
  const make = (owner: Document, canvas: HTMLCanvasElement) => evaluate.call(owner, 'self::node()', canvas, null, 4, null);
  let verified: boolean | undefined;
  function verify() {
    // Qualify synchronous invalidation and the light-tree removal invariant
    // without mutating the application document or scheduling an observer.
    const sample = doc.implementation.createHTMLDocument();
    const parent = sample.body.appendChild(sample.createElement('div'));
    const canvas = parent.appendChild(sample.createElement('canvas'));
    canvas.width = 4;
    const attribute = sample.createAttribute('height');
    attribute.value = '5';
    const invalidates = (edit: () => void) => {
      const result = make(sample, canvas);
      if (invalid!.call(result)) return false;
      edit();
      return invalid!.call(result) === true;
    };
    return invalidates(() => { canvas.width = 5; }) &&
      invalidates(() => { canvas.width = 5; }) &&
      invalidates(() => canvas.setAttributeNS(null, 'width', '05')) &&
      invalidates(() => canvas.attributes.setNamedItem(attribute)) &&
      invalidates(() => { attribute.value = '6'; }) &&
      invalidates(() => canvas.removeAttribute('width')) &&
      invalidates(() => parent.remove());
  }
  return {
    invalid: invalid as (this: XPathResult) => boolean,
    arm(canvas: HTMLCanvasElement): XPathResult | null {
      try {
        if (Object.getPrototypeOf(canvas) !== canvasPrototype || ownerDocument.call(canvas) !== doc ||
            getRootNode.call(canvas) !== doc || Object.hasOwn(doc, 'evaluate') ||
            Object.getOwnPropertyDescriptor(documentPrototype, 'evaluate')?.value !== evaluate ||
            Object.getOwnPropertyDescriptor(xpathPrototype!, 'invalidIteratorState')?.get !== invalid) return null;
        if (!(verified ??= verify())) return null;
        return make(doc, canvas);
      } catch {
        return null;
      }
    },
  };
}

const canvasXPath = captureCanvasXPath();
const resizeChurnThreshold = 4;
const resizeChurnBackoffPolls = 64;

export interface HostStats {
  draws: number;
  passes: number;
  submits: number;
  chunkSubmits: number;
  copies: number;
  uploadedBytes: number;
  pipelines: number;
  bindGroups: number;
  allocatedBufferBytes: number;
  allocatedTextureBytes: number;
  peakAllocatedBufferBytes: number;
  peakAllocatedTextureBytes: number;
  offscreenDiscardProbes: number;
  offscreenDiscards: number;
  offscreenDiscardIndeterminate: number;
}

interface DrawRunStats {
  physicalDraws: number;
  ordinaryDraws: number;
  fusedDraws: number;
  fusedRuns: number;
  firstInstanceDraws: number;
  twoStageRows: number;
  runStorageBytes: number;
  runFallbacks: number;
  slot0Binds: number;
  slot3Binds: number;
  rangeRepeats: number;
  cleanRangeRepeats: number;
  rangePrefixMisses: number;
}

interface CanvasResizeStats {
  canvasResizeGuardHits: number;
  canvasResizePolls: number;
  canvasResizeFalseInvalidations: number;
  canvasResizeRearms: number;
}

export interface CapturedPixels {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface PreparedHostFactory {
  (canvas: HTMLCanvasElement | OffscreenCanvas, attributes: HostContextAttributes, ownsDevice?: boolean): BrowserHost;
  dispose(): void;
}

interface HostContextAttributes extends DrawRunOptions {
  alpha: boolean;
  depth: boolean;
  stencil?: boolean | undefined;
  premultipliedAlpha?: boolean | undefined;
  preserveDrawingBuffer?: boolean | undefined;
  errors?: string[];
}
interface RetainedSurface {
  producer: OffscreenCanvas;
  destination: ImageBitmapRenderingContext;
}


interface TextureSlice {
  texture: GPUTexture;
  layer: number;
  mipLevel: number;
}

function textureSlice(texture: GPUTexture, layer = 0, mipLevel = 0): TextureSlice {
  return { texture, layer, mipLevel };
}

function copySlice({ texture, layer, mipLevel }: TextureSlice, x = 0, y = 0): GPUTexelCopyTextureInfo {
  return { texture, mipLevel, origin: { x, y, z: layer } };
}

interface Target {
  presentationGroup?: GPUBindGroup;
  color: TextureSlice;
  depth: TextureSlice | null;
  width: number;
  height: number;
  opaque: boolean;
}

interface SampledImage {
  texture: GPUTexture;
  layers: 1 | 6;
  imagesRef: readonly TextureStorage[];
  sources: TextureStorage[];
  versions: (TextureVersion | null | undefined)[];
  writeEpoch: number;
}

interface PreparedVertexLayout {
  points: boolean;
  inputs: number[];
  buffers: GPUVertexBufferLayout[];
  pipelines: PipelineSelection[];
}

function matchesVertexLayout(layout: PreparedVertexLayout, attributes: AttributeSnapshot[], points: boolean): boolean {
  if (layout.points !== points || layout.inputs.length !== attributes.length * 2) return false;
  for (let i = 0; i < attributes.length; i++) {
    const attribute = attributes[i]!;
    if (layout.inputs[2 * i] !== attribute.location || layout.inputs[2 * i + 1] !== attribute.shaderType) return false;
  }
  return true;
}

function prepareVertexLayout(resources: ProgramResources, attributes: AttributeSnapshot[],
  points: boolean): PreparedVertexLayout {
  const previous = resources.lastVertexLayout;
  if (previous && matchesVertexLayout(previous, attributes, points)) return previous;
  for (const layout of resources.vertexLayouts) {
    if (matchesVertexLayout(layout, attributes, points)) return resources.lastVertexLayout = layout;
  }
  const inputs: number[] = [];
  const buffers = attributes.map((attribute): GPUVertexBufferLayout => {
    inputs.push(attribute.location, attribute.shaderType);
    const components = componentCount(attribute.shaderType);
    const format = (components === 1 ? "float32" : `float32x${components}`) as GPUVertexFormat;
    return { arrayStride: components * 4, stepMode: points ? "instance" : "vertex",
      attributes: [{ shaderLocation: attribute.location, offset: 0, format }] };
  });
  const layout: PreparedVertexLayout = { points, inputs, buffers, pipelines: [] };
  resources.vertexLayouts.push(layout);
  return resources.lastVertexLayout = layout;
}

interface GeometryBuffers {
  vertexBuffers: GPUBuffer[];
  indexBuffer: GPUBuffer | null;
}

type VertexStream = Pick<AttributeSnapshot,
  'bufferVersion' | 'location' | 'shaderType' | 'size' | 'type' | 'normalized' | 'stride' | 'offset'>;

type ResidentGeometry = GeometryBuffers & { streams: VertexStream[] } & (
  { kind: 'array'; capacityVertices: number } |
  { kind: 'indexed'; indexVersion: string; indexType: number; vertexCount: number }
);

/** Metadata only. GeometryCache alone owns the packed buffers. */
interface CoveringGeometry {
  streams: VertexStream[];
  vertexBuffers: GPUBuffer[];
  capacityVertices: number;
}

function sameVertexStreams(streams: VertexStream[], attributes: AttributeSnapshot[], layout = false): boolean {
  if (streams.length !== attributes.length) return false;
  for (let i = 0; i < streams.length; i++) {
    const a = streams[i]!, b = attributes[i]!;
    if (a.bufferVersion !== b.bufferVersion || a.shaderType !== b.shaderType || a.size !== b.size ||
        a.type !== b.type || a.normalized !== b.normalized || a.stride !== b.stride || a.offset !== b.offset ||
        (layout && a.location !== b.location)) return false;
  }
  return true;
}

function sameTextureBindings(a: DrawOperation['textures'], b: DrawOperation['textures']): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!, y = b[i]!;
    if (x.dimension !== y.dimension || x.storage !== y.storage ||
        (x.parameters !== y.parameters && samplerKey(x.parameters) !== samplerKey(y.parameters))) return false;
    const xa = x.mipImages ?? x.cubeFaces, ya = y.mipImages ?? y.cubeFaces;
    if (xa !== ya && (!xa || !ya || xa.length !== ya.length || !xa.every((image, j) => image === ya[j]))) return false;
  }
  return true;
}

interface PassDraw {
  anchor: DrawOperation | null;
  fragmentMatchesAnchor: boolean;
  pass: GPURenderPassEncoder;
  target: Target;
  program: LinkedProgram;
  state: RasterState;
  mode: DrawOperation['mode'];
  geometry: ResidentGeometry;
  attributes: AttributeSnapshot[];
  indexOffset: number;
  count: number;
  firstIndex: number;
  first: number;
  vertexCount: number;
  bindings: DrawBindings;
  resources: ProgramResources;
  textures: DrawOperation['textures'] | null;
  textureWriteEpoch: number;
}

interface DrawBindings extends GeometryBuffers {
  pipeline: GPURenderPipeline;
  textureGroup: GPUBindGroup;
  driverGroup: GPUBindGroup;
  indexFormat: GPUIndexFormat;
  stencil: boolean;
}

interface ReadyRun {
  pipeline: GPURenderPipeline; layout: GPUBindGroupLayout; stride: number; fragmentStride: number;
}
type RunPipeline = 'pending' | 'failed' | ReadyRun;

interface RunSeed {
  operation: DrawOperation;
  target: Target;
  pass: GPURenderPassEncoder;
  epoch: number;
  bindings: DrawBindings;
  resources: ProgramResources;
  streak: number;
  twoStage?: boolean;
}
interface PendingRun {
  seed: RunSeed;
  variant: ReadyRun;
  capacity: number;
  data: Uint8Array<ArrayBuffer>;
  fragmentStart: number;
  count: number;
  bulk?: boolean;
  anchor?: DrawOperation;
}

function sameSnapshot(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => sameSnapshot(left[key], right[key]));
}

function sameRunGeometry(a: DrawOperation, b: DrawOperation): boolean {
  if (a.first !== b.first || a.count !== b.count || a.vertexCount !== b.vertexCount) return false;
  const ai = a.indices, bi = b.indices;
  if (ai !== bi && (!ai || !bi || ai.type !== bi.type || ai.offset !== bi.offset ||
      (ai.data !== bi.data && (!ai.bufferVersion || ai.bufferVersion !== bi.bufferVersion)))) return false;
  if (a.attributes === b.attributes) return true;
  return sameVertexStreams(a.attributes, b.attributes, true) && a.attributes.every((attr, i) => {
    const next = b.attributes[i]!;
    return attr.data
      ? !!next.data && (attr.data === next.data || !!attr.bufferVersion)
      : !next.data && sameSnapshot(attr.constant, next.constant);
  });
}

function sameFragment(seed: DrawOperation, next: DrawOperation): boolean {
  const a = seed.fragmentUniforms, b = next.fragmentUniforms;
  if (a.byteLength !== b.byteLength) return false;
  if (next.fragmentUniformUnchanged || !a.byteLength) return true;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

const emptyRunUniforms = new Uint8Array(0);
const runMissLimit = 8;
const initialRunBackoff = 128;
const chunkDrawThreshold = 2048;
const maxRunBackoff = 1024;

interface PipelineSelection {
  layout: PreparedVertexLayout;
  mode: DrawOperation['mode'];
  stripIndexFormat: GPUIndexFormat | undefined;
  colorFormat: GPUTextureFormat;
  depthFormat: GPUTextureFormat | undefined;
  opaque: boolean;
  depthBias: number;
  slope: number;
  clamp: number;
  state: RasterState;
  stencil: boolean;
  pipeline: GPURenderPipeline;
}

// Dynamic pass values (viewport, blend constant, stencil reference, etc.) are applied per draw.
function sameStencilFace(a: StencilFaceState, b: StencilFaceState): boolean {
  return a.func === b.func && a.fail === b.fail && a.depthFail === b.depthFail && a.pass === b.pass;
}

function samePipelineRaster(a: RasterState, b: RasterState): boolean {
  if (a === b) return true;
  return a.depthTest === b.depthTest && a.depthMask === b.depthMask && a.depthFunc === b.depthFunc &&
    a.depthClamp === b.depthClamp && a.blend === b.blend && a.blendSrcRGB === b.blendSrcRGB &&
    a.blendDstRGB === b.blendDstRGB && a.blendSrcAlpha === b.blendSrcAlpha && a.blendDstAlpha === b.blendDstAlpha &&
    a.blendEquationRGB === b.blendEquationRGB && a.blendEquationAlpha === b.blendEquationAlpha &&
    a.cull === b.cull && a.cullFace === b.cullFace && a.frontFace === b.frontFace &&
    a.colorMask[0] === b.colorMask[0] && a.colorMask[1] === b.colorMask[1] &&
    a.colorMask[2] === b.colorMask[2] && a.colorMask[3] === b.colorMask[3];
}

function matchesPipeline(entry: PipelineSelection, state: RasterState, mode: number,
  stripIndexFormat: GPUIndexFormat | undefined, colorFormat: GPUTextureFormat, depthFormat: GPUTextureFormat | undefined,
  opaque: boolean, depthBias: number, slope: number, clamp: number, stencil: boolean): boolean {
  if (entry.mode !== mode || entry.stripIndexFormat !== stripIndexFormat ||
      entry.colorFormat !== colorFormat || entry.depthFormat !== depthFormat || entry.opaque !== opaque ||
      entry.depthBias !== depthBias || entry.slope !== slope || entry.clamp !== clamp || entry.stencil !== stencil ||
      !samePipelineRaster(entry.state, state)) return false;
  if (!stencil || entry.state === state) return true;
  const a = entry.state.stencilFront, b = state.stencilFront;
  return (a.valueMask & 0xff) === (b.valueMask & 0xff) && (a.writeMask & 0xff) === (b.writeMask & 0xff) &&
    sameStencilFace(a, b) && sameStencilFace(entry.state.stencilBack, state.stencilBack);
}

interface ProgramResources {
  layout: GPUPipelineLayout;
  sampledElements: { type: number; samplerBinding: number; textureBinding: number }[];
  groups: [GPUBindGroupLayout, GPUBindGroupLayout, GPUBindGroupLayout];
  fragmentLayout: GPUBindGroupLayout | undefined;
  vertex: GPUShaderModule;
  fragment: GPUShaderModule;
  lastVertexLayout?: PreparedVertexLayout | undefined;
  lastPipeline?: PipelineSelection | undefined;
  vertexLayouts: PreparedVertexLayout[];
}

interface DriverBinding {
  layout: GPUBindGroupLayout;
  size: number;
  near: number;
  far: number;
  dimensions: number;
  pointWidth: number;
  pointHeight: number;
  buffer: GPUBuffer;
  group: GPUBindGroup;
}

interface SampledBinding {
  layout: GPUBindGroupLayout;
  textures: GPUTexture[];
  samplers: GPUSampler[];
  group: GPUBindGroup;
}

interface RetirementBatch {
  id: number;
  buffers: Set<GPUBuffer>;
  textures: Set<GPUTexture>;
}

interface PassBindings {
  // Reset with each pass/layout epoch. Never retain the arena's offset scratch.
  uniformLayout: GPUBindGroupLayout | null;
  uniformGroup: GPUBindGroup | null;
  uniformOffsetCount: number;
  uniformOffset0: number | undefined;
  uniformOffset1: number | undefined;
  fragmentGroup: GPUBindGroup | null;
  fragmentOffset: number | undefined;
  pipeline: GPURenderPipeline | null;
  textureGroup: GPUBindGroup | null;
  driverGroup: GPUBindGroup | null;
  vertexBuffers: GPUBuffer[];
  indexBuffer: GPUBuffer | null;
  indexFormat: GPUIndexFormat | null;
  viewportX: number;
  viewportY: number;
  viewportWidth: number;
  viewportHeight: number;
  near: number;
  far: number;
  blendColor: [number, number, number, number];
  stencilReference: number;
  scissorX: number;
  scissorY: number;
  scissorWidth: number;
  scissorHeight: number;
}

const TEXTURE_USAGE = 0x10 | 0x04 | 0x01 | 0x02;

function textureAllocationBytes(texture: GPUTexture): number {
  let texelsPerLayer = 0;
  for (let level = 0; level < texture.mipLevelCount; level++) {
    texelsPerLayer += Math.max(1, texture.width >> level) * Math.max(1, texture.height >> level);
  }
  return texelsPerLayer * texture.depthOrArrayLayers * (texture.format === 'rgba32float' ? 16 : 4);
}

function aligned(value: number, alignment: number): number {
  return Math.ceil(value / alignment) * alignment;
}

function compareFunction(value: number): GPUCompareFunction {
  const functions: Record<number, GPUCompareFunction> = {
    [GL.NEVER]: "never", [GL.LESS]: "less", [GL.EQUAL]: "equal", [GL.LEQUAL]: "less-equal",
    [GL.GREATER]: "greater", [GL.NOTEQUAL]: "not-equal", [GL.GEQUAL]: "greater-equal",
    [GL.ALWAYS]: "always",
  };
  return functions[value] ?? "always";
}

const stencilOperations: Record<number, GPUStencilOperation> = {
  [GL.KEEP]: 'keep', [GL.ZERO]: 'zero', [GL.REPLACE]: 'replace', [GL.INVERT]: 'invert',
  [GL.INCR]: 'increment-clamp', [GL.DECR]: 'decrement-clamp',
  [GL.INCR_WRAP]: 'increment-wrap', [GL.DECR_WRAP]: 'decrement-wrap',
};

function stencilFace(face: StencilFaceState): GPUStencilFaceState {
  return { compare: compareFunction(face.func), failOp: stencilOperations[face.fail]!,
    depthFailOp: stencilOperations[face.depthFail]!, passOp: stencilOperations[face.pass]! };
}

function targetHasStencil(target: Target): boolean {
  return target.depth?.texture.format === 'stencil8' || target.depth?.texture.format === 'depth24plus-stencil8';
}

const clearStencilFace: GPUStencilFaceState = { compare: 'always', passOp: 'replace' };

function blendFactor(value: number): GPUBlendFactor {
  const factors: Record<number, GPUBlendFactor> = {
    [GL.ZERO]: "zero", [GL.ONE]: "one", [GL.SRC_COLOR]: "src",
    [GL.ONE_MINUS_SRC_COLOR]: "one-minus-src", [GL.SRC_ALPHA]: "src-alpha",
    [GL.ONE_MINUS_SRC_ALPHA]: "one-minus-src-alpha", [GL.DST_ALPHA]: "dst-alpha",
    [GL.ONE_MINUS_DST_ALPHA]: "one-minus-dst-alpha", [GL.DST_COLOR]: "dst",
    [GL.ONE_MINUS_DST_COLOR]: "one-minus-dst", [GL.SRC_ALPHA_SATURATE]: "src-alpha-saturated",
    [GL.CONSTANT_COLOR]: "constant", [GL.ONE_MINUS_CONSTANT_COLOR]: "one-minus-constant",
    [GL.CONSTANT_ALPHA]: "constant", [GL.ONE_MINUS_CONSTANT_ALPHA]: "one-minus-constant",
  };
  return factors[value] ?? "one";
}

function blendComponent(equation: number, source: number, destination: number): GPUBlendComponent {
  if (equation === BLEND_MINMAX.MIN_EXT || equation === BLEND_MINMAX.MAX_EXT) {
    return { operation: equation === BLEND_MINMAX.MIN_EXT ? 'min' : 'max', srcFactor: 'one', dstFactor: 'one' };
  }
  const operation = equation === GL.FUNC_SUBTRACT ? 'subtract'
    : equation === GL.FUNC_REVERSE_SUBTRACT ? 'reverse-subtract' : 'add';
  return { operation, srcFactor: blendFactor(source), dstFactor: blendFactor(destination) };
}

function colorWriteMask(mask: readonly boolean[]): GPUColorWriteFlags {
  return mask.reduce((bits, enabled, index) => bits | (enabled ? 1 << index : 0), 0);
}

// Device listeners outlive individual canvases when a prepared factory shares its device.
function errorListener(errors: string[]) {
  return (event: Event) => { errors.push((event as GPUUncapturedErrorEvent).error.message); };
}

// A rejected queue fence is not proof that submitted work has stopped. Retry
// without a busy loop, or allow definitive device loss to release ownership.
async function waitForRetirement(device: GPUDevice): Promise<void> {
  let finish = false;
  const lost = device.lost.then(() => { finish = true; });
  while (!finish) {
    try {
      await Promise.race([device.queue.onSubmittedWorkDone(), lost]);
      return;
    } catch {
      if (!finish) await Promise.race([new Promise<void>(resolve => setTimeout(resolve, 16)), lost]);
    }
  }
}

const abandonedHosts = new FinalizationRegistry<{
  device: GPUDevice; listener: EventListener; textures: Set<GPUTexture>; buffers: Set<GPUBuffer>; ownsDevice: boolean;
}>(resources => {
  resources.device.removeEventListener('uncapturederror', resources.listener);
  void waitForRetirement(resources.device).then(() => {
    for (const buffer of resources.buffers) buffer.destroy();
    for (const texture of resources.textures) texture.destroy();
    if (resources.ownsDevice) resources.device.destroy();
  });
});

export class BrowserHost implements SemanticHost {
  readonly stats: HostStats & CanvasResizeStats & DrawRunStats = {
    draws: 0, physicalDraws: 0, ordinaryDraws: 0, fusedDraws: 0, fusedRuns: 0, firstInstanceDraws: 0, twoStageRows: 0, runStorageBytes: 0,
    runFallbacks: 0, passes: 0, submits: 0, chunkSubmits: 0, copies: 0, uploadedBytes: 0,
    slot0Binds: 0, slot3Binds: 0, rangeRepeats: 0, cleanRangeRepeats: 0, rangePrefixMisses: 0,
    pipelines: 0, bindGroups: 0, allocatedBufferBytes: 0, allocatedTextureBytes: 0,
    peakAllocatedBufferBytes: 0, peakAllocatedTextureBytes: 0,
    offscreenDiscardProbes: 0, offscreenDiscards: 0, offscreenDiscardIndeterminate: 0,
    canvasResizeGuardHits: 0, canvasResizePolls: 0, canvasResizeFalseInvalidations: 0, canvasResizeRearms: 0,
  };
  readonly environment: Record<string, unknown>;
  readonly limits: GPUSupportedLimits;
  readonly surface: DrawingSurface;
  private readonly completion: QueueCompletion;
  private encoder: GPUCommandEncoder | null = null;
  private readonly chunkDrawThreshold: number;
  private chunkPhysicalDraws = 0;
  private frameHasChunks = false;
  private pass: GPURenderPassEncoder | null = null;
  private passTarget: Target | null = null;
  private lastPassDraw: PassDraw | null = null;
  private pendingRangeFirst = 0;
  private pendingRangeCount = 0;
  readonly drawRunFallbacks: Partial<Record<string, number>> = {};
  private runSeed?: RunSeed | undefined;
  private pendingRun?: PendingRun | undefined;
  private runGeneration = 0;
  private runWindow: boolean;
  private runMisses = 0;
  private runBackoff = 0;
  private nextRunBackoff = initialRunBackoff;
  private submittedDraws = 0;
  private runRequests = 0;
  private runLayoutActive = false;
  private readonly runPipelines = {
    vertex: new WeakMap<GPURenderPipeline, RunPipeline>(),
    both: new WeakMap<GPURenderPipeline, RunPipeline>(),
  };
  private readonly pipelineDescriptors = new WeakMap<GPURenderPipeline, GPURenderPipelineDescriptor>();
  private readonly runStorage: DrawRunStorage;
  private readonly runOptions: DrawRunTestOptions | undefined;
  private readonly runSlots: number;
  private readonly runFragmentSlots: number;
  private readonly runPolicy: DrawRunPolicy;
  private readonly runBulkMinRows: number;
  private readonly runWindowDraws: number;
  private readonly runCutoff: number;
  private readonly passBindings: PassBindings = {
    uniformLayout: null, uniformGroup: null, uniformOffsetCount: 0, uniformOffset0: undefined, uniformOffset1: undefined,
    fragmentGroup: null, fragmentOffset: undefined,
    pipeline: null, textureGroup: null, driverGroup: null, vertexBuffers: [],
    indexBuffer: null, indexFormat: null,
    viewportX: 0, viewportY: 0, viewportWidth: 0, viewportHeight: 0, near: 0, far: 1,
    blendColor: [0, 0, 0, 0], stencilReference: 0,
    scissorX: -1, scissorY: -1, scissorWidth: 0, scissorHeight: 0,
  };
  private defaultTarget: Target | null = null;
  private defaultDirty = false;
  private readonly attachmentViews = new WeakMap<TextureSlice, GPUTextureView>();
  private readonly presentationViews = new WeakMap<GPUTexture, GPUTextureView>();
  private readonly textureCache = new WeakMap<TextureStorage, TextureSlice>();
  // Ordered host operations bracket all changes to canonical image content and backing.
  private textureWriteEpoch = 0;
  private readonly sampledImageCache = new Map<TextureStorage, SampledImage>();
  // Keep the level-zero backing even when a mip-filtered draw assembles a
  // separate full chain. Count the sampled entry and each aliased face owner.
  private readonly directCubeCache = new Map<TextureStorage, SampledImage>();
  private readonly cubeOwners = new WeakMap<GPUTexture, number>();
  private depthCache = new Map<string, TextureSlice>();
  private targetCache = new WeakMap<TextureSlice, Target>();
  private initialized = new WeakSet<TextureSlice>();
  private transientBuffers = new Set<GPUBuffer>();
  private retiredTextures = new Set<GPUTexture>();
  private readonly retiringTextures = new WeakSet<GPUTexture>();
  private readonly retirementBatches = new Set<RetirementBatch>();
  private retirementId = 0;
  private retirementFence?: Promise<void>;
  private retirementFenceId = 0;
  private deviceLost = false;
  private previousIndexVersionOrVertexCount: string | number | undefined;
  private residentGeometry: ResidentGeometry | null = null;
  private coveringGeometry: CoveringGeometry | null = null;
  private readonly geometryCache = new GeometryCache(geometryCacheBytes, geometryCacheEntries,
    buffer => { this.transientBuffers.delete(buffer); },
    // Evicted buffers can still be referenced by the active encoder.
    buffer => { this.transientBuffers.add(buffer); });
  private readonly vertexPrefixes: VertexPrefixPlanner;
  private readonly uniforms: UniformArena;
  private lastSampledGroup?: SampledBinding;
  private readonly sampledGroupCache = new Set<SampledBinding>();
  private readonly sampledByLayout = new WeakMap<GPUBindGroupLayout, Set<SampledBinding>>();
  private readonly sampledViews2D = new WeakMap<GPUTexture, GPUTextureView>();
  private readonly sampledViewsCube = new WeakMap<GPUTexture, GPUTextureView>();
  private readonly sampledTextures: GPUTexture[] = [];
  private readonly sampledSamplers: GPUSampler[] = [];
  private readonly emptyTextureGroups = new WeakMap<GPUBindGroupLayout, GPUBindGroup>();
  private emptyTextureLayout?: GPUBindGroupLayout;
  private readonly filterablePrograms = new WeakMap<LinkedProgram, ProgramResources>();
  private readonly programVariants = new WeakMap<LinkedProgram, Map<string, ProgramResources>>();
  private samplers = new Map<number, GPUSampler>();
  private clearPipelines = new Map<string, GPURenderPipeline>();
  private clearResources?: { module: GPUShaderModule; layout: GPUPipelineLayout; parameters: ClearParameters };
  private textures = new Set<GPUTexture>();
  private buffers = new Set<GPUBuffer>();
  // All ordinary and run pipelines on this host use the identical slot 2 layout.
  private driverLayout?: GPUBindGroupLayout;
  private readonly driverWords = new Uint32Array(new Float32Array(2).buffer);
  private readonly driverFloats = new Float32Array(this.driverWords.buffer);
  private readonly driverCache = new Set<DriverBinding>();
  private driverBytes = 0;
  private lastDriverGroup?: DriverBinding;
  private mipPipelines = new Map<GPUTextureFormat, GPURenderPipeline>();
  private textureCopyPipeline: GPURenderPipeline | null = null;
  private presentationConfigured = false;
  private lastPresentedTexture: GPUTexture | null = null;
  private domDiscardCheckedThisTurn = false;
  private domDiscardResetQueued = false;
  private lastPresentationTime: DocumentTimeline['currentTime'] = null;
  private replayingBeforeResize = false;
  private batchReplayDepth = 0;
  private beforeCanvasResize?: () => void;
  private readonly sizeObserver: MutationObserver | null;
  private readonly sizeGuard = canvasXPath;
  private canvasSizeToken: XPathResult | null = null;
  private drawingSurfaceSize: { width: number; height: number; unclamped: boolean };
  private observingCanvasSize = false;
  private resizeChurn = 0;
  private resizeChurnHits = 0;
  private resizeBackoff = 0;
  private readonly isDomCanvas: boolean;
  private readonly hasFloat32Filterable: boolean;
  private readonly offscreenDiscard: OffscreenDiscard | null;
  private presentationPipeline: GPURenderPipeline | null = null;
  private blackTexture: GPUTexture | null = null;
  private blackCubeTexture: GPUTexture | null = null;
  private disposed = false;
  private runsDiscarded = false;
  private canvasReadback: CanvasReadback | null = null;
  private readonly handleError: (event: Event) => void;

  private constructor(
    readonly canvas: HTMLCanvasElement | OffscreenCanvas,
    readonly device: GPUDevice,
    readonly context: GPUCanvasContext,
    readonly format: GPUTextureFormat,
    adapter: GPUAdapter,
    readonly alpha: boolean,
    readonly hasDepth: boolean,
    readonly hasStencil: boolean,
    private readonly premultipliedAlpha: boolean,
    private readonly retained: RetainedSurface | null,
    private readonly ownsDevice = true,
    readonly errors: string[] = [],
    runPolicy: DrawRunPolicy = 'auto',
    private readonly allowImplicitGradientDrawRuns = false,
    private readonly separateImplicitGradientDrawRuns = false,
  ) {
    this.isDomCanvas = 'ownerDocument' in canvas;
    this.hasFloat32Filterable = device.features.has('float32-filterable');
    this.vertexPrefixes = new VertexPrefixPlanner(geometryCacheBytes, geometryCacheEntries, device.limits.maxBufferSize);
    this.handleError = errorListener(errors);
    this.completion = new QueueCompletion(device.queue);
    this.uniforms = new UniformArena(device,
      size => this.allocateBuffer(size, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST),
      () => { this.stats.bindGroups++; });
    this.offscreenDiscard = !retained && 'transferToImageBitmap' in canvas
      ? OffscreenDiscard.create(device, format, alpha ? 'premultiplied' : 'opaque', this.stats, this.completion) : null;
    this.limits = device.limits;
    this.runOptions = drawRunTesting.get(canvas);
    this.chunkDrawThreshold = chunkDrawTesting.get(canvas) ?? chunkDrawThreshold;
    this.runPolicy = runPolicy === 'ordinary' || this.runOptions?.mode === 'ordinary' ? 'ordinary'
      : this.runOptions?.twoStage ? 'auto-two-stage' : runPolicy;
    this.runWindow = this.runOptions?.mode === 'ready';
    this.runCutoff = Math.max(2, this.runOptions?.cutoff ?? drawRunCutoff);
    // Older core-profile devices expose only the general per-stage limit.
    // An explicitly reported compatibility-stage zero must not use that fallback.
    this.runSlots = Math.min(this.limits.maxStorageBuffersInVertexStage ??
      this.limits.maxStorageBuffersPerShaderStage, this.runOptions?.storageSlots ?? Infinity);
    this.runFragmentSlots = Math.min(this.limits.maxStorageBuffersInFragmentStage ??
      this.limits.maxStorageBuffersPerShaderStage, this.runOptions?.fragmentStorageSlots ?? Infinity);
    this.runBulkMinRows = this.runOptions?.bulkMinRows ?? Infinity;
    this.runWindowDraws = this.runOptions?.windowDraws ?? drawRunWindowDraws;
    this.runStorage = new DrawRunStorage(device, this.runOptions,
      size => this.allocateBuffer(size, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST),
      buffer => this.destroyBuffer(buffer), () => !this.disposed && !this.runsDiscarded,
      buffer => { this.transientBuffers.add(buffer); });
    const dimensionLimit = this.limits.maxTextureDimension2D;
    this.surface = {
      get width() { return Math.max(1, Math.min(canvas.width, dimensionLimit)); },
      get height() { return Math.max(1, Math.min(canvas.height, dimensionLimit)); },
      readSize: () => this.readDrawingSurfaceSize(),
    };
    this.drawingSurfaceSize = this.measureDrawingSurfaceSize();
    this.environment = {
      runPolicy: this.runPolicy,
      allowImplicitGradientDrawRuns, separateImplicitGradientDrawRuns,
      userAgent: navigator.userAgent,
      adapter: { vendor: adapter.info.vendor, architecture: adapter.info.architecture,
        device: adapter.info.device, description: adapter.info.description,
        isFallbackAdapter: adapter.info.isFallbackAdapter },
      features: [...device.features],
      adapterFeatures: [...adapter.features],
      limits: Object.fromEntries(Object.keys(Object.getPrototypeOf(device.limits)).map(
        key => [key, (device.limits as unknown as Record<string, unknown>)[key]],
      )),
      canvasFormat: format,
      coordinateConvention: "GL row zero in offscreen surfaces, flipped on presentation",
    };
    this.sizeObserver = null;
    if (this.isDomCanvas) {
      const domCanvas = canvas as HTMLCanvasElement;
      this.sizeObserver = new MutationObserver(records => this.observeCanvasSize(records));
      this.sizeObserver.observe(domCanvas, { attributes: true, attributeFilter: ['width', 'height'], attributeOldValue: true });
      this.surface.bindResizeBarrier = replay => {
        this.beforeCanvasResize = replay;
        return () => this.pollCanvasSize();
      };
      this.surface.runBatchReplay = consume => {
        this.batchReplayDepth++;
        try { return consume(); } finally { this.batchReplayDepth--; }
      };
    }
    this.configurePresentation();
    device.addEventListener("uncapturederror", this.handleError);
    abandonedHosts.register(this, { device, listener: this.handleError, textures: this.textures,
      buffers: this.buffers, ownsDevice }, this);
    const owner = new WeakRef(this);
    void device.lost.then(() => owner.deref()?.releaseLostRetirements());
  }

  static async create(canvas: HTMLCanvasElement | OffscreenCanvas, attributes: HostContextAttributes): Promise<BrowserHost> {
    const prepared = await BrowserHost.prepare();
    try {
      return prepared(canvas, attributes, true);
    } catch (error) {
      prepared.dispose();
      throw error;
    }
  }

  static async prepare(): Promise<PreparedHostFactory> {
    if (!navigator.gpu) throw new DOMException("WebGPU is unavailable", "NotSupportedError");
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new DOMException("No WebGPU adapter is available", "NotSupportedError");
    const requiredFeatures: GPUFeatureName[] = [];
    if (adapter.features.has('float32-filterable')) requiredFeatures.push('float32-filterable');
    if (adapter.features.has('depth-clip-control')) requiredFeatures.push('depth-clip-control');
    const device = await adapter.requestDevice({ requiredFeatures });
    const format = navigator.gpu.getPreferredCanvasFormat();
    const surfaces = new WeakMap<HTMLCanvasElement | OffscreenCanvas, { context: GPUCanvasContext; retained: RetainedSurface | null }>();
    const factory: PreparedHostFactory = (canvas, attributes, ownsDevice = false) => {
      let surface = surfaces.get(canvas);
      if (!surface) {
        let retained: RetainedSurface | null = null;
        if (attributes.preserveDrawingBuffer) {
          const destination = canvas.getContext('bitmaprenderer', { alpha: attributes.alpha });
          if (!destination) throw new DOMException("Canvas is already bound to another context", "InvalidStateError");
          retained = { producer: new OffscreenCanvas(1, 1), destination };
        }
        const context = (retained?.producer ?? canvas).getContext("webgpu");
        if (!context) throw new DOMException("Canvas is already bound to another context", "InvalidStateError");
        surface = { context, retained };
        surfaces.set(canvas, surface);
      }
      const presentationFormat = attributes.alpha && attributes.premultipliedAlpha === false ? "rgba16float" : format;
      return new BrowserHost(canvas, device, surface.context, presentationFormat, adapter, attributes.alpha, attributes.depth,
        attributes.stencil ?? false, attributes.premultipliedAlpha ?? true, surface.retained, ownsDevice, attributes.errors,
        attributes.runPolicy, attributes.allowImplicitGradientDrawRuns === true, attributes.separateImplicitGradientDrawRuns === true);
    };
    factory.dispose = () => device.destroy();
    return factory;
  }

  private getEncoder(): GPUCommandEncoder {
    this.encoder ??= this.device.createCommandEncoder({ label: "Refral ordered GL work" });
    return this.encoder;
  }

  private createTexture(width: number, height: number, format: GPUTextureFormat, layers = 1, mipLevelCount = 1): GPUTexture {
    const texture = this.device.createTexture({
      size: { width: Math.max(1, width), height: Math.max(1, height), depthOrArrayLayers: layers }, format, mipLevelCount,
      viewFormats: format === 'rgba8unorm-srgb' ? ['rgba8unorm'] : [],
      usage: format === "rgba8unorm" || format === 'rgba8unorm-srgb' || format === "rgba32float" ? TEXTURE_USAGE : GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.textures.add(texture);
    this.stats.allocatedTextureBytes += textureAllocationBytes(texture);
    this.stats.peakAllocatedTextureBytes = Math.max(this.stats.peakAllocatedTextureBytes,
      this.stats.allocatedTextureBytes);
    return texture;
  }

  private allocateBuffer(size: number, usage: GPUBufferUsageFlags): GPUBuffer {
    const buffer = this.device.createBuffer({ size, usage });
    this.buffers.add(buffer);
    this.stats.allocatedBufferBytes += buffer.size;
    this.stats.peakAllocatedBufferBytes = Math.max(this.stats.peakAllocatedBufferBytes,
      this.stats.allocatedBufferBytes);
    return buffer;
  }

  private destroyBuffer(buffer: GPUBuffer): void {
    if (!this.buffers.delete(buffer)) return;
    this.runStorage.released(buffer);
    this.stats.allocatedBufferBytes -= buffer.size;
    buffer.destroy();
  }

  private createBuffer(data: Uint8Array, usage: GPUBufferUsageFlags, _transient = false): GPUBuffer {
    const buffer = this.allocateBuffer(Math.max(4, aligned(data.byteLength, 4)), usage | GPUBufferUsage.COPY_DST);
    this.writeBuffer(buffer, data);
    this.transientBuffers.add(buffer);
    return buffer;
  }

  private writeBuffer(buffer: GPUBuffer, data: Uint8Array): void {
    if (!data.byteLength) return;
    if (data.byteLength % 4 === 0) {
      // WebGPU copies the input bytes before writeBuffer returns.
      this.device.queue.writeBuffer(buffer, 0, data);
    } else {
      const bytes = new Uint8Array(aligned(data.byteLength, 4));
      bytes.set(data);
      this.device.queue.writeBuffer(buffer, 0, bytes);
    }
    this.completion.markIssued();
    this.stats.uploadedBytes += data.byteLength;
  }

  private uploadTexture(slice: TextureSlice, data: Uint8Array, width: number, height: number,
    x = 0, y = 0): void {
    if (!width || !height) return;
    this.textureWriteEpoch++;
    this.endPass();
    const rowBytes = width * (slice.texture.format === "rgba32float" ? 16 : 4);
    const bytesPerRow = aligned(rowBytes, 256);
    const staging = new Uint8Array(bytesPerRow * height);
    for (let row = 0; row < height; row++) {
      staging.set(data.subarray(row * rowBytes, (row + 1) * rowBytes), row * bytesPerRow);
    }
    const buffer = this.createBuffer(staging, GPUBufferUsage.COPY_SRC, true);
    this.getEncoder().copyBufferToTexture({ buffer, bytesPerRow },
      copySlice(slice, x, y), { width, height });
    this.stats.copies++;
    this.initialized.add(slice);
  }

  private copyTexture(source: TextureSlice, destination: TextureSlice, width: number, height: number): void {
    this.endPass();
    this.getEncoder().copyTextureToTexture(copySlice(source), copySlice(destination),
      { width, height, depthOrArrayLayers: 1 });
    this.stats.copies++;
  }

  private materializeTexture(storage: TextureStorage): TextureSlice {
    const cached = this.textureCache.get(storage);
    if (cached) return cached;
    this.textureWriteEpoch++;
    const slice = textureSlice(this.createTexture(storage.width, storage.height, storage.texelFormat ?? "rgba8unorm"));
    this.textureCache.set(storage, slice);
    if (storage.parent) {
      const parent = this.materializeTexture(storage.parent);
      this.copyTexture(parent, slice, storage.width, storage.height);
      this.initialized.add(slice);
    }
    if (storage.mipSource) this.downsampleTexture(this.materializeTexture(storage.mipSource), slice);
    if (storage.data) this.uploadTexture(slice, storage.data, storage.width, storage.height);
    if (storage.update) {
      const update = storage.update;
      this.uploadTexture(slice, update.data, update.width, update.height, update.x, update.y);
    }
    if (storage.copy && storage.width && storage.height) {
      this.copyFramebufferTexture(storage.copy, slice, !!storage.parent);
    }
    return slice;
  }

  private copyFramebufferTexture(copy: TextureCopy, destination: TextureSlice, preserve: boolean): void {
    const sourceX = Math.max(0, copy.sourceX);
    const sourceY = Math.max(0, copy.sourceY);
    const width = Math.min(copy.source.width, copy.sourceX + copy.width) - sourceX;
    const height = Math.min(copy.source.height, copy.sourceY + copy.height) - sourceY;
    const intersects = width > 0 && height > 0;
    const opaque = copy.format === GL.RGB || copy.format === GL.LUMINANCE;
    if (preserve && !intersects) return;
    this.textureWriteEpoch++;
    const source = intersects ? this.resolveTarget(copy.source) : null;
    if (source && !this.initialized.has(source.color)) this.beginPass({ ...source, depth: null });
    this.endPass();
    const pass = this.getEncoder().beginRenderPass({ colorAttachments: [{
      view: this.attachmentView(destination), loadOp: preserve && this.initialized.has(destination) ? 'load' : 'clear', storeOp: 'store',
      clearValue: { r: 0, g: 0, b: 0, a: opaque ? 1 : 0 },
    }] });
    if (source) {
      const pipeline = this.framebufferCopyPipeline();
      const x = copy.x + sourceX - copy.sourceX;
      const y = copy.y + sourceY - copy.sourceY;
      const parameters = new Int32Array([sourceX - x, sourceY - y, copy.format, copy.type]);
      const buffer = this.createBuffer(new Uint8Array(parameters.buffer), GPUBufferUsage.UNIFORM, true);
      const group = this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: this.attachmentView(source.color) }, { binding: 1, resource: { buffer } },
      ] });
      pass.setPipeline(pipeline);
      pass.setScissorRect(x, y, width, height);
      pass.setBindGroup(0, group);
      pass.draw(3);
      this.stats.bindGroups++;
      this.stats.copies++;
    }
    pass.end();
    this.stats.passes++;
    this.initialized.add(destination);
  }

  private framebufferCopyPipeline(): GPURenderPipeline {
    if (this.textureCopyPipeline) return this.textureCopyPipeline;
    const module = this.device.createShaderModule({ code: `
      @group(0) @binding(0) var source: texture_2d<f32>;
      @group(0) @binding(1) var<uniform> parameters: vec4i;
      @vertex fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
        let points = array<vec2f, 3>(vec2f(-1,-1), vec2f(3,-1), vec2f(-1,3));
        return vec4f(points[index], 0, 1);
      }
      @fragment fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
        let pixel = textureLoad(source, vec2i(position.xy) + parameters.xy, 0);
        var color = pixel;
        switch parameters.z {
          case ${GL.RGB}: { color = vec4f(pixel.rgb, 1); }
          case ${GL.ALPHA}: { color = vec4f(0, 0, 0, pixel.a); }
          case ${GL.LUMINANCE}: { color = vec4f(pixel.rrr, 1); }
          case ${GL.LUMINANCE_ALPHA}: { color = vec4f(pixel.rrr, pixel.a); }
          default: {}
        }
        switch parameters.w {
          case ${GL.UNSIGNED_SHORT_5_6_5}: { let scale = vec4f(31, 63, 31, 1); return round(color * scale) / scale; }
          case ${GL.UNSIGNED_SHORT_4_4_4_4}: { return round(color * 15) / 15; }
          case ${GL.UNSIGNED_SHORT_5_5_5_1}: { let scale = vec4f(31, 31, 31, 1); return round(color * scale) / scale; }
          default: { return color; }
        }
      }` });
    this.textureCopyPipeline = this.device.createRenderPipeline({ layout: 'auto',
      vertex: { module, entryPoint: 'vertex' }, fragment: { module, entryPoint: 'fragment', targets: [{ format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list' },
    });
    this.stats.pipelines++;
    return this.textureCopyPipeline;
  }

  private downsampleTexture(source: TextureSlice, destination: TextureSlice): void {
    this.textureWriteEpoch++;
    this.endPass();
    const format = destination.texture.format;
    let pipeline = this.mipPipelines.get(format);
    if (!pipeline) {
      const module = this.device.createShaderModule({ code: `
        @group(0) @binding(0) var source : texture_2d<f32>;
        @vertex fn vertex(@builtin(vertex_index) index : u32) -> @builtin(position) vec4f {
          let points = array<vec2f, 3>(vec2f(-1,-1), vec2f(3,-1), vec2f(-1,3));
          return vec4f(points[index], 0, 1);
        }
        @fragment fn fragment(@builtin(position) position : vec4f) -> @location(0) vec4f {
          let origin = vec2i(position.xy) * 2;
          let limit = vec2i(textureDimensions(source)) - vec2i(1);
          return (textureLoad(source, origin, 0)
            + textureLoad(source, min(origin + vec2i(1,0), limit), 0)
            + textureLoad(source, min(origin + vec2i(0,1), limit), 0)
            + textureLoad(source, min(origin + vec2i(1,1), limit), 0)) * 0.25;
        }` });
      const sourceLayout = this.device.createBindGroupLayout({ entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
      ] });
      pipeline = this.device.createRenderPipeline({ layout: this.device.createPipelineLayout({ bindGroupLayouts: [sourceLayout] }),
        vertex: { module, entryPoint: 'vertex' },
        fragment: { module, entryPoint: 'fragment', targets: [{ format }] },
      });
      this.mipPipelines.set(format, pipeline);
      this.stats.pipelines++;
    }
    const group = this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: this.attachmentView(source) }],
    });
    const pass = this.getEncoder().beginRenderPass({ colorAttachments: [{
      view: this.attachmentView(destination), loadOp: 'clear', storeOp: 'store',
    }] });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.draw(3);
    pass.end();
    this.initialized.add(destination);
    this.stats.bindGroups++;
    this.stats.passes++;
  }

  private materializeSampledImages(images: readonly TextureStorage[], layers: 1 | 6): GPUTexture {
    const first = images[0];
    const levels = images.length / layers;
    if (!first?.width || !first.height || !Number.isInteger(levels)
      || (layers === 6 && first.width !== first.height)) {
      throw new Error('Invalid sampled texture image chain.');
    }
    const format = first.texelFormat ?? 'rgba8unorm';
    const direct = layers === 6 && levels === 1 && (format === 'rgba8unorm' || format === 'rgba8unorm-srgb');
    const cache = direct ? this.directCubeCache : this.sampledImageCache;
    let cached = cache.get(first);
    if (cached && cached.layers === layers && cached.texture.mipLevelCount === levels &&
        cached.texture.width === first.width && cached.texture.height === first.height && cached.texture.format === format) {
      if (cached.imagesRef === images && cached.writeEpoch === this.textureWriteEpoch) return cached.texture;
    } else {
      if (cached) this.dropSampledImage(cached, direct);
      cached = { texture: this.createTexture(first.width, first.height, format, layers, levels),
        layers, imagesRef: images, sources: [], versions: [], writeEpoch: -1 };
      cache.set(first, cached);
    }

    const { texture, sources, versions } = cached;
    for (let index = 0; index < images.length; index++) {
      const image = images[index]!;
      if (image === sources[index] && image.reference === versions[index]) continue;
      const mipLevel = Math.floor(index / layers);
      const layer = index % layers;
      if (image.width !== Math.max(1, first.width >> mipLevel) ||
          image.height !== Math.max(1, first.height >> mipLevel) || (image.texelFormat ?? 'rgba8unorm') !== format) {
        throw new Error('Invalid sampled texture image dimensions or format.');
      }
      const source = this.materializeTexture(image);
      if (source.texture !== texture || source.layer !== layer || source.mipLevel !== mipLevel) {
        // A copy is ordered between the producer and its next reader. A face
        // already rendered in place needs neither a copy nor a pass boundary.
        const destination = textureSlice(texture, layer, mipLevel);
        this.copyTexture(source, destination, image.width, image.height);
        if (direct) {
          this.cubeOwners.set(texture, (this.cubeOwners.get(texture) ?? 1) + 1);
          this.textureCache.set(image, destination);
          if (this.initialized.has(source)) this.initialized.add(destination);
          this.releaseImageTexture(source.texture);
        }
      }
      sources[index] = image;
      versions[index] = image.reference;
    }
    cached.imagesRef = images;
    cached.writeEpoch = this.textureWriteEpoch;
    return texture;
  }

  private measureDrawingSurfaceSize() {
    const { width: rawWidth, height: rawHeight } = this.canvas;
    const limit = this.limits.maxTextureDimension2D;
    const width = Math.max(1, Math.min(rawWidth, limit)), height = Math.max(1, Math.min(rawHeight, limit));
    const cached = this.drawingSurfaceSize;
    const unclamped = width === rawWidth && height === rawHeight;
    return cached?.width === width && cached.height === height && cached.unclamped === unclamped
      ? cached : { width, height, unclamped };
  }

  private readDrawingSurfaceSize() {
    if (!this.sizeObserver || this.observingCanvasSize || this.disposed) return this.measureDrawingSurfaceSize();
    this.pollCanvasSize();
    return this.drawingSurfaceSize;
  }

  private pollCanvasSize(): void {
    if (this.disposed) return;
    const token = this.canvasSizeToken;
    if (this.observingCanvasSize || this.batchReplayDepth) {
      this.canvasSizeToken = null;
      // An outer observation owns the record stream while it replays draws
      // against the old attachments. Its final poll or the next boundary will
      // see mutations made in that replay.
      if (this.observingCanvasSize) return;
    } else if (token && !this.sizeGuard!.invalid.call(token)) {
      this.stats.canvasResizeGuardHits++;
      return;
    }
    this.canvasSizeToken = null;
    this.stats.canvasResizePolls++;
    this.observeCanvasSize(this.sizeObserver!.takeRecords(), token !== null && !this.batchReplayDepth);
  }

  private observeCanvasSize(records: MutationRecord[], invalidated = false): void {
    this.canvasSizeToken = null;
    if (this.disposed) return;
    this.observingCanvasSize = true;
    try {
      const canvas = this.canvas as HTMLCanvasElement;
      if (records.length) {
        this.resizeChurn = 0;
        this.applyCanvasSizeRecords(canvas, records);
      } else if (invalidated) {
        this.stats.canvasResizeFalseInvalidations++;
        const hits = this.stats.canvasResizeGuardHits;
        if (hits !== this.resizeChurnHits) {
          this.resizeChurnHits = hits;
          this.resizeChurn = 0;
        }
        if (++this.resizeChurn === resizeChurnThreshold) {
          this.resizeChurn = 0;
          this.resizeBackoff = resizeChurnBackoffPolls;
        }
      }
      if (this.disposed || this.batchReplayDepth) return;
      if (this.resizeBackoff) {
        this.resizeBackoff--;
        return;
      }
      if (!this.sizeGuard) return;
      const candidate = this.sizeGuard.arm(canvas);
      if (!candidate) return;
      this.stats.canvasResizeRearms++;
      // Arm before checking for records created while handling the first
      // drain. Do not publish if the queue or the document became dirty.
      this.stats.canvasResizePolls++;
      const pending = this.sizeObserver!.takeRecords();
      if (pending.length) {
        this.resizeChurn = 0;
        this.applyCanvasSizeRecords(canvas, pending);
      } else if (!this.disposed && !this.sizeGuard!.invalid.call(candidate)) {
        this.canvasSizeToken = candidate;
      }
    } finally {
      if (!this.disposed) this.drawingSurfaceSize = this.measureDrawingSurfaceSize();
      this.observingCanvasSize = false;
    }
  }

  private applyCanvasSizeRecords(canvas: HTMLCanvasElement, records: MutationRecord[]): void {
    this.domDiscardCheckedThisTurn = false;
    if (this.beforeCanvasResize) {
      // The assignment can replace the public texture in this frame. Earlier queued draws
      // still use the canonical attachments that were current before the assignment.
      const previous = this.replayingBeforeResize;
      this.replayingBeforeResize = previous || this.lastPresentationTime === canvas.ownerDocument.timeline.currentTime;
      try { this.beforeCanvasResize(); } finally { this.replayingBeforeResize = previous; }
    }
    // FIFO replay may have just appended to this pass. Do not poll or resolve
    // again while draining the prefix against the old attachments.
    this.flushDrawRun('resize');
    this.domDiscardCheckedThisTurn = false;
    if (!this.defaultTarget) return;
    let parser: HTMLCanvasElement | undefined;
    const resized = records.some(({ attributeName, oldValue }) => {
      const dimension = attributeName === 'width' ? 'width' : 'height';
      if (oldValue === canvas.getAttribute(dimension)) return false;
      // Use HTML's own parsing and dimension limits for absent or noncanonical attribute values.
      parser ??= canvas.ownerDocument.createElement('canvas');
      if (oldValue === null) parser.removeAttribute(dimension);
      else parser.setAttribute(dimension, oldValue);
      return parser[dimension] !== canvas[dimension];
    });
    if (resized) {
      this.resetDefaultDrawingBuffer();
      return;
    }
    // Replacing the public bitmap at equal dimensions can change its WebGPU texture in the
    // same frame. Republish the canonical attachments before the next GL use or compositor.
    if (this.retained || (this.lastPresentedTexture && (this.lastPresentationTime === canvas.ownerDocument.timeline.currentTime
        || !canvas.isConnected || !canvas.checkVisibility({ visibilityProperty: true })))) {
      this.beginPass(this.defaultTarget);
      this.defaultDirty = true;
      this.submitEncoded();
    }
  }

  private checkDomDiscard(canvas: HTMLCanvasElement): void {
    if (!this.lastPresentedTexture || this.domDiscardCheckedThisTurn ||
        this.replayingBeforeResize || !this.defaultTarget ||
        !(this.observingCanvasSize ? this.measureDrawingSurfaceSize() : this.drawingSurfaceSize).unclamped) return;
    this.domDiscardCheckedThisTurn = true;
    if (!this.domDiscardResetQueued) {
      this.domDiscardResetQueued = true;
      queueMicrotask(() => {
        this.domDiscardCheckedThisTurn = false;
        this.domDiscardResetQueued = false;
      });
    }
    if (canvas.isConnected && canvas.checkVisibility({ visibilityProperty: true }) &&
        this.context.getCurrentTexture() !== this.lastPresentedTexture) this.resetDefaultDrawingBuffer();
  }

  private resolveTarget(snapshot: TargetSnapshot, surfaceObserved = false): Target {
    if (snapshot.isDefault) {
      const canvas = this.canvas as HTMLCanvasElement;
      if (!surfaceObserved && this.sizeObserver && this.batchReplayDepth === 0 && !this.replayingBeforeResize) {
        this.pollCanvasSize();
      }
      if (this.offscreenDiscard && this.defaultTarget?.width === snapshot.width &&
          this.defaultTarget.height === snapshot.height && this.offscreenDiscard.discarded()) {
        this.resetDefaultDrawingBuffer();
      }
      this.checkDomDiscard(canvas);
      if (!this.defaultTarget || this.defaultTarget.width !== snapshot.width ||
          this.defaultTarget.height !== snapshot.height) {
        this.endPass();
        this.offscreenDiscard?.forget();
        if (this.defaultTarget) {
          this.textureWriteEpoch++;
          this.retireTexture(this.defaultTarget.color.texture);
          if (this.defaultTarget.depth) this.retireTexture(this.defaultTarget.depth.texture);
        }
        const depthFormat = this.hasStencil ? (this.hasDepth ? "depth24plus-stencil8" : "stencil8") : "depth24plus";
        this.defaultTarget = {
          color: textureSlice(this.createTexture(snapshot.width, snapshot.height, "rgba8unorm")),
          depth: this.hasDepth || this.hasStencil ? textureSlice(this.createTexture(snapshot.width, snapshot.height, depthFormat)) : null,
          width: snapshot.width, height: snapshot.height,
          opaque: !this.alpha,
        };
      }
      return this.defaultTarget;
    }
    const color = this.materializeTexture(snapshot.color!);
    let depth: TextureSlice | null = null;
    if (snapshot.depth) {
      const key = `${snapshot.depth.id}:${snapshot.depthGeneration}`;
      depth = this.depthCache.get(key) ?? null;
      if (!depth) {
        const format = snapshot.depthFormat === GL.DEPTH_STENCIL ? "depth24plus-stencil8"
          : snapshot.depthFormat === GL.STENCIL_INDEX8 ? "stencil8" : "depth24plus";
        depth = textureSlice(this.createTexture(snapshot.width, snapshot.height, format));
        this.depthCache.set(key, depth);
      }
    }
    let target = this.targetCache.get(color);
    if (!target || target.depth !== depth) {
      target = { color, depth, width: snapshot.width, height: snapshot.height,
        opaque: snapshot.colorOpaque ?? !!snapshot.color!.opaque };
      this.targetCache.set(color, target);
    }
    return target;
  }

  private attachmentView(slice: TextureSlice): GPUTextureView {
    let view = this.attachmentViews.get(slice);
    if (!view) {
      const { texture, layer, mipLevel } = slice;
      view = texture.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1,
        baseMipLevel: mipLevel, mipLevelCount: 1 });
      this.attachmentViews.set(slice, view);
    }
    return view;
  }

  private beginPass(target: Target, color?: GPUColor, depth?: number, stencil?: number): GPURenderPassEncoder {
    if (this.pass && this.passTarget === target) return this.pass;
    this.endPass();
    const initialized = this.initialized.has(target.color);
    if (!initialized && target !== this.defaultTarget) this.textureWriteEpoch++;
    const descriptor: GPURenderPassDescriptor = {
      colorAttachments: [{ view: this.attachmentView(target.color),
        loadOp: initialized && !color ? "load" : "clear",
        storeOp: "store", clearValue: color ?? { r: 0, g: 0, b: 0, a: target.opaque ? 1 : 0 } }],
    };
    if (target.depth) {
      const format = target.depth.texture.format;
      const loadOp = this.initialized.has(target.depth) ? "load" : "clear";
      descriptor.depthStencilAttachment = {
        view: this.attachmentView(target.depth),
        ...(format !== "stencil8" ? { depthLoadOp: depth === undefined ? loadOp : "clear", depthStoreOp: "store", depthClearValue: depth ?? 1 } as const : {}),
        ...(format !== "depth24plus" ? { stencilLoadOp: stencil === undefined ? loadOp : "clear", stencilStoreOp: "store", stencilClearValue: stencil ?? 0 } as const : {}),
      };
      this.initialized.add(target.depth);
    }
    this.initialized.add(target.color);
    this.pass = this.getEncoder().beginRenderPass(descriptor);
    this.passTarget = target;
    this.resetPassBindings(target);
    this.stats.passes++;
    return this.pass;
  }

  private endPass(): void {
    this.flushDrawRun('pass');
    this.lastPassDraw = null;
    if (!this.pass) return;
    this.pass.end();
    this.pass = null;
    this.passTarget = null;
    this.runLayoutActive = false;
  }

  private resetPassBindings(target?: Target): void {
    this.lastPassDraw = null;
    const bindings = this.passBindings;
    bindings.uniformGroup = bindings.uniformLayout = null;
    bindings.fragmentGroup = null;
    bindings.pipeline = bindings.textureGroup = bindings.driverGroup = null;
    bindings.vertexBuffers.length = 0;
    bindings.indexBuffer = bindings.indexFormat = null;
    bindings.viewportX = bindings.viewportY = bindings.near = 0;
    bindings.viewportWidth = bindings.scissorWidth = target?.width ?? 0;
    bindings.viewportHeight = bindings.scissorHeight = target?.height ?? 0;
    bindings.far = 1;
    bindings.blendColor.fill(0);
    bindings.stencilReference = bindings.scissorX = bindings.scissorY = 0;
  }

  replaceStorage(previous: TextureStorage | null, next: TextureStorage): void {
    this.flushDrawRun('texture');
    this.lastPassDraw = null;
    this.textureWriteEpoch++;
    const backing = previous && this.textureCache.get(previous);
    const updateInPlace = backing && this.cubeOwners.has(backing.texture) && next.parent === previous;
    if (updateInPlace) {
      // Same logical image, new content version. Use the encoder so uploads
      // and copies cannot overtake work sampling or rendering this slice.
      this.textureCache.delete(previous!);
      this.textureCache.set(next, backing);
      if (next.update) {
        const { data, width, height, x, y } = next.update;
        this.uploadTexture(backing, data, width, height, x, y);
      }
      if (next.copy) this.copyFramebufferTexture(next.copy, backing, true);
    }
    if (next.mipSource) {
      this.materializeTexture(next);
      delete next.mipSource;
    }
    if (next.parent || next.copy) {
      if (!updateInPlace) this.materializeTexture(next);
      // The new GPU image now owns the content dependency through the encoded copy.
      // Drop the CPU history so repeated sub-image uploads have bounded metadata.
      delete next.parent;
      delete next.update;
      delete next.copy;
    }
    if (previous) {
      for (const cache of [this.directCubeCache, this.sampledImageCache]) {
        for (const [first, sampled] of cache) {
          const index = sampled.sources.indexOf(previous);
          if (index === -1) continue;
          if (!updateInPlace && cache === this.directCubeCache) {
            cache.delete(first);
            this.dropSampledImage(sampled, true);
          } else {
            // A separately assembled chain can refresh just the changed
            // image. In-place edits also keep the promoted cube intact.
            sampled.sources[index] = next;
            sampled.versions[index] = null;
          }
        }
        const first = cache.get(previous);
        if (first) {
          cache.delete(previous);
          cache.set(next, first);
        }
      }
      this.retireCanonicalTexture(previous);
    }
  }

  retireStorage(storage: TextureStorage): void {
    this.flushDrawRun('texture-retire');
    this.lastPassDraw = null;
    this.textureWriteEpoch++;
    for (const cache of [this.directCubeCache, this.sampledImageCache]) {
      for (const [first, sampled] of cache) {
        if (sampled.sources.includes(storage)) {
          cache.delete(first);
          this.dropSampledImage(sampled, cache === this.directCubeCache);
        }
      }
    }
    this.retireCanonicalTexture(storage);
  }

  private retireCanonicalTexture(storage: TextureStorage): void {
    const slice = this.textureCache.get(storage);
    if (!slice) return;
    this.textureCache.delete(storage);
    if (this.passTarget?.color === slice) this.endPass();
    this.releaseImageTexture(slice.texture);
  }

  private dropSampledImage({ texture }: SampledImage, direct: boolean): void {
    if (direct) this.forgetSampledTexture(texture);
    this.releaseImageTexture(texture);
  }

  private releaseImageTexture(texture: GPUTexture): void {
    const owners = this.cubeOwners.get(texture);
    if (owners !== undefined && owners > 1) {
      this.cubeOwners.set(texture, owners - 1);
    } else {
      this.cubeOwners.delete(texture);
      this.retireTexture(texture);
    }
  }

  retireDepth(id: number, generation: number): void {
    this.flushDrawRun('depth-retire');
    const key = `${id}:${generation}`;
    const slice = this.depthCache.get(key);
    if (slice) {
      this.lastPassDraw = null;
      this.textureWriteEpoch++;
      this.depthCache.delete(key);
      this.retireTexture(slice.texture);
    }
  }

  private programResources(program: LinkedProgram, textures: DrawOperation['textures']): ProgramResources {
    if (this.hasFloat32Filterable) {
      let resources = this.filterablePrograms.get(program);
      if (!resources) {
        resources = this.createProgramResources(program, '');
        this.filterablePrograms.set(program, resources);
      }
      return resources;
    }
    const key = textures.map(binding =>
      (binding.storage ?? binding.mipImages?.[0] ?? binding.cubeFaces?.[0])?.texelFormat === 'rgba32float' ? '1' : '0').join('');
    let variants = this.programVariants.get(program);
    if (!variants) { variants = new Map(); this.programVariants.set(program, variants); }
    let resources = variants.get(key);
    if (resources) return resources;
    resources = this.createProgramResources(program, key);
    variants.set(key, resources);
    return resources;
  }

  private createProgramResources(program: LinkedProgram, unfilterableFloatSlots: string): ProgramResources {
    const split = program.fragmentUniformBufferSize > 0 && this.limits.maxBindGroups >= 4 &&
      !this.runOptions?.combinedUniforms && splitFragmentUniforms(program.vertexWGSL, program.fragmentWGSL);
    const fragmentLayout = split ? this.device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: {
        type: 'uniform', hasDynamicOffset: true, minBindingSize: program.fragmentUniformBufferSize,
      } },
    ] }) : undefined;
    const uniformLayout = this.device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: "uniform", hasDynamicOffset: true } },
      ...(program.fragmentUniformBufferSize === 0 || split ? [] : [{ binding: 1, visibility: GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform' as const, hasDynamicOffset: true } }]),
    ] });
    const textureEntries: GPUBindGroupLayoutEntry[] = [];
    const sampledElements = program.samplers.flatMap(sampler => Array.from({ length: sampler.size }, (_, i) => ({
      type: sampler.type, samplerBinding: sampler.samplerBinding + i * 2, textureBinding: sampler.textureBinding + i * 2,
    })));
    for (const [index, sampler] of sampledElements.entries()) {
      const unfilterable = unfilterableFloatSlots[index] === '1';
      textureEntries.push({ binding: sampler.samplerBinding,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, sampler: { type: unfilterable ? "non-filtering" : "filtering" } });
      textureEntries.push({ binding: sampler.textureBinding,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        texture: { sampleType: unfilterable ? "unfilterable-float" : "float", viewDimension: sampler.type === GL.SAMPLER_CUBE ? 'cube' : '2d' } });
    }
    const textureLayout = textureEntries.length ? this.device.createBindGroupLayout({ entries: textureEntries })
      : this.emptyTextureLayout ??= this.device.createBindGroupLayout({ entries: [] });
    const driverLayout = this.driverLayout ??= this.device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: "uniform", minBindingSize: 32 } },
    ] });
    const groups: [GPUBindGroupLayout, GPUBindGroupLayout, GPUBindGroupLayout] =
      [uniformLayout, textureLayout, driverLayout];
    return { groups, sampledElements, fragmentLayout, layout: this.device.createPipelineLayout({
      bindGroupLayouts: fragmentLayout ? [...groups, fragmentLayout] : groups,
    }),
      vertex: this.device.createShaderModule({ code: program.vertexWGSL }),
      fragment: this.device.createShaderModule({ code: split || program.fragmentWGSL }),
      vertexLayouts: [] };
  }

  private vertexBuffer(attribute: AttributeSnapshot, vertices: number,
    gather: DrawOperation['indices'], prefix?: VertexPrefix): GPUBuffer {
    const components = prefix?.components ?? componentCount(attribute.shaderType);
    vertices = prefix?.vertices ?? vertices;
    const { type, normalized, size, stride, offset, data, bufferVersion } = attribute;
    if (bufferVersion && !gather) {
      const cached = this.geometryCache.get(bufferVersion, type, vertices, components, size, stride, offset, normalized);
      if (cached) return cached;
    }
    const width = components * Float32Array.BYTES_PER_ELEMENT;
    const end = offset + vertices * width;
    const packed = data && !gather && littleEndian && type === GL.FLOAT && !normalized && size === components
      && (!stride || stride === width) && vertices > 0 && offset >= 0 && offset % 4 === 0 && end <= data.byteLength
      ? data.subarray(offset, end)
      : this.packVertexData(attribute, vertices, components, gather);
    const buffer = this.createBuffer(packed, GPUBufferUsage.VERTEX);
    if (bufferVersion && !gather) this.geometryCache.use(bufferVersion, buffer, type, vertices, components, size, stride, offset, normalized);
    return buffer;
  }

  private drawGeometry(operation: DrawOperation, points: boolean, wideIndices: boolean,
    needsIndexExpansion: boolean): GeometryBuffers {
    const { indices, attributes, vertexCount } = operation;
    const ordinary = !points && !wideIndices && !needsIndexExpansion;
    const indexVersionOrVertexCount = ordinary ? (indices ? indices.bufferVersion : vertexCount) : undefined;
    const previous = this.residentGeometry;
    if (ordinary && previous && (previous.kind === 'array'
      ? !indices && vertexCount <= previous.capacityVertices
      : !!indices && previous.indexVersion === indices.bufferVersion && previous.indexType === indices.type &&
        previous.vertexCount === vertexCount) && sameVertexStreams(previous.streams, attributes)) {
      if (!indices) this.advanceResidentPrefix(vertexCount);
      return previous;
    }

    // Only adjacent draws can reuse a set. Drop it before a miss can evict any of its buffers.
    this.residentGeometry = null;
    const repeated = indexVersionOrVertexCount !== undefined && indexVersionOrVertexCount === this.previousIndexVersionOrVertexCount;
    this.previousIndexVersionOrVertexCount = indexVersionOrVertexCount;
    this.geometryCache.beginDraw();
    if (ordinary && !indices) {
      const covering = this.reacquireCoveringGeometry(attributes, vertexCount);
      if (covering) return covering;
    }
    const prefixes = this.vertexPrefixes.plan(operation);
    const vertices = points && indices ? operation.count : vertexCount;
    const vertexBuffers = attributes.map((attribute, ordinal) =>
      this.vertexBuffer(attribute, vertices, points ? indices : null, prefixes?.[ordinal]));
    let indexBuffer: GPUBuffer | null = null;
    if (indices && wideIndices) {
      const view = new DataView(indices.data.buffer, indices.data.byteOffset, indices.data.byteLength);
      const widened = new Uint32Array(operation.count);
      for (let index = 0; index < widened.length; index++) {
        widened[index] = view.getUint16(indices.offset + index * 2, true);
      }
      indexBuffer = this.createBuffer(new Uint8Array(widened.buffer), GPUBufferUsage.INDEX, true);
    } else if (indices && !points && !needsIndexExpansion) {
      const { bufferVersion, type, data } = indices;
      indexBuffer = bufferVersion ? this.geometryCache.get(bufferVersion, type) ?? null : null;
      if (!indexBuffer) {
        indexBuffer = this.createBuffer(type === GL.UNSIGNED_BYTE ? new Uint8Array(new Uint16Array(data).buffer) : data,
          GPUBufferUsage.INDEX);
        if (bufferVersion) this.geometryCache.use(bufferVersion, indexBuffer, type);
      }
    }
    const resident = this.geometryCache.endDraw();
    // Growth or an exact repeat admits an array set. Capacity describes actual
    // packed vertices, not GPU allocation size, which may include padding.
    if (ordinary && resident && (repeated || (!indices && prefixes?.some(p => p && p.vertices > vertexCount))) &&
        attributes.every(a => !!a.bufferVersion)) {
      const streams = attributes.map(({ bufferVersion, location, shaderType, size, type, normalized, stride, offset }) =>
        ({ bufferVersion, location, shaderType, size, type, normalized, stride, offset }));
      if (indices) {
        this.residentGeometry = { vertexBuffers, indexBuffer, streams, kind: 'indexed',
          indexVersion: indices.bufferVersion!, indexType: indices.type, vertexCount };
      } else {
        let capacityVertices = attributes.length ? Infinity : vertexCount;
        for (let i = 0; i < attributes.length; i++) {
          capacityVertices = Math.min(capacityVertices, prefixes?.[i]?.vertices ?? vertexCount);
        }
        this.residentGeometry = { vertexBuffers, indexBuffer, streams, kind: 'array', capacityVertices };
        if (capacityVertices > vertexCount && prefixes) {
          this.coveringGeometry = { streams, vertexBuffers, capacityVertices };
        }
      }
      return this.residentGeometry;
    }
    return { vertexBuffers, indexBuffer };
  }

  private reacquireCoveringGeometry(attributes: AttributeSnapshot[], vertexCount: number): ResidentGeometry | null {
    const hint = this.coveringGeometry;
    if (!hint || vertexCount > hint.capacityVertices || !sameVertexStreams(hint.streams, attributes, true)) return null;
    for (const attribute of attributes) {
      const size = attribute.size * vertexComponentBytes(attribute.type);
      const end = attribute.offset + (vertexCount - 1) * (attribute.stride || size) + size;
      if (!attribute.data || end > attribute.data.byteLength) return null;
    }
    if (!this.geometryCache.getCovering(hint.vertexBuffers)) {
      this.coveringGeometry = null;
      return null;
    }
    this.previousIndexVersionOrVertexCount = vertexCount;
    this.vertexPrefixes.rememberStreams(attributes, vertexCount);
    return this.residentGeometry = { vertexBuffers: hint.vertexBuffers, indexBuffer: null, streams: hint.streams,
      kind: 'array', capacityVertices: hint.capacityVertices };
  }

  private advanceResidentPrefix(vertexCount: number): void {
    this.previousIndexVersionOrVertexCount = vertexCount;
    this.vertexPrefixes.advanceResident(vertexCount);
  }

  private packVertexData(attribute: AttributeSnapshot, vertices: number, components: number,
    gather: DrawOperation['indices']): Uint8Array {
    const { type, normalized, size, offset } = attribute;
    const values = new Float32Array(Math.max(1, vertices) * components);
    const view = attribute.data ? new DataView(attribute.data.buffer, attribute.data.byteOffset,
      attribute.data.byteLength) : null;
    const componentBytes = vertexComponentBytes(type);
    const stride = attribute.stride || size * componentBytes;
    const read = (position: number): number => {
      switch (type) {
        case GL.BYTE: {
          const value = view!.getInt8(position);
          return normalized ? Math.max(value / 127, -1) : value;
        }
        case GL.UNSIGNED_BYTE:
          return view!.getUint8(position) / (normalized ? 255 : 1);
        case GL.SHORT: {
          const value = view!.getInt16(position, true);
          return normalized ? Math.max(value / 32767, -1) : value;
        }
        case GL.UNSIGNED_SHORT:
          return view!.getUint16(position, true) / (normalized ? 65535 : 1);
        default:
          return view!.getFloat32(position, true);
      }
    };
    const elements = gather && new DataView(gather.data.buffer, gather.data.byteOffset, gather.data.byteLength);
    const indexBytes = gather ? elementIndexBytes(gather.type) : 0;
    for (let vertex = 0; vertex < Math.max(1, vertices); vertex++) {
      const sourceVertex = gather && elements
        ? readElementIndex(elements, gather.offset + vertex * indexBytes, indexBytes) : vertex;
      for (let component = 0; component < components; component++) {
        values[vertex * components + component] = view
          ? (component < size
            ? read(offset + sourceVertex * stride + component * componentBytes)
            : component === 3 ? 1 : 0)
          : attribute.constant[component] ?? (component === 3 ? 1 : 0);
      }
    }
    return new Uint8Array(values.buffer);
  }

  private sampledGroup(resources: ProgramResources, bindings: DrawOperation['textures']): GPUBindGroup {
    const layout = resources.groups[1];
    const elements = resources.sampledElements;
    if (!elements.length) {
      let group = this.emptyTextureGroups.get(layout);
      if (!group) {
        group = this.device.createBindGroup({ layout, entries: [] });
        this.emptyTextureGroups.set(layout, group);
        this.stats.bindGroups++;
      }
      return group;
    }
    const last = this.lastSampledGroup;
    const previous = last?.layout === layout ? last : undefined;
    const textures = this.sampledTextures;
    const samplers = this.sampledSamplers;
    try {
      for (let i = 0; i < elements.length; i++) {
        const binding = bindings[i]!;
        const cube = elements[i]!.type === GL.SAMPLER_CUBE;
        if (cube !== (binding.dimension === 'cube')) throw new Error('Sampler and execution texture dimensions differ.');
        const images = binding.mipImages ?? binding.cubeFaces;
        const texture = images ? this.materializeSampledImages(images, cube ? 6 : 1)
          : cube ? this.getBlackCubeTexture()
            : binding.storage ? this.materializeTexture(binding.storage).texture : this.getBlackTexture();
        const sampler = this.sampler(binding.parameters);
        if (!textures.length) {
          if (previous?.textures[i] === texture && previous.samplers[i] === sampler) continue;
          for (let j = 0; j < i; j++) {
            textures.push(previous!.textures[j]!);
            samplers.push(previous!.samplers[j]!);
          }
        }
        textures.push(texture);
        samplers.push(sampler);
      }
      if (!textures.length) return previous!.group;
      let bucket = this.sampledByLayout.get(layout);
      // Layout identity fixes the order, bindings, sample type and view dimension.
      if (bucket) {
        candidates: for (const entry of bucket) {
          for (let i = 0; i < elements.length; i++) {
            if (textures[i] !== entry.textures[i] || samplers[i] !== entry.samplers[i]) continue candidates;
          }
          this.sampledGroupCache.delete(entry);
          this.sampledGroupCache.add(entry);
          this.lastSampledGroup = entry;
          return entry.group;
        }
      }

      const entries: GPUBindGroupEntry[] = [];
      let reusable = true;
      for (let i = 0; i < elements.length; i++) {
        const element = elements[i]!;
        const texture = textures[i]!;
        const retiring = this.retiringTextures.has(texture);
        if (retiring) reusable = false;
        const dimension = element.type === GL.SAMPLER_CUBE ? 'cube' : '2d';
        const views = dimension === 'cube' ? this.sampledViewsCube : this.sampledViews2D;
        let view = views.get(texture);
        if (!view) {
          view = texture.createView({ dimension });
          if (!retiring) views.set(texture, view);
        }
        entries.push({ binding: element.samplerBinding, resource: samplers[i]! },
          { binding: element.textureBinding, resource: view });
      }
      const group = this.device.createBindGroup({ layout, entries });
      this.stats.bindGroups++;
      if (!reusable) return group;
      if (!bucket) this.sampledByLayout.set(layout, bucket = new Set());
      const entry = { layout, textures: textures.slice(), samplers: samplers.slice(), group };
      bucket.add(entry);
      if (this.sampledGroupCache.size === sampledCacheEntries) {
        this.dropSampledGroup(this.sampledGroupCache.values().next().value!);
      }
      this.sampledGroupCache.add(entry);
      this.lastSampledGroup = entry;
      return group;
    } finally {
      textures.length = samplers.length = 0;
    }
  }

  private dropSampledGroup(entry: SampledBinding): void {
    this.sampledGroupCache.delete(entry);
    const bucket = this.sampledByLayout.get(entry.layout)!;
    if (bucket.delete(entry) && !bucket.size) this.sampledByLayout.delete(entry.layout);
    if (this.lastSampledGroup === entry) this.lastSampledGroup = undefined;
  }

  private retireTexture(texture: GPUTexture): void {
    if (!this.textures.has(texture) || this.retiringTextures.has(texture)) return;
    this.retiringTextures.add(texture);
    this.forgetSampledTexture(texture);
    if (this.deviceLost) this.destroyTexture(texture);
    else this.retiredTextures.add(texture);
  }

  private forgetSampledTexture(texture: GPUTexture): void {
    this.sampledViews2D.delete(texture);
    this.sampledViewsCube.delete(texture);
    for (const entry of this.sampledGroupCache) {
      if (entry.textures.includes(texture)) this.dropSampledGroup(entry);
    }
  }

  private destroyTexture(texture: GPUTexture): void {
    if (!this.textures.delete(texture)) return;
    this.stats.allocatedTextureBytes -= textureAllocationBytes(texture);
    texture.destroy();
  }

  private sampler(parameters: TextureParameters): GPUSampler {
    const key = samplerKey(parameters);
    let sampler = this.samplers.get(key);
    if (!sampler) {
      const wrap = (mode: number): GPUAddressMode => mode === GL.REPEAT ? "repeat" :
        mode === GL.MIRRORED_REPEAT ? "mirror-repeat" : "clamp-to-edge";
      sampler = this.device.createSampler({
        minFilter: parameters.minFilter === GL.LINEAR || parameters.minFilter === GL.LINEAR_MIPMAP_NEAREST
          || parameters.minFilter === GL.LINEAR_MIPMAP_LINEAR ? "linear" : "nearest",
        mipmapFilter: parameters.minFilter === GL.NEAREST_MIPMAP_LINEAR
          || parameters.minFilter === GL.LINEAR_MIPMAP_LINEAR ? "linear" : "nearest",
        magFilter: parameters.magFilter === GL.NEAREST ? "nearest" : "linear",
        addressModeU: wrap(parameters.wrapS), addressModeV: wrap(parameters.wrapT),
      });
      this.samplers.set(key, sampler);
    }
    return sampler;
  }

  private getBlackTexture(): GPUTexture {
    if (!this.blackTexture) {
      this.blackTexture = this.createTexture(1, 1, "rgba8unorm");
      this.uploadTexture(textureSlice(this.blackTexture), new Uint8Array([0, 0, 0, 255]), 1, 1);
    }
    return this.blackTexture;
  }

  private getBlackCubeTexture(): GPUTexture {
    if (!this.blackCubeTexture) {
      this.blackCubeTexture = this.createTexture(1, 1, 'rgba8unorm', 6);
      const black = new Uint8Array([0, 0, 0, 255]);
      for (let face = 0; face < 6; face++) this.uploadTexture(textureSlice(this.blackCubeTexture, face), black, 1, 1);
    }
    return this.blackCubeTexture;
  }

  private runFallback(reason: string): void {
    this.stats.runFallbacks++;
    const counters = this.drawRunFallbacks;
    counters[reason] = (counters[reason] ?? 0) + 1;
  }

  private requestDrawRun(seed: RunSeed, mode: DrawRunMode): void {
    const { operation: { program }, bindings: { pipeline }, resources } = seed;
    const done = this.runOptions?.pipeline;
    const variants = this.runPipelines[mode];
    const both = mode === 'both';
    const reject = (reason: 'shader' | 'limits' | 'pipeline-budget') => {
      variants.set(pipeline, 'failed');
      this.runFallback(reason);
      if (reason !== 'pipeline-budget') done?.(reason, mode);
    };
    if (both && !(this.runFragmentSlots >= 1)) { reject('limits'); return; }
    const pair = both ? program.buildTwoStageRunVariant?.(program) : null;
    const vertex = both ? pair?.vertex : program.buildVertexRunVariant?.(program);
    if (!vertex) { reject('shader'); return; }
    const descriptor = this.pipelineDescriptors.get(pipeline);
    const l = this.limits;
    const fragment = program.fragmentUniformBufferSize;
    const fragmentStride = pair?.fragment.stride ?? 0;
    const uniformFragment = both ? 0 : fragment;
    const fragmentLayout = both ? undefined : resources.fragmentLayout;
    const groupCount = fragmentLayout ? 4 : 3;
    const sampled = resources.sampledElements.length;
    if (!descriptor?.fragment || vertex.stride !== program.vertexUniformBufferSize ||
        (both && (!pair || !fragmentStride || fragmentStride !== fragment || !supportsRunInterface(l, pair))) ||
        this.runStorage.capacity(vertex.stride, this.runStorage.pageBytes, fragmentStride) < this.runCutoff ||
        l.maxBindGroups < groupCount || l.maxBindingsPerBindGroup < Math.max(sampled * 2, fragment && !fragmentLayout ? 2 : 1) ||
        l.maxDynamicStorageBuffersPerPipelineLayout < (both ? 2 : 1) ||
        l.maxDynamicUniformBuffersPerPipelineLayout < (uniformFragment ? 1 : 0) ||
        l.maxUniformBuffersPerShaderStage < (uniformFragment ? 2 : 1) ||
        l.maxUniformBufferBindingSize < Math.max(uniformFragment, program.driverUniformBufferSize) ||
        l.maxSamplersPerShaderStage < sampled || l.maxSampledTexturesPerShaderStage < sampled ||
        seed.operation.attributes.length > Math.min(l.maxVertexBuffers, l.maxVertexAttributes) ||
        groupCount + seed.operation.attributes.length > (l.maxBindGroupsPlusVertexBuffers ?? Infinity) ||
        descriptor.vertex.buffers && [...descriptor.vertex.buffers].some(buffer => buffer &&
          (buffer.arrayStride > l.maxVertexBufferArrayStride ||
            [...buffer.attributes].some(attribute => attribute.shaderLocation >= l.maxVertexAttributes)))) {
      reject('limits');
      return;
    }
    // Bound optional work even when an application creates many pipelines.
    if (this.runRequests >= 128) { reject('pipeline-budget'); return; }
    this.runRequests++;
    variants.set(pipeline, 'pending');
    this.runStorage.grow();
    const generation = this.runGeneration;
    const fragmentDescriptor = descriptor.fragment;
    void scopedOptional(this.device, () => {
      const layout = this.device.createBindGroupLayout({ entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage', hasDynamicOffset: true, minBindingSize: vertex.stride } },
        ...(fragment && !fragmentLayout ? [{ binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: both
          ? { type: 'read-only-storage' as const, hasDynamicOffset: true, minBindingSize: fragmentStride }
          : { type: 'uniform' as const, hasDynamicOffset: true, minBindingSize: fragment } }] : []),
      ] });
      const module = this.device.createShaderModule({ code: vertex.wgsl, label: 'Refral vertex draw run' });
      const info = [module.getCompilationInfo()];
      let fragmentStage = fragmentDescriptor;
      if (pair) {
        const module = this.device.createShaderModule({ code: pair.fragment.wgsl, label: 'Refral fragment draw run' });
        info.push(module.getCompilationInfo());
        fragmentStage = { ...fragmentDescriptor, module, entryPoint: pair.fragment.entryPoint };
      }
      const pending = this.device.createRenderPipelineAsync({ ...descriptor,
        layout: this.device.createPipelineLayout({ bindGroupLayouts: fragmentLayout
          ? [layout, resources.groups[1], resources.groups[2], fragmentLayout]
          : [layout, resources.groups[1], resources.groups[2]] }),
        vertex: { ...descriptor.vertex, module, entryPoint: vertex.entryPoint }, fragment: fragmentStage });
      return Promise.all([pending, ...info]).then(([compiled, ...diagnostics]): ReadyRun | null =>
        diagnostics.some(info => info.messages.some(message => message.type === 'error'))
          ? null : { pipeline: compiled, layout, stride: vertex.stride, fragmentStride });
    }).then(ready => {
      if (this.disposed || this.runGeneration !== generation) return;
      variants.set(pipeline, ready ?? 'failed');
      if (ready) this.stats.pipelines++;
      else this.runFallback('pipeline');
      done?.(ready ? 'ready' : 'failed', mode);
    });
  }

  orderedDrawBarrier(): void {
    this.flushDrawRun('mutation');
    if (this.lastPassDraw) this.lastPassDraw.anchor = null;
  }

  discardDrawRun(): void {
    this.pendingRangeCount = 0;
    if (this.runsDiscarded) return;
    this.pendingRun = this.runSeed = undefined;
    this.runsDiscarded = true;
    this.runWindow = false;
    this.runGeneration++;
  }

  private backOffOnRunMiss(): boolean {
    if (this.runBackoff || ++this.runMisses < runMissLimit) return false;
    this.runMisses = 0;
    this.runBackoff = this.nextRunBackoff;
    this.nextRunBackoff = Math.min(maxRunBackoff, this.nextRunBackoff * 2);
    return true;
  }

  private resetRunMisses(): void {
    this.runMisses = 0;
    this.nextRunBackoff = initialRunBackoff;
  }

  private flushRange(): void {
    if (!this.pendingRangeCount) return;
    this.pass!.draw(this.pendingRangeCount, 1, this.pendingRangeFirst, 0);
    this.pendingRangeCount = 0;
    this.stats.physicalDraws++;
    this.stats.ordinaryDraws++;
    // Defer the threshold check to a clean draw boundary, never a barrier.
    if (this.passTarget === this.defaultTarget) this.chunkPhysicalDraws++;
  }

  private stageRange(first: number, count: number): void {
    this.pendingRangeFirst = first;
    this.pendingRangeCount = count;
  }

  private flushDrawRun(reason: string): void {
    this.flushRange();
    const run = this.pendingRun;
    this.pendingRun = undefined;
    if (reason !== 'capacity') this.runSeed = undefined;
    if (!run) return;
    const { seed, variant, data, count, fragmentStart } = run;
    const { operation, target, pass, bindings } = seed;
    const fragment = operation.program.fragmentUniformBufferSize ? operation.fragmentUniforms : null;
    if (variant.fragmentStride && this.runPolicy === 'auto-two-stage') {
      if (count < this.runCutoff) this.backOffOnRunMiss();
      else this.resetRunMisses();
    }
    if (count >= this.runCutoff) {
      if (this.emitDrawRun(seed, variant, data, 0, count, fragmentStart)) return;
      this.runFallback('storage');
    } else this.runFallback('short');
    // The whole prefix is still unencoded. Replay its owned rows using the
    // resolved template and ordinary bindings without observing the canvas.
    this.useDrawLayout(false);
    this.lastPassDraw = null;
    this.bindDrawState(pass, operation.state, target, bindings.pipeline, bindings);
    for (let i = 0; i < count; i++) {
      const v = i * variant.stride, f = fragmentStart + i * variant.fragmentStride;
      const vertex = data.subarray(v, v + variant.stride);
      const rowFragment = variant.fragmentStride ? data.subarray(f, f + variant.fragmentStride) : fragment;
      this.bindOrdinaryUniforms(pass, seed.resources, vertex, rowFragment, !variant.fragmentStride && i !== 0);
      if (operation.indices) pass.drawIndexed(operation.count, 1, operation.indices.offset / elementIndexBytes(operation.indices.type));
      else pass.draw(operation.count, 1, operation.first);
    }
    this.stats.physicalDraws += count;
    this.stats.ordinaryDraws += count;
    if (target === this.defaultTarget) this.chunkPhysicalDraws += count;
  }

  private emitDrawRun(seed: RunSeed, variant: ReadyRun, data: Uint8Array, start: number, count: number,
    fragmentStart = 0): boolean {
    const { operation, target, pass, bindings } = seed;
    const fragment = operation.program.fragmentUniformBufferSize ? operation.fragmentUniforms : null;
    const bytes = count * variant.stride;
    const fragmentBytes = count * variant.fragmentStride;
    const storage = this.runStorage;
    let group: GPUBindGroup;
    try {
      const buffer = storage.stage(data, start, bytes, fragmentStart, fragmentBytes);
      if (!buffer) return false;
      group = this.uniforms.stageRun(variant.layout, buffer, bytes, storage.vertexOffset, fragmentBytes,
        storage.fragmentOffset, fragment, seed.resources.fragmentLayout);
    } catch {
      this.runPipelines[fragmentBytes ? 'both' : 'vertex'].set(bindings.pipeline, 'failed');
      return false;
    }
    const offsets = this.uniforms.dynamicOffsets(!!fragmentBytes || !!fragment && !seed.resources.fragmentLayout);
    const fragmentGroup = this.uniforms.fragmentGroup;
    this.stats.runStorageBytes += bytes + fragmentBytes;
    this.useDrawLayout(true);
    this.bindDrawState(pass, operation.state, target, variant.pipeline, bindings);
    this.bindUniforms(pass, variant.layout, group, offsets);
    // A layout transition invalidates arena adjacency, so keep the staged slot
    // explicitly for the draw that caused the transition.
    if (fragmentGroup) this.bindFragmentUniforms(pass, fragmentGroup);
    const indices = operation.indices;
    const firstIndex = indices ? indices.offset / elementIndexBytes(indices.type) : 0;
    if (this.separatesImplicitGradientDraws(operation.program)) {
      if (indices) {
        for (let i = 0; i < count; i++) pass.drawIndexed(operation.count, 1, firstIndex, 0, i);
      } else {
        for (let i = 0; i < count; i++) pass.draw(operation.count, 1, operation.first, i);
      }
      this.stats.physicalDraws += count;
      this.stats.firstInstanceDraws += count;
    } else {
      if (indices) pass.drawIndexed(operation.count, count, firstIndex, 0, 0);
      else pass.draw(operation.count, count, operation.first, 0);
      this.stats.physicalDraws++;
      this.stats.fusedRuns++;
      this.stats.fusedDraws += count;
    }
    if (fragmentBytes) this.stats.twoStageRows += count;
    return true;
  }

  private useDrawLayout(run: boolean): void {
    if (this.runLayoutActive === run) return;
    this.runLayoutActive = run;
    this.lastPassDraw = null;
    this.uniforms.invalidateFragment();
  }

  private seedDrawRun(operation: DrawOperation, target: Target, pass: GPURenderPassEncoder,
    resources: ProgramResources, bindings: DrawBindings): void {
    const fragment = operation.program.fragmentUniformBufferSize ? operation.fragmentUniforms : null;
    this.runSeed = { operation: { ...operation, vertexUniforms: emptyRunUniforms,
      fragmentUniforms: fragment?.slice() ?? emptyRunUniforms },
      target, pass, epoch: this.textureWriteEpoch, resources, streak: 1, bindings };
  }

  private appendDrawRun(pending: PendingRun, operation: DrawOperation): void {
    pending.anchor = operation;
    this.appendRunUniforms(pending, operation.vertexUniforms, operation.fragmentUniforms);
  }

  private appendRunUniforms(pending: PendingRun, vertex: Uint8Array, fragment: Uint8Array): void {
    const { data, count, variant, fragmentStart } = pending;
    data.set(vertex, count * variant.stride);
    if (variant.fragmentStride) data.set(fragment, fragmentStart + count * variant.fragmentStride);
    this.countRunRows(pending, 1);
  }

  private countRunRows(pending: PendingRun, added: number): void {
    pending.count += added;
    this.stats.draws += added;
    this.defaultDirty = true;
    if (pending.count === pending.capacity) this.flushDrawRun('capacity');
  }

  finishBorrowedDraws(): void {
    // Pass and pending-run anchors can hold a draw's Wasm-backed uniform
    // views. Seed descriptors and all staged uniform bytes are already owned.
    if (this.lastPassDraw) this.lastPassDraw.anchor = null;
    if (this.pendingRun) delete this.pendingRun.anchor;
  }

  drawRepeatUniforms(anchor: DrawOperation, vertex: Uint8Array, fragment: Uint8Array,
    fragmentUnchanged: boolean, surfaceObserved = false): boolean {
    if (this.disposed || this.deviceLost || !anchor.target.isDefault ||
        (this.lastPresentedTexture && !this.domDiscardCheckedThisTurn) ||
        (this.offscreenDiscard && !this.offscreenDiscard.verifiedThisTurn)) return false;
    const pending = this.pendingRun;
    const previous = this.lastPassDraw;
    if (pending) {
      if (pending.anchor !== anchor || pending.seed.pass !== this.pass ||
          pending.seed.target !== this.defaultTarget || pending.seed.epoch !== this.textureWriteEpoch ||
          vertex.byteLength !== pending.variant.stride ||
          fragment.byteLength !== pending.seed.operation.fragmentUniforms.byteLength ||
          (!pending.variant.fragmentStride && fragment.byteLength && !fragmentUnchanged)) return false;
    } else {
      if (!previous || previous.anchor !== anchor || previous.pass !== this.pass ||
          previous.target !== this.defaultTarget || this.passTarget !== previous.target ||
          previous.textureWriteEpoch !== this.textureWriteEpoch || this.runLayoutActive ||
          this.passBindings.pipeline !== previous.bindings.pipeline ||
          previous.first !== anchor.first || previous.count !== anchor.count || previous.vertexCount !== anchor.vertexCount ||
          vertex.byteLength !== anchor.program.vertexUniformBufferSize ||
          fragment.byteLength !== anchor.program.fragmentUniformBufferSize) return false;
      // The normal path must be allowed to discover a streak, request its
      // pipeline and grow storage. Bypass it only on an ordinary lane.
      if (this.runSeed || (!this.runsDiscarded && this.runPolicy !== 'ordinary' && this.runSlots >= 1 &&
          vertex.byteLength && ((this.admitsTwoStage(this.runWindow && !this.runBackoff) && this.canTryTwoStage(anchor)) ||
          (this.runWindow && !this.runBackoff && this.runPolicy !== 'two-stage' &&
            anchor.program.buildVertexRunVariant && this.allowsFragmentDrawRuns(anchor.program))))) return false;
    }
    // Live bytes cannot survive a potentially reentrant resize observation.
    if (this.sizeObserver && !(surfaceObserved && this.batchReplayDepth)) {
      if (this.observingCanvasSize || this.batchReplayDepth || this.replayingBeforeResize) return false;
      if (!surfaceObserved) {
        const token = this.canvasSizeToken;
        if (!token || this.sizeGuard!.invalid.call(token)) return false;
        this.stats.canvasResizeGuardHits++;
      }
    }
    if (pending) {
      this.appendRunUniforms(pending, vertex, fragment);
    } else {
      if (this.runBackoff) this.runBackoff--;
      this.flushRange();
      if (!fragmentUnchanged && fragment.byteLength) previous!.fragmentMatchesAnchor = false;
      this.emitOrdinaryRepeat(previous!, anchor, vertex, fragment.byteLength ? fragment : null, fragmentUnchanged);
    }
    return true;
  }

  /** Encode an exact repeat on the pass already certified by the caller. */
  private emitOrdinaryRepeat(previous: PassDraw, anchor: DrawOperation, vertex: Uint8Array,
    fragment: Uint8Array | null, fragmentUnchanged: boolean): void {
    const { pass, resources, geometry } = previous;
    this.bindOrdinaryUniforms(pass, resources, vertex, fragment, fragmentUnchanged);
    if (anchor.indices) pass.drawIndexed(anchor.count, 1, previous.firstIndex);
    else if (geometry.kind === 'array' && anchor.target.isDefault && anchor.mode === GL.TRIANGLES &&
        anchor.count > 0 && anchor.count % 3 === 0 && geometry.capacityVertices >= anchor.vertexCount + 3) {
      this.stageRange(anchor.first, anchor.count);
    } else pass.draw(anchor.count, 1, anchor.first);
    this.finishOrdinaryDraw(anchor.target.isDefault, this.pendingRangeCount ? 0 : 1);
  }

  draw(operation: DrawOperation, surfaceObserved = false): void {
    if (this.pendingRangeCount) surfaceObserved = false;
    this.flushRange();
    const pending = this.pendingRun;
    if (pending && this.continueDrawRun(pending, operation, surfaceObserved)) return;
    if (pending?.bulk) {
      this.flushDrawRun('bulk-mismatch');
      surfaceObserved = false;
    }
    this.drawChecked(operation, surfaceObserved);
    if (!operation.target.isDefault) {
      this.textureWriteEpoch++;
      const previous = this.lastPassDraw;
      if (previous?.anchor === operation) previous.textureWriteEpoch = this.textureWriteEpoch;
    }
  }

  drawRangeRepeat(anchor: DrawOperation, first: number, count: number, vertex?: Uint8Array, surfaceObserved = false): boolean {
    const previous = this.lastPassDraw;
    if (!previous || previous.anchor !== anchor || this.pendingRun || previous.pass !== this.pass ||
        previous.geometry.kind !== 'array' || anchor.indices || previous.mode !== GL.TRIANGLES ||
        this.passBindings.pipeline !== previous.bindings.pipeline ||
        (vertex && !previous.resources.fragmentLayout && !previous.fragmentMatchesAnchor)) {
      this.flushRange();
      return false;
    }
    const end = first + count;
    if (!Number.isInteger(first) || first < 0 || !Number.isInteger(count) || count <= 0 ||
        count > 0x7fff_ffff || end > 0x8000_0000) {
      this.flushRange();
      return false;
    }
    if (end > previous.geometry.capacityVertices) {
      this.stats.rangePrefixMisses++;
      this.flushRange();
      return false;
    }
    if (this.offscreenDiscard || this.lastPresentedTexture) this.resolveTarget(anchor.target, surfaceObserved);
    else if (!surfaceObserved && this.sizeObserver && this.batchReplayDepth === 0 && !this.replayingBeforeResize) this.pollCanvasSize();
    if (this.lastPassDraw !== previous || previous.anchor !== anchor || this.pendingRun) return false;
    const { pass, resources } = previous;
    if (vertex) {
      this.flushRange();
      const fragment = !resources.fragmentLayout && anchor.program.fragmentUniformBufferSize ? anchor.fragmentUniforms : null;
      const layout = resources.groups[0];
      const group = this.uniforms.stage(layout, vertex, fragment, true, undefined, !!resources.fragmentLayout);
      this.bindUniforms(pass, layout, group, this.uniforms.dynamicOffsets(!!fragment));
    } else this.stats.cleanRangeRepeats++;
    this.runSeed = undefined;
    previous.first = first;
    previous.count = count;
    previous.vertexCount = end;
    this.advanceResidentPrefix(end);
    const deferred = !vertex && count % 3 === 0;
    if (deferred) {
      if (this.pendingRangeCount && first === this.pendingRangeFirst + this.pendingRangeCount) {
        this.pendingRangeCount += count;
      } else {
        this.flushRange();
        this.stageRange(first, count);
      }
    } else {
      this.flushRange();
      pass.draw(count, 1, first, 0);
    }
    this.stats.rangeRepeats++;
    this.finishOrdinaryDraw(anchor.target.isDefault, deferred ? 0 : 1);
    return true;
  }

  drawRun(operation: DrawOperation, extraRows: Uint8Array, stride: number, extraCount: number): void {
    this.flushRange();
    if (this.admitsTwoStage(this.runWindow && !this.runBackoff) && this.canTryTwoStage(operation)) {
      // A V-only transport slab also contains valid sequential draws. Keep
      // any existing V+F streak in order across the transport boundary.
      this.draw(operation);
      if (!extraCount) return;
      const staging = { ...operation, fragmentUniformUnchanged: true };
      try {
        for (let row = 0; row < extraCount; row++) {
          const offset = row * stride;
          staging.vertexUniforms = extraRows.subarray(offset, offset + stride);
          this.draw(staging);
        }
      } finally {
        staging.vertexUniforms = emptyRunUniforms;
      }
      return;
    }
    const { program, target: snapshot, indices } = operation;
    const clipped = this.drawClipped(operation);
    if (!snapshot.isDefault || clipped) {
      this.flushDrawRun('bulk-target');
      if (!snapshot.isDefault) this.textureWriteEpoch++;
      if (clipped) {
        this.lastPassDraw = null;
        this.uniforms.invalidateFragment();
        return;
      }
    }
    const target = this.resolveTarget(snapshot);
    const total = extraCount + 1;
    let emitted = 0;
    let pending = this.pendingRun;
    if (pending) {
      const { seed, variant } = pending;
      const prior = seed.operation;
      // Reply-local identities are deliberately not trusted across drains.
      if (!pending.bulk || seed.target !== target || seed.pass !== this.pass || seed.epoch !== this.textureWriteEpoch ||
          prior.program !== program || prior.mode !== operation.mode || variant.stride !== stride ||
          !sameRunGeometry(prior, operation) || !sameSnapshot(prior.state, operation.state) ||
          !sameTextureBindings(prior.textures, operation.textures) || !sameFragment(prior, operation)) {
        this.flushDrawRun('bulk-mismatch');
        pending = undefined;
      }
    } else {
      this.runSeed = undefined;
    }
    if (pending || ((this.runWindow || total >= this.runBulkMinRows) && !this.runsDiscarded &&
        this.runPolicy !== 'ordinary' && this.runPolicy !== 'two-stage' && this.runSlots >= 1 &&
        this.allowsFragmentDrawRuns(program) && operation.mode === GL.TRIANGLES &&
        target === this.defaultTarget && operation.count > 0 &&
        (!indices || operation.attributes.length > 0) && program.buildVertexRunVariant &&
        stride === program.vertexUniformBufferSize && operation.vertexUniforms.byteLength === stride &&
        operation.fragmentUniforms.byteLength === program.fragmentUniformBufferSize && total >= this.runCutoff)) {
      let seed: RunSeed, variant: RunPipeline | undefined;
      if (pending) {
        ({ seed, variant } = pending);
      } else {
        const { draw: bindings, resources } = this.prepareDraw(operation, target, false, false, false, false);
        const pass = this.beginPass(target);
        const template = { ...operation, vertexUniforms: emptyRunUniforms, fragmentUniforms: operation.fragmentUniforms.slice() };
        seed = { operation: template, target, pass, bindings, resources, epoch: this.textureWriteEpoch, streak: total };
        variant = this.runPipelines.vertex.get(bindings.pipeline);
      }
      if (!variant) this.requestDrawRun(seed, 'vertex');
      else if (typeof variant !== 'string') {
        while (emitted < total) {
          if (!pending) {
            const capacity = this.runStorage.available(stride, this.runCutoff);
            if (!capacity) {
              this.runFallback('storage');
              break;
            }
            try {
              this.pendingRun = pending = { seed, variant, capacity, data: this.runStorage.staging(),
                count: 0, fragmentStart: 0, bulk: true };
            } catch {
              this.runFallback('staging');
              break;
            }
          }
          const size = Math.min(total - emitted, pending.capacity - pending.count);
          let dest = pending.count * stride;
          const end = emitted + size;
          if (!emitted) {
            pending.data.set(operation.vertexUniforms, dest);
            dest += stride;
          }
          const from = Math.max(0, emitted - 1) * stride, to = (end - 1) * stride;
          if (from < to) pending.data.set(from === 0 && to === extraRows.byteLength ? extraRows : extraRows.subarray(from, to), dest);
          this.countRunRows(pending, size);
          pending = this.pendingRun;
          emitted = end;
        }
      }
    }
    if (emitted === total) return;
    // An unavailable variant or a short tail keeps ordinary draw semantics.
    // The prefix counts above are committed, so no row can be replayed twice.
    const staging = { ...operation, fragmentUniformUnchanged: false };
    const fragment = program.fragmentUniformBufferSize ? operation.fragmentUniforms : null;
    let previous: PassDraw | null = null;
    try {
      for (let row = emitted; row < total; row++) {
        // Equal ranges are distinct draws. Finish the previous row before
        // replacing its uniform bindings.
        if (this.pendingRangeCount) this.flushRange();
        const offset = (row - 1) * stride;
        staging.vertexUniforms = row ? extraRows.subarray(offset, offset + stride) : operation.vertexUniforms;
        if (previous && this.lastPassDraw === previous) {
          this.emitOrdinaryRepeat(previous, staging, staging.vertexUniforms, fragment, true);
        } else {
          this.encodeSingleDraw(staging, target);
          // Target, geometry, textures and F are fixed within this reply.
          // The exact template was just bound, so later rows need no new
          // state lookup or surface observation.
          const bound = this.lastPassDraw;
          previous = bound?.anchor === staging ? bound : null;
          staging.fragmentUniformUnchanged = true;
        }
      }
    } finally {
      // The scratch template may be the last pass anchor. Do not retain a
      // row view of the Rust reply after this synchronous callback.
      staging.vertexUniforms = emptyRunUniforms;
    }
  }

  private drawClipped(operation: DrawOperation): boolean {
    const [x, y, width, height] = operation.state.viewport;
    return !width || !height || x >= operation.target.width || y >= operation.target.height
      || x + width <= 0 || y + height <= 0 || !operation.target.width || !operation.target.height;
  }

  private continueDrawRun(pending: PendingRun, operation: DrawOperation, surfaceObserved: boolean): boolean {
    const seed = pending.seed, prior = seed.operation;
    if (operation.target !== prior.target || !operation.target.isDefault ||
        seed.target !== this.defaultTarget || seed.pass !== this.pass || seed.epoch !== this.textureWriteEpoch ||
        operation.mode !== GL.TRIANGLES || operation.program !== prior.program || operation.state !== prior.state ||
        operation.attributes !== prior.attributes || operation.indices !== prior.indices ||
        operation.first !== prior.first || operation.count !== prior.count || operation.vertexCount !== prior.vertexCount ||
        (operation.textures !== prior.textures && (operation.textures.length || prior.textures.length)) ||
        operation.vertexUniforms.byteLength !== pending.variant.stride ||
        operation.fragmentUniforms.byteLength !== prior.fragmentUniforms.byteLength ||
        (!pending.variant.fragmentStride && prior.fragmentUniforms.byteLength && !operation.fragmentUniformUnchanged)) return false;

    if (!this.observeRunTarget(pending, operation.target, surfaceObserved)) return false;
    this.appendDrawRun(pending, operation);
    return true;
  }

  private observeRunTarget(pending: PendingRun, target: TargetSnapshot, surfaceObserved: boolean): boolean {
    // Identity proves the original clipping result, not that the canvas
    // backing attachment is still current.
    if (this.offscreenDiscard || this.lastPresentedTexture) this.resolveTarget(target, surfaceObserved);
    else if (!surfaceObserved && this.sizeObserver && this.batchReplayDepth === 0 && !this.replayingBeforeResize) this.pollCanvasSize();
    return this.pendingRun === pending;
  }

  private allowsFragmentDrawRuns(program: LinkedProgram): boolean {
    return allowsFragmentDrawRuns(program.fragmentUsesImplicitGradients, this.allowImplicitGradientDrawRuns);
  }

  private separatesImplicitGradientDraws(program: LinkedProgram): boolean {
    return this.allowImplicitGradientDrawRuns && this.separateImplicitGradientDrawRuns &&
      program.fragmentUsesImplicitGradients === true;
  }

  private admitsTwoStage(inWindow: boolean): boolean {
    return this.runPolicy === 'two-stage' || (this.runPolicy === 'auto-two-stage' && inWindow);
  }

  private canTryTwoStage({ program, state }: DrawOperation): boolean {
    return this.allowsFragmentDrawRuns(program) && !this.separatesImplicitGradientDraws(program) &&
      !!program.buildTwoStageRunVariant &&
      program.fragmentUniformBufferSize > 0 && !state.blend && !state.stencilTest;
  }

  private drawChecked(operation: DrawOperation, surfaceObserved: boolean): void {
    // The core may advance the attachment reference even for a clipped draw.
    if (!operation.target.isDefault) {
      this.flushDrawRun('target');
    }
    if (this.drawClipped(operation)) {
      this.flushDrawRun('clip');
      this.lastPassDraw = null;
      this.uniforms.invalidateFragment();
      return;
    }
    const target = this.resolveTarget(operation.target, surfaceObserved);
    const inWindow = this.runWindow && !this.runBackoff;
    const vertex = inWindow && this.runPolicy !== 'two-stage';
    const both = this.admitsTwoStage(inWindow) && this.canTryTwoStage(operation);
    if (this.runBackoff) this.runBackoff--;
    if (!vertex && !both && !this.runSeed) {
      this.encodeSingleDraw(operation, target);
      return;
    }
    const { program, indices } = operation;
    const vEligible = vertex && !!program.buildVertexRunVariant && this.allowsFragmentDrawRuns(program);
    const eligible = !this.runsDiscarded && this.runPolicy !== 'ordinary' && this.runSlots >= 1 &&
      (vEligible || both) &&
      operation.mode === GL.TRIANGLES && target === this.defaultTarget && operation.count > 0 &&
      (!indices || operation.attributes.length > 0) &&
      program.vertexUniformBufferSize !== 0 && operation.vertexUniforms.byteLength === program.vertexUniformBufferSize &&
      operation.fragmentUniforms.byteLength === program.fragmentUniformBufferSize;
    const seed = this.runSeed;
    const structural = eligible && seed && seed.target === target && seed.pass === this.pass && seed.epoch === this.textureWriteEpoch &&
      seed.operation.program === program && sameRunGeometry(seed.operation, operation) &&
      sameSnapshot(seed.operation.state, operation.state) && sameTextureBindings(seed.operation.textures, operation.textures);
    const mode = structural ? selectRunMode(this.runPolicy, vEligible, both,
      !seed.twoStage && sameFragment(seed.operation, operation)) : undefined;
    if (structural && !mode && both) {
      // Within an admitted window, equal F does not request a V+F pipeline.
      // Keep the seed to detect a subsequent change.
      this.encodeSingleDraw(operation, target);
      return;
    }
    if (structural && mode) {
      if (mode === 'both' && !seed.twoStage) {
        // Commit the constant-F prefix before switching layouts. The seed was
        // already encoded and remains the structural anchor, not a staged row.
        this.flushDrawRun('capacity');
        seed.twoStage = true;
      }
      if (mode === 'vertex') this.resetRunMisses();
      // Batch reference objects are scoped to one Rust reply. Re-anchor only
      // after a complete equivalence proof so following rows get identity hits.
      if (seed.operation.target !== operation.target) seed.operation.target = operation.target;
      if (seed.operation.state !== operation.state) seed.operation.state = operation.state;
      if (seed.operation.attributes !== operation.attributes) seed.operation.attributes = operation.attributes;
      if (seed.operation.indices !== operation.indices) seed.operation.indices = operation.indices;
      if (seed.operation.textures !== operation.textures) seed.operation.textures = operation.textures;
      let pending = this.pendingRun;
      if (!pending) {
        const variant = this.runPipelines[mode].get(seed.bindings.pipeline);
        if (variant && typeof variant !== 'string') {
          const capacity = this.runStorage.available(variant.stride, this.runCutoff, variant.fragmentStride);
          if (capacity) {
            try {
              this.pendingRun = pending = { seed, variant, capacity, data: this.runStorage.staging(), count: 0,
                fragmentStart: variant.fragmentStride ? this.runStorage.aligned(capacity * variant.stride) : 0 };
            } catch { this.runFallback('staging'); }
          }
        } else if (!variant && (mode === 'both' || ++seed.streak >= (this.runOptions?.mode === 'ready' ? 2 : this.runCutoff))) {
          this.requestDrawRun(seed, mode);
        }
      }
      if (pending) {
        this.appendDrawRun(pending, operation);
        return;
      }
      this.encodeSingleDraw(operation, target);
    } else {
      if (seed) {
        const endedBoth = this.pendingRun?.variant.fragmentStride;
        this.flushDrawRun('mismatch');
        if (this.runBackoff || (!endedBoth && vEligible && eligible && this.backOffOnRunMiss())) {
          this.encodeSingleDraw(operation, target, this.runPolicy === 'two-stage' && eligible);
          return;
        }
      }
      this.encodeSingleDraw(operation, target, eligible);
    }
  }

  private encodeSingleDraw(operation: DrawOperation, target: Target, seedRun = false): void {
    const { program, state, indices } = operation;
    this.useDrawLayout(false);
    const mode = operation.mode;
    const points = mode === GL.POINTS;
    const strip = mode === GL.TRIANGLE_STRIP || mode === GL.LINE_STRIP;
    const needsIndexExpansion = mode === GL.LINE_LOOP || mode === GL.TRIANGLE_FAN;
    // WebGL1 index 65535 remains a vertex index. WebGPU uint16 strips reserve it for restart.
    const wideIndices = strip && indices?.type === GL.UNSIGNED_SHORT && operation.vertexCount === 65536;
    const canReusePass = (mode === GL.TRIANGLES || mode === GL.TRIANGLE_STRIP) && !wideIndices;
    const stageRange = operation.target.isDefault && mode === GL.TRIANGLES &&
      !indices && operation.count > 0 && operation.count % 3 === 0;
    const previous = this.lastPassDraw;
    const fragment = program.fragmentUniformBufferSize === 0 ? null : operation.fragmentUniforms;
    if (canReusePass && previous && previous.pass === this.pass && previous.target === target &&
        previous.program === program && previous.state === state && previous.mode === mode &&
        (previous.geometry.kind === 'array'
          ? !indices && operation.vertexCount <= previous.geometry.capacityVertices
          : !!indices && indices.bufferVersion === previous.geometry.indexVersion &&
            indices.type === previous.geometry.indexType && indices.offset === previous.indexOffset &&
            operation.count === previous.count && operation.vertexCount === previous.geometry.vertexCount) &&
        (previous.attributes === operation.attributes || sameVertexStreams(previous.attributes, operation.attributes, true)) &&
        (!previous.textures || (previous.textureWriteEpoch === this.textureWriteEpoch &&
          sameTextureBindings(previous.textures, operation.textures)))) {
      const pass = previous.pass;
      this.bindOrdinaryUniforms(pass, previous.resources, operation.vertexUniforms, fragment, operation.fragmentUniformUnchanged);
      if (indices) pass.drawIndexed(operation.count, 1, previous.firstIndex);
      else {
        this.advanceResidentPrefix(operation.vertexCount);
        if (stageRange && previous.geometry.kind === 'array' && previous.geometry.capacityVertices >= operation.vertexCount + 3) this.stageRange(operation.first, operation.count);
        else pass.draw(operation.count, 1, operation.first);
      }
      // The existing shortcut also covers changing array starts/counts.
      // Do not allocate a run template on those nonmatching fast draws.
      if (seedRun) {
        if (this.runPolicy === 'auto-two-stage' || this.runPolicy === 'two-stage' ||
            (previous.first === operation.first && previous.count === operation.count &&
            previous.vertexCount === operation.vertexCount))
          this.seedDrawRun(operation, target, pass, previous.resources, previous.bindings);
      }
      previous.first = operation.first;
      previous.count = operation.count;
      previous.vertexCount = operation.vertexCount;
      previous.anchor = operation;
      previous.fragmentMatchesAnchor = true;
      this.finishOrdinaryDraw(operation.target.isDefault, this.pendingRangeCount ? 0 : 1);
      return;
    }
    this.lastPassDraw = null;
    const { draw, resources, geometry } = this.prepareDraw(operation, target, points, strip, wideIndices, needsIndexExpansion);
    const { pipeline, indexBuffer } = draw;
    const pass = this.beginPass(target);
    const bindings = this.passBindings;
    this.bindDrawState(pass, state, target, pipeline, draw);
    this.bindOrdinaryUniforms(pass, resources, operation.vertexUniforms, fragment, operation.fragmentUniformUnchanged);
    let firstIndex = 0;
    let physicalDraws = 1;
    if (points) {
      pass.draw(4, operation.count, 0, indices ? 0 : operation.first);
    } else if (needsIndexExpansion) {
      bindings.indexBuffer = null;
      physicalDraws = 0;
      for (const batch of primitiveIndexBatches(mode, operation.first, operation.count, indices)) {
        const buffer = this.createBuffer(new Uint8Array(batch.buffer), GPUBufferUsage.INDEX, true);
        pass.setIndexBuffer(buffer, 'uint32');
        pass.drawIndexed(batch.length);
        physicalDraws++;
      }
    } else if (indexBuffer && indices) {
      const size = elementIndexBytes(indices.type);
      firstIndex = wideIndices ? 0 : indices.offset / size;
      pass.drawIndexed(operation.count, 1, firstIndex);
    } else if (stageRange && geometry?.kind === 'array' && geometry.capacityVertices >= operation.vertexCount + 3)
      this.stageRange(operation.first, operation.count);
    else pass.draw(operation.count, 1, operation.first);
    if (canReusePass && geometry && geometry === this.residentGeometry) {
      this.lastPassDraw = { anchor: operation, fragmentMatchesAnchor: true, pass, target, program, state, mode, geometry, attributes: operation.attributes,
        indexOffset: indices?.offset ?? 0, count: operation.count, firstIndex,
        first: operation.first, vertexCount: operation.vertexCount, bindings: draw, resources,
        textures: resources.sampledElements.length ? operation.textures : null, textureWriteEpoch: this.textureWriteEpoch };
    }
    if (seedRun) this.seedDrawRun(operation, target, pass, resources, draw);
    this.finishOrdinaryDraw(operation.target.isDefault, this.pendingRangeCount ? 0 : physicalDraws);
  }

  private finishOrdinaryDraw(isDefault: boolean, physicalDraws: number): void {
    this.stats.draws++;
    this.stats.physicalDraws += physicalDraws;
    this.stats.ordinaryDraws += physicalDraws;
    if (isDefault) {
      this.defaultDirty = true;
      if ((this.chunkPhysicalDraws += physicalDraws) >= this.chunkDrawThreshold) this.submitChunk();
    }
  }

  private prepareDraw(operation: DrawOperation, target: Target, points: boolean, strip: boolean,
    wideIndices: boolean, needsIndexExpansion: boolean) {
    const { program, state, indices, mode } = operation;
    const [, , width, height] = state.viewport;
    const line = mode < GL.TRIANGLES;
    const topology: GPUPrimitiveTopology = points ? "triangle-strip" : line
      ? (strip ? 'line-strip' : 'line-list') : (strip ? 'triangle-strip' : 'triangle-list');
    const indexFormat = wideIndices || indices?.type === GL.UNSIGNED_INT ? 'uint32' : 'uint16';
    const stripIndexFormat = strip && indices ? indexFormat : undefined;
    const biasEnabled = state.polygonOffsetFill && !line && !!target.depth && target.depth.texture.format !== "stencil8";
    // WebGPU takes a signed integer constant bias and a finite GLfloat slope.
    const units = state.polygonOffsetUnits || 0;
    const depthBias = biasEnabled ? Math.max(-2147483648, Math.min(2147483647,
      Math.sign(units) * Math.round(Math.abs(units)))) : 0;
    const maxFloat = 3.4028234663852886e38;
    const depthBiasSlopeScale = biasEnabled
      ? Math.max(-maxFloat, Math.min(maxFloat, state.polygonOffsetFactor || 0)) : 0;
    const depthBiasClamp = biasEnabled
      ? Math.max(-maxFloat, Math.min(maxFloat, state.polygonOffsetClamp || 0)) : 0;
    const resources = this.programResources(program, operation.textures);
    const stencilEnabled = state.stencilTest && targetHasStencil(target);
    const layout = prepareVertexLayout(resources, operation.attributes, points);
    const colorFormat = target.color.texture.format, depthFormat = target.depth?.texture.format;
    const last = resources.lastPipeline;
    let selection: PipelineSelection | undefined;
    if (last && last.layout === layout && matchesPipeline(last, state, mode, stripIndexFormat,
      colorFormat, depthFormat, target.opaque, depthBias, depthBiasSlopeScale, depthBiasClamp, stencilEnabled)) {
      selection = last;
    } else {
      for (const entry of layout.pipelines) {
        if (matchesPipeline(entry, state, mode, stripIndexFormat, colorFormat, depthFormat,
          target.opaque, depthBias, depthBiasSlopeScale, depthBiasClamp, stencilEnabled)) {
          selection = entry;
          break;
        }
      }
      if (!selection) {
        const stencil = stencilEnabled ? {
          stencilFront: stencilFace(state.stencilFront), stencilBack: stencilFace(state.stencilBack),
          stencilReadMask: state.stencilFront.valueMask & 0xff, stencilWriteMask: state.stencilFront.writeMask & 0xff,
        } : undefined;
        const blend: GPUBlendState | undefined = state.blend ? {
          color: blendComponent(state.blendEquationRGB, state.blendSrcRGB, state.blendDstRGB),
          alpha: blendComponent(state.blendEquationAlpha, state.blendSrcAlpha, state.blendDstAlpha),
        } : undefined;
        const descriptor: GPURenderPipelineDescriptor = { layout: resources.layout,
          vertex: { module: resources.vertex, entryPoint: points ? "refralPointMain" : program.vertexEntryPoint, buffers: layout.buffers },
          fragment: { module: resources.fragment, entryPoint: points ? "refralPointMain" : program.fragmentEntryPoint,
            targets: [{ format: target.color.texture.format,
              writeMask: colorWriteMask(state.colorMask) & (target.opaque ? 7 : 15), blend }] },
          primitive: { topology, stripIndexFormat, unclippedDepth: state.depthClamp,
            frontFace: points || state.frontFace !== GL.CCW ? "ccw" : "cw",
            cullMode: line || !state.cull ? "none" : state.cullFace === GL.FRONT ? "front" : "back" },
          depthStencil: target.depth ? { format: target.depth.texture.format,
            ...stencil,
            ...(target.depth.texture.format === "stencil8" ? {} : {
              depthBias, depthBiasSlopeScale, depthBiasClamp,
              depthWriteEnabled: state.depthTest && state.depthMask,
              depthCompare: state.depthTest ? compareFunction(state.depthFunc) : "always",
            }) } : undefined,
        };
        const pipeline = this.device.createRenderPipeline(descriptor);
        if (mode === GL.TRIANGLES && program.buildVertexRunVariant && program.vertexUniformBufferSize)
          this.pipelineDescriptors.set(pipeline, descriptor);
        selection = { pipeline, layout, mode, stripIndexFormat, colorFormat, depthFormat, opaque: target.opaque,
          depthBias, slope: depthBiasSlopeScale, clamp: depthBiasClamp, state, stencil: stencilEnabled };
        layout.pipelines.push(selection);
        this.stats.pipelines++;
      }
      resources.lastPipeline = selection;
    }
    const pipeline = selection.pipeline;
    const { vertexBuffers, indexBuffer } = this.drawGeometry(operation, points, wideIndices, needsIndexExpansion);
    const geometry = this.residentGeometry;
    const textureGroup = this.sampledGroup(resources, operation.textures);
    const depthRange = state.depthRange;
    const near = depthRange[0], far = depthRange[1];
    const pointWidth = points ? width : 0, pointHeight = points ? height : 0;
    const driverGroup = this.driverGroup(resources.groups[2], Math.max(32, program.driverUniformBufferSize),
      near, far, target.width, target.height, pointWidth, pointHeight);
    const draw: DrawBindings = { pipeline, textureGroup, driverGroup, vertexBuffers, indexBuffer, indexFormat, stencil: stencilEnabled };
    return { draw, resources, geometry };
  }

  private driverGroup(layout: GPUBindGroupLayout, size: number, near: number, far: number,
    width: number, height: number, pointWidth: number, pointHeight: number): GPUBindGroup {
    // Encode before comparing so f32 rounding, signed zero and NaN payloads
    // are compared exactly as uploaded. The remaining words are u32.
    this.driverFloats[0] = near;
    this.driverFloats[1] = far;
    const nearBits = this.driverWords[0]!;
    const farBits = this.driverWords[1]!;
    const dimensions = (((height & 0xffff) << 16) | (width & 0xffff)) >>> 0;
    pointWidth >>>= 0;
    pointHeight >>>= 0;
    const last = this.lastDriverGroup;
    if (last && last.layout === layout && last.size === size && last.near === nearBits && last.far === farBits &&
        last.dimensions === dimensions && last.pointWidth === pointWidth && last.pointHeight === pointHeight) return last.group;
    // The layout identity is implicit: every caller uses this host's driver layout.
    for (const entry of this.driverCache) {
      if (entry.layout === layout && entry.size === size && entry.near === nearBits && entry.far === farBits && entry.dimensions === dimensions &&
          entry.pointWidth === pointWidth && entry.pointHeight === pointHeight) {
        this.driverCache.delete(entry);
        this.driverCache.add(entry);
        this.lastDriverGroup = entry;
        return entry.group;
      }
    }
    const data = new ArrayBuffer(aligned(size, 4));
    const words = new Uint32Array(data);
    words[0] = nearBits; words[1] = farBits; words[2] = dimensions;
    words[3] = 0x817f7f7f; words[4] = 1 << 20;
    words[6] = pointWidth; words[7] = pointHeight;
    const buffer = this.allocateBuffer(data.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    this.writeBuffer(buffer, new Uint8Array(data));
    const group = this.device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer } }] });
    this.stats.bindGroups++;
    if (buffer.size > driverCacheBytes) {
      this.transientBuffers.add(buffer);
      return group;
    }
    while (this.driverCache.size >= driverCacheEntries || this.driverBytes + buffer.size > driverCacheBytes) {
      const oldest = this.driverCache.values().next().value!;
      this.driverCache.delete(oldest);
      if (this.lastDriverGroup === oldest) this.lastDriverGroup = undefined;
      this.driverBytes -= oldest.buffer.size;
      this.transientBuffers.add(oldest.buffer);
    }
    const entry = { layout, size, near: nearBits, far: farBits, dimensions, pointWidth, pointHeight, buffer, group };
    this.driverCache.add(entry);
    this.driverBytes += buffer.size;
    this.lastDriverGroup = entry;
    return group;
  }

  private bindUniforms(pass: GPURenderPassEncoder, layout: GPUBindGroupLayout, group: GPUBindGroup,
    offsets: number[] | Uint32Array<ArrayBuffer>): void {
    const bindings = this.passBindings;
    const count = offsets.length, first = offsets[0], second = offsets[1];
    if (bindings.uniformGroup === group && bindings.uniformLayout === layout && bindings.uniformOffsetCount === count &&
        bindings.uniformOffset0 === first && bindings.uniformOffset1 === second) return;
    if (Array.isArray(offsets)) pass.setBindGroup(0, group, offsets);
    else pass.setBindGroup(0, group, offsets, 0, count);
    this.stats.slot0Binds++;
    bindings.uniformGroup = group;
    bindings.uniformLayout = layout;
    bindings.uniformOffsetCount = count;
    bindings.uniformOffset0 = first;
    bindings.uniformOffset1 = second;
  }

  private bindFragmentUniforms(pass: GPURenderPassEncoder, group: GPUBindGroup): void {
    const bindings = this.passBindings;
    const offsets = this.uniforms.fragmentOffset;
    const offset = offsets[0];
    if (bindings.fragmentGroup === group && bindings.fragmentOffset === offset) return;
    pass.setBindGroup(3, group, offsets, 0, 1);
    bindings.fragmentGroup = group;
    bindings.fragmentOffset = offset;
    this.stats.slot3Binds++;
  }

  private bindOrdinaryUniforms(pass: GPURenderPassEncoder, resources: ProgramResources,
    vertex: Uint8Array, fragment: Uint8Array | null, unchanged = false): void {
    const layout = resources.groups[0];
    const fragmentLayout = resources.fragmentLayout;
    const group = this.uniforms.stage(layout, vertex, fragment, unchanged, fragmentLayout);
    this.bindUniforms(pass, layout, group, this.uniforms.dynamicOffsets(!!fragment && !fragmentLayout));
    if (fragmentLayout) this.bindFragmentUniforms(pass, this.uniforms.fragmentGroup!);
  }

  private bindDrawState(pass: GPURenderPassEncoder, state: RasterState, target: Target,
    pipeline: GPURenderPipeline, draw: DrawBindings): void {
    const [x, y, width, height] = state.viewport;
    const depthRange = state.depthRange;
    const { textureGroup, driverGroup, vertexBuffers, indexBuffer, indexFormat } = draw;
    const bindings = this.passBindings;
    if (bindings.pipeline !== pipeline) {
      pass.setPipeline(pipeline);
      bindings.pipeline = pipeline;
      // Do not rely on bindings surviving a pipeline compatibility change.
      bindings.uniformGroup = null;
      bindings.fragmentGroup = null;
    }
    this.applyViewport(pass, x, y, width, height, depthRange[0], depthRange[1]);
    if (draw.stencil) {
      const reference = stencilReference(state.stencilFront.reference);
      if (reference !== bindings.stencilReference) {
        pass.setStencilReference(reference);
        bindings.stencilReference = reference;
      }
    }
    this.applyScissor(pass, state, target);
    if (state.blend) {
      const usesConstantAlphaRGB = state.blendSrcRGB === GL.CONSTANT_ALPHA || state.blendSrcRGB === GL.ONE_MINUS_CONSTANT_ALPHA
        || state.blendDstRGB === GL.CONSTANT_ALPHA || state.blendDstRGB === GL.ONE_MINUS_CONSTANT_ALPHA;
      const blendAlpha = state.blendColor[3];
      const r = usesConstantAlphaRGB ? blendAlpha : state.blendColor[0];
      const g = usesConstantAlphaRGB ? blendAlpha : state.blendColor[1];
      const b = usesConstantAlphaRGB ? blendAlpha : state.blendColor[2];
      const color = bindings.blendColor;
      if (color[0] !== r || color[1] !== g || color[2] !== b || color[3] !== blendAlpha) {
        color[0] = r; color[1] = g; color[2] = b; color[3] = blendAlpha;
        pass.setBlendConstant(bindings.blendColor);
      }
    }
    if (bindings.textureGroup !== textureGroup) {
      pass.setBindGroup(1, textureGroup);
      bindings.textureGroup = textureGroup;
    }
    if (bindings.driverGroup !== driverGroup) {
      pass.setBindGroup(2, driverGroup);
      bindings.driverGroup = driverGroup;
    }
    for (let index = 0; index < vertexBuffers.length; index++) {
      const buffer = vertexBuffers[index]!;
      if (bindings.vertexBuffers[index] !== buffer) {
        pass.setVertexBuffer(index, buffer);
        bindings.vertexBuffers[index] = buffer;
      }
    }
    if (indexBuffer && (bindings.indexBuffer !== indexBuffer || bindings.indexFormat !== indexFormat)) {
      pass.setIndexBuffer(indexBuffer, indexFormat);
      bindings.indexBuffer = indexBuffer;
      bindings.indexFormat = indexFormat;
    }
  }

  private applyViewport(pass: GPURenderPassEncoder, x: number, y: number, width: number, height: number,
    near: number, far: number): void {
    const bindings = this.passBindings;
    if (bindings.viewportX === x && bindings.viewportY === y && bindings.viewportWidth === width &&
        bindings.viewportHeight === height && bindings.near === near && bindings.far === far) return;
    pass.setViewport(x, y, width, height, near, far);
    bindings.viewportX = x; bindings.viewportY = y;
    bindings.viewportWidth = width; bindings.viewportHeight = height;
    bindings.near = near; bindings.far = far;
  }

  private applyScissor(pass: GPURenderPassEncoder, state: RasterState, target: Target): void {
    const [sx, sy, sw, sh] = state.scissor;
    const x = state.scissorTest ? Math.max(0, Math.min(target.width, sx)) : 0;
    const y = state.scissorTest ? Math.max(0, Math.min(target.height, sy)) : 0;
    const width = state.scissorTest ? Math.max(x, Math.min(target.width, sx + sw)) - x : target.width;
    const height = state.scissorTest ? Math.max(y, Math.min(target.height, sy + sh)) - y : target.height;
    const bindings = this.passBindings;
    if (x === bindings.scissorX && y === bindings.scissorY &&
        width === bindings.scissorWidth && height === bindings.scissorHeight) return;
    pass.setScissorRect(x, y, width, height);
    bindings.scissorX = x;
    bindings.scissorY = y;
    bindings.scissorWidth = width;
    bindings.scissorHeight = height;
  }

  clear(snapshot: TargetSnapshot, state: RasterState, mask: number,
    color: readonly number[], depth: number): void {
    this.flushDrawRun('clear');
    this.lastPassDraw = null;
    this.residentGeometry = null;
    if (!snapshot.isDefault) this.textureWriteEpoch++;
    const writesColor = !!(mask & GL.COLOR_BUFFER_BIT);
    const colorBits = writesColor ? colorWriteMask(state.colorMask) : 0;
    const depthEnabled = !!(mask & GL.DEPTH_BUFFER_BIT) && state.depthMask;
    const stencilBits = (mask & GL.STENCIL_BUFFER_BIT) ? state.stencilFront.writeMask & 0xff : 0;
    if (snapshot.isDefault && this.offscreenDiscard) {
      const channels = this.alpha ? 15 : 7;
      const writable = colorBits & channels;
      if (!writable && !(this.hasDepth && depthEnabled) && !(this.hasStencil && stencilBits)) return;
      if (!state.scissorTest && writable === channels && (!this.hasDepth || depthEnabled) &&
          (!this.hasStencil || stencilBits === 0xff)) {
        // The clear replaces the whole prior generation before any attachment can be observed.
        this.offscreenDiscard.forget();
      }
    }
    const target = this.resolveTarget(snapshot);
    // A resize barrier can replay prior draws while resolving the target.
    this.lastPassDraw = null;
    this.residentGeometry = null;
    const writesDepth = depthEnabled && !!target.depth && target.depth.texture.format !== "stencil8";
    const stencilWriteMask = targetHasStencil(target) ? stencilBits : 0;
    const channels = target.opaque ? 7 : 15;
    const writeMask = colorBits & channels;
    if (!writeMask && !writesDepth && !stencilWriteMask) return;
    if (snapshot.isDefault && (writeMask || this.offscreenDiscard && (writesDepth || stencilWriteMask))) this.defaultDirty = true;
    if (this.passTarget !== target && !state.scissorTest &&
        (!writeMask || writeMask === channels) && (!stencilWriteMask || stencilWriteMask === 0xff)) {
      const clearColor = writeMask ? { r: color[0]!, g: color[1]!, b: color[2]!, a: target.opaque ? 1 : color[3]! } : undefined;
      this.beginPass(target, clearColor, writesDepth ? depth : undefined,
        stencilWriteMask ? state.stencilClear & 0xff : undefined);
      return;
    }
    const key = `${target.color.texture.format}:${target.depth?.texture.format}:${writesDepth}:${writeMask}:${stencilWriteMask}`;
    const clearResources = this.clearResources ??= this.createClearResources();
    let pipeline = this.clearPipelines.get(key);
    if (!pipeline) {
      const { layout, module } = clearResources;
      pipeline = this.device.createRenderPipeline({ layout, vertex: { module, entryPoint: "vs" },
        fragment: { module, entryPoint: "fs", targets: [{ format: target.color.texture.format, writeMask }] },
        primitive: { topology: "triangle-list" },
        depthStencil: target.depth ? { format: target.depth.texture.format,
          ...(stencilWriteMask ? { stencilFront: clearStencilFace, stencilBack: clearStencilFace, stencilWriteMask } : {}),
          ...(target.depth.texture.format === "stencil8" ? {} : { depthWriteEnabled: writesDepth, depthCompare: "always" }),
        } : undefined,
      });
      this.clearPipelines.set(key, pipeline);
      this.stats.pipelines++;
    }
    const pass = this.beginPass(target);
    this.runLayoutActive = false;
    this.passBindings.uniformGroup = null;
    pass.setPipeline(pipeline);
    this.passBindings.pipeline = pipeline;
    this.applyViewport(pass, 0, 0, target.width, target.height, 0, 1);
    if (stencilWriteMask && this.passBindings.stencilReference !== (state.stencilClear & 0xff)) {
      this.passBindings.stencilReference = state.stencilClear & 0xff;
      pass.setStencilReference(this.passBindings.stencilReference);
    }
    this.applyScissor(pass, state, target);
    clearResources.parameters.stage(pass, color, depth);
    pass.draw(3);
  }

  private createClearResources() {
    const group = this.device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 32 } },
    ] });
    const layout = this.device.createPipelineLayout({ bindGroupLayouts: [group] });
    const code = `struct Clear { color: vec4f, depth: f32 };
        @group(0) @binding(0) var<uniform> value: Clear;
        @vertex fn vs(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
          var p = array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
          return vec4f(p[index],value.depth,1);
        }
        @fragment fn fs() -> @location(0) vec4f { return value.color; }`;
    return { layout, module: this.device.createShaderModule({ code }),
      parameters: new ClearParameters(this.device, group,
        size => this.allocateBuffer(size, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST),
        () => { this.stats.bindGroups++; }) };
  }

  private configurePresentation(): boolean {
    // WebGPU validates the requested canvas size during configure as well as getCurrentTexture.
    if (this.canvas.width !== this.surface.width || this.canvas.height !== this.surface.height) return false;
    if (this.retained) {
      const { producer } = this.retained;
      if (producer.width !== this.canvas.width) producer.width = this.canvas.width;
      if (producer.height !== this.canvas.height) producer.height = this.canvas.height;
    }
    if (!this.presentationConfigured) {
      this.context.configure({ device: this.device, format: this.format, alphaMode: this.alpha ? "premultiplied" : "opaque",
        usage: GPUTextureUsage.RENDER_ATTACHMENT | (this.offscreenDiscard ? GPUTextureUsage.COPY_SRC : 0) });
      this.presentationConfigured = true;
    }
    return true;
  }

  private present(): boolean {
    const target = this.defaultTarget;
    if (!target || !this.defaultDirty || target.width !== this.surface.width || target.height !== this.surface.height
      || !this.configurePresentation()) return false;
    this.endPass();
    if (!this.presentationPipeline) {
      const module = this.device.createShaderModule({ code: `
        struct Out { @builtin(position) position: vec4f, @location(0) uv: vec2f };
        @group(0) @binding(0) var image: texture_2d<f32>;
        @group(0) @binding(1) var filtering: sampler;
        @vertex fn vs(@builtin(vertex_index) index: u32) -> Out {
          var positions = array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
          var out: Out; out.position = vec4f(positions[index],0,1);
          out.uv = (positions[index] + vec2f(1)) * 0.5; return out;
        }
        @fragment fn fs(input: Out) -> @location(0) vec4f {
          let color = textureSample(image, filtering, input.uv);
          return ${this.alpha && !this.premultipliedAlpha ? "vec4f(color.rgb * color.a, color.a)" : "color"};
        }` });
      this.presentationPipeline = this.device.createRenderPipeline({ layout: "auto",
        vertex: { module, entryPoint: "vs" }, fragment: { module, entryPoint: "fs",
          targets: [{ format: this.format }] }, primitive: { topology: "triangle-list" } });
      this.stats.pipelines++;
    }
    if (!target.presentationGroup) {
      target.presentationGroup = this.device.createBindGroup({ layout: this.presentationPipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: this.attachmentView(target.color) },
          { binding: 1, resource: this.sampler({ magFilter: GL.NEAREST, minFilter: GL.NEAREST,
            wrapS: GL.CLAMP_TO_EDGE, wrapT: GL.CLAMP_TO_EDGE }) }] });
      this.stats.bindGroups++;
    }
    const presentationTexture = this.context.getCurrentTexture();
    if (this.offscreenDiscard) this.offscreenDiscard.published(presentationTexture);
    else if (!this.retained && this.isDomCanvas) {
      this.domDiscardCheckedThisTurn = false;
      this.lastPresentedTexture = presentationTexture;
      this.lastPresentationTime = (this.canvas as HTMLCanvasElement).ownerDocument.timeline.currentTime;
    }
    let view = this.presentationViews.get(presentationTexture);
    if (!view) this.presentationViews.set(presentationTexture, view = presentationTexture.createView());
    const pass = this.getEncoder().beginRenderPass({ colorAttachments: [{
      view, loadOp: "clear", storeOp: "store",
      clearValue: { r: 0, g: 0, b: 0, a: this.alpha ? 0 : 1 },
    }] });
    pass.setPipeline(this.presentationPipeline);
    pass.setBindGroup(0, target.presentationGroup);
    pass.draw(3);
    pass.end();
    this.stats.passes++;
    this.defaultDirty = false;
    return true;
  }

  /** Publish the current default drawing buffer before this canvas is used as a DOM source. */
  prepareCanvasSource(): void {
    if (this.disposed || !this.canvas.width || !this.canvas.height) return;
    this.flushDrawRun('canvas-source');
    const target = this.resolveTarget({ color: null, depth: null, depthGeneration: 0,
      width: this.surface.width, height: this.surface.height, isDefault: true });
    this.beginPass(target);
    this.defaultDirty = true;
    this.flush();
  }



  private submitCommands(): boolean {
    if (!this.encoder) return false;
    const upload = (buffer: GPUBuffer, data: Uint8Array<ArrayBuffer>, bytes: number) => {
      this.device.queue.writeBuffer(buffer, 0, data, 0, bytes);
      this.completion.markIssued();
      this.stats.uploadedBytes += bytes;
    };
    this.uniforms.upload(upload, buffer => { this.transientBuffers.add(buffer); });
    this.clearResources?.parameters.upload(upload);
    this.runStorage.upload(upload);
    this.device.queue.submit([this.encoder.finish()]);
    this.completion.markIssued();
    this.encoder = null;
    this.clearResources?.parameters.submitted(buffer => { this.transientBuffers.add(buffer); });
    this.stats.submits++;
    return true;
  }

  private submitChunk(): void {
    if (!this.passTarget || this.passTarget !== this.defaultTarget || this.pendingRun || this.deviceLost) return;
    // A split stores the default attachments without publishing the canvas.
    // The next encoder loads those same attachments and can reuse the arena
    // ranges because its writes follow this submit on the same queue.
    this.endPass();
    if (this.submitCommands()) {
      this.runStorage.rewind();
      this.stats.chunkSubmits++;
      this.frameHasChunks = true;
    }
    this.chunkPhysicalDraws = 0;
  }

  private submitEncoded(): void {
    this.endPass();
    this.chunkPhysicalDraws = 0;
    const presented = this.present();
    // A frame can end exactly on a split without a presentation pass (e.g.
    // if the requested canvas size exceeds the swapchain limit).
    if (this.submitCommands() || this.frameHasChunks) {
      this.frameHasChunks = false;
      this.runStorage.submitted();
      // Keep sub-threshold windows out of prediction entirely. After proving
      // a busy window, require a same-key streak before requesting a variant.
      const draws = this.stats.draws;
      this.runWindow = !this.runsDiscarded && this.runPolicy !== 'ordinary' &&
        (this.runOptions?.mode === 'ready' || draws - this.submittedDraws >= this.runWindowDraws);
      this.runMisses = this.runBackoff = 0;
      this.nextRunBackoff = initialRunBackoff;
      this.submittedDraws = draws;
    }
    this.fenceRetirements();
    if (presented && this.retained) {
      this.retained.destination.transferFromImageBitmap(this.retained.producer.transferToImageBitmap());
    }
  }

  /** Discard the default attachments without changing bindings, write masks or the GL viewport. */
  resetDefaultDrawingBuffer(): void {
    this.flushDrawRun('reset');
    this.domDiscardCheckedThisTurn = false;
    this.lastPresentedTexture = null;
    this.offscreenDiscard?.forget();
    const target = this.defaultTarget;
    if (!target) return;
    this.endPass();
    this.initialized.delete(target.color);
    if (target.depth) this.initialized.delete(target.depth);
  }

  flush(): void {
    if (this.disposed) return;
    this.submitEncoded();
  }

  waitForSubmittedWork(): Promise<void> {
    this.flush();
    return this.completion.observe();
  }

  private fenceRetirements(): void {
    if (this.transientBuffers.size || this.retiredTextures.size) {
      this.retirementBatches.add({ id: ++this.retirementId, buffers: this.transientBuffers, textures: this.retiredTextures });
      this.transientBuffers = new Set();
      this.retiredTextures = new Set();
    }
    if (!this.retirementBatches.size) return;
    if (this.deviceLost) {
      this.releaseRetirements(this.retirementId);
      return;
    }
    const fence = this.completion.observe();
    const covered = this.retirementId;
    if (fence === this.retirementFence && covered === this.retirementFenceId) return;
    this.retirementFence = fence;
    this.retirementFenceId = covered;
    // A newer successful fence also covers any earlier rejected batch.
    void fence.then(() => this.releaseRetirements(covered), () => {});
  }

  private releaseRetirements(covered: number): void {
    for (const batch of this.retirementBatches) {
      if (batch.id > covered) break;
      this.retirementBatches.delete(batch);
      for (const buffer of batch.buffers) this.destroyBuffer(buffer);
      for (const texture of batch.textures) this.destroyTexture(texture);
    }
  }

  private releaseLostRetirements(): void {
    this.deviceLost = true;
    this.chunkPhysicalDraws = 0;
    this.frameHasChunks = false;
    this.discardDrawRun();
    this.releaseRetirements(this.retirementId);
    for (const buffer of this.transientBuffers) this.destroyBuffer(buffer);
    this.transientBuffers.clear();
    for (const texture of this.retiredTextures) this.destroyTexture(texture);
    this.retiredTextures.clear();
  }

  finish(): void {
    void this.waitForSubmittedWork();
    if (!this.completion.isIdle) {
      throw new DOMException('finish requires synchronous completion of pending GPU queue work', 'NotSupportedError');
    }
  }

  /** Preserve canvas alpha bytes through external copy and the opaque Canvas2D readback transport. */
  captureDomCanvas(source: HTMLCanvasElement | OffscreenCanvas, width: number, height: number,
    plan: DomTextureCapturePlan): Uint8Array {
    this.flushDrawRun('dom-capture');
    if (this.disposed) throw new DOMException('The context has been disposed.', 'InvalidStateError');
    this.endPass();
    const texture = this.createTexture(width, height, 'rgba8unorm');
    try {
      const destination = { texture, colorSpace: plan.colorSpace, premultipliedAlpha: plan.premultiplyAlpha };
      const size = { width, height };
      try {
        this.device.queue.copyExternalImageToTexture({ source, flipY: plan.flipY }, destination, size);
      } catch (error) {
        if (!(error instanceof DOMException) || error.name !== 'OperationError') throw error;
        // Chrome cannot directly import a canvas that has never acquired a rendering context.
        const snapshot = new OffscreenCanvas(width, height);
        const context = snapshot.getContext('2d');
        if (!context) throw error;
        context.drawImage(source, 0, 0);
        this.device.queue.copyExternalImageToTexture({ source: snapshot, flipY: plan.flipY }, destination, size);
      }
      this.completion.markIssued();
      this.stats.copies++;
      this.stats.uploadedBytes += width * height * 4;
      this.canvasReadback ??= new CanvasReadback(this.device, this.stats, this.completion);
      return this.canvasReadback.capture(texture, width, height, () => this.getEncoder(), () => this.flush());
    } finally {
      this.retireTexture(texture);
      // The synchronous capture submitted its copy. If it failed before submit,
      // leave retirement queued for the encoder that still owns the texture.
      if (!this.encoder) this.fenceRetirements();
    }
  }

  /** Synchronous RGBA8 capture after public GL validation in the selected core. */
  captureCanvas(snapshot: TargetSnapshot,
    region = { x: 0, y: 0, width: snapshot.width, height: snapshot.height }): CapturedPixels {
    this.flushDrawRun('readback');
    if (this.disposed) throw new DOMException("The context has been disposed", "InvalidStateError");
    if (!region.width || !region.height) {
      return { width: region.width, height: region.height, data: new Uint8Array(0) };
    }
    const target = this.resolveTarget(snapshot);
    this.beginPass(target);
    this.endPass();
    this.canvasReadback ??= new CanvasReadback(this.device, this.stats, this.completion);
    const { texture, layer, mipLevel } = target.color;
    const data = this.canvasReadback.capture(texture, region.width, region.height,
      () => this.getEncoder(), () => this.flush(), region.x, region.y, layer, mipLevel);
    return { width: region.width, height: region.height, data };
  }

  get canvasReadbackStats(): Readonly<CanvasReadback['stats']> | null {
    return this.canvasReadback?.stats ?? null;
  }

  async capture(snapshot: TargetSnapshot): Promise<CapturedPixels> {
    this.flushDrawRun('capture');
    if (this.disposed) throw new DOMException("The context has been disposed", "InvalidStateError");
    if (!snapshot.width || !snapshot.height) {
      return { width: snapshot.width, height: snapshot.height, data: new Uint8Array(0) };
    }
    const target = this.resolveTarget(snapshot);
    this.beginPass(target);
    this.endPass();
    const bytesPerRow = aligned(target.width * 4, 256);
    const buffer = this.device.createBuffer({ size: Math.max(256, bytesPerRow * target.height),
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    this.getEncoder().copyTextureToBuffer(copySlice(target.color), { buffer, bytesPerRow },
      { width: target.width, height: target.height });
    this.stats.copies++;
    this.flush();
    try {
      await buffer.mapAsync(GPUMapMode.READ);
      const source = new Uint8Array(buffer.getMappedRange());
      const data = new Uint8Array(target.width * target.height * 4);
      for (let row = 0; row < target.height; row++) {
        data.set(source.subarray(row * bytesPerRow, row * bytesPerRow + target.width * 4),
          row * target.width * 4);
      }
      return { width: target.width, height: target.height, data };
    } finally {
      buffer.destroy();
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.canvasSizeToken = null;
    this.textureWriteEpoch++;
    this.discardDrawRun();
    this.flush();
    this.disposed = true;
    this.sizeObserver?.disconnect();
    this.beforeCanvasResize = undefined;
    abandonedHosts.unregister(this);
    for (const texture of this.textures) this.retireTexture(texture);
    await waitForRetirement(this.device);
    this.offscreenDiscard?.dispose();
    this.canvasReadback?.dispose();
    this.canvasReadback = null;
    for (const buffer of this.buffers) this.destroyBuffer(buffer);
    for (const texture of this.textures) this.destroyTexture(texture);
    this.context.unconfigure();
    this.device.removeEventListener("uncapturederror", this.handleError);
    if (this.ownsDevice) this.device.destroy();
    this.buffers.clear();
    this.transientBuffers.clear();
    this.residentGeometry = null;
    this.previousIndexVersionOrVertexCount = undefined;
    this.coveringGeometry = null;
    this.vertexPrefixes.clear();
    this.geometryCache.clear();
    this.uniforms.clear();
    this.runStorage.clear();
    this.retiredTextures.clear();
    this.retirementBatches.clear();
    this.driverCache.clear();
    this.driverBytes = 0;
    this.lastDriverGroup = undefined;
    this.clearResources?.parameters.clear();
    this.clearResources = undefined;
    this.clearPipelines.clear();
    this.sampledImageCache.clear();
    this.directCubeCache.clear();
    this.depthCache.clear();
    this.defaultTarget = this.blackTexture = this.blackCubeTexture = this.lastPresentedTexture = null;
    this.resetPassBindings();
  }
}
