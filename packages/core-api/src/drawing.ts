import type { BufferCore, BufferCoreOptions, LogicalHandle, TextureHandle, VertexArrayHandle } from './index.js';
import type { CompiledShader, LinkedProgram, ShaderStage } from './compiler.js';
import type {
  ContextAttributes, DrawingSurface, RuntimeProfile, SemanticHost, TargetSnapshot,
} from './execution.js';
import type { ResourceRegistry } from './resources.js';
import type { ReadPixelsPlan, ReadPixelsRequest } from './readback.js';
import type { DomTextureUploadPlan, DomTextureUploadRequest } from './dom-upload.js';

/** Per-context artifacts owned by the shared synchronous compiler service. */
export interface CompilerRegistry {
  compile(source: string, stage: ShaderStage, extensions?: number): { artifactId: number; result: CompiledShader };
  link(vertexId: number, fragmentId: number,
    attributeLocations: ReadonlyMap<string, number>): { artifactId: number; result: LinkedProgram };
  executable(id: number): LinkedProgram;
  translatedShaderSource(id: number): string;
  release(ids: readonly number[]): void;
  dispose(): void;
}

export interface DrawingCoreOptions extends BufferCoreOptions {
  readonly surface: DrawingSurface;
  readonly attributes: ContextAttributes;
  readonly profile: RuntimeProfile;
}

export interface DrawingCoreServices {
  readonly compiler: CompilerRegistry;
  readonly host: SemanticHost;
  readonly resources: ResourceRegistry;
}

/** Arguments contain normalized scalar/data values and logical object handles. */
export interface DrawingCore extends BufferCore {
  invoke(operation: string, args: unknown[]): unknown;
  uniform1f?(location: LogicalHandle | null, x: number): void;
  uniform1i?(location: LogicalHandle | null, x: number): void;
  uniform3f?(location: LogicalHandle | null, x: number, y: number, z: number): void;
  /** Exactly three floats from attached, fixed, nonshared storage. Consume before any callback or drain. */
  uniform3fv?(location: LogicalHandle | null, values: Float32Array): void;
  /** Owned normalized list, including lengths that GL must reject. */
  uniform3fvList?(location: LogicalHandle | null, values: Float32Array): void;
  /** Exactly four floats under the same borrowing contract as uniform3fv. */
  uniform4fvFixed?(location: LogicalHandle | null, values: Float32Array): void;
  uniform4fv?(location: LogicalHandle | null, values: Float32Array): void;
  /** Matrices may borrow fixed storage. Consume or snapshot before any reentrant work. */
  uniformMatrix3fv?(location: LogicalHandle | null, transpose: boolean, values: Float32Array): void;
  uniformMatrix4fv?(location: LogicalHandle | null, transpose: boolean, values: Float32Array): void;
  bindTexture?(target: number, texture: TextureHandle | null): void;
  activeTexture?(texture: number): void;
  bindVertexArrayOES?(handle: VertexArrayHandle | null): boolean | undefined;
  useProgram?(program: LogicalHandle | null): void;
  depthMask?(enabled: boolean): void;
  colorMask?(r: boolean, g: boolean, b: boolean, a: boolean): void;
  enable?(capability: number): void;
  disable?(capability: number): void;
  viewport?(x: number, y: number, width: number, height: number): void;
  scissor?(x: number, y: number, width: number, height: number): void;
  clear?(mask: number): void;
  blendFunc?(source: number, destination: number): void;
  depthFunc?(func: number): void;
  cullFace?(mode: number): void;
  frontFace?(mode: number): void;
  drawArrays?(mode: number, first: number, count: number): void;
  drawElements?(mode: number, count: number, type: number, offset: number): void;
  flush?(): void;
  finish?(): void;
  drainPendingCommands?(): void;
  enqueueVertexArrayBind?(handle: VertexArrayHandle | null, acknowledged: (accepted: boolean) => void): boolean;
  captureTarget(): TargetSnapshot;
  prepareReadPixels(request: ReadPixelsRequest): ReadPixelsPlan | null;
  prepareDomTextureUpload(request: DomTextureUploadRequest): DomTextureUploadPlan | null;
}
