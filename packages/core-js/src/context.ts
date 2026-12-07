import {
  CUBE_FACES, GL, SRGB, SHADER_EXTENSIONS, DERIVATIVE_HINT_OES, BLEND_MINMAX, elementIndexBytes, isSrgbTextureFormat, VERTEX_ARRAY_BINDING_OES, createRasterState, snapshotRaster, componentCount, vertexComponentBytes, isColorRenderbufferFormat,
  isStencilRenderbufferFormat, stencilReference, isDrawMode,
} from "@refral/core-api";
import type {
  AttributeSnapshot, RasterState, StencilFaceState, TargetSnapshot, TextureBinding, TextureCopy, TextureStorage,
  Compiler, CompiledShader, LinkedProgram, ProgramUniform, ProgramSampler, DrawingSurface,
  ContextAttributes, RuntimeProfile, SemanticHost, ResourceRegistry, TextureVersion, PixelUpload,
  ReadPixelsPlan, ReadPixelsRequest, DomTextureUploadPlan, DomTextureUploadRequest,
  DrawOperation,
} from "@refral/core-api";
import {
  LogicalObject, BufferObject, VertexArrayObject, TextureObject, RenderbufferObject, FramebufferObject,
  ErrorState, framebufferAttachmentPoint, isPowerOfTwo, textureBase, textureSamplingLevelCount, textureTargets,
} from "./resources.js";
import { UniformSnapshots } from "./uniform-snapshots.js";
import type { TextureImage, VertexAttribute } from "./resources.js";

export type {
  DrawingSurface, ContextAttributes, RuntimeProfile, SemanticHost, DrawOperation as CoreDrawOperation,
} from "@refral/core-api";

const littleEndian = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;
const emptyUniforms = Object.freeze(new Uint8Array(0));
const emptyTextures: TextureBinding[] = [];
Object.freeze(emptyTextures);
const fallbackTextureParameters = Object.freeze({
  minFilter: GL.NEAREST, magFilter: GL.NEAREST, wrapS: GL.CLAMP_TO_EDGE, wrapT: GL.CLAMP_TO_EDGE,
});

function unsupported(operation: string): never {
  const error = new Error(`${operation} is outside the implemented WebGL1 profile`);
  error.name = "NotSupportedError";
  throw error;
}

class ShaderObject extends LogicalObject {
  source = "";
  result: CompiledShader | null = null;
  constructor(owner: object, readonly type: number) { super(owner); }
}

interface UniformState {
  kind: "numeric";
  uniform: ProgramUniform;
  /** Absent for mapped floats. Their linked stage bytes are authoritative. */
  values: Float32Array | Int32Array | undefined;
  components: number;
  dimension: number;
  integer: boolean;
  boolean: boolean;
  array: boolean;
  stages: DataView[];
  floatStage: Float32Array | undefined;
  secondFloatStage: Float32Array | undefined;
}

interface SamplerState {
  kind: "sampler";
  uniform: ProgramSampler;
  units: Int32Array;
  cube: boolean;
  array: boolean;
}

type LinkedUniform = UniformState | SamplerState;

class ProgramObject extends LogicalObject {
  shaders: ShaderObject[] = [];
  attributeLocations: Record<string, number> = Object.create(null);
  executable: LinkedProgram | null = null;
  vertexInputs: Array<{ location: number; type: number }> = [];
  linkStatus = false;
  validateStatus = false;
  log = "";
  generation = 0;
  vertexUniforms = new Uint8Array(16);
  fragmentUniforms = emptyUniforms;
  fragmentUniformVersion = 0;
  vertexUniformVersion = 0;
  uniforms = new Map<string, LinkedUniform>();
  samplers: SamplerState[] = [];
  samplerConflict: boolean | undefined;
}

export class UniformLocation {
  constructor(readonly owner: object, readonly program: ProgramObject,
    readonly generation: number, readonly target: LinkedUniform, readonly index: number) {}
}

function sameFour<T>(values: readonly T[], x: T, y: T, z: T, w: T): boolean {
  return Object.is(values[0], x) && Object.is(values[1], y) && Object.is(values[2], z) && Object.is(values[3], w);
}

function isBlendFactor(value: number): boolean {
  return Number.isInteger(value) && (value === GL.ZERO || value === GL.ONE ||
    (value >= GL.SRC_COLOR && value <= GL.SRC_ALPHA_SATURATE) ||
    (value >= GL.CONSTANT_COLOR && value <= GL.ONE_MINUS_CONSTANT_ALPHA));
}

function clamp(value: number): number { return Math.max(0, Math.min(1, Number(value) || 0)); }
function baseName(name: string): string { return name.replace(/\[0\]$/, ""); }
function isUniformArray(uniform: { name: string; size: number; arrayStride?: number }): boolean {
  return uniform.size > 1 || (uniform.arrayStride ?? 0) > 0 || uniform.name.endsWith("[0]");
}
function bytesOf(value: ArrayBufferView | ArrayBuffer): Uint8Array {
  return ArrayBuffer.isView(value)
    ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    : new Uint8Array(value);
}

interface SemanticCompiler extends Compiler {
  releaseShader?(shader: CompiledShader): void;
  releaseProgram?(program: LinkedProgram): void;
}

interface TextureUnit {
  texture2D: TextureObject | null;
  cubeMap: TextureObject | null;
}

type IndexSnapshot = NonNullable<DrawOperation["indices"]>;
type AttributeConstant = readonly [number, number, number, number];

interface VertexInputPlan {
  readonly array: VertexArrayObject;
  readonly executable: LinkedProgram;
  readonly revision: number;
  readonly hasMissingEnabledBuffer: boolean;
  readonly attributes: AttributeSnapshot[];
  readonly minAddressableVertices: number;
  readonly hasEnabledActiveInput: boolean;
}

interface SampledTexturePlan {
  readonly executable: LinkedProgram;
  readonly revision: number;
  readonly textures: TextureBinding[];
}

// The prefix is certified before the live surface observation. Everything
// retained here is validation state or an immutable execution descriptor.
interface RepeatDrawProof {
  first: number;
  count: number;
  anchor: DrawOperation;
  vertexVersion: number;
  fragmentVersion: number;
  readonly indexType: number | undefined;
  readonly indexOffset: number;
  readonly program: ProgramObject;
  readonly executable: LinkedProgram;
  readonly generation: number;
  readonly vertexPlan: VertexInputPlan;
  readonly element: BufferObject | null;
  readonly elementVersion: string | undefined;
  readonly elementIndexUint: boolean;
  readonly textureRevision: number;
  readonly raster: RasterState;
  readonly stencil: boolean;
  readonly target: TargetSnapshot;
  readonly vertexCount: number;
  readonly indices: IndexSnapshot | null;
  readonly textures: TextureBinding[];
}

function hasDrawableArea(target: TargetSnapshot, raster: RasterState): boolean {
  const { width, height } = target;
  const [x, y, w, h] = raster.viewport;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return false;
  if (!(width > 0 && height > 0 && w > 0 && h > 0 &&
        x < width && y < height && x + w > 0 && y + h > 0)) return false;
  if (!raster.scissorTest) return true;
  const [sx, sy, sw, sh] = raster.scissor;
  return Math.min(width, x + w, sx + sw) > Math.max(0, x, sx) &&
    Math.min(height, y + h, sy + sh) > Math.max(0, y, sy);
}

export class SemanticContext {
  private readonly owner = {};
  private readonly uniformSnapshots = new UniformSnapshots();
  private lastFragment?: {
    program: ProgramObject; executable: LinkedProgram; generation: number; version: number; snapshot: Uint8Array;
  };
  private readonly errors = new ErrorState();
  private readonly objects = new Set<LogicalObject>();
  private readonly state: RasterState;
  // Draws and clears may retain this detached snapshot. Only writableRaster can expose live state for writes.
  private lastRasterSnapshot?: RasterState;
  private get writableRaster(): RasterState {
    this.lastRasterSnapshot = undefined;
    return this.state;
  }
  private captureRaster(): RasterState {
    return this.lastRasterSnapshot ??= snapshotRaster(this.state);
  }
  private arrayBuffer: BufferObject | null = null;
  private readonly defaultArray: VertexArrayObject;
  private currentArray: VertexArrayObject;
  private geometryRevision = 0;
  private lastVertexInputPlan?: VertexInputPlan;
  private lastIndexSnapshot?: Readonly<IndexSnapshot>;
  private lastDefaultTarget?: Readonly<TargetSnapshot>;
  private lastDrawProof: RepeatDrawProof | undefined;
  private drawing = false;
  private drawInterrupted = false;
  private textureStateRevision = 0;
  private lastSampledTexturePlan?: SampledTexturePlan;
  private arraysEnabled = false;
  private polygonOffsetClampEnabled = false;
  private depthClampEnabled = false;
  private floatTextures = false;
  private floatLinearTextures = false;
  private srgbTextures = false;
  supportsSrgbTextures(): boolean { return true; }
  enableSrgbTextures(): void { this.srgbTextures = true; }
  private elementIndexUint = false;
  private blendMinmax = false;
  private framebufferMipmaps = false;
  private shaderExtensions = 0;
  private derivativeHint: number = GL.DONT_CARE;
  supportsShaderExtensions(): boolean { return true; }
  enableShaderExtension(mask: number): void { this.shaderExtensions |= mask; }
  supportsCoreExtensions(): boolean { return true; }
  enableElementIndexUint(): void { this.elementIndexUint = true; }
  enableBlendMinmax(): void { this.blendMinmax = true; }
  enableFramebufferMipmaps(): void { this.framebufferMipmaps = true; }
  supportsFloatTextures(): boolean { return true; }
  enableFloatTextures(): void { this.floatTextures = true; }
  supportsFloatLinearTextures(): boolean { return true; }
  enableFloatLinearTextures(): void {
    if (this.floatLinearTextures) return;
    this.floatLinearTextures = true;
    this.textureStateRevision++;
  }
  private get elementBuffer() { return this.currentArray.element; }
  private set elementBuffer(buffer: BufferObject | null) { this.currentArray.element = buffer; }
  private get attributes(): VertexAttribute[] { return this.currentArray.attributes; }
  private program: ProgramObject | null = null;
  private framebuffer: FramebufferObject | null = null;
  private renderbuffer: RenderbufferObject | null = null;
  private activeUnit = 0;
  private readonly textureUnits: TextureUnit[];
  private readonly constants: AttributeConstant[];
  private clearColorValue: [number, number, number, number] = [0, 0, 0, 0];
  private clearDepthValue = 1;
  private unpackAlignment = 4;
  private packAlignment = 4;
  private unpackFlipY = false;
  private unpackPremultiply = false;
  private unpackColorSpace: number = GL.BROWSER_DEFAULT_WEBGL;
  private scheduled = false;
  private lost = false;
  private dither = true;
  private sampleAlphaToCoverage = false;
  private sampleCoverageEnabled = false;
  private sampleCoverageValue = 1;
  private sampleCoverageInvert = false;
  private requestedLineWidth = 1;
  private mipmapHint: number = GL.DONT_CARE;
  private maxBufferBytes: number;

  constructor(readonly canvas: DrawingSurface, private readonly host: SemanticHost,
    private readonly compiler: SemanticCompiler, private readonly contextAttributes: ContextAttributes,
    private readonly profile: RuntimeProfile, private readonly resources?: ResourceRegistry) {
    this.maxBufferBytes = host.limits.maxBufferSize ?? Number.MAX_SAFE_INTEGER;
    this.state = createRasterState(canvas.width, canvas.height);
    this.textureUnits = Array.from({ length: profile.combinedTextureUnits }, () => ({ texture2D: null, cubeMap: null }));
    this.currentArray = this.defaultArray = new VertexArrayObject(this.owner, profile.vertexAttributes);
    this.constants = Array.from({ length: profile.vertexAttributes }, () => [0, 0, 0, 1]);

  }

  get drawingBufferWidth(): number { return this.lost ? 0 : this.canvas.width; }
  get drawingBufferHeight(): number { return this.lost ? 0 : this.canvas.height; }
  get drawingBufferColorSpace(): string { return "srgb"; }

  /** Central public-call dispatch keeps context-loss behavior consistent across the facade. */
  invoke(method: string, arguments_: unknown[]): unknown {
    // WEBGL_lose_context may generate INVALID_OPERATION even on a lost context.
    if (method === "recordContextLossError") { this.errors.set(GL.INVALID_OPERATION); return; }
    if (this.lost && method !== "getError" && method !== "isContextLost") {
      if (method === "getAttribLocation") return -1;
      if (method === "getVertexAttribOffset") return 0;
      if (method === "checkFramebufferStatus") return GL.FRAMEBUFFER_UNSUPPORTED;
      if (method.startsWith("get") || method.startsWith("create")) return null;
      if (method.startsWith("is")) return false;
      return undefined;
    }
    const implementation: unknown = Reflect.get(this, method);
    if (typeof implementation !== "function") return unsupported(method);
    return implementation.apply(this, arguments_);
  }

  private track<T extends LogicalObject>(object: T): T { this.objects.add(object); return object; }
  private valid<T extends LogicalObject>(object: unknown, type: new (...args: never[]) => T,
    allowDeleted = false): object is T {
    if (this.lost) return false;
    if (!(object instanceof type) || object.owner !== this.owner ||
        (!allowDeleted && object.deleted &&
          (!(object instanceof ShaderObject || object instanceof ProgramObject) || !this.objects.has(object)))) {
      this.error(GL.INVALID_OPERATION);
      return false;
    }
    return true;
  }
  private error(code: number): void {
    if (this.lost) return;
    this.lastDrawProof = undefined;
    if (this.drawing) this.drawInterrupted = true;
    this.errors.set(code);
  }

  /** Shared contract adapters add validation errors to the same GL error state. */
  recordError(code: number): void { this.error(code); }

