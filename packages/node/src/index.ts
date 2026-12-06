import { flipRows } from './flip-rows.ts';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { COMPILER_LIMITS, createCompiler, createCompilerRegistry } from '@refral/compiler';
import { GL, allocateContextId } from '@refral/core-api';
import type {
  BufferHandle, BufferSnapshot, Compiler, DrawingCore, LinkedProgram, LogicalHandle, PixelUpload, TargetSnapshot, VertexRunVariant,
} from '@refral/core-api';
import { createRuntimeContextFactory } from '@refral/webgl';
import type { FacadeRuntimeHost } from '@refral/webgl';
import { inspectNodeImage } from './images.ts';

export const NODE_DAWN_ROUTE = 'node-rust-dawn';
export type RunPolicy = 'auto' | 'ordinary' | 'pending' | 'rejected' | 'ready';

const normalizedOperations = [
  'activeTexture', 'bindTexture', 'texParameteri', 'generateMipmap', 'pixelStorei', 'enable', 'disable',
  'blendFunc', 'blendFuncSeparate', 'blendEquation', 'blendEquationSeparate', 'blendColor',
  'depthFunc', 'depthMask', 'depthRange', 'cullFace', 'frontFace', 'colorMask', 'viewport',
  'getParameter', 'getActiveAttrib', 'getActiveUniform', 'getShaderInfoLog', 'getProgramInfoLog',
  'getShaderPrecisionFormat', 'lineWidth',
  'createVertexArrayOES', 'bindVertexArrayOES', 'deleteVertexArrayOES', 'isVertexArrayOES',
  'vertexAttrib1f', 'vertexAttrib2f', 'vertexAttrib3f', 'vertexAttrib4f',
  'vertexAttrib1fv', 'vertexAttrib2fv', 'vertexAttrib3fv', 'vertexAttrib4fv',
  'createFramebuffer', 'bindFramebuffer', 'framebufferTexture2D', 'framebufferRenderbuffer',
  'checkFramebufferStatus', 'deleteFramebuffer', 'isFramebuffer', 'getFramebufferAttachmentParameter',
  'createRenderbuffer', 'bindRenderbuffer', 'renderbufferStorage', 'deleteRenderbuffer', 'isRenderbuffer',
  'getRenderbufferParameter', 'copyTexImage2D', 'copyTexSubImage2D',
  'clear', 'clearColor', 'clearDepth', 'clearStencil', 'scissor', 'isEnabled',
  'stencilMask', 'stencilMaskSeparate', 'stencilFunc', 'stencilFuncSeparate', 'stencilOp', 'stencilOpSeparate',
] as const;
type NormalizedOperation = typeof normalizedOperations[number];
const normalized = new Set<string>(normalizedOperations);
type TextureNumbers = [target: number, level: number, a: number, b: number, c: number, d: number, format: number, type: number];
type TextureCall = (...args: [...TextureNumbers, data: Uint8Array | null, flags: number]) => void;

export interface NativeContext extends Partial<Record<NormalizedOperation, (...args: unknown[]) => unknown>> {
  invoke(operation: string, args: readonly unknown[]): unknown;
  commit(link: boolean, handle: LogicalHandle, request: number, artifact: number, success: boolean,
    log: string, program?: LinkedProgram, run?: VertexRunVariant | null): boolean;
  releaseArtifact(id: number): void;
  uniform1f(contextId: number, slot: number, generation: number, value: number): void;
  uniform1i(contextId: number, slot: number, generation: number, value: number): void;
  uniform3fv(contextId: number, slot: number, generation: number, value: Float32Array): void;
  uniform4fv(contextId: number, slot: number, generation: number, value: Float32Array): void;
  uniformMatrix3fv(contextId: number, slot: number, generation: number, transpose: boolean, value: Float32Array): void;
  uniformMatrix4fv(contextId: number, slot: number, generation: number, transpose: boolean, value: Float32Array): void;
  bufferSubData(target: number, offset: number, data: Uint8Array): void;
  texImage2D: TextureCall;
  texSubImage2D: TextureCall;
  drawArrays(mode: number, first: number, count: number): void;
  drawElements(mode: number, count: number, type: number, offset: number): void;
  resize(width: number, height: number): void;
  read(x: number, y: number, width: number, height: number): Uint8Array<ArrayBuffer>;
  stats(): Readonly<Record<string, number>>;
  diagnostics(): string[];
  dispose(): void;
}

