import type { BufferCore, BufferCoreOptions, LogicalHandle, VertexArrayHandle } from './index.js';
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
  /** Exactly three floats from attached, fixed, nonshared storage. Consume before any callback or drain. */
  uniform3fv?(location: LogicalHandle | null, values: Float32Array): void;
  drawArrays?(mode: number, first: number, count: number): void;
  drawElements?(mode: number, count: number, type: number, offset: number): void;
  drainPendingCommands?(): void;
  enqueueVertexArrayBind?(handle: VertexArrayHandle | null, acknowledged: (accepted: boolean) => void): boolean;
  captureTarget(): TargetSnapshot;
  prepareReadPixels(request: ReadPixelsRequest): ReadPixelsPlan | null;
  prepareDomTextureUpload(request: DomTextureUploadRequest): DomTextureUploadPlan | null;
}