  /** Restrict allocation to the resource capacity supplied by the selected host. */
  setBufferByteLimit(maximum: number): void {
    if (!Number.isSafeInteger(maximum) || maximum < 0) throw new RangeError("Invalid buffer byte limit.");
    this.maxBufferBytes = Math.min(this.maxBufferBytes, maximum);
  }
  private schedule(): void {
    if (this.scheduled || this.lost) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (!this.lost) this.host.flush();
    });
  }
  private bufferFor(target: number): BufferObject | null | undefined {
    if (this.lost) return undefined;
    if (target === GL.ARRAY_BUFFER) return this.arrayBuffer;
    if (target === GL.ELEMENT_ARRAY_BUFFER) return this.elementBuffer;
    this.error(GL.INVALID_ENUM);
    return undefined;
  }
  private boundTexture(target: number): TextureObject | null | undefined {
    if (this.lost) return undefined;
    const unit = this.textureUnits[this.activeUnit]!;
    if (target === GL.TEXTURE_2D) return unit.texture2D;
    if (target === GL.TEXTURE_CUBE_MAP) return unit.cubeMap;
    this.error(GL.INVALID_ENUM);
    return undefined;
  }
  private boundImageTexture(imageTarget: number): TextureObject | null | undefined {
    if (imageTarget === GL.TEXTURE_2D) return this.boundTexture(GL.TEXTURE_2D);
    if (CUBE_FACES.some(face => face === imageTarget)) return this.boundTexture(GL.TEXTURE_CUBE_MAP);
    this.error(GL.INVALID_ENUM);
    return undefined;
  }
  private target(): TargetSnapshot | null {
    if (!this.framebuffer) {
      const { width, height } = this.canvas.readSize?.() ?? this.canvas;
      const cached = this.lastDefaultTarget;
      if (cached && cached.width === width && cached.height === height) return cached;
      return this.lastDefaultTarget = Object.freeze({
        color: null, depth: null, depthGeneration: 0, width, height, isDefault: true,
      });
    }
    if (this.checkFramebufferStatus(GL.FRAMEBUFFER) !== GL.FRAMEBUFFER_COMPLETE) {
      this.error(GL.INVALID_FRAMEBUFFER_OPERATION); return null;
    }
    const colorRenderbuffer = this.framebuffer.colorRenderbuffer;
    const storage = colorRenderbuffer
      ? this.resources?.colorRenderbuffer(colorRenderbuffer.handle!, colorRenderbuffer.generation,
          colorRenderbuffer.width, colorRenderbuffer.height, colorRenderbuffer.format) ?? colorRenderbuffer.colorStorage!
      : this.framebuffer.colorImage!.storage!;
    const renderbuffer = this.framebuffer.depth ?? this.framebuffer.stencil ?? this.framebuffer.depthStencil;
    const depth = renderbuffer && this.resources
      ? { id: this.resources.depth(renderbuffer.handle!, renderbuffer.generation).id } : renderbuffer;
    return { color: storage, colorOpaque: colorRenderbuffer ? storage.opaque === true : this.framebuffer.colorImage?.format === GL.RGB, depth,
      depthGeneration: renderbuffer?.generation ?? 0, depthFormat: renderbuffer?.format,
      width: storage.width, height: storage.height, isDefault: false };
  }

  private textureVersion(texture: TextureObject, imageTarget: number = GL.TEXTURE_2D, level = 0): TextureVersion {
    if (!texture.handle) throw new Error("Texture has no logical resource handle.");
    const image = texture.image(imageTarget, level);
    if (!image) throw new Error("Texture image has no defined resource version.");
    const version = { texture: texture.handle, storageGeneration: image.generation, contentVersion: image.version };
    return imageTarget === GL.TEXTURE_2D && level === 0 ? version : { ...version, imageTarget, level };
  }

  private wroteColorTarget(): void {
    const framebuffer = this.framebuffer;
    const texture = framebuffer?.colorTexture;
    const image = framebuffer?.colorImage;
    if (!framebuffer || !texture || !image?.storage || !this.state.colorMask.some(Boolean)) return;
    this.textureStateRevision++;
    if (!this.resources) return;
    const previous = this.textureVersion(texture, framebuffer.colorTarget, framebuffer.colorLevel);
    image.version++;
    const version = this.textureVersion(texture, framebuffer.colorTarget, framebuffer.colorLevel);
    // Ordered render writes update the canonical storage's reference in place.
    this.resources.apply({ kind: "write-texture", version, previous });
    texture.sampledImages = undefined;
  }

  private retireRenderbufferStorage(renderbuffer: RenderbufferObject): void {
    if (this.resources) {
      if (renderbuffer.generation > 0) this.resources.apply({ kind: "retire-renderbuffer",
        renderbuffer: renderbuffer.handle!, storageGeneration: renderbuffer.generation });
    } else if (renderbuffer.colorStorage) this.host.retireStorage(renderbuffer.colorStorage);
    else if (renderbuffer.generation > 0) this.host.retireDepth(renderbuffer.id, renderbuffer.generation);
    renderbuffer.colorStorage = null;
  }

  getError(): number { return this.errors.take(); }
  isContextLost(): boolean { return this.lost; }
  getContextAttributes(): ContextAttributes | null {
    return this.lost ? null : { ...this.contextAttributes };
  }
  getSupportedExtensions(): string[] | null { return this.lost ? null : []; }
  getExtension(_name: string): null { return null; }
  flush(): void { if (!this.lost) this.host.flush(); }
  finish(): void { if (!this.lost) this.host.finish(); }

  createBuffer(): BufferObject | null { return this.lost ? null : this.track(new BufferObject(this.owner)); }
  bindBuffer(target: number, buffer: BufferObject | null): void {
    if (this.lost) return;
    if (target !== GL.ARRAY_BUFFER && target !== GL.ELEMENT_ARRAY_BUFFER) return this.error(GL.INVALID_ENUM);
    if (buffer !== null && !this.valid(buffer, BufferObject)) return;
    if (buffer?.target && buffer.target !== target) return this.error(GL.INVALID_OPERATION);
    if (buffer) buffer.target = target;
    if (target === GL.ARRAY_BUFFER) this.arrayBuffer = buffer;
    else this.elementBuffer = buffer;
  }
  bufferData(target: number, data: number | ArrayBufferView | ArrayBuffer | null, usage: number): void {
    const buffer = this.bufferFor(target);
    if (buffer === undefined) return;
    if (!buffer) return this.error(GL.INVALID_OPERATION);
    if (![GL.STATIC_DRAW, GL.DYNAMIC_DRAW, GL.STREAM_DRAW].includes(usage as 0x88e4)) {
      return this.error(GL.INVALID_ENUM);
    }
    if (data === null) return this.error(GL.INVALID_VALUE);
    if (typeof data === "number" && (!Number.isSafeInteger(data) || data < 0)) {
      return this.error(GL.INVALID_VALUE);
    }
    const byteLength = typeof data === "number" ? data : data.byteLength;
    if (byteLength > this.maxBufferBytes) return this.error(GL.OUT_OF_MEMORY);
    try {
      const replacement = typeof data === "number" ? new Uint8Array(data) : new Uint8Array(bytesOf(data));
      this.host.orderedDrawBarrier?.();
      buffer.replaceStorage(replacement, usage);
      this.geometryRevision++;
    } catch { this.error(GL.OUT_OF_MEMORY); }
  }
  bufferSubData(target: number, offset: number, data: ArrayBufferView | ArrayBuffer | null): void {
    const buffer = this.bufferFor(target);
    if (buffer === undefined) return;
    if (!buffer) return this.error(GL.INVALID_OPERATION);
    if (data === null) return;
    const bytes = bytesOf(data);
    if (offset < 0 || !Number.isSafeInteger(offset) || offset + bytes.byteLength > buffer.data.byteLength) {
      return this.error(GL.INVALID_VALUE);
    }
    if (bytes.byteLength === 0) return;
    try {
      const replacement = buffer.data.slice(); replacement.set(bytes, offset);
      this.host.orderedDrawBarrier?.();
      buffer.replaceContents(replacement);
      this.geometryRevision++;
    } catch { this.error(GL.OUT_OF_MEMORY); }
  }
  getBufferParameter(target: number, parameter: number): number | null {
    const buffer = this.bufferFor(target);
    if (buffer === undefined) return null;
    if (!buffer) { this.error(GL.INVALID_OPERATION); return null; }
    if (parameter === GL.BUFFER_SIZE) return buffer.data.byteLength;
    if (parameter === GL.BUFFER_USAGE) return buffer.usage;
    this.error(GL.INVALID_ENUM); return null;
  }
  deleteBuffer(buffer: BufferObject | null): void {
    if (buffer === null) return;
    if (!this.valid(buffer, BufferObject, true) || buffer.deleted) return;
    this.host.orderedDrawBarrier?.();
    buffer.deleted = true;
    this.objects.delete(buffer);
    if (this.arrayBuffer === buffer) this.arrayBuffer = null;
    if (this.elementBuffer === buffer) this.elementBuffer = null;
    for (const attribute of this.attributes) if (attribute.buffer === buffer) attribute.buffer = null;
    this.geometryRevision++;
    // Other vertex arrays retain this storage through their element/attribute references.
  }
  isBuffer(buffer: unknown): boolean {
    return !this.lost && buffer instanceof BufferObject && buffer.owner === this.owner && !buffer.deleted && buffer.target !== null;
  }

  createShader(type: number): ShaderObject | null {
    if (this.lost) return null;
    if (type !== GL.VERTEX_SHADER && type !== GL.FRAGMENT_SHADER) { this.error(GL.INVALID_ENUM); return null; }
    return this.track(new ShaderObject(this.owner, type));
  }
  shaderSource(shader: ShaderObject, source: string): void {
    if (this.valid(shader, ShaderObject)) shader.source = String(source);
  }
  compileShader(shader: ShaderObject): void {
    if (!this.valid(shader, ShaderObject)) return;
    const previous = shader.result;
    shader.result = this.compiler.compile(shader.source,
      shader.type === GL.VERTEX_SHADER ? "vertex" : "fragment", 1, this.shaderExtensions);
    if (previous) this.compiler.releaseShader?.(previous);
  }
  getShaderParameter(shader: ShaderObject, parameter: number): unknown {
    if (!this.valid(shader, ShaderObject, true)) return null;
    if (parameter === GL.COMPILE_STATUS) return shader.result?.success ?? false;
    if (parameter === GL.DELETE_STATUS) return shader.deleted;
    if (parameter === GL.SHADER_TYPE) return shader.type;
    this.error(GL.INVALID_ENUM); return null;
  }
  getShaderInfoLog(shader: ShaderObject): string | null {
    return this.valid(shader, ShaderObject, true) ? shader.result?.log ?? "" : null;
  }
  getShaderSource(shader: ShaderObject): string | null {
    return this.valid(shader, ShaderObject, true) ? shader.source : null;
  }
  supportsDebugShaders(): boolean { return true; }
  getTranslatedShaderSource(shader: ShaderObject): string {
    return this.valid(shader, ShaderObject, true) && shader.result?.success ? shader.result.wgsl : "";
  }
  deleteShader(shader: ShaderObject | null): void {
    if (shader === null || !this.valid(shader, ShaderObject, true)) return;
    shader.deleted = true;
    this.releaseShader(shader);
  }
  private releaseShader(shader: ShaderObject): void {
    if (!shader.deleted) return;
    const retained = [...this.objects].some(object => object instanceof ProgramObject && object.shaders.includes(shader));
    if (retained) return;
    this.objects.delete(shader);
    shader.source = "";
    if (shader.result) this.compiler.releaseShader?.(shader.result);
    shader.result = null;
  }
  isShader(shader: unknown): boolean {
    return !this.lost && shader instanceof ShaderObject && shader.owner === this.owner &&
      (!shader.deleted || [...this.objects].some(object => object instanceof ProgramObject && object.shaders.includes(shader)));
  }

  createProgram(): ProgramObject | null { return this.lost ? null : this.track(new ProgramObject(this.owner)); }
  attachShader(program: ProgramObject, shader: ShaderObject): void {
    if (!this.valid(program, ProgramObject) || !this.valid(shader, ShaderObject)) return;
    if (program.shaders.some(candidate => candidate.type === shader.type)) return this.error(GL.INVALID_OPERATION);
    program.shaders.push(shader);
  }
  detachShader(program: ProgramObject, shader: ShaderObject): void {
    if (!this.valid(program, ProgramObject) || !this.valid(shader, ShaderObject, true)) return;
    const index = program.shaders.indexOf(shader);
    if (index < 0) return this.error(GL.INVALID_OPERATION);
    program.shaders.splice(index, 1);
    this.releaseShader(shader);
  }
  getAttachedShaders(program: ProgramObject): ShaderObject[] | null {
    return this.valid(program, ProgramObject, true) ? [...program.shaders] : null;
  }
  private usableLocationName(name: string, binding = false): boolean {
    // ESSL 1.00 section 3.1 permits ASCII whitespace and printable ASCII except these six symbols.
    if (name.length > 256 || /[^\t-\r\x20-\x7e]|["'$@\\\x60]/.test(name)) {
      this.error(GL.INVALID_VALUE);
      return false;
    }
    if (name.startsWith("gl_") || name.startsWith("webgl_") || name.startsWith("_webgl_")) {
      if (binding) this.error(GL.INVALID_OPERATION);
      return false;
    }
    return true;
  }

  bindAttribLocation(program: ProgramObject, index: number, name: string): void {
    if (!this.valid(program, ProgramObject)) return;
    if (!Number.isInteger(index) || index < 0 || index >= this.attributes.length) return this.error(GL.INVALID_VALUE);
    if (this.usableLocationName(name, true)) program.attributeLocations[name] = index;
  }
  linkProgram(program: ProgramObject): void {
    if (!this.valid(program, ProgramObject)) return;
    this.geometryRevision++;
    this.textureStateRevision++;
    program.generation++;
    program.validateStatus = false;
    program.linkStatus = false;
    const vertex = program.shaders.find(shader => shader.type === GL.VERTEX_SHADER)?.result;
    const fragment = program.shaders.find(shader => shader.type === GL.FRAGMENT_SHADER)?.result;
    if (!vertex || !fragment) {
      program.linkStatus = false; program.log = "Compiled vertex and fragment shaders are required."; return;
    }
    const executable = this.compiler.link(vertex, fragment, program.attributeLocations);
    program.linkStatus = executable.success; program.log = executable.log;
    if (!executable.success) {
      this.compiler.releaseProgram?.(executable);
      return;
    }
    const previous = program.executable;
    program.executable = executable;
    program.vertexInputs = executable.attributes.flatMap(({ location, type }) => {
      switch (type) {
        case GL.FLOAT_MAT2: return Array.from({ length: 2 }, (_, i) => ({ location: location + i, type: GL.FLOAT_VEC2 }));
        case GL.FLOAT_MAT3: return Array.from({ length: 3 }, (_, i) => ({ location: location + i, type: GL.FLOAT_VEC3 }));
        case GL.FLOAT_MAT4: return Array.from({ length: 4 }, (_, i) => ({ location: location + i, type: GL.FLOAT_VEC4 }));
        default: return [{ location, type }];
      }
    });
    if (previous) this.compiler.releaseProgram?.(previous);
    program.vertexUniforms = new Uint8Array(Math.max(16, executable.vertexUniformBufferSize));
    program.fragmentUniforms = executable.fragmentUniformBufferSize === 0 ? emptyUniforms
      : new Uint8Array(Math.max(16, executable.fragmentUniformBufferSize));
    program.fragmentUniformVersion = 0;
    program.vertexUniformVersion = 0;
    program.uniforms.clear(); program.samplers = []; program.samplerConflict = undefined;
    for (const uniform of executable.uniforms) {
      const integer = [GL.INT, GL.INT_VEC2, GL.INT_VEC3, GL.INT_VEC4,
        GL.BOOL, GL.BOOL_VEC2, GL.BOOL_VEC3, GL.BOOL_VEC4].includes(uniform.type as 0x1404);
      const components = componentCount(uniform.type);
      const size = components * uniform.size;
      const boolean = [GL.BOOL, GL.BOOL_VEC2, GL.BOOL_VEC3, GL.BOOL_VEC4].includes(uniform.type as 0x8b56);
      const dimension = uniform.type === GL.FLOAT_MAT2 ? 2 : uniform.type === GL.FLOAT_MAT3 ? 3 :
        uniform.type === GL.FLOAT_MAT4 ? 4 : 0;
      const stages: DataView[] = [];
      if (uniform.vertexOffset !== null) stages.push(new DataView(program.vertexUniforms.buffer, uniform.vertexOffset));
      if (uniform.fragmentOffset !== null) stages.push(new DataView(program.fragmentUniforms.buffer, uniform.fragmentOffset));
      // A mapped float begins at the linked stage offset. Check the last
      // occupied word as well as each stride before using native indexing.
      const arrayStride = uniform.arrayStride || components * 4;
      const matrixStride = uniform.matrixStride || 16;
      const extent = (uniform.size - 1) * arrayStride +
        (dimension ? (dimension - 1) * matrixStride + dimension * 4 : components * 4);
      const typed = littleEndian && !integer && arrayStride % 4 === 0 && matrixStride % 4 === 0 &&
        stages.every(view => view.byteOffset % 4 === 0 && extent <= view.byteLength);
      const floatView = (view: DataView | undefined) => typed && view
        ? new Float32Array(view.buffer, view.byteOffset, Math.floor(view.byteLength / 4)) : undefined;
      program.uniforms.set(baseName(uniform.name), { kind: "numeric", uniform, components, dimension, boolean,
        integer, stages, floatStage: floatView(stages[0]), secondFloatStage: floatView(stages[1]),
        array: isUniformArray(uniform),
        values: integer ? new Int32Array(size) : stages.length ? undefined : new Float32Array(size) });
    }
    for (const uniform of executable.samplers) {
      const state: SamplerState = { kind: "sampler", uniform, units: new Int32Array(uniform.size),
        cube: uniform.type === GL.SAMPLER_CUBE, array: isUniformArray(uniform) };
      program.samplers.push(state);
      program.uniforms.set(baseName(uniform.name), state);
    }
  }
  useProgram(program: ProgramObject | null): void {
    if (program !== null && !this.valid(program, ProgramObject)) return;
    if (program !== null && (program.deleted || !program.linkStatus)) return this.error(GL.INVALID_OPERATION);
    const previous = this.program;
    this.program = program;
    this.geometryRevision++;
    if (previous !== program) {
      this.textureStateRevision++;
      if (previous) this.releaseProgram(previous);
    }
  }
  getProgramParameter(program: ProgramObject, parameter: number): unknown {
    if (!this.valid(program, ProgramObject, true)) return null;
    if (parameter === GL.LINK_STATUS) return program.linkStatus;
    if (parameter === GL.VALIDATE_STATUS) return program.validateStatus;
    if (parameter === GL.DELETE_STATUS) return program.deleted;
    if (parameter === GL.ATTACHED_SHADERS) return program.shaders.length;
    if (parameter === GL.ACTIVE_ATTRIBUTES) return program.executable?.attributes.length ?? 0;
    if (parameter === GL.ACTIVE_UNIFORMS) return (program.executable?.uniforms.length ?? 0) + (program.executable?.samplers.length ?? 0);
    this.error(GL.INVALID_ENUM); return null;
  }
  getProgramInfoLog(program: ProgramObject): string | null {
    return this.valid(program, ProgramObject, true) ? program.log : null;
  }
  validateProgram(program: ProgramObject): void {
    if (!this.valid(program, ProgramObject)) return;
    const conflict = this.samplerTypeConflict(program);
    program.validateStatus = program.linkStatus && !conflict;
    if (conflict) program.log = "Active samplers of different types reference the same texture unit.";
    else program.log = program.linkStatus ? "" : "A successfully linked program is required for validation.";
  }
  private samplerTypeConflict(program: ProgramObject): boolean {
    if (program.samplerConflict !== undefined) return program.samplerConflict;
    const types = new Map<number, number>();
    for (const { uniform: sampler, units } of program.samplers) {
      for (const unit of units) {
        const previous = types.get(unit);
        if (previous !== undefined && previous !== sampler.type) {
          program.samplerConflict = true;
          return true;
        }
        types.set(unit, sampler.type);
      }
    }
    program.samplerConflict = false;
    return false;
  }
  getAttribLocation(program: ProgramObject, name: string): number {
    if (!this.valid(program, ProgramObject)) return -1;
    if (!program.linkStatus) { this.error(GL.INVALID_OPERATION); return -1; }
    if (!this.usableLocationName(name)) return -1;
    return program.executable!.attributes.find(attribute => attribute.name === name)?.location ?? -1;
  }
  getActiveAttrib(program: ProgramObject, index: number): { name: string; size: number; type: number } | null {
    if (!this.valid(program, ProgramObject)) return null;
    const attribute = program.executable?.attributes[index];
    if (!attribute) { this.error(GL.INVALID_VALUE); return null; }
    return { name: attribute.name, size: attribute.size, type: attribute.type };
  }
  getActiveUniform(program: ProgramObject, index: number): { name: string; size: number; type: number } | null {
    if (!this.valid(program, ProgramObject)) return null;
    const list = [...(program.executable?.uniforms ?? []), ...(program.executable?.samplers ?? [])];
    const uniform = list[index];
    if (!uniform) { this.error(GL.INVALID_VALUE); return null; }
    return { name: isUniformArray(uniform) ? `${baseName(uniform.name)}[0]` : uniform.name,
      size: uniform.size, type: uniform.type };
  }
  getUniformLocation(program: ProgramObject, name: string): UniformLocation | null {
    if (!this.valid(program, ProgramObject)) return null;
    if (!program.linkStatus) { this.error(GL.INVALID_OPERATION); return null; }
    if (!this.usableLocationName(name)) return null;
    const match = /^(.*?)(?:\[(\d+)\])?$/s.exec(name)!;
    const base = match[1]!; const index = Number(match[2] ?? 0);
    const target = program.uniforms.get(base);
    if (!target || index >= target.uniform.size) return null;
    return new UniformLocation(this.owner, program, program.generation, target, index);
  }
  deleteProgram(program: ProgramObject | null): void {
    if (program === null || !this.valid(program, ProgramObject, true)) return;
    program.deleted = true;
    this.releaseProgram(program);
  }
  private releaseProgram(program: ProgramObject): void {
    if (!program.deleted || this.program === program) return;
    this.objects.delete(program);
    const shaders = program.shaders;
    program.shaders = [];
    if (program.executable) this.compiler.releaseProgram?.(program.executable);
    program.executable = null;
    program.vertexUniforms = emptyUniforms;
    program.fragmentUniforms = emptyUniforms;
    program.uniforms.clear();
    program.samplers = [];
    for (const shader of shaders) this.releaseShader(shader);
  }
  isProgram(program: unknown): boolean {
    return !this.lost && program instanceof ProgramObject && program.owner === this.owner && (!program.deleted || this.program === program);
  }

  private validUniformLocation(location: UniformLocation): boolean {
    const program = this.program;
    if (program && location.program === program && location.owner === this.owner &&
        location.generation === program.generation && program.linkStatus) return true;
    this.error(GL.INVALID_OPERATION);
    return false;
  }

  private writeUniformComponent(state: UniformState, index: number, position: number, value: number): void {
    const values = state.values;
    if (values) {
      values[index] = state.boolean ? Number(value !== 0) : value;
      if (state.integer) {
        const stored = values[index]!;
        for (const view of state.stages) view.setInt32(position, stored, true);
      }
    } else if (state.floatStage) {
      const word = position / 4;
      state.floatStage[word] = value;
      if (state.secondFloatStage) state.secondFloatStage[word] = value;
    } else {
      for (const view of state.stages) view.setFloat32(position, value, true);
    }
  }

  private writeFloatVector(state: UniformState, index: number, offset: number, x: number, y: number, z: number,
    w?: number): void {
    const values = state.values;
    if (values) {
      values[index] = x;
      values[index + 1] = y;
      values[index + 2] = z;
      if (w !== undefined) values[index + 3] = w;
    } else if (state.floatStage) {
      const word = offset / 4;
      const stage = state.floatStage;
      stage[word] = x; stage[word + 1] = y; stage[word + 2] = z;
      if (w !== undefined) stage[word + 3] = w;
      const second = state.secondFloatStage;
      if (second) {
        second[word] = x; second[word + 1] = y; second[word + 2] = z;
        if (w !== undefined) second[word + 3] = w;
      }
    } else {
      for (const view of state.stages) {
        view.setFloat32(offset, x, true);
        view.setFloat32(offset + 4, y, true);
        view.setFloat32(offset + 8, z, true);
        if (w !== undefined) view.setFloat32(offset + 12, w, true);
      }
    }
  }

  private advanceUniformVersions(location: UniformLocation, state: UniformState): void {
    const program = location.program;
    if (state.uniform.fragmentOffset !== null && program.fragmentUniformVersion < Number.MAX_SAFE_INTEGER) {
      program.fragmentUniformVersion++;
    }
    if (state.uniform.vertexOffset !== null && program.vertexUniformVersion < Number.MAX_SAFE_INTEGER) {
      program.vertexUniformVersion++;
    }
  }

  private validSamplerUnit(unit: number): boolean {
    return Number.isInteger(unit) && unit >= 0 && unit < this.textureUnits.length;
  }

  private uniformScalar(location: UniformLocation | null, integer: boolean, components: number,
    x: number, y?: number, z?: number, w?: number): void {
    if (this.lost || location === null || !this.validUniformLocation(location)) return;
    const state = location.target;
    if (state.kind === "sampler") {
      if (!integer || components !== 1) return this.error(GL.INVALID_OPERATION);
      if (!this.validSamplerUnit(x)) return this.error(GL.INVALID_VALUE);
      state.units[location.index] = x;
      location.program.samplerConflict = undefined;
      this.textureStateRevision++;
      return;
    }
    if ((!state.boolean && integer !== state.integer) || state.dimension !== 0 || state.components !== components) {
      return this.error(GL.INVALID_OPERATION);
    }
    const index = location.index * components;
    const offset = location.index * (state.uniform.arrayStride || components * 4);
    if ((components === 3 || components === 4) && !state.array && !state.boolean && !state.integer) {
      this.writeFloatVector(state, index, offset, Number(x), Number(y), Number(z),
        components === 4 ? Number(w) : undefined);
    } else {
      this.writeUniformComponent(state, index, offset, Number(x));
      if (components > 1) this.writeUniformComponent(state, index + 1, offset + 4, Number(y));
      if (components > 2) this.writeUniformComponent(state, index + 2, offset + 8, Number(z));
      if (components > 3) this.writeUniformComponent(state, index + 3, offset + 12, Number(w));
    }
    this.advanceUniformVersions(location, state);
  }

  private uniform(location: UniformLocation | null, values: ArrayLike<number>, integer: boolean,
    components: number, matrix = 0): void {
    if (this.lost || location === null || !this.validUniformLocation(location)) return;
    const length = values.length;
    if (length < components || length % components !== 0) return this.error(GL.INVALID_VALUE);
    const state = location.target;
    if (state.kind === "sampler") {
      if (!integer || components !== 1 || (length > 1 && !state.array)) {
        return this.error(GL.INVALID_OPERATION);
      }
      const count = Math.min(length, state.units.length - location.index);
      for (let i = 0; i < count; ++i) {
        if (!this.validSamplerUnit(values[i]!)) return this.error(GL.INVALID_VALUE);
      }
      for (let i = 0; i < count; ++i) state.units[location.index + i] = values[i]!;
      location.program.samplerConflict = undefined;
      this.textureStateRevision++;
      return;
    }
    const { uniform, dimension } = state;
    if ((!state.boolean && integer !== state.integer) || dimension !== matrix || state.components !== components ||
        (length > components && !state.array)) {
      return this.error(GL.INVALID_OPERATION);
    }
    // For a single non-array float uniform, avoid per-component staging dispatch.
    if (!state.array && !state.boolean && !state.integer && values instanceof Float32Array) {
      const stride = uniform.matrixStride || 16;
      if ((components === 3 || components === 4) && dimension === 0) {
        this.writeFloatVector(state, 0, 0, values[0]!, values[1]!, values[2]!,
          components === 4 ? values[3]! : undefined);
        this.advanceUniformVersions(location, state);
        return;
      }
      const stage = state.floatStage;
      if (stage && (dimension === 3 || dimension === 4)) {
        const second = state.secondFloatStage;
        const columnWords = stride / 4;
        for (let column = 0; column < dimension; column++) {
          const source = column * dimension, dest = column * columnWords;
          for (let row = 0; row < dimension; row++) {
            const value = values[source + row]!;
            stage[dest + row] = value;
            if (second) second[dest + row] = value;
          }
        }
        this.advanceUniformVersions(location, state);
        return;
      }
    }
    const count = Math.min(length / components, uniform.size - location.index);
    for (let i = 0; i < count; i++) {
      const element = location.index + i;
      const offset = element * (uniform.arrayStride || components * 4);
      for (let component = 0; component < components; component++) {
        const value = Number(values[i * components + component]);
        const index = element * components + component;
        const position = dimension ? offset + Math.floor(component / dimension) * (uniform.matrixStride || 16)
          + component % dimension * 4 : offset + component * 4;
        this.writeUniformComponent(state, index, position, value);
      }
    }
    this.advanceUniformVersions(location, state);
  }
  uniform1f(location: UniformLocation | null, x: number): void {
    if (this.lost || location === null || !this.validUniformLocation(location)) return;
    const state = location.target;
    if (state.kind !== "numeric" || (!state.boolean && state.integer) || state.dimension !== 0 ||
        state.components !== 1) return this.error(GL.INVALID_OPERATION);
    const index = location.index;
    const offset = index * (state.uniform.arrayStride || 4);
    this.writeUniformComponent(state, index, offset, Number(x));
    this.advanceUniformVersions(location, state);
  }
  uniform2f(location: UniformLocation | null, x: number, y: number): void { this.uniformScalar(location, false, 2, x, y); }
  uniform3f(location: UniformLocation | null, x: number, y: number, z: number): void { this.uniformScalar(location, false, 3, x, y, z); }
  uniform4f(location: UniformLocation | null, x: number, y: number, z: number, w: number): void { this.uniformScalar(location, false, 4, x, y, z, w); }
  uniform1i(location: UniformLocation | null, x: number): void { this.uniformScalar(location, true, 1, x); }
  uniform2i(location: UniformLocation | null, x: number, y: number): void { this.uniformScalar(location, true, 2, x, y); }
  uniform3i(location: UniformLocation | null, x: number, y: number, z: number): void { this.uniformScalar(location, true, 3, x, y, z); }
  uniform4i(location: UniformLocation | null, x: number, y: number, z: number, w: number): void { this.uniformScalar(location, true, 4, x, y, z, w); }
  uniform1fv(location: UniformLocation | null, values: ArrayLike<number>): void { this.uniform(location, values, false, 1); }
  uniform2fv(location: UniformLocation | null, values: ArrayLike<number>): void { this.uniform(location, values, false, 2); }
  uniform3fv(location: UniformLocation | null, values: ArrayLike<number>): void { this.uniform(location, values, false, 3); }
  uniform4fv(location: UniformLocation | null, values: ArrayLike<number>): void { this.uniform(location, values, false, 4); }
  uniform1iv(location: UniformLocation | null, values: ArrayLike<number>): void { this.uniform(location, values, true, 1); }
  uniform2iv(location: UniformLocation | null, values: ArrayLike<number>): void { this.uniform(location, values, true, 2); }
  uniform3iv(location: UniformLocation | null, values: ArrayLike<number>): void { this.uniform(location, values, true, 3); }
  uniform4iv(location: UniformLocation | null, values: ArrayLike<number>): void { this.uniform(location, values, true, 4); }
  uniformMatrix2fv(location: UniformLocation | null, transpose: boolean, values: ArrayLike<number>): void {
    if (this.lost || location === null) return;
    if (transpose) return this.error(GL.INVALID_VALUE); this.uniform(location, values, false, 4, 2);
  }
  uniformMatrix3fv(location: UniformLocation | null, transpose: boolean, values: ArrayLike<number>): void {
    if (this.lost || location === null) return;
    if (transpose) return this.error(GL.INVALID_VALUE); this.uniform(location, values, false, 9, 3);
  }
  uniformMatrix4fv(location: UniformLocation | null, transpose: boolean, values: ArrayLike<number>): void {
    if (this.lost || location === null) return;
    if (transpose) return this.error(GL.INVALID_VALUE); this.uniform(location, values, false, 16, 4);
  }
  getUniform(program: ProgramObject, location: UniformLocation): unknown {
    if (!this.valid(program, ProgramObject) || !program.linkStatus || !(location instanceof UniformLocation) ||
        location.program !== program || location.owner !== this.owner || location.generation !== program.generation) {
      this.error(GL.INVALID_OPERATION); return null;
    }
    const target = location.target;
    if (target.kind === "sampler") return target.units[location.index];
    const { values, components, boolean, dimension, uniform } = target;
    if (!values) {
      const stage = target.stages[0]!;
      const offset = location.index * (uniform.arrayStride || components * 4);
      if (components === 1) return stage.getFloat32(offset, true);
      const result = new Float32Array(components);
      for (let component = 0; component < components; component++) {
        const position = dimension ? offset + Math.floor(component / dimension) * (uniform.matrixStride || 16)
          + component % dimension * 4 : offset + component * 4;
        result[component] = stage.getFloat32(position, true);
      }
      return result;
    }
    if (components === 1) return boolean ? !!values[location.index] : values[location.index];
    const result = values.slice(location.index * components, (location.index + 1) * components);
    return boolean ? [...result].map(value => !!value) : result;
  }

  supportsVertexArrayObjects(): boolean { return true; }
  enableVertexArrayObjects(): void { this.arraysEnabled = true; }
  createVertexArrayOES(): VertexArrayObject { return this.track(new VertexArrayObject(this.owner, this.profile.vertexAttributes)); }
  bindVertexArrayOES(array: VertexArrayObject | null): boolean {
    if (array) array.boundOnce = true;
    this.currentArray = array ?? this.defaultArray;
    this.geometryRevision++;
    return true;
  }
  isVertexArrayOES(array: VertexArrayObject): boolean { return array.boundOnce && !array.deleted; }
  deleteVertexArrayOES(array: VertexArrayObject): void {
    if (this.currentArray === array) this.currentArray = this.defaultArray;
    this.objects.delete(array);
    array.deleted = true;
    array.attributes.length = 0;
    array.element = null;
    this.geometryRevision++;
  }

  enableVertexAttribArray(index: number): void {
    const attribute = this.attributes[index];
    if (!attribute) return this.error(GL.INVALID_VALUE);
    attribute.enabled = true;
    this.geometryRevision++;
  }
  disableVertexAttribArray(index: number): void {
    const attribute = this.attributes[index];
    if (!attribute) return this.error(GL.INVALID_VALUE);
    attribute.enabled = false;
    this.geometryRevision++;
  }
  vertexAttribPointer(index: number, size: number, type: number, normalized: boolean, stride: number, offset: number): void {
    const attribute = this.attributes[index];
    if (!attribute || size < 1 || size > 4 || stride < 0 || stride > 255 || offset < 0) return this.error(GL.INVALID_VALUE);
    const componentBytes = vertexComponentBytes(type);
    if (!componentBytes) return this.error(GL.INVALID_ENUM);
    if (stride % componentBytes || offset % componentBytes) return this.error(GL.INVALID_OPERATION);
    if (!this.arrayBuffer && offset !== 0) return this.error(GL.INVALID_OPERATION);
    Object.assign(attribute, { buffer: this.arrayBuffer, size, type, normalized: !!normalized, stride, offset });
    this.geometryRevision++;
  }
  private constantAttribute(index: number, values: ArrayLike<number>, components: number): void {
    const attribute = this.attributes[index];
    if (!attribute) return this.error(GL.INVALID_VALUE);
    if (values.length < components) return this.error(GL.INVALID_VALUE);
    // Replace the tuple, since a published draw can still reference the previous value.
    this.constants[index] = [values[0] ?? 0, components > 1 ? values[1] ?? 0 : 0,
      components > 2 ? values[2] ?? 0 : 0, components > 3 ? values[3] ?? 1 : 1];
    this.geometryRevision++;
  }
  vertexAttrib1f(index: number, x: number): void { this.constantAttribute(index, [x], 1); }
  vertexAttrib2f(index: number, x: number, y: number): void { this.constantAttribute(index, [x, y], 2); }
  vertexAttrib3f(index: number, x: number, y: number, z: number): void { this.constantAttribute(index, [x, y, z], 3); }
  vertexAttrib4f(index: number, x: number, y: number, z: number, w: number): void { this.constantAttribute(index, [x, y, z, w], 4); }
  vertexAttrib1fv(index: number, values: ArrayLike<number>): void { this.constantAttribute(index, values, 1); }
  vertexAttrib2fv(index: number, values: ArrayLike<number>): void { this.constantAttribute(index, values, 2); }
  vertexAttrib3fv(index: number, values: ArrayLike<number>): void { this.constantAttribute(index, values, 3); }
  vertexAttrib4fv(index: number, values: ArrayLike<number>): void { this.constantAttribute(index, values, 4); }
  getVertexAttrib(index: number, parameter: number): unknown {
    if (this.lost) return null;
    const attribute = this.attributes[index];
    if (!attribute) { this.error(GL.INVALID_VALUE); return null; }
    const values: Record<number, unknown> = {
      [GL.VERTEX_ATTRIB_ARRAY_ENABLED]: attribute.enabled, [GL.VERTEX_ATTRIB_ARRAY_SIZE]: attribute.size,
      [GL.VERTEX_ATTRIB_ARRAY_TYPE]: attribute.type, [GL.VERTEX_ATTRIB_ARRAY_NORMALIZED]: attribute.normalized,
      [GL.VERTEX_ATTRIB_ARRAY_STRIDE]: attribute.stride,
      [GL.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING]: attribute.buffer,
      [GL.CURRENT_VERTEX_ATTRIB]: new Float32Array(this.constants[index]!),
    };
    if (parameter in values) return values[parameter];
    this.error(GL.INVALID_ENUM); return null;
  }
  getVertexAttribOffset(index: number, parameter: number): number {
    if (this.lost) return 0;
    if (!this.attributes[index]) { this.error(GL.INVALID_VALUE); return 0; }
    if (parameter !== GL.VERTEX_ATTRIB_ARRAY_POINTER) { this.error(GL.INVALID_ENUM); return 0; }
    return this.attributes[index]!.offset;
  }

  private vertexInputPlan(program: ProgramObject, executable: LinkedProgram): VertexInputPlan {
    const array = this.currentArray;
    const revision = this.geometryRevision;
    const cached = this.lastVertexInputPlan;
    if (cached && cached.array === array && cached.executable === executable && cached.revision === revision &&
        revision < Number.MAX_SAFE_INTEGER) return cached;

    const hasMissingEnabledBuffer = array.attributes.some(attribute => attribute.enabled && !attribute.buffer);
    const attributes: AttributeSnapshot[] = [];
    let minAddressableVertices = Infinity;
    let hasEnabledActiveInput = false;
    // No active stream can be used until every enabled slot has a buffer, even inactive slots.
    if (!hasMissingEnabledBuffer) {
      for (const active of program.vertexInputs) {
        const attribute = array.attributes[active.location]!;
        const buffer = attribute.enabled ? attribute.buffer : null;
        if (buffer) {
          hasEnabledActiveInput = true;
          const elementBytes = attribute.size * vertexComponentBytes(attribute.type);
          const stride = attribute.stride || elementBytes;
          const capacity = Math.max(0, 1 + Math.floor((buffer.data.byteLength - attribute.offset - elementBytes) / stride));
          minAddressableVertices = Math.min(minAddressableVertices, capacity);
        }
        attributes.push({ location: active.location, shaderType: active.type,
          size: attribute.size, type: attribute.type, normalized: attribute.normalized,
          stride: attribute.stride, offset: attribute.offset, data: buffer?.data ?? null,
          bufferVersion: buffer?.executionVersion, constant: this.constants[active.location]! });
      }
    }
    // The host can retain these descriptors. Only replace the plan, never edit its published entries.
    return this.lastVertexInputPlan = { array, executable, revision, hasMissingEnabledBuffer,
      attributes, minAddressableVertices, hasEnabledActiveInput };
  }

  private indexSnapshot(buffer: BufferObject, type: number, offset: number): IndexSnapshot {
    const bufferVersion = buffer.executionVersion;
    const cached = this.lastIndexSnapshot;
    if (cached && cached.bufferVersion === bufferVersion && cached.type === type && cached.offset === offset) return cached;
    return this.lastIndexSnapshot = { data: buffer.data, bufferVersion, type, offset };
  }

  private sampledTextures(program: ProgramObject, executable: LinkedProgram): TextureBinding[] | null {
    if (!program.samplers.length) return emptyTextures;
    const framebuffer = this.framebuffer;
    const revision = this.textureStateRevision;
    const plan = this.lastSampledTexturePlan;
    if (!framebuffer && plan && plan.executable === executable && plan.revision === revision &&
        revision < Number.MAX_SAFE_INTEGER) return plan.textures;

    const textures: TextureBinding[] = [];
    for (const { uniform: sampler, units, cube } of program.samplers) {
      for (const unit of units) {
        const binding = this.textureUnits[unit]!;
        if (!cube && sampler.type !== GL.SAMPLER_2D) return unsupported("sampler type");
        const texture = cube ? binding.cubeMap : binding.texture2D;
        let mipImages = texture?.sampledImages;
        let levels: number;
        if (mipImages) {
          levels = cube ? mipImages.length / CUBE_FACES.length : mipImages.length;
        } else {
          const images: TextureStorage[] = [];
          levels = texture ? textureSamplingLevelCount(texture, this.floatLinearTextures, images) : 0;
          if (cube && levels === 1) {
            for (const face of CUBE_FACES) images.push(texture!.image(face)!.storage!);
          }
          mipImages = images;
          if ((levels > 1 || (levels === 1 && cube)) && this.resources && texture) texture.sampledImages = images;
        }
        if (framebuffer?.color === texture && levels > framebuffer.colorLevel) {
          this.error(GL.INVALID_OPERATION);
          return null;
        }
        const parameters = texture?.parameters ?? fallbackTextureParameters;
        if (levels > 1 && texture) {
          textures.push({ dimension: cube ? "cube" : "2d", storage: null, parameters, mipImages });
        } else if (cube) {
          const snapshot: TextureBinding = { dimension: "cube", storage: null, parameters };
          if (levels) snapshot.cubeFaces = mipImages;
          textures.push(snapshot);
        } else textures.push({ storage: levels ? texture!.storage : null, parameters });
      }
    }
    if (!framebuffer) this.lastSampledTexturePlan = { executable, revision, textures };
    return textures;
  }

  drawArrays(mode: number, first: number, count: number): void { this.draw(mode, first, count, undefined, 0); }
  drawElements(mode: number, count: number, type: number, offset: number): void {
    this.draw(mode, 0, count, type === undefined ? 0 : type, offset);
  }
  private draw(mode: number, first: number, count: number, indexType: number | undefined, indexOffset: number): void {
    if (this.drawing) {
      this.lastDrawProof = undefined;
      this.drawInterrupted = true;
      this.validateDraw(mode, first, count, indexType, indexOffset);
      return;
    }
    if (this.lost) return;
    this.drawing = true;
    this.drawInterrupted = false;
    try {
      this.validateDraw(mode, first, count, indexType, indexOffset);
    } catch (cause) {
      this.lastDrawProof = undefined;
      throw cause;
    } finally {
      this.drawing = false;
    }
  }

  private matchesDrawState(proof: RepeatDrawProof): boolean {
    const { program, executable, vertexPlan } = proof;
    return !this.framebuffer && this.program === program && program.linkStatus &&
      program.executable === executable && program.generation === proof.generation &&
      this.currentArray === vertexPlan.array && this.geometryRevision === vertexPlan.revision &&
      (proof.indexType === undefined ||
        (this.elementBuffer === proof.element && proof.element!.executionVersion === proof.elementVersion)) &&
      this.lastRasterSnapshot === proof.raster && this.textureStateRevision === proof.textureRevision;
  }

  private validateDraw(mode: number, first: number, count: number, indexType: number | undefined, indexOffset: number): void {
    if (this.lost) return;
    const previous = this.lastDrawProof;
    const end = first + count;
    const sameRange = previous && Object.is(previous.first, first) && previous.count === count;
    const varyingRange = previous && !sameRange && indexType === undefined && this.host.drawRangeRepeat &&
      first >= 0 && count > 0 && count <= 0x7fff_ffff && end <= 0x8000_0000 &&
      Number.isInteger(first) && Number.isInteger(count) && end <= previous.vertexPlan.minAddressableVertices;
    const proof = previous && mode === GL.TRIANGLES && (sameRange || varyingRange) && previous.indexType === indexType &&
      Object.is(previous.indexOffset, indexOffset) &&
      previous.elementIndexUint === this.elementIndexUint && this.matchesDrawState(previous) ? previous : undefined;

    let element: BufferObject | null = null;
    let indexBytes = 0;
    let program: ProgramObject;
    let executable: LinkedProgram;
    let plan: VertexInputPlan;
    let drawMode: DrawOperation["mode"];
    if (proof) {
      drawMode = GL.TRIANGLES;
      ({ program, executable, vertexPlan: plan, element } = proof);
    } else {
      this.lastDrawProof = undefined;
      if (!isDrawMode(mode)) return this.error(GL.INVALID_ENUM);
      drawMode = mode;
      if (first < 0 || count < 0 || !Number.isInteger(first) || !Number.isInteger(count)) return this.error(GL.INVALID_VALUE);
      if (indexType !== undefined) {
        if (indexType !== GL.UNSIGNED_BYTE && indexType !== GL.UNSIGNED_SHORT
          && !(indexType === GL.UNSIGNED_INT && this.elementIndexUint)) return this.error(GL.INVALID_ENUM);
        if (indexOffset < 0) return this.error(GL.INVALID_VALUE);
        element = this.elementBuffer;
        indexBytes = elementIndexBytes(indexType);
        if (!element || !Number.isInteger(indexOffset) || indexOffset % indexBytes) return this.error(GL.INVALID_OPERATION);
      }
      const current = this.program;
      if (!current?.linkStatus || !current.executable) return this.error(GL.INVALID_OPERATION);
      program = current;
      executable = current.executable;
      plan = this.vertexInputPlan(program, executable);
      if (plan.hasMissingEnabledBuffer) return this.error(GL.INVALID_OPERATION);
      if (this.samplerTypeConflict(program)) return this.error(GL.INVALID_OPERATION);
    }
    const generation = program.generation;
    const indexedBuffer = element;
    const elementVersion = proof ? proof.elementVersion : element?.executionVersion;
    const elementIndexUint = this.elementIndexUint;
    const textureRevision = this.textureStateRevision;
    const target = this.target(); if (!target || this.lost) return;
    const stencil = this.state.stencilTest &&
      (target.isDefault ? !!this.contextAttributes.stencil : isStencilRenderbufferFormat(target.depthFormat));
    if (proof) {
      if (this.lastDrawProof === proof && target === proof.target && stencil === proof.stencil && !this.lost &&
          elementIndexUint === this.elementIndexUint && this.matchesDrawState(proof)) {
        const vertexVersion = program.vertexUniformVersion, fragmentVersion = program.fragmentUniformVersion;
        const cleanVertex = vertexVersion === proof.vertexVersion && vertexVersion < Number.MAX_SAFE_INTEGER;
        const cleanFragment = fragmentVersion === proof.fragmentVersion && fragmentVersion < Number.MAX_SAFE_INTEGER;
        const surfaceObserved = this.canvas.readSize !== undefined;
        const appended = varyingRange
          ? cleanFragment && this.host.drawRangeRepeat!(proof.anchor, first, count, cleanVertex ? undefined : program.vertexUniforms, surfaceObserved)
          : this.host.drawRepeatUniforms?.(proof.anchor, program.vertexUniforms, program.fragmentUniforms, cleanFragment, surfaceObserved);
        if (!appended) {
          proof.anchor = this.emitDraw(program, executable, drawMode, first, count, target, proof.raster,
            plan.attributes, indexType === undefined ? end : proof.vertexCount, proof.indices, proof.textures);
        } else this.schedule();
        proof.first = first;
        proof.count = count;
        proof.vertexVersion = vertexVersion;
        proof.fragmentVersion = fragmentVersion;
        return;
      }
      // Keep the prefix observed before the getter(s), even if they changed
      // state. In particular, do not retry earlier validation or read them twice.
      this.lastDrawProof = undefined;
      indexBytes = indexType === undefined ? 0 : elementIndexBytes(indexType);
    }
    if (stencil) {
      const { stencilFront: front, stencilBack: back } = this.state;
      if (((front.writeMask ^ back.writeMask) & 0xff) || ((front.valueMask ^ back.valueMask) & 0xff)
        || stencilReference(front.reference) !== stencilReference(back.reference)) return this.error(GL.INVALID_OPERATION);
    }
    let vertices = first + count;
    if (element && count) {
      const end = indexOffset + count * indexBytes;
      if (end > element.data.byteLength) return this.error(GL.INVALID_OPERATION);
      if (indexType === GL.UNSIGNED_INT && !plan.hasEnabledActiveInput) {
        // WebGL1 shaders cannot observe an index without an enabled vertex input.
        element = null;
        vertices = count;
      } else {
        vertices = element.indexedVertexCount(indexOffset, end, indexBytes);
      }
    }
    if (count > 0 && vertices > plan.minAddressableVertices) return this.error(GL.INVALID_OPERATION);
    const textures = this.sampledTextures(program, executable);
    if (!textures) return;
    if (indexType === undefined && count > 0 && end > 0x8000_0000) return this.error(GL.INVALID_OPERATION);
    if (!count || !target.width || !target.height ||
        (mode >= GL.TRIANGLES && this.state.cull && this.state.cullFace === GL.FRONT_AND_BACK)) return;
    const raster = this.captureRaster();
    const indices = element ? this.indexSnapshot(element, indexType!, indexOffset) : null;
    // The fallback may have observed state changes at the target boundary.
    // Only certify one coherent state, and never arm for host-clipped draws.
    const repeatable = !this.drawInterrupted && !this.lost &&
      mode === GL.TRIANGLES && target.isDefault && count > 0 && count <= 0x7fff_ffff &&
      first <= 0x7fff_ffff && (indexType !== undefined || end <= 0x8000_0000) &&
      Number.isSafeInteger(indexOffset) && !Object.is(indexOffset, -0) &&
      generation < Number.MAX_SAFE_INTEGER && plan.revision < Number.MAX_SAFE_INTEGER &&
      textureRevision === this.textureStateRevision && textureRevision < Number.MAX_SAFE_INTEGER && hasDrawableArea(target, raster);
    const vertexVersion = program.vertexUniformVersion, fragmentVersion = program.fragmentUniformVersion;
    const anchor = this.emitDraw(program, executable, drawMode, first, count, target, raster, plan.attributes, vertices, indices, textures);
    if (repeatable && !this.drawInterrupted && !this.lost && this.lastDefaultTarget === target &&
        elementIndexUint === this.elementIndexUint) {
      const candidate: RepeatDrawProof = {
        first, count, indexType, indexOffset, program, executable, generation, vertexPlan: plan, element: indexedBuffer,
        elementVersion, elementIndexUint, textureRevision, raster, stencil, target, vertexCount: vertices, indices, textures,
        anchor, vertexVersion, fragmentVersion,
      };
      if (this.matchesDrawState(candidate)) this.lastDrawProof = candidate;
    }
  }

  private emitDraw(program: ProgramObject, executable: LinkedProgram, mode: DrawOperation["mode"], first: number, count: number,
    target: TargetSnapshot, raster: RasterState, attributes: AttributeSnapshot[], vertices: number,
    indices: IndexSnapshot | null, textures: TextureBinding[]): DrawOperation {
    const vertexUniforms = this.uniformSnapshots.copy(program.vertexUniforms);
    let fragmentUniforms: Uint8Array = emptyUniforms;
    let fragmentUniformUnchanged = false;
    if (executable.fragmentUniformBufferSize > 0) {
      const version = program.fragmentUniformVersion;
      const last = this.lastFragment;
      if (last?.program === program && last.executable === executable && last.generation === program.generation &&
          last.version === version && version < Number.MAX_SAFE_INTEGER) {
        fragmentUniforms = last.snapshot;
        fragmentUniformUnchanged = true;
      } else {
        fragmentUniforms = this.uniformSnapshots.copy(program.fragmentUniforms);
        this.lastFragment = { program, executable, generation: program.generation, version, snapshot: fragmentUniforms };
      }
    } else this.lastFragment = undefined;
    const draw = { program: executable, mode, target, state: raster,
      attributes, vertexCount: vertices, first, count, indices,
      vertexUniforms, fragmentUniforms, fragmentUniformUnchanged,
      textures };
    this.host.draw(draw, target.isDefault && this.canvas.readSize !== undefined);
    this.wroteColorTarget();
    this.schedule();
    return draw;
  }

  createTexture(): TextureObject | null { return this.lost ? null : this.track(new TextureObject(this.owner)); }
  activeTexture(texture: number): void {
    const unit = texture - GL.TEXTURE0;
    if (!Number.isInteger(unit) || unit < 0 || unit >= this.textureUnits.length) return this.error(GL.INVALID_ENUM);
    this.activeUnit = unit;
  }
  bindTexture(target: number, texture: TextureObject | null): void {
    if (target !== GL.TEXTURE_2D && target !== GL.TEXTURE_CUBE_MAP) return this.error(GL.INVALID_ENUM);
    if (texture !== null && !this.valid(texture, TextureObject)) return;
    if (texture && texture.target !== null && texture.target !== target) {
      return this.error(GL.INVALID_OPERATION);
    }
    if (texture) { texture.target = target; texture.initialized = true; }
    const unit = this.textureUnits[this.activeUnit]!;
    if (target === GL.TEXTURE_2D) unit.texture2D = texture;
    else unit.cubeMap = texture;
    this.textureStateRevision++;
  }
  texParameteri(target: number, parameter: number, value: number): void {
    const texture = this.boundTexture(target); if (texture === undefined) return;
    if (!texture) return this.error(GL.INVALID_OPERATION);
    if (parameter === GL.TEXTURE_MAG_FILTER && (value === GL.NEAREST || value === GL.LINEAR)) texture.setParameter("magFilter", value);
    else if (parameter === GL.TEXTURE_MIN_FILTER && [GL.NEAREST, GL.LINEAR, GL.NEAREST_MIPMAP_NEAREST,
      GL.LINEAR_MIPMAP_NEAREST, GL.NEAREST_MIPMAP_LINEAR, GL.LINEAR_MIPMAP_LINEAR].includes(value as 0x2600)) texture.setParameter("minFilter", value);
    else if ((parameter === GL.TEXTURE_WRAP_S || parameter === GL.TEXTURE_WRAP_T) &&
      [GL.REPEAT, GL.CLAMP_TO_EDGE, GL.MIRRORED_REPEAT].includes(value as 0x2901)) {
      if (parameter === GL.TEXTURE_WRAP_S) texture.setParameter("wrapS", value); else texture.setParameter("wrapT", value);
    } else return this.error(GL.INVALID_ENUM);
    this.textureStateRevision++;
  }
  texParameterf(target: number, parameter: number, value: number): void { this.texParameteri(target, parameter, value); }
  getTexParameter(target: number, parameter: number): unknown {
    const texture = this.boundTexture(target); if (texture === undefined) return null;
    if (!texture) { this.error(GL.INVALID_OPERATION); return null; }
    const values: Record<number, number> = { [GL.TEXTURE_MIN_FILTER]: texture.parameters.minFilter,
      [GL.TEXTURE_MAG_FILTER]: texture.parameters.magFilter, [GL.TEXTURE_WRAP_S]: texture.parameters.wrapS,
      [GL.TEXTURE_WRAP_T]: texture.parameters.wrapT };
    if (parameter in values) return values[parameter]; this.error(GL.INVALID_ENUM); return null;
  }
  compressedTexImage2D(target: number): void {
    const texture = this.boundImageTexture(target);
    if (texture !== undefined) this.error(texture === null ? GL.INVALID_OPERATION : GL.INVALID_ENUM);
  }
  compressedTexSubImage2D(target: number): void { this.compressedTexImage2D(target); }

  private allocatePixels(width: number, height: number, bytesPerPixel = 4): Uint8Array | null {
    try { return new Uint8Array(width * height * bytesPerPixel); }
    catch { this.error(GL.OUT_OF_MEMORY); return null; }
  }
  private pixelData(width: number, height: number, format: number, type: number, source: unknown): Uint8Array | null {
    if (format === SRGB.SRGB_EXT) format = GL.RGB;
    else if (format === SRGB.SRGB_ALPHA_EXT) format = GL.RGBA;
    const float = type === GL.FLOAT;
    const packed = !float && type !== GL.UNSIGNED_BYTE;
    const components = format === GL.RGBA ? 4 : format === GL.RGB ? 3 : format === GL.LUMINANCE_ALPHA ? 2 : 1;
    let bytes: Uint8Array;
    let stride: number;
    const upload = source && typeof source === "object" && "bytes" in source && "viewType" in source
      ? source as PixelUpload : null;
    const typedSource = ArrayBuffer.isView(source) || upload !== null;
    const domSource = upload?.source === "dom" || upload?.source === "dom-converted";
    const converted = upload?.source === "dom-converted";
    const packedView = packed && !domSource;
    const pixelBytes = domSource ? 4 : packed ? 2 : components * (float ? 4 : 1);
    if (source === null) {
      const pixels = this.allocatePixels(width, height, float ? 16 : 4); if (!pixels) return null;
      if (float) {
        if (format === GL.RGB || format === GL.LUMINANCE) {
          const rgba = new DataView(pixels.buffer);
          for (let i = 12; i < pixels.length; i += 16) rgba.setFloat32(i, 1, true);
        }
        return pixels;
      }
      if (format === GL.RGB || format === GL.LUMINANCE) {
        for (let pixel = 0; pixel < width * height; pixel++) pixels[pixel * 4 + 3] = 255;
      }
      return pixels;
    }
    if (typedSource) {
      const tag = upload?.viewType ?? Object.prototype.toString.call(source).slice(8, -1);
      const matchesView = float && !domSource ? tag === "Float32Array" : packedView
        ? tag === "Uint16Array" : tag === "Uint8Array" || tag === "Uint8ClampedArray";
      if (!matchesView) {
        this.error(GL.INVALID_OPERATION); return null;
      }
      bytes = upload?.bytes ?? bytesOf(source as ArrayBufferView);
      const rowBytes = width * pixelBytes;
      stride = domSource ? rowBytes : Math.ceil(rowBytes / this.unpackAlignment) * this.unpackAlignment;
      const required = width && height ? (height - 1) * stride + rowBytes : 0;
      if (bytes.byteLength < required) {
        this.error(GL.INVALID_OPERATION); return null;
      }
    } else {
      this.error(GL.INVALID_VALUE); return null;
    }
    const pixels = this.allocatePixels(width, height, float ? 16 : 4); if (!pixels) return null;
    if (float) {
      const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const rgba = new DataView(pixels.buffer);
      for (let y = 0; y < height; y++) {
        const row = (this.unpackFlipY && !converted ? height - 1 - y : y) * stride;
        for (let x = 0; x < width; x++) {
          const start = row + x * pixelBytes;
          const component = (i: number) => domSource ? bytes[start + i]! / 255 : input.getFloat32(start + i * 4, upload !== null || littleEndian);
          const luminance = format === GL.LUMINANCE || format === GL.LUMINANCE_ALPHA;
          const r = format === GL.ALPHA ? 0 : component(0);
          const g = format === GL.ALPHA ? 0 : luminance ? r : component(1);
          const b = format === GL.ALPHA ? 0 : luminance ? r : component(2);
          const a = format === GL.RGB || format === GL.LUMINANCE ? 1 : domSource || format === GL.RGBA
            ? component(3) : format === GL.LUMINANCE_ALPHA ? component(1) : component(0);
          const factor = this.unpackPremultiply && !converted ? (domSource ? component(3) : a) : 1;
          const dst = (y * width + x) * 16;
          rgba.setFloat32(dst, r * factor, true);
          rgba.setFloat32(dst + 4, g * factor, true);
          rgba.setFloat32(dst + 8, b * factor, true);
          rgba.setFloat32(dst + 12, a, true);
        }
      }
      return pixels;
    }
    const words = packedView ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null;
    const expand = (value: number, mask: number) => Math.round(value * 255 / mask);
    const quantize = (value: number, bits: number) => expand(value >>> (8 - bits), (1 << bits) - 1);
    const rgbBits = type === GL.UNSIGNED_SHORT_4_4_4_4 ? 4 : 5;
    const greenBits = type === GL.UNSIGNED_SHORT_5_6_5 ? 6 : rgbBits;
    const alphaBits = type === GL.UNSIGNED_SHORT_4_4_4_4 ? 4 : 1;
    const wordLittleEndian = upload !== null || littleEndian;
    for (let y = 0; y < height; y++) {
      const sourceY = this.unpackFlipY && !converted ? height - 1 - y : y;
      for (let x = 0; x < width; x++) {
        const offset = sourceY * stride + x * pixelBytes;
        const destination = (y * width + x) * 4;
        let r: number, g: number, b: number, a: number;
        if (words) {
          const word = words.getUint16(offset, wordLittleEndian);
          if (type === GL.UNSIGNED_SHORT_5_6_5) {
            r = expand(word >>> 11, 31);
            g = expand((word >>> 5) & 63, 63);
            b = expand(word & 31, 31);
            a = 255;
          } else if (type === GL.UNSIGNED_SHORT_4_4_4_4) {
            r = expand(word >>> 12, 15);
            g = expand((word >>> 8) & 15, 15);
            b = expand((word >>> 4) & 15, 15);
            a = expand(word & 15, 15);
          } else {
            r = expand(word >>> 11, 31);
            g = expand((word >>> 6) & 31, 31);
            b = expand((word >>> 1) & 31, 31);
            a = (word & 1) * 255;
          }
        } else {
          r = bytes[offset] ?? 0; g = bytes[offset + 1] ?? 0;
          b = bytes[offset + 2] ?? 0; a = bytes[offset + 3] ?? 255;
        }
        const sourceAlpha = a;
        if (format === GL.RGB) a = 255;
        if (format === GL.ALPHA) {
          if (!domSource) a = r;
          r = g = b = 0;
        }
        if (format === GL.LUMINANCE) { a = 255; g = b = r; }
        if (format === GL.LUMINANCE_ALPHA) {
          if (!domSource) a = g;
          g = b = r;
        }
        const alpha = domSource ? sourceAlpha : a;
        const factor = this.unpackPremultiply && !converted ? alpha / 255 : 1;
        r = Math.round(r * factor); g = Math.round(g * factor); b = Math.round(b * factor);
        // DOM extraction delivers RGBA8 even when the upload requests fewer bits per channel.
        if (domSource && packed) {
          r = quantize(r, rgbBits); g = quantize(g, greenBits);
          b = quantize(b, rgbBits); a = quantize(a, alphaBits);
        }
        pixels[destination] = r; pixels[destination + 1] = g;
        pixels[destination + 2] = b; pixels[destination + 3] = a;
      }
    }
    return pixels;
  }
  private validateDomSource(width: number, height: number, sourceValid: boolean): boolean {
    if (!sourceValid || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
        width <= 0 || height <= 0) {
      this.error(GL.INVALID_VALUE);
      return false;
    }
    return true;
  }
  private validateTextureFormat(format: number, type: number): boolean {
    const srgb = this.srgbTextures && isSrgbTextureFormat(format);
    if ((!srgb && ![GL.RGBA, GL.RGB, GL.ALPHA, GL.LUMINANCE, GL.LUMINANCE_ALPHA].includes(format as 0x1908)) ||
        !(type === GL.FLOAT && this.floatTextures) && ![GL.UNSIGNED_BYTE, GL.UNSIGNED_SHORT_5_6_5, GL.UNSIGNED_SHORT_4_4_4_4,
          GL.UNSIGNED_SHORT_5_5_5_1].includes(type as 0x1401)) {
      this.error(GL.INVALID_ENUM); return false;
    }
    if (srgb && type !== GL.UNSIGNED_BYTE || (type !== GL.FLOAT && type !== GL.UNSIGNED_BYTE && format !== (type === GL.UNSIGNED_SHORT_5_6_5 ? GL.RGB : GL.RGBA))) {
      this.error(GL.INVALID_OPERATION); return false;
    }
    return true;
  }
  private validateTextureImage(target: number, level: number, internalFormat: number,
    width: number, height: number, border: number, format: number, type: number): TextureObject | null {
    const texture = this.boundImageTexture(target);
    if (texture === undefined) return null;
    if (!texture) { this.error(GL.INVALID_OPERATION); return null; }
    const levelLimit = Math.floor(this.host.limits.maxTextureDimension2D / 2 ** level);
    if (!Number.isInteger(level) || level < 0 || !levelLimit || width < 0 || height < 0
        || !Number.isInteger(width) || !Number.isInteger(height) || width > levelLimit || height > levelLimit
        || border !== 0 || (target !== GL.TEXTURE_2D && width !== height)
        || (level > 0 && (!isPowerOfTwo(width) || !isPowerOfTwo(height)))) {
      this.error(GL.INVALID_VALUE); return null;
    }
    if (!this.validateTextureFormat(format, type)) return null;
    if (internalFormat !== format) { this.error(GL.INVALID_OPERATION); return null; }
    return texture;
  }
  private validateTextureSubImage(target: number, level: number, x: number, y: number,
    width: number, height: number, format?: number, type: number = GL.UNSIGNED_BYTE): TextureObject | null {
    const texture = this.boundImageTexture(target);
    if (texture === undefined) return null;
    if (!Number.isInteger(level) || level < 0 || 2 ** level > this.host.limits.maxTextureDimension2D) {
      this.error(GL.INVALID_VALUE); return null;
    }
    const image = texture?.image(target, level);
    if (!image?.storage) { this.error(GL.INVALID_OPERATION); return null; }
    if (x < 0 || y < 0 || width < 0 || height < 0 || !Number.isInteger(width) || !Number.isInteger(height) ||
        x + width > image.storage.width || y + height > image.storage.height) {
      this.error(GL.INVALID_VALUE); return null;
    }
    if (format !== undefined) {
      if (!this.validateTextureFormat(format, type)) return null;
      if (format !== image.format || type !== image.type) { this.error(GL.INVALID_OPERATION); return null; }
    }
    return texture;
  }
  prepareDomTextureUpload(request: DomTextureUploadRequest): DomTextureUploadPlan | null {
    if (this.lost) return null;
    if (request.closedVideoFrame) {
      if (this.boundImageTexture(request.target) !== undefined) this.error(GL.INVALID_OPERATION);
      return null;
    }
    if (!this.validateDomSource(request.width, request.height, request.sourceValid)) return null;
    if (request.sourceContextLost) { this.error(GL.INVALID_OPERATION); return null; }
    const texture = request.operation === "texSubImage2D"
      ? this.validateTextureSubImage(request.target, request.level, request.x, request.y,
        request.width, request.height, request.format, request.type)
      : this.validateTextureImage(request.target, request.level, request.internalFormat,
        request.width, request.height, 0, request.format, request.type);
    return texture ? { flipY: this.unpackFlipY, premultiplyAlpha: this.unpackPremultiply,
      colorSpaceConversion: this.unpackColorSpace } : null;
  }
  copyTexImage2D(target: number, level: number, format: number, x: number, y: number,
    width: number, height: number, border: number): void {
    const texture = this.validateTextureImage(target, level, format, width, height, border, format, GL.UNSIGNED_BYTE);
    if (texture && isSrgbTextureFormat(format)) return this.error(GL.INVALID_ENUM);
    if (texture) this.copyFramebufferImage(texture, target, level, format, null, 0, 0, x, y, width, height);
  }

  copyTexSubImage2D(target: number, level: number, x: number, y: number, sourceX: number, sourceY: number,
    width: number, height: number): void {
    const texture = this.validateTextureSubImage(target, level, x, y, width, height);
    if (!texture) return;
    const image = texture.image(target, level)!;
    this.copyFramebufferImage(texture, target, level, image.format, image, x, y, sourceX, sourceY, width, height);
  }

  private copyFramebufferImage(texture: TextureObject, target: number, level: number, format: number,
    parent: TextureImage | null, x: number, y: number, sourceX: number, sourceY: number,
    width: number, height: number): void {
    const source = this.target();
    if (!source) return;
    const sourceHasAlpha = source.isDefault ? this.contextAttributes.alpha : !source.colorOpaque;
    if (isSrgbTextureFormat(format) || source.color?.texelFormat === "rgba8unorm-srgb" ||
        parent?.type === GL.FLOAT || (!sourceHasAlpha && format !== GL.RGB && format !== GL.LUMINANCE)
      || (this.framebuffer?.color === texture && this.framebuffer.colorTarget === target && this.framebuffer.colorLevel === level)) {
      return this.error(GL.INVALID_OPERATION);
    }
    if (parent && (width === 0 || height === 0 || sourceX >= source.width || sourceY >= source.height
      || sourceX + width <= 0 || sourceY + height <= 0)) return;
    const type = parent?.type ?? GL.UNSIGNED_BYTE;
    this.textureStateRevision++;
    const copy: TextureCopy = { source, sourceX, sourceY, x, y, width, height, format, type };
    const image = texture.image(target, level) ?? { storage: null, generation: 0, version: 0, format, type };
    const previous = image.storage;
    const previousVersion = parent && this.resources ? this.textureVersion(texture, target, level) : null;
    if (!parent) image.generation++;
    image.version++;
    image.format = format;
    image.type = type;
    texture.setImage(target, level, image);
    const imageWidth = parent?.storage?.width ?? width;
    const imageHeight = parent?.storage?.height ?? height;
    if (this.resources) {
      const version = this.textureVersion(texture, target, level);
      this.resources.apply({ kind: "copy-texture", version, previous: previousVersion,
        width: imageWidth, height: imageHeight, copy });
      image.storage = this.resources.texture(version);
      texture.sampledImages = undefined;
    } else {
      image.storage = { width: imageWidth, height: imageHeight, generation: image.generation, copy,
        ...(parent ? { parent: previous! } : {}) };
      this.host.replaceStorage(previous, image.storage);
    }
    this.schedule();
  }
  texImage2D(...arguments_: unknown[]): void {
    const [target, level, internalFormat] = arguments_ as number[];
    const dimensions = arguments_.length === 9;
    const source = arguments_[dimensions ? 8 : 5];
    const sourceImage = source as { width?: number; height?: number; naturalWidth?: number; naturalHeight?: number; videoWidth?: number; videoHeight?: number } | null;
    const width = Number(dimensions ? arguments_[3] : sourceImage?.naturalWidth ?? sourceImage?.videoWidth ?? sourceImage?.width);
    const height = Number(dimensions ? arguments_[4] : sourceImage?.naturalHeight ?? sourceImage?.videoHeight ?? sourceImage?.height);
    const border = dimensions ? Number(arguments_[5]) : 0;
    const format = Number(arguments_[dimensions ? 6 : 3]);
    const type = Number(arguments_[dimensions ? 7 : 4]);
    const upload = source && typeof source === "object" && "bytes" in source && "viewType" in source
      ? source as PixelUpload : null;
    if (upload?.source && !this.validateDomSource(width, height, true)) return;
    const texture = this.validateTextureImage(target!, level!, internalFormat!, width, height, border, format, type);
    if (!texture) return;
    const data = this.pixelData(width, height, format, type, source); if (!data) return;
    this.textureStateRevision++;
    const image: TextureImage = texture.image(target!, level!) ?? { storage: null, generation: 0, version: 0, format, type };
    const previous = image.storage;
    image.generation++; image.version++; image.format = format; image.type = type;
    texture.setImage(target!, level!, image);
    const texelFormat = type === GL.FLOAT ? "rgba32float" : isSrgbTextureFormat(format) ? "rgba8unorm-srgb" : undefined;
    if (this.resources) {
      const version = this.textureVersion(texture, target!, level!);
      this.resources.apply({ kind: "define-texture", version, width, height, data, texelFormat });
      image.storage = this.resources.texture(version);
      texture.sampledImages = undefined;
    } else {
      image.storage = { width, height, generation: image.generation, data, texelFormat };
      this.host.replaceStorage(previous, image.storage);
    }
    this.schedule();
  }
  texSubImage2D(...arguments_: unknown[]): void {
    const [target, level, x, y] = arguments_ as number[];
    const dimensions = arguments_.length === 9;
    const source = arguments_[dimensions ? 8 : 6];
    const sourceImage = source as { width?: number; height?: number; naturalWidth?: number; naturalHeight?: number } | null;
    const width = Number(dimensions ? arguments_[4] : sourceImage?.naturalWidth ?? sourceImage?.width);
    const height = Number(dimensions ? arguments_[5] : sourceImage?.naturalHeight ?? sourceImage?.height);
    const format = Number(arguments_[dimensions ? 6 : 4]);
    const type = Number(arguments_[dimensions ? 7 : 5]);
    const upload = source && typeof source === "object" && "bytes" in source && "viewType" in source
      ? source as PixelUpload : null;
    if (upload?.source && !this.validateDomSource(width, height, true)) return;
    const texture = this.validateTextureSubImage(target!, level!, x!, y!, width, height, format, type);
    if (!texture) return;
    if (source === null) return this.error(GL.INVALID_VALUE);
    const data = this.pixelData(width, height, format, type, source); if (!data) return;
    if (width === 0 || height === 0) return;
    this.textureStateRevision++;
    const image = texture.image(target!, level!)!;
    const previous = image.storage!;
    const previousVersion = this.resources ? this.textureVersion(texture, target!, level!) : null;
    image.version++;
    if (this.resources) {
      const version = this.textureVersion(texture, target!, level!);
      this.resources.apply({ kind: "update-texture", version, previous: previousVersion!,
        x: x!, y: y!, width, height, data });
      image.storage = this.resources.texture(version);
    } else {
      image.storage = { width: previous.width, height: previous.height,
        generation: image.generation, parent: previous, ...(previous.texelFormat ? { texelFormat: previous.texelFormat } : {}),
        update: { x: x!, y: y!, width, height, data } };
      this.host.replaceStorage(previous, image.storage);
    }
    texture.sampledImages = undefined;
    this.schedule();
  }
  generateMipmap(target: number): void {
    const texture = this.boundTexture(target);
    if (texture === undefined) return;
    if (texture === null) return this.error(GL.INVALID_OPERATION);
    const base = textureBase(texture);
    if (!base?.storage || isSrgbTextureFormat(base.format) || !isPowerOfTwo(base.storage.width) || !isPowerOfTwo(base.storage.height)) {
      return this.error(GL.INVALID_OPERATION);
    }
    const { width, height } = base.storage;
    const targets = textureTargets(texture);
    const levels = Math.floor(Math.log2(Math.max(width, height)));
    for (let level = 1; level <= levels; level++) {
      for (const face of targets) {
        const image = texture.image(face, level);
        if (image && (image.generation >= Number.MAX_SAFE_INTEGER || image.version >= Number.MAX_SAFE_INTEGER)) {
          return this.error(GL.OUT_OF_MEMORY);
        }
      }
    }
    for (let level = 1; level <= levels; level++) {
      for (const face of targets) {
        const image = texture.image(face, level) ?? { storage: null, generation: 0, version: 0,
          format: base.format, type: base.type };
        const previous = image.storage;
        image.generation++; image.version++; image.format = base.format; image.type = base.type;
        texture.setImage(face, level, image);
        const mipWidth = Math.max(1, width >> level);
        const mipHeight = Math.max(1, height >> level);
        if (this.resources) {
          const version = this.textureVersion(texture, face, level);
          this.resources.apply({ kind: "generate-texture-mip", version,
            source: this.textureVersion(texture, face, level - 1), width: mipWidth, height: mipHeight });
          image.storage = this.resources.texture(version);
          texture.sampledImages = undefined;
        } else {
          image.storage = { width: mipWidth, height: mipHeight, generation: image.generation,
            texelFormat: base.storage!.texelFormat, mipSource: texture.image(face, level - 1)!.storage! };
          this.host.replaceStorage(previous, image.storage);
        }
      }
    }
    this.textureStateRevision++;
    if (levels) this.schedule();
  }
  deleteTexture(texture: TextureObject | null): void {
    if (texture === null || !this.valid(texture, TextureObject, true) || texture.deleted) return;
    this.textureStateRevision++;
    texture.deleted = true;
    this.objects.delete(texture);
    for (const unit of this.textureUnits) {
      if (unit.texture2D === texture) unit.texture2D = null;
      if (unit.cubeMap === texture) unit.cubeMap = null;
    }
    if (this.framebuffer?.color === texture) this.framebuffer.color = null;
    this.releaseTexture(texture);
  }
  private releaseTexture(texture: TextureObject): void {
    if (!texture.deleted) return;
    const retained = [...this.objects].some(object => object instanceof FramebufferObject && object.color === texture);
    if (!retained) {
      texture.retired = true;
      texture.sampledImages = undefined;
      const retire = (imageTarget: number, level: number, image: TextureImage) => {
        if (!image.storage) return;
        if (this.resources) this.resources.apply({ kind: "retire-texture",
          version: this.textureVersion(texture, imageTarget, level) });
        else this.host.retireStorage(image.storage);
        image.storage = null;
      };
      retire(GL.TEXTURE_2D, 0, texture);
      for (const [level, images] of texture.imageLevels) {
        for (const [target, image] of images) retire(target, level, image);
      }
      texture.imageLevels.clear();
      this.schedule();
    }
  }
  isTexture(texture: unknown): boolean {
    return !this.lost && texture instanceof TextureObject && texture.owner === this.owner && texture.initialized && !texture.deleted;
  }
  pixelStorei(parameter: number, value: number): void {
    if (parameter === GL.UNPACK_ALIGNMENT || parameter === GL.PACK_ALIGNMENT) {
      if (![1, 2, 4, 8].includes(value)) return this.error(GL.INVALID_VALUE);
      if (parameter === GL.UNPACK_ALIGNMENT) this.unpackAlignment = value; else this.packAlignment = value;
    } else if (parameter === GL.UNPACK_FLIP_Y_WEBGL) this.unpackFlipY = !!value;
    else if (parameter === GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL) this.unpackPremultiply = !!value;
    else if (parameter === GL.UNPACK_COLORSPACE_CONVERSION_WEBGL) {
      if (value !== GL.NONE && value !== GL.BROWSER_DEFAULT_WEBGL) return this.error(GL.INVALID_VALUE);
      this.unpackColorSpace = value;
    } else this.error(GL.INVALID_ENUM);
  }

  createFramebuffer(): FramebufferObject | null { return this.lost ? null : this.track(new FramebufferObject(this.owner)); }
  bindFramebuffer(target: number, framebuffer: FramebufferObject | null): void {
    if (target !== GL.FRAMEBUFFER) return this.error(GL.INVALID_ENUM);
    if (framebuffer !== null && !this.valid(framebuffer, FramebufferObject)) return;
    if (framebuffer) framebuffer.initialized = true;
    this.framebuffer = framebuffer;
  }
  framebufferTexture2D(target: number, attachment: number, textureTarget: number,
    texture: TextureObject | null, level: number): void {
    const cubeFace = CUBE_FACES.some(face => face === textureTarget);
    if (target !== GL.FRAMEBUFFER || attachment !== GL.COLOR_ATTACHMENT0 ||
        (textureTarget !== GL.TEXTURE_2D && !cubeFace)) return this.error(GL.INVALID_ENUM);
    if (!Number.isInteger(level) || level < 0 || (level !== 0 && !this.framebufferMipmaps)
      || level > Math.floor(Math.log2(this.host.limits.maxTextureDimension2D))) return this.error(GL.INVALID_VALUE);
    if (!this.framebuffer) return this.error(GL.INVALID_OPERATION);
    if (texture !== null && !this.valid(texture, TextureObject)) return;
    if (texture !== null && !texture.initialized) return this.error(GL.INVALID_OPERATION);
    if (texture !== null && texture.target !== (cubeFace ? GL.TEXTURE_CUBE_MAP : GL.TEXTURE_2D)) {
      return this.error(GL.INVALID_OPERATION);
    }
    this.host.orderedDrawBarrier?.();
    const previous = this.framebuffer.color;
    this.framebuffer.color = texture;
    this.framebuffer.colorTarget = texture ? textureTarget : GL.TEXTURE_2D;
    this.framebuffer.colorLevel = texture ? level : 0;
    if (previous instanceof RenderbufferObject) this.releaseRenderbuffer(previous);
    else if (previous && previous !== texture) this.releaseTexture(previous);
  }
  checkFramebufferStatus(target: number): number {
    if (this.lost) return GL.FRAMEBUFFER_UNSUPPORTED;
    if (target !== GL.FRAMEBUFFER) { this.error(GL.INVALID_ENUM); return 0; }
    if (!this.framebuffer) return GL.FRAMEBUFFER_COMPLETE;
    const colorTexture = this.framebuffer.colorTexture;
    const colorRenderbuffer = this.framebuffer.colorRenderbuffer;
    const colorImage = this.framebuffer.colorImage;
    const color = colorRenderbuffer ?? colorImage?.storage;
    const auxiliaries = [
      [this.framebuffer.depth, GL.DEPTH_COMPONENT16],
      [this.framebuffer.stencil, GL.STENCIL_INDEX8],
      [this.framebuffer.depthStencil, GL.DEPTH_STENCIL],
    ] as const;
    const attachments = auxiliaries.filter(([object]) => object !== null);
    if (!this.framebuffer.color && attachments.length === 0) return GL.FRAMEBUFFER_INCOMPLETE_MISSING_ATTACHMENT;
    if (this.framebuffer.color && (!color?.width || !color.height || colorImage?.type === GL.FLOAT ||
        (colorRenderbuffer ? !isColorRenderbufferFormat(colorRenderbuffer.format)
          : colorImage?.format !== GL.RGB && colorImage?.format !== GL.RGBA && colorImage?.format !== SRGB.SRGB_ALPHA_EXT) ||
        (colorTexture?.target === GL.TEXTURE_CUBE_MAP && !textureBase(colorTexture)))) {
      return GL.FRAMEBUFFER_INCOMPLETE_ATTACHMENT;
    }
    for (const [buffer, format] of attachments) {
      if (!buffer?.width || !buffer.height || buffer.format !== format) return GL.FRAMEBUFFER_INCOMPLETE_ATTACHMENT;
    }
    if (attachments.length > 1) return GL.FRAMEBUFFER_UNSUPPORTED;
    const auxiliary = attachments[0]?.[0];
    if (color && auxiliary && (auxiliary.width !== color.width || auxiliary.height !== color.height)) {
      return GL.FRAMEBUFFER_INCOMPLETE_DIMENSIONS;
    }
    if (!color) return GL.FRAMEBUFFER_UNSUPPORTED;
    return GL.FRAMEBUFFER_COMPLETE;
  }
  getFramebufferAttachmentParameter(target: number, attachment: number, parameter: number): unknown {
    const point = framebufferAttachmentPoint(attachment);
    if (target !== GL.FRAMEBUFFER || !point) {
      this.error(GL.INVALID_ENUM); return null;
    }
    if (!this.framebuffer) { this.error(GL.INVALID_OPERATION); return null; }
    const object = this.framebuffer[point];
    if (parameter === GL.FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE) return object === null ? GL.NONE :
      object instanceof TextureObject ? GL.TEXTURE : GL.RENDERBUFFER;
    if (!object) { this.error(GL.INVALID_ENUM); return null; }
    if (parameter === SRGB.FRAMEBUFFER_ATTACHMENT_COLOR_ENCODING_EXT && this.srgbTextures) {
      const format = object instanceof TextureObject ? this.framebuffer.colorImage?.format : object.format;
      return format !== undefined && (isSrgbTextureFormat(format) || format === SRGB.SRGB8_ALPHA8_EXT)
        ? SRGB.SRGB_EXT : GL.LINEAR;
    }
    if (parameter === GL.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME) return object;
    if (object instanceof TextureObject && parameter === GL.FRAMEBUFFER_ATTACHMENT_TEXTURE_LEVEL) return this.framebuffer.colorLevel;
    if (object instanceof TextureObject && parameter === GL.FRAMEBUFFER_ATTACHMENT_TEXTURE_CUBE_MAP_FACE) {
      return this.framebuffer.colorTarget === GL.TEXTURE_2D ? GL.NONE : this.framebuffer.colorTarget;
    }
    this.error(GL.INVALID_ENUM); return null;
  }
  deleteFramebuffer(framebuffer: FramebufferObject | null): void {
    if (framebuffer === null || !this.valid(framebuffer, FramebufferObject, true) || framebuffer.deleted) return;
    this.host.orderedDrawBarrier?.();
    const attachments = [framebuffer.color, framebuffer.depth, framebuffer.stencil, framebuffer.depthStencil];
    framebuffer.deleted = true; this.objects.delete(framebuffer);
    if (this.framebuffer === framebuffer) this.framebuffer = null;
    framebuffer.color = framebuffer.depth = framebuffer.stencil = framebuffer.depthStencil = null;
    for (const object of new Set(attachments)) {
      if (object instanceof RenderbufferObject) this.releaseRenderbuffer(object);
      else if (object) this.releaseTexture(object);
    }
  }
  isFramebuffer(framebuffer: unknown): boolean {
    return !this.lost && framebuffer instanceof FramebufferObject && framebuffer.owner === this.owner && framebuffer.initialized && !framebuffer.deleted;
  }
  createRenderbuffer(): RenderbufferObject | null { return this.lost ? null : this.track(new RenderbufferObject(this.owner)); }
  bindRenderbuffer(target: number, renderbuffer: RenderbufferObject | null): void {
    if (target !== GL.RENDERBUFFER) return this.error(GL.INVALID_ENUM);
    if (renderbuffer !== null && !this.valid(renderbuffer, RenderbufferObject)) return;
    if (renderbuffer) renderbuffer.initialized = true;
    this.renderbuffer = renderbuffer;
  }
  renderbufferStorage(target: number, format: number, width: number, height: number): void {
    if (target !== GL.RENDERBUFFER) return this.error(GL.INVALID_ENUM);
    if (!this.renderbuffer) return this.error(GL.INVALID_OPERATION);
    if (width < 0 || height < 0 || !Number.isInteger(width) || !Number.isInteger(height) || width > this.host.limits.maxTextureDimension2D ||
        height > this.host.limits.maxTextureDimension2D) return this.error(GL.INVALID_VALUE);
    if ((format === SRGB.SRGB8_ALPHA8_EXT && !this.srgbTextures) || !isColorRenderbufferFormat(format) && format !== GL.DEPTH_COMPONENT16
      && format !== GL.STENCIL_INDEX8 && format !== GL.DEPTH_STENCIL) return this.error(GL.INVALID_ENUM);
    this.retireRenderbufferStorage(this.renderbuffer);
    Object.assign(this.renderbuffer, { width, height, format, generation: this.renderbuffer.generation + 1 });
    if (!this.resources && isColorRenderbufferFormat(format)) {
      this.renderbuffer.colorStorage = { width, height, generation: this.renderbuffer.generation, opaque: format === GL.RGB565,
        texelFormat: format === SRGB.SRGB8_ALPHA8_EXT ? "rgba8unorm-srgb" : undefined };
    }
    this.schedule();
  }
  framebufferRenderbuffer(target: number, attachment: number, renderbufferTarget: number,
    renderbuffer: RenderbufferObject | null): void {
    const point = framebufferAttachmentPoint(attachment);
    if (target !== GL.FRAMEBUFFER || !point || renderbufferTarget !== GL.RENDERBUFFER) return this.error(GL.INVALID_ENUM);
    if (!this.framebuffer) return this.error(GL.INVALID_OPERATION);
    if (renderbuffer !== null && !this.valid(renderbuffer, RenderbufferObject)) return;
    if (renderbuffer !== null && !renderbuffer.initialized) return this.error(GL.INVALID_OPERATION);
    this.host.orderedDrawBarrier?.();
    const previous = this.framebuffer[point];
    this.framebuffer[point] = renderbuffer;
    if (previous instanceof TextureObject) this.releaseTexture(previous);
    else if (previous && previous !== renderbuffer) this.releaseRenderbuffer(previous);
  }
  getRenderbufferParameter(target: number, parameter: number): unknown {
    if (target !== GL.RENDERBUFFER) { this.error(GL.INVALID_ENUM); return null; }
    if (!this.renderbuffer) { this.error(GL.INVALID_OPERATION); return null; }
    const format = this.renderbuffer.format;
    const colorBits = this.renderbuffer.generation && isColorRenderbufferFormat(format) ? 8 : 0;
    const values: Record<number, number> = { [GL.RENDERBUFFER_WIDTH]: this.renderbuffer.width,
      [GL.RENDERBUFFER_HEIGHT]: this.renderbuffer.height, [GL.RENDERBUFFER_INTERNAL_FORMAT]: this.renderbuffer.format,
      [GL.RENDERBUFFER_RED_SIZE]: colorBits, [GL.RENDERBUFFER_GREEN_SIZE]: colorBits, [GL.RENDERBUFFER_BLUE_SIZE]: colorBits,
      [GL.RENDERBUFFER_ALPHA_SIZE]: format === GL.RGB565 ? 0 : colorBits,
      [GL.RENDERBUFFER_DEPTH_SIZE]: this.renderbuffer.generation && (format === GL.DEPTH_COMPONENT16 || format === GL.DEPTH_STENCIL) ? 24 : 0,
      [GL.RENDERBUFFER_STENCIL_SIZE]: this.renderbuffer.generation && (format === GL.STENCIL_INDEX8 || format === GL.DEPTH_STENCIL) ? 8 : 0 };
    if (parameter in values) return values[parameter]; this.error(GL.INVALID_ENUM); return null;
  }
  deleteRenderbuffer(renderbuffer: RenderbufferObject | null): void {
    if (renderbuffer === null || !this.valid(renderbuffer, RenderbufferObject, true) || renderbuffer.deleted) return;
    renderbuffer.deleted = true; if (this.renderbuffer === renderbuffer) this.renderbuffer = null;
    const framebuffer = this.framebuffer;
    if (framebuffer) {
      for (const point of ["color", "depth", "stencil", "depthStencil"] as const) {
        if (framebuffer[point] === renderbuffer) framebuffer[point] = null;
      }
    }
    this.objects.delete(renderbuffer);
    this.releaseRenderbuffer(renderbuffer);
  }
  private releaseRenderbuffer(renderbuffer: RenderbufferObject): void {
    if (!renderbuffer.deleted) return;
    const retained = [...this.objects].some(object => object instanceof FramebufferObject &&
      (object.depth === renderbuffer || object.color === renderbuffer || object.stencil === renderbuffer || object.depthStencil === renderbuffer));
    if (!retained && !renderbuffer.retired) {
      this.retireRenderbufferStorage(renderbuffer);
      renderbuffer.retired = true;
      this.schedule();
    }
  }
  isRenderbuffer(renderbuffer: unknown): boolean {
    return !this.lost && renderbuffer instanceof RenderbufferObject && renderbuffer.owner === this.owner && renderbuffer.initialized && !renderbuffer.deleted;
  }

  polygonOffset(factor: number, units: number): void {
    this.setPolygonOffset(factor, units, 0);
  }
  supportsPolygonOffsetClamp(): boolean { return true; }
  enablePolygonOffsetClamp(): void { this.polygonOffsetClampEnabled = true; }
  supportsDepthClamp(): boolean { return true; }
  enableDepthClamp(): void { this.depthClampEnabled = true; }
  polygonOffsetClampEXT(factor: number, units: number, clamp: number): void {
    if (this.polygonOffsetClampEnabled) this.setPolygonOffset(factor, units, clamp);
  }
  private setPolygonOffset(factor: number, units: number, clamp: number): void {
    const state = this.writableRaster;
    state.polygonOffsetFactor = factor;
    state.polygonOffsetUnits = units;
    state.polygonOffsetClamp = clamp;
  }
  sampleCoverage(value: number, invert: boolean): void {
    this.sampleCoverageValue = clamp(value);
    this.sampleCoverageInvert = invert;
  }
  lineWidth(width: number): void {
    if (!(width > 0)) return this.error(GL.INVALID_VALUE);
    this.requestedLineWidth = width;
  }
  hint(target: number, mode: number): void {
    if (mode !== GL.DONT_CARE && mode !== GL.FASTEST && mode !== GL.NICEST) return this.error(GL.INVALID_ENUM);
    if (target === GL.GENERATE_MIPMAP_HINT) this.mipmapHint = mode;
    else if (target === DERIVATIVE_HINT_OES && (this.shaderExtensions & SHADER_EXTENSIONS.derivatives)) this.derivativeHint = mode;
    else this.error(GL.INVALID_ENUM);
  }
  enable(capability: number): void { this.setCapability(capability, true); }
  disable(capability: number): void { this.setCapability(capability, false); }
  private setCapability(capability: number, enabled: boolean): void {
    if (capability === GL.BLEND) { if (this.state.blend !== enabled) this.writableRaster.blend = enabled; }
    else if (capability === GL.DEPTH_TEST) { if (this.state.depthTest !== enabled) this.writableRaster.depthTest = enabled; }
    else if (capability === 0x864f && this.depthClampEnabled) { if (this.state.depthClamp !== enabled) this.writableRaster.depthClamp = enabled; }
    else if (capability === GL.CULL_FACE) { if (this.state.cull !== enabled) this.writableRaster.cull = enabled; }
    else if (capability === GL.SCISSOR_TEST) { if (this.state.scissorTest !== enabled) this.writableRaster.scissorTest = enabled; }
    else if (capability === GL.DITHER) this.dither = enabled;
    else if (capability === GL.STENCIL_TEST) { if (this.state.stencilTest !== enabled) this.writableRaster.stencilTest = enabled; }
    else if (capability === GL.POLYGON_OFFSET_FILL) { if (this.state.polygonOffsetFill !== enabled) this.writableRaster.polygonOffsetFill = enabled; }
    else if (capability === GL.SAMPLE_COVERAGE) this.sampleCoverageEnabled = enabled;
    else if (capability === GL.SAMPLE_ALPHA_TO_COVERAGE) this.sampleAlphaToCoverage = enabled;
    else this.error(GL.INVALID_ENUM);
  }
  isEnabled(capability: number): boolean {
    if (capability === GL.BLEND) return this.state.blend;
    if (capability === GL.DEPTH_TEST) return this.state.depthTest;
    if (capability === 0x864f && this.depthClampEnabled) return this.state.depthClamp;
    if (capability === GL.CULL_FACE) return this.state.cull;
    if (capability === GL.SCISSOR_TEST) return this.state.scissorTest;
    if (capability === GL.DITHER) return this.dither;
    if (capability === GL.STENCIL_TEST) return this.state.stencilTest;
    if (capability === GL.POLYGON_OFFSET_FILL) return this.state.polygonOffsetFill;
    if (capability === GL.SAMPLE_COVERAGE) return this.sampleCoverageEnabled;
    if (capability === GL.SAMPLE_ALPHA_TO_COVERAGE) return this.sampleAlphaToCoverage;
    this.error(GL.INVALID_ENUM); return false;
  }
  viewport(x: number, y: number, width: number, height: number): void {
    if (width < 0 || height < 0) return this.error(GL.INVALID_VALUE);
    const maximum = this.host.limits.maxTextureDimension2D;
    const w = Math.min(width, maximum), h = Math.min(height, maximum);
    const current = this.state.viewport;
    if (!sameFour(current, x, y, w, h)) this.writableRaster.viewport = [x, y, w, h];
  }
  scissor(x: number, y: number, width: number, height: number): void {
    if (width < 0 || height < 0) return this.error(GL.INVALID_VALUE);
    if (!sameFour(this.state.scissor, x, y, width, height)) this.writableRaster.scissor = [x, y, width, height];
  }
  clearColor(r: number, g: number, b: number, a: number): void { this.clearColorValue = [clamp(r), clamp(g), clamp(b), clamp(a)]; }
  clearDepth(depth: number): void { this.clearDepthValue = clamp(depth); }
  clearStencil(stencil: number): void { this.writableRaster.stencilClear = stencil; }
  private updateStencilFaces(face: number, values: Partial<StencilFaceState>): void {
    if (face !== GL.FRONT && face !== GL.BACK && face !== GL.FRONT_AND_BACK) return this.error(GL.INVALID_ENUM);
    const state = this.writableRaster;
    if (face !== GL.BACK) Object.assign(state.stencilFront, values);
    if (face !== GL.FRONT) Object.assign(state.stencilBack, values);
  }
  stencilMask(mask: number): void { this.stencilMaskSeparate(GL.FRONT_AND_BACK, mask); }
  stencilMaskSeparate(face: number, mask: number): void {
    if (face !== GL.FRONT && face !== GL.BACK && face !== GL.FRONT_AND_BACK) return this.error(GL.INVALID_ENUM);
    if ((face === GL.BACK || this.state.stencilFront.writeMask === mask) &&
        (face === GL.FRONT || this.state.stencilBack.writeMask === mask)) return;
    const state = this.writableRaster;
    if (face !== GL.BACK) state.stencilFront.writeMask = mask;
    if (face !== GL.FRONT) state.stencilBack.writeMask = mask;
  }
  stencilFunc(func: number, reference: number, mask: number): void {
    this.stencilFuncSeparate(GL.FRONT_AND_BACK, func, reference, mask);
  }
  stencilFuncSeparate(face: number, func: number, reference: number, mask: number): void {
    if (func < GL.NEVER || func > GL.ALWAYS) return this.error(GL.INVALID_ENUM);
    this.updateStencilFaces(face, { func, reference, valueMask: mask });
  }
  stencilOp(fail: number, depthFail: number, pass: number): void {
    this.stencilOpSeparate(GL.FRONT_AND_BACK, fail, depthFail, pass);
  }
  stencilOpSeparate(face: number, fail: number, depthFail: number, pass: number): void {
    const operations: readonly number[] = [GL.KEEP, GL.ZERO, GL.REPLACE, GL.INCR, GL.INCR_WRAP, GL.DECR, GL.DECR_WRAP, GL.INVERT];
    if (![fail, depthFail, pass].every(operation => operations.includes(operation))) return this.error(GL.INVALID_ENUM);
    this.updateStencilFaces(face, { fail, depthFail, pass });
  }
  colorMask(r: boolean, g: boolean, b: boolean, a: boolean): void {
    if (!sameFour(this.state.colorMask, !!r, !!g, !!b, !!a)) this.writableRaster.colorMask = [!!r, !!g, !!b, !!a];
  }
  depthMask(enabled: boolean): void {
    if (this.state.depthMask !== !!enabled) this.writableRaster.depthMask = !!enabled;
  }
  depthFunc(func: number): void {
    if (func < GL.NEVER || func > GL.ALWAYS) return this.error(GL.INVALID_ENUM);
    if (this.state.depthFunc !== func) this.writableRaster.depthFunc = func;
  }
  depthRange(near: number, far: number): void {
    if (near > far) return this.error(GL.INVALID_OPERATION); this.writableRaster.depthRange = [clamp(near), clamp(far)];
  }
  frontFace(mode: number): void {
    if (mode !== GL.CW && mode !== GL.CCW) return this.error(GL.INVALID_ENUM);
    if (this.state.frontFace !== mode) this.writableRaster.frontFace = mode;
  }
  cullFace(mode: number): void {
    if (mode !== GL.FRONT && mode !== GL.BACK && mode !== GL.FRONT_AND_BACK) return this.error(GL.INVALID_ENUM);
    if (this.state.cullFace !== mode) this.writableRaster.cullFace = mode;
  }
  blendColor(r: number, g: number, b: number, a: number): void { this.writableRaster.blendColor = [clamp(r), clamp(g), clamp(b), clamp(a)]; }
  blendEquation(mode: number): void { this.blendEquationSeparate(mode, mode); }
  blendEquationSeparate(rgb: number, alpha: number): void {
    const valid = [GL.FUNC_ADD, GL.FUNC_SUBTRACT, GL.FUNC_REVERSE_SUBTRACT] as number[];
    if (this.blendMinmax) valid.push(BLEND_MINMAX.MIN_EXT, BLEND_MINMAX.MAX_EXT);
    if (!valid.includes(rgb) || !valid.includes(alpha)) return this.error(GL.INVALID_ENUM);
    const state = this.writableRaster;
    state.blendEquationRGB = rgb; state.blendEquationAlpha = alpha;
  }
  blendFunc(source: number, destination: number): void { this.blendFuncSeparate(source, destination, source, destination); }
  blendFuncSeparate(srcRGB: number, dstRGB: number, srcAlpha: number, dstAlpha: number): void {
    const current = this.state;
    if (current.blendSrcRGB === srcRGB && current.blendDstRGB === dstRGB &&
        current.blendSrcAlpha === srcAlpha && current.blendDstAlpha === dstAlpha) return;
    if (!isBlendFactor(srcRGB) || !isBlendFactor(dstRGB) || !isBlendFactor(srcAlpha) || !isBlendFactor(dstAlpha) ||
        dstRGB === GL.SRC_ALPHA_SATURATE || dstAlpha === GL.SRC_ALPHA_SATURATE) return this.error(GL.INVALID_ENUM);
    const srcColor = srcRGB === GL.CONSTANT_COLOR || srcRGB === GL.ONE_MINUS_CONSTANT_COLOR;
    const dstColor = dstRGB === GL.CONSTANT_COLOR || dstRGB === GL.ONE_MINUS_CONSTANT_COLOR;
    const srcConstantAlpha = srcRGB === GL.CONSTANT_ALPHA || srcRGB === GL.ONE_MINUS_CONSTANT_ALPHA;
    const dstConstantAlpha = dstRGB === GL.CONSTANT_ALPHA || dstRGB === GL.ONE_MINUS_CONSTANT_ALPHA;
    if ((srcColor && dstConstantAlpha) || (srcConstantAlpha && dstColor)) return this.error(GL.INVALID_OPERATION);
    const state = this.writableRaster;
    state.blendSrcRGB = srcRGB;
    state.blendDstRGB = dstRGB;
    state.blendSrcAlpha = srcAlpha;
    state.blendDstAlpha = dstAlpha;
  }
  clear(mask: number): void {
    if (mask & ~(GL.COLOR_BUFFER_BIT | GL.DEPTH_BUFFER_BIT | GL.STENCIL_BUFFER_BIT)) return this.error(GL.INVALID_VALUE);
    const target = this.target(); if (!target || this.lost || !target.width || !target.height) return;
    this.host.clear(target, this.captureRaster(), mask, this.clearColorValue, this.clearDepthValue);
    if (mask & GL.COLOR_BUFFER_BIT) this.wroteColorTarget();
    this.schedule();
  }

  getParameter(parameter: number): unknown {
    if (this.lost) return null;
    if (parameter === GL.CURRENT_PROGRAM) return this.program;
    if (parameter === GL.COMPRESSED_TEXTURE_FORMATS) return new Uint32Array(0);
    if (parameter === GL.ALIASED_POINT_SIZE_RANGE) return new Float32Array([1, 64]);
    if (parameter === GL.ALIASED_LINE_WIDTH_RANGE) return new Float32Array([1, 1]);
    if (parameter === GL.IMPLEMENTATION_COLOR_READ_FORMAT || parameter === GL.IMPLEMENTATION_COLOR_READ_TYPE) {
      if (this.checkFramebufferStatus(GL.FRAMEBUFFER) !== GL.FRAMEBUFFER_COMPLETE) {
        this.error(GL.INVALID_OPERATION);
        return null;
      }
      return parameter === GL.IMPLEMENTATION_COLOR_READ_FORMAT ? GL.RGBA : GL.UNSIGNED_BYTE;
    }
    const colorRenderbuffer = this.framebuffer?.colorRenderbuffer;
    const colorImage = this.framebuffer?.colorImage;
    const storage = colorRenderbuffer && isColorRenderbufferFormat(colorRenderbuffer.format) ? colorRenderbuffer
      : colorImage?.format === GL.RGBA || colorImage?.format === GL.RGB || colorImage?.format === SRGB.SRGB_ALPHA_EXT ? colorImage.storage : null;
    const colorBits = this.framebuffer ? (storage?.width && storage.height ? 8 : 0) : 8;
    const alphaBits = this.framebuffer ? ((colorRenderbuffer ? colorRenderbuffer.format !== GL.RGB565
      : colorImage?.format === GL.RGBA || colorImage?.format === SRGB.SRGB_ALPHA_EXT) ? colorBits : 0)
      : (this.contextAttributes.alpha ? 8 : 0);
    const depth = this.framebuffer?.depth ?? this.framebuffer?.depthStencil;
    const stencil = this.framebuffer?.stencil ?? this.framebuffer?.depthStencil;
    const depthBits = this.framebuffer ? (depth?.width && depth.height &&
      (depth.format === GL.DEPTH_COMPONENT16 || depth.format === GL.DEPTH_STENCIL) ? 24 : 0)
      : (this.contextAttributes.depth ? 24 : 0);
    const stencilBits = this.framebuffer ? (stencil?.width && stencil.height && isStencilRenderbufferFormat(stencil.format) ? 8 : 0)
      : (this.contextAttributes.stencil ? 8 : 0);
    if (parameter === VERTEX_ARRAY_BINDING_OES && this.arraysEnabled)
      return this.currentArray === this.defaultArray ? null : this.currentArray;
    const { stencilFront: front, stencilBack: back } = this.state;
    const values: Record<number, unknown> = {
      [GL.ARRAY_BUFFER_BINDING]: this.arrayBuffer, [GL.ELEMENT_ARRAY_BUFFER_BINDING]: this.elementBuffer,
      [GL.FRAMEBUFFER_BINDING]: this.framebuffer,
      [GL.RENDERBUFFER_BINDING]: this.renderbuffer, [GL.ACTIVE_TEXTURE]: GL.TEXTURE0 + this.activeUnit,
      [GL.TEXTURE_BINDING_2D]: this.textureUnits[this.activeUnit]!.texture2D,
      [GL.TEXTURE_BINDING_CUBE_MAP]: this.textureUnits[this.activeUnit]!.cubeMap,
      [GL.VIEWPORT]: new Int32Array(this.state.viewport), [GL.SCISSOR_BOX]: new Int32Array(this.state.scissor),
      [GL.LINE_WIDTH]: this.requestedLineWidth, [GL.GENERATE_MIPMAP_HINT]: this.mipmapHint,
      ...((this.shaderExtensions & SHADER_EXTENSIONS.derivatives) ? { [DERIVATIVE_HINT_OES]: this.derivativeHint } : {}),
      [GL.COLOR_CLEAR_VALUE]: new Float32Array(this.clearColorValue), [GL.DEPTH_CLEAR_VALUE]: this.clearDepthValue,
      [GL.COLOR_WRITEMASK]: [...this.state.colorMask], [GL.DEPTH_WRITEMASK]: this.state.depthMask,
      [GL.DEPTH_FUNC]: this.state.depthFunc, [GL.DEPTH_RANGE]: new Float32Array(this.state.depthRange),
      [GL.BLEND_COLOR]: new Float32Array(this.state.blendColor), [GL.BLEND_EQUATION_RGB]: this.state.blendEquationRGB,
      [GL.BLEND_EQUATION_ALPHA]: this.state.blendEquationAlpha, [GL.BLEND_SRC_RGB]: this.state.blendSrcRGB,
      [GL.BLEND_DST_RGB]: this.state.blendDstRGB, [GL.BLEND_SRC_ALPHA]: this.state.blendSrcAlpha,
      [GL.BLEND_DST_ALPHA]: this.state.blendDstAlpha, [GL.CULL_FACE_MODE]: this.state.cullFace,
      [GL.FRONT_FACE]: this.state.frontFace, [GL.UNPACK_ALIGNMENT]: this.unpackAlignment,
      [GL.STENCIL_CLEAR_VALUE]: this.state.stencilClear,
      [GL.STENCIL_FUNC]: front.func, [GL.STENCIL_REF]: front.reference, [GL.STENCIL_VALUE_MASK]: front.valueMask,
      [GL.STENCIL_WRITEMASK]: front.writeMask, [GL.STENCIL_FAIL]: front.fail,
      [GL.STENCIL_PASS_DEPTH_FAIL]: front.depthFail, [GL.STENCIL_PASS_DEPTH_PASS]: front.pass,
      [GL.STENCIL_BACK_FUNC]: back.func, [GL.STENCIL_BACK_REF]: back.reference, [GL.STENCIL_BACK_VALUE_MASK]: back.valueMask,
      [GL.STENCIL_BACK_WRITEMASK]: back.writeMask, [GL.STENCIL_BACK_FAIL]: back.fail,
      [GL.STENCIL_BACK_PASS_DEPTH_FAIL]: back.depthFail, [GL.STENCIL_BACK_PASS_DEPTH_PASS]: back.pass,
      [GL.PACK_ALIGNMENT]: this.packAlignment, [GL.UNPACK_FLIP_Y_WEBGL]: this.unpackFlipY,
      [GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL]: this.unpackPremultiply,
      [GL.UNPACK_COLORSPACE_CONVERSION_WEBGL]: this.unpackColorSpace,
      [GL.MAX_VERTEX_ATTRIBS]: this.profile.vertexAttributes, [GL.MAX_TEXTURE_SIZE]: this.host.limits.maxTextureDimension2D,
      [GL.MAX_CUBE_MAP_TEXTURE_SIZE]: this.host.limits.maxTextureDimension2D,
      [GL.MAX_RENDERBUFFER_SIZE]: this.host.limits.maxTextureDimension2D,
      [GL.MAX_TEXTURE_IMAGE_UNITS]: this.profile.fragmentTextureUnits, [GL.MAX_COMBINED_TEXTURE_IMAGE_UNITS]: this.profile.combinedTextureUnits,
      [GL.MAX_VERTEX_TEXTURE_IMAGE_UNITS]: this.profile.vertexTextureUnits, [GL.MAX_VERTEX_UNIFORM_VECTORS]: this.profile.vertexUniformVectors,
      [GL.MAX_FRAGMENT_UNIFORM_VECTORS]: this.profile.fragmentUniformVectors, [GL.MAX_VARYING_VECTORS]: this.profile.varyingVectors,
      [GL.MAX_VIEWPORT_DIMS]: new Int32Array([this.host.limits.maxTextureDimension2D, this.host.limits.maxTextureDimension2D]),
      [GL.VERSION]: "WebGL 1.0 (Refral prototype)", [GL.SHADING_LANGUAGE_VERSION]: "WebGL GLSL ES 1.0 (ANGLE)",
      [GL.VENDOR]: "Refral", [GL.RENDERER]: "WebGPU",
      [GL.RED_BITS]: colorBits, [GL.GREEN_BITS]: colorBits, [GL.BLUE_BITS]: colorBits,
      [GL.ALPHA_BITS]: alphaBits, [GL.DEPTH_BITS]: depthBits, [GL.STENCIL_BITS]: stencilBits,
      [GL.SAMPLES]: 0, [GL.SAMPLE_BUFFERS]: 0, [GL.SUBPIXEL_BITS]: 4,
      [GL.POLYGON_OFFSET_FACTOR]: this.state.polygonOffsetFactor, [GL.POLYGON_OFFSET_UNITS]: this.state.polygonOffsetUnits,
      [GL.SAMPLE_COVERAGE_VALUE]: this.sampleCoverageValue, [GL.SAMPLE_COVERAGE_INVERT]: this.sampleCoverageInvert,
    };
    if (parameter === 0x8e1b && this.polygonOffsetClampEnabled) return this.state.polygonOffsetClamp;
    if (parameter === 0x864f && this.depthClampEnabled) return this.state.depthClamp;
    if (parameter in values) return values[parameter];
    if ([GL.BLEND, GL.CULL_FACE, GL.DEPTH_TEST, GL.SCISSOR_TEST, GL.DITHER,
      GL.STENCIL_TEST, GL.POLYGON_OFFSET_FILL, GL.SAMPLE_COVERAGE, GL.SAMPLE_ALPHA_TO_COVERAGE].includes(parameter as 0x0be2)) return this.isEnabled(parameter);
    this.error(GL.INVALID_ENUM); return null;
  }
  getShaderPrecisionFormat(shaderType: number, precision: number): { rangeMin: number; rangeMax: number; precision: number } | null {
    if (this.lost) return null;
    if (shaderType !== GL.VERTEX_SHADER && shaderType !== GL.FRAGMENT_SHADER) { this.error(GL.INVALID_ENUM); return null; }
    if ([GL.LOW_FLOAT, GL.MEDIUM_FLOAT, GL.HIGH_FLOAT].includes(precision as 0x8df0)) return { rangeMin: 127, rangeMax: 127, precision: 23 };
    if ([GL.LOW_INT, GL.MEDIUM_INT, GL.HIGH_INT].includes(precision as 0x8df3)) return { rangeMin: 31, rangeMax: 30, precision: 0 };
    this.error(GL.INVALID_ENUM); return null;
  }

  captureTarget(): TargetSnapshot {
    const target = this.target();
    if (!target) throw new Error("Cannot capture an incomplete framebuffer");
    return target;
  }

  prepareReadPixels(request: ReadPixelsRequest): ReadPixelsPlan | null {
    if (this.lost) return null;
    this.host.orderedDrawBarrier?.();
    if (request.viewType === null) {
      this.error(GL.INVALID_VALUE);
      return null;
    }
    if (!([GL.ALPHA, GL.RGB, GL.RGBA] as number[]).includes(request.format) ||
        !([GL.UNSIGNED_BYTE, GL.UNSIGNED_SHORT_5_6_5, GL.UNSIGNED_SHORT_4_4_4_4,
          GL.UNSIGNED_SHORT_5_5_5_1] as number[]).includes(request.type)) {
      this.error(GL.INVALID_ENUM);
      return null;
    }
    if (request.width < 0 || request.height < 0) {
      this.error(GL.INVALID_VALUE);
      return null;
    }
    if (request.format !== GL.RGBA || request.type !== GL.UNSIGNED_BYTE ||
        (request.viewType !== "Uint8Array" && request.viewType !== "Uint8ClampedArray")) {
      this.error(GL.INVALID_OPERATION);
      return null;
    }
    const rowBytes = request.width * 4;
    const destinationStride = Math.ceil(rowBytes / this.packAlignment) * this.packAlignment;
    const requiredBytes = request.width === 0 || request.height === 0
      ? 0 : (request.height - 1) * destinationStride + rowBytes;
    if (!Number.isSafeInteger(requiredBytes) || !Number.isSafeInteger(request.byteLength) ||
        request.byteLength < requiredBytes) {
      this.error(GL.INVALID_OPERATION);
      return null;
    }
    const target = this.target();
    if (!target) return null;
    const sourceX = Math.min(target.width, Math.max(0, request.x));
    const sourceY = Math.min(target.height, Math.max(0, request.y));
    const copyWidth = Math.max(0, Math.min(target.width, request.x + request.width) - sourceX);
    const copyHeight = Math.max(0, Math.min(target.height, request.y + request.height) - sourceY);
    const empty = copyWidth === 0 || copyHeight === 0;
    return {
      target, sourceX: empty ? 0 : sourceX, sourceY: empty ? 0 : sourceY,
      copyWidth: empty ? 0 : copyWidth,
      copyHeight: empty ? 0 : copyHeight,
      destinationOffset: empty ? 0 : (sourceY - request.y) * destinationStride + (sourceX - request.x) * 4,
      destinationStride, requiredBytes,
    };
  }

  dispose(): void {
    this.markLost();
    for (const object of this.objects) {
      object.deleted = true;
      if (object instanceof ShaderObject) {
        if (object.result) this.compiler.releaseShader?.(object.result);
        object.result = null;
        object.source = "";
      } else if (object instanceof ProgramObject) {
        if (object.executable) this.compiler.releaseProgram?.(object.executable);
        object.executable = null;
        object.shaders = [];
        object.uniforms.clear();
        object.samplers = [];
        object.vertexUniforms = new Uint8Array(0);
        object.fragmentUniforms = new Uint8Array(0);
      } else if (object instanceof BufferObject) object.data = new Uint8Array(0);
      else if (object instanceof TextureObject) {
        object.sampledImages = undefined;
        object.storage = null;
        object.imageLevels.clear();
      }
      else if (object instanceof FramebufferObject) {
        object.color = null;
        object.depth = object.stencil = object.depthStencil = null;
      }
    }
    this.objects.clear();
    this.program = null;
    this.arrayBuffer = null;
    this.elementBuffer = null;
    this.framebuffer = null;
    this.renderbuffer = null;
    for (const unit of this.textureUnits) { unit.texture2D = null; unit.cubeMap = null; }
    for (const attribute of this.attributes) attribute.buffer = null;
  }

  markLost(): boolean {
    if (this.lost) return false;
    this.lost = true;
    this.host.discardDrawRun?.();
    this.lastRasterSnapshot = undefined;
    this.geometryRevision++;
    this.textureStateRevision++;
    this.lastVertexInputPlan = undefined;
    this.lastIndexSnapshot = undefined;
    this.lastDefaultTarget = undefined;
    this.lastDrawProof = undefined;
    this.lastSampledTexturePlan = undefined;
    this.lastFragment = undefined;
    this.uniformSnapshots.clear();
    this.errors.clear();
    this.errors.set(GL.CONTEXT_LOST_WEBGL);
    return true;
  }
}