export interface NativeBinding {
  prepare(): { abi: number; adapter: string; maxBufferSize: number; maxTextureDimension2D: number; float32Filterable: boolean };
  create(options: {
    width: number; height: number; alpha: boolean; depth: boolean; stencil: boolean; contextId: number;
    attributeLimit: number; maxBufferSize: number; policy: RunPolicy; audit: boolean;
  }): NativeContext;
}

export interface NodeContextOptions {
  compiler?: Compiler;
  compilerBaseURL?: string;
  addonPath?: string;
  runPolicy?: RunPolicy;
  audit?: boolean;
  /** Normally submit queued GPU work at the end of the current JS turn. */
  autoFlush?: boolean;
  /** Internal preparation seam for the raw Node module and its image realm. */
  inspectImage?: typeof inspectNodeImage;
}

function artifact(relative: string) {
  const here = new URL(import.meta.url);
  const prefix = here.pathname.endsWith('/refral-node.mjs') ? './' : '../../../artifacts/node-dawn/';
  return new URL(prefix + relative, here);
}

/** Preparation only. Merely importing this package does not resolve or load a native binary. */
export async function prepareNodeContextFactory(options: NodeContextOptions = {}) {
  const addonPath = options.addonPath ??
    fileURLToPath(artifact('refral.node'));
  let binding: NativeBinding;
  try {
    binding = createRequire(import.meta.url)(addonPath) as NativeBinding;
  } catch (cause) {
    throw new Error(`Could not load the Node Dawn addon (${addonPath}). Run pnpm native:build.`, { cause });
  }
  const compiler = options.compiler ?? await createCompiler(options.compilerBaseURL ??
    artifact('../compiler/').href);
  return prepareNodeRuntime(binding, compiler, options);
}

type Compile = [number, LogicalHandle, number, string, number];
type Link = [number, LogicalHandle, number | null, number | null, [string, number][]];
type TargetInfo = [width: number, height: number, isDefault: boolean];
type ReadPlan = [number, number, number, number, number, number, number, ...TargetInfo];
type Inspect = [BufferHandle, number, number, number, number, Uint8Array];

/** Internal dependency-injection entry used by portable tests and the package factory. */
export function prepareNodeRuntime(binding: NativeBinding, compiler: Compiler, options: NodeContextOptions = {}) {
  const limits = binding.prepare();
  if (limits.abi !== 4) throw new Error('The Node Dawn addon requires native ABI 4. Rebuild with pnpm native:build.');
  const maxBufferSize = Math.min(limits.maxBufferSize, Number.MAX_SAFE_INTEGER);
  const { maxTextureDimension2D } = limits;
  const capabilities = new Map<number, unknown>([
    [GL.VERSION, 'WebGL 1.0 (Refral Node)'], [GL.SHADING_LANGUAGE_VERSION, 'WebGL GLSL ES 1.0 (ANGLE)'],
    [GL.VENDOR, 'Refral'], [GL.RENDERER, 'Dawn Metal'], [GL.SAMPLES, 0], [GL.SAMPLE_BUFFERS, 0],
    [GL.MAX_VERTEX_ATTRIBS, COMPILER_LIMITS.vertexAttributes],
    [GL.MAX_VERTEX_UNIFORM_VECTORS, COMPILER_LIMITS.vertexUniformVectors],
    [GL.MAX_FRAGMENT_UNIFORM_VECTORS, COMPILER_LIMITS.fragmentUniformVectors],
    [GL.MAX_VARYING_VECTORS, COMPILER_LIMITS.varyingVectors],
    [GL.MAX_VERTEX_TEXTURE_IMAGE_UNITS, COMPILER_LIMITS.vertexTextureUnits],
    [GL.MAX_TEXTURE_IMAGE_UNITS, COMPILER_LIMITS.fragmentTextureUnits],
    [GL.MAX_COMBINED_TEXTURE_IMAGE_UNITS, COMPILER_LIMITS.combinedTextureUnits],
    [GL.MAX_TEXTURE_SIZE, maxTextureDimension2D], [GL.MAX_CUBE_MAP_TEXTURE_SIZE, maxTextureDimension2D],
    [GL.MAX_RENDERBUFFER_SIZE, maxTextureDimension2D],
  ]);
  const policy = options.runPolicy ?? 'auto';
  if (!['auto', 'ordinary', 'pending', 'rejected', 'ready'].includes(policy))
    throw new RangeError('Invalid native draw-run policy.');
  return createRuntimeContextFactory({
    route: NODE_DAWN_ROUTE,
    shaderExtensionMask: compiler.shaderExtensionMask ?? 0,
    dispose() { /* The prepared device belongs to the Node environment. */ },
    create(canvas, attributes) {
      const dimension = (n: number) => {
        if (!Number.isInteger(n) || n < 0 || n > maxTextureDimension2D)
          throw new RangeError('Invalid native drawing buffer dimension.');
        return n;
      };
      const contextId = allocateContextId();
      const alpha = attributes.alpha ?? true, depth = attributes.depth ?? true;
      let width = dimension(canvas.width), height = dimension(canvas.height);
      const native = binding.create({ width, height, alpha, depth, stencil: attributes.stencil ?? false, contextId,
        attributeLimit: COMPILER_LIMITS.vertexAttributes, maxBufferSize, policy, audit: options.audit ?? false });
      const registry = createCompilerRegistry(compiler);
      let disposed = false, scheduled = false;
      function syncSurface() {
        if (canvas.width === width && canvas.height === height) return;
        const w = dimension(canvas.width), h = dimension(canvas.height);
        native.resize(w, h);
        width = w;
        height = h;
      }
      function schedule() {
        if (options.autoFlush === false || scheduled || disposed) return;
        scheduled = true;
        queueMicrotask(() => {
          scheduled = false;
          if (!disposed && !core.isContextLost()) {
            try { native.invoke('flush', []); }
            catch { /* Native execution records the loss/diagnostic. */ }
          }
        });
      }
      function target(w: number, h: number, isDefault: boolean): TargetSnapshot {
        // Only the Rust/Dawn boundary uses the concrete image identity. This
        // facade target carries metadata for the synchronous capture adapter.
        return { width: w, height: h, isDefault, color: null, depth: null,
          depthGeneration: 0, colorOpaque: isDefault && !alpha };
      }
      function release() {
        const ids = native.invoke('takeReleases', []) as number[];
        for (const id of ids) native.releaseArtifact(id);
        registry.release(ids);
      }
      function linkOrCompile(operation: string, args: unknown[]) {
        if (operation === 'compileShader') {
          const prepared = native.invoke('prepareCompileShader', args) as Compile | null;
          if (!prepared) return;
          const [request, shader, stage, source, extensions] = prepared;
          const { artifactId, result } = registry.compile(source, stage === GL.VERTEX_SHADER ? 'vertex' : 'fragment', extensions);
          if (!native.commit(false, shader, request, artifactId, result.success, result.log)) registry.release([artifactId]);
        } else {
          const prepared = native.invoke('prepareLinkProgram', args) as Link | null;
          if (!prepared) return;
          const [request, program, vertex, fragment, bindings] = prepared;
          if (vertex === null || fragment === null) {
            native.commit(true, program, request, 0, false, 'Compiled vertex and fragment shaders are required.');
          } else {
            const { artifactId, result } = registry.link(vertex, fragment, new Map(bindings));
            const supported = result.success;
            const run = supported ? result.buildVertexRunVariant?.(result) : null;
            if (!native.commit(true, program, request, artifactId, supported, result.log, result, run) || !supported)
              registry.release([artifactId]);
          }
        }
        release();
      }
      const core: DrawingCore = {
        kind: 'rust', contextId, maxBufferBytes: maxBufferSize,
        createBuffer: () => native.invoke('createBuffer', []) as BufferHandle | null,
        bindBuffer(t, h) { native.invoke('bindBuffer', [t, h]); },
        bufferData(t, data, u) {
          native.invoke('bufferData', [t,
            data instanceof Uint8Array ? safeBytes(data) : data, u]);
        },
        bufferSubData(t, offset, data) { native.bufferSubData(t, offset, safeBytes(data)); },
        getBufferParameter: (t, p) => native.invoke('getBufferParameter', [t, p]) as number | null,
        getBinding: p => native.invoke('getBufferBinding', [p]) as BufferHandle | null,
        deleteBuffer(h) { native.invoke('deleteBuffer', [h]); },
        isBuffer: h => native.invoke('isBuffer', [h]) === true,
        getError: () => native.invoke('getError', []) as number,
        markLost: () => native.invoke('markLost', []) === true,
        isContextLost: () => disposed || native.invoke('isContextLost', []) === true,
        inspectBuffer(h) {
          const r = native.invoke('inspectBuffer', [h]) as Inspect | null;
          return r ? { handle: r[0], byteLength: r[1], usage: r[2], storageGeneration: r[3], contentVersion: r[4], data: r[5] } satisfies BufferSnapshot : null;
        },
        uniform1f(location, value) {
          native.uniform1f(location?.contextId ?? 0, location?.slot ?? 0, location?.generation ?? 0, value);
        },
        uniform3fv(location, value) {
          native.uniform3fv(location?.contextId ?? 0, location?.slot ?? 0, location?.generation ?? 0, value);
        },
        drawArrays(mode, first, count) {
          syncSurface();
          native.drawArrays(mode, first, count);
          schedule();
        },
        drawElements(mode, count, type, offset) {
          syncSurface();
          native.drawElements(mode, count, type, offset);
          schedule();
        },
        captureTarget() {
          syncSurface();
          return target(...native.invoke('captureTarget', []) as TargetInfo);
        },
        prepareReadPixels(r) {
          syncSurface();
          const p = native.invoke('prepareReadPixels',
            [r.x, r.y, r.width, r.height, r.format, r.type, r.viewType, r.byteLength]) as ReadPlan | null;
          return p && { target: target(p[7], p[8], p[9]), sourceX: p[0], sourceY: p[1], copyWidth: p[2], copyHeight: p[3],
            destinationOffset: p[4], destinationStride: p[5], requiredBytes: p[6] };
        },
        prepareDomTextureUpload(r) {
          const p = native.invoke('prepareDomTextureUpload',
            [r.operation === 'texSubImage2D', r.target, r.level, r.internalFormat, r.x, r.y, r.width, r.height,
              r.format, r.type, r.sourceValid, r.sourceContextLost ?? false, r.closedVideoFrame ?? false]) as Int32Array | null;
          return p && { flipY: p[0] === 1, premultiplyAlpha: p[1] === 1, colorSpaceConversion: p[2]! };
        },
        invoke(op, args) {
          if (op === 'compileShader' || op === 'linkProgram') { linkOrCompile(op, args); return; }
          if (op === 'commandBatchStatsForTesting') return null;
          if (op === 'texImage2D' || op === 'texSubImage2D') {
            const pixel = args[8] as PixelUpload | null;
            const flags = !pixel ? 0 : ({ Uint8Array: 0, Uint16Array: 1, Float32Array: 2 } as Record<string, number>)[pixel.viewType] ?? 3;
            native[op](...(args.slice(0, 8) as TextureNumbers),
              pixel ? safeBytes(pixel.bytes) : null, flags | (pixel?.source === 'dom' ? 4 : pixel?.source === 'dom-converted' ? 8 : 0));
            return;
          }
          if (disposed && op === 'deleteVertexArrayOES') return;
          if (op === 'uniform1i' || (op === 'uniform3fv' && (args[1] as Float32Array).length === 3) ||
              op === 'uniform4fv' || op === 'uniformMatrix3fv' || op === 'uniformMatrix4fv') {
            const h = args[0] as LogicalHandle | null;
            const ids = [h?.contextId ?? 0, h?.slot ?? 0, h?.generation ?? 0] as const;
            if (op === 'uniform1i') native.uniform1i(...ids, args[1] as number);
            else if (op === 'uniform3fv' || op === 'uniform4fv') native[op](...ids, args[1] as Float32Array);
            else native[op](...ids, args[1] as boolean, args[2] as Float32Array);
            return;
          }
          if (op === 'getParameter' && !core.isContextLost()) {
            const p = args[0] as number;
            if (p === GL.MAX_VIEWPORT_DIMS) return new Int32Array([maxTextureDimension2D, maxTextureDimension2D]);
            if (p === GL.COMPRESSED_TEXTURE_FORMATS) return new Uint32Array(0);
            if (capabilities.has(p)) return capabilities.get(p);
          }
          const colorWrite = op === 'clear' || op === 'copyTexImage2D' || op === 'copyTexSubImage2D';
          if (colorWrite) syncSurface();
          const fixed = normalized.has(op) ? native[op as NormalizedOperation] : undefined;
          const value = fixed ? fixed.apply(native, args) : native.invoke(op, args);
          if (colorWrite) schedule();
          if (op === 'useProgram' || op === 'deleteProgram' || op === 'deleteShader' || op === 'detachShader') release();
          if (op === 'getShaderPrecisionFormat' && value !== null)
            return value ? { rangeMin: 127, rangeMax: 127, precision: 23 } : { rangeMin: 31, rangeMax: 30, precision: 0 };
          return value === null && !/^(get|create)/.test(op) ? undefined : value;
        },
        dispose() { disposed = true; },
      };
      const host: FacadeRuntimeHost = {
        surface: { get width() { return dimension(canvas.width); }, get height() { return dimension(canvas.height); } },
        features: new Set(limits.float32Filterable ? ['float32-filterable'] as const : []),
        inspectImage: options.inspectImage ?? inspectNodeImage,
        get stats() { return native.stats(); },
        get errors() { return native.diagnostics(); },
        environment: { route: NODE_DAWN_ROUTE, adapter: limits.adapter, abi: limits.abi, runPolicy: policy,
          float32Filterable: limits.float32Filterable },
        async capture(t) {
          return { width: t.width, height: t.height, data: flipRows(native.read(0, 0, t.width, t.height), t.width, t.height) };
        },
        captureCanvas(t, r = { x: 0, y: 0, width: t.width, height: t.height }) {
          return { width: r.width, height: r.height, data: native.read(r.x, r.y, r.width, r.height) };
        },
        async dispose() { native.dispose(); },
      };
      return { core, host, releaseResources: () => registry.dispose() };
    },
  });
}

const ordinaryByteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')!.get!;
const resizable = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'resizable')!.get!;
function safeBytes(data: Uint8Array) {
  try {
    ordinaryByteLength.call(data.buffer);
    if (!resizable.call(data.buffer)) return data;
  } catch { /* Shared views take the owned path. */ }
  return new Uint8Array(data);
}

export { flipRows };

export type NodeContextFactory = ReturnType<typeof prepareNodeRuntime>;

export { NodeCanvas } from './canvas.ts';
export { decodeNodeImage, makeNodeImageClass } from './images.ts';
export { adaptAngleTextureUploads } from './angle-textures.ts';
export { getRuntimeTestingHooks as getNodeTestingHooks } from '@refral/webgl';
export { GL };
