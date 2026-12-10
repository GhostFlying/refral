import { flipRows } from './flip-rows.ts';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMPILER_LIMITS, createCompiler, createCompilerRegistry } from '@refral/compiler';
import { DRAW_RUN_POLICIES, GL, allocateContextId, allowsFragmentDrawRuns } from '@refral/core-api';
import type {
  BufferHandle, BufferSnapshot, Compiler, DrawingCore, DrawRunOptions, DrawRunPolicy, LinkedProgram, LogicalHandle, PixelUpload,
  TargetSnapshot, TextureHandle, TwoStageRunVariant, VertexArrayHandle, VertexRunVariant,
} from '@refral/core-api';
import { createRuntimeContextFactory } from '@refral/webgl';
import type { FacadeRuntimeHost } from '@refral/webgl';
import { inspectNodeImage } from './images.ts';
import { inspectNodeCanvas, nodeCanvasRevision, registerNodeCanvasCapture } from './canvas.ts';
import { inspectNodeImageData } from './image-data.ts';
import type { PlatformImageSource } from '@refral/webgl';
import { BatchOp, createNativeBatch } from './batch.ts';

export const NODE_DAWN_ROUTE = 'node-rust-dawn';
export { angleBackendForRoute, createAngleContext, parseVerificationRoutes, verificationRoutes } from './angle.ts';
export type { AngleBackend, AngleContext, AngleContextOptions, AngleEnvironment, VerificationRoute } from './angle.ts';
// The last three values are native readiness probes, not shipping policies.
export type RunPolicy = DrawRunPolicy | 'pending' | 'rejected' | 'ready';

const normalizedOperations = [
  'texParameteri', 'generateMipmap', 'pixelStorei',
  'getParameter', 'getActiveAttrib', 'getActiveUniform', 'getShaderInfoLog', 'getProgramInfoLog',
  'getShaderPrecisionFormat', 'lineWidth',
  'createVertexArrayOES', 'deleteVertexArrayOES', 'isVertexArrayOES',
  'vertexAttrib1f', 'vertexAttrib2f', 'vertexAttrib3f', 'vertexAttrib4f',
  'vertexAttrib1fv', 'vertexAttrib2fv', 'vertexAttrib3fv', 'vertexAttrib4fv',
  'createFramebuffer', 'framebufferTexture2D', 'framebufferRenderbuffer',
  'checkFramebufferStatus', 'deleteFramebuffer', 'isFramebuffer', 'getFramebufferAttachmentParameter',
  'createRenderbuffer', 'bindRenderbuffer', 'renderbufferStorage', 'deleteRenderbuffer', 'isRenderbuffer',
  'getRenderbufferParameter', 'copyTexImage2D', 'copyTexSubImage2D',
  'isEnabled', 'stencilMaskSeparate', 'stencilFunc', 'stencilFuncSeparate', 'stencilOp', 'stencilOpSeparate',
  'bindAttribLocation', 'createProgram', 'createShader', 'attachShader', 'detachShader', 'deleteShader',
  'deleteProgram', 'isShader', 'isProgram', 'getShaderSource', 'getShaderParameter', 'getProgramParameter',
  'getAttachedShaders', 'getAttribLocation', 'getUniformLocation', 'getUniform', 'validateProgram',
  'createTexture', 'deleteTexture', 'isTexture', 'getTexParameter', 'texParameterf', 'hint',
  'sampleCoverage', 'polygonOffsetClampEXT', 'compressedTexImage2D', 'compressedTexSubImage2D',
  'getVertexAttrib', 'getVertexAttribOffset', 'uniform2f',
  'uniform4f', 'uniform2i', 'uniform3i', 'uniform4i', 'uniform1fv', 'uniform2fv',
  'uniform1iv', 'uniform2iv', 'uniform3iv', 'uniform4iv', 'uniformMatrix2fv',
] as const;
type NormalizedOperation = typeof normalizedOperations[number];
const normalized = new Set<string>(normalizedOperations);
type TextureNumbers = [target: number, level: number, a: number, b: number, c: number, d: number, format: number, type: number];
type TextureCall = (...args: [...TextureNumbers, data: Uint8Array | null, flags: number]) => void;

export interface NativeContext extends Partial<Record<NormalizedOperation, (...args: unknown[]) => unknown>> {
  invoke(operation: string, args: readonly unknown[]): unknown;
  setBatchBuffer(buffer: ArrayBuffer): void;
  drainBatch(byteLength: number): void;
  takeReleases(): number[] | null;
  bindBuffer(target: number, buffer: BufferHandle | null): void;
  bindTexture(target: number, texture: TextureHandle | null): void;
  bindVertexArrayOES(handle: VertexArrayHandle | null): boolean | null;
  useProgram(program: LogicalHandle | null): void;
  uniform3f(location: LogicalHandle | null, x: number, y: number, z: number): void;
  activeTexture(texture: number): void;
  depthMask(enabled: boolean): void;
  colorMask(r: boolean, g: boolean, b: boolean, a: boolean): void;
  enable(capability: number): void;
  disable(capability: number): void;
  viewport(x: number, y: number, width: number, height: number): void;
  scissor(x: number, y: number, width: number, height: number): void;
  clear(mask: number): void;
  blendFunc(source: number, destination: number): void;
  depthFunc(func: number): void;
  cullFace(mode: number): void;
  frontFace(mode: number): void;
  flush(): void;
  finish(): void;
  commit(link: boolean, handle: LogicalHandle, request: number, artifact: number, success: boolean,
    log: string, program?: LinkedProgram, run?: VertexRunVariant | null, both?: TwoStageRunVariant | null): boolean;
  releaseArtifact(id: number): void;
  uniform1f(contextId: number, slot: number, generation: number, value: number): void;
  uniform1i(contextId: number, slot: number, generation: number, value: number): void;
  uniform3fv(contextId: number, slot: number, generation: number, value: Float32Array): void;
  uniform3fvList(contextId: number, slot: number, generation: number, value: Float32Array): void;
  uniform4fv(contextId: number, slot: number, generation: number, value: Float32Array): void;
  uniformMatrix3fv(contextId: number, slot: number, generation: number, transpose: boolean, value: Float32Array): void;
  uniformMatrix4fv(contextId: number, slot: number, generation: number, transpose: boolean, value: Float32Array): void;
  bufferSubData(target: number, offset: number, data: Uint8Array): void;
  texImage2D: TextureCall;
  texSubImage2D: TextureCall;
  drawArrays(mode: number, first: number, count: number): void;
  drawElements(mode: number, count: number, type: number, offset: number): void;
  resize(width: number, height: number): void;
  read(x: number, y: number, width: number, height: number, defaultFramebuffer?: boolean): Uint8Array<ArrayBuffer>;
  stats(): Readonly<Record<string, number>>;
  diagnostics(): string[];
  releaseLostHost?(): void;
  dispose(): void;
}

export interface NativeBinding {
  deviceLoss?(generation: number): string | undefined;
  prepare(): { abi: number; deviceGeneration: number; adapter: string; maxBufferSize: number; maxTextureDimension2D: number; float32Filterable: boolean; depthClipControl: boolean };
  create(options: {
    width: number; height: number; alpha: boolean; depth: boolean; stencil: boolean; contextId: number;
    attributeLimit: number; maxBufferSize: number; policy: RunPolicy; audit: boolean;
    allowImplicitGradientDrawRuns?: boolean;
    separateImplicitGradientDrawRuns?: boolean;
  }): NativeContext;
}

export interface NodeContextOptions extends Omit<DrawRunOptions, 'runPolicy'> {
  compiler?: Compiler;
  compilerBaseURL?: string;
  addonPath?: string;
  runPolicy?: RunPolicy;
  audit?: boolean;
  /** Normally submit queued GPU work at the end of the current JS turn. */
  autoFlush?: boolean;
  /** Internal preparation seam for the raw Node module and its image realm. */
  inspectImage?: PlatformImageSource;
  registerCanvasCapture?: typeof registerNodeCanvasCapture;
}

function artifact(relative: string) {
  const here = new URL(import.meta.url);
  const prefix = here.pathname.endsWith('/refral-node.mjs') ? './' : '../../../artifacts/node-dawn/';
  return new URL(prefix + relative, here);
}

/** Preparation only. Merely importing this package does not resolve or load a native binary. */
export async function prepareNodeContextFactory(options: NodeContextOptions = {}) {
  const addonPath = options.addonPath === undefined ? fileURLToPath(artifact('refral.node')) : resolve(options.addonPath);
  const current = `${process.version}, ABI ${process.versions.modules}, V8 ${process.versions.v8}, ${process.platform}/${process.arch}`;
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || process.version !== 'v24.14.0' ||
      process.versions.modules !== '137' || process.versions.v8 !== '13.6.233.17-node.41')
    throw new Error(`Node Dawn needs the locked arm64 macOS Node 24.14.0 runtime (ABI 137, V8 13.6.233.17-node.41). Found ${current}.`);
  let binding: NativeBinding;
  try {
    binding = createRequire(import.meta.url)(addonPath) as NativeBinding;
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    const hint = (cause as NodeJS.ErrnoException)?.code === 'ERR_DLOPEN_FAILED'
      ? 'Check that the pinned Chromium Dawn and Skia dylibs remain at the build rpath. Set CHROMIUM_SRC and rebuild with pnpm native:build.'
      : 'Run pnpm native:build in this worktree or set addonPath to the built addon.';
    throw new Error(`Could not load the Node Dawn addon at ${addonPath}. ${hint}\n${detail}`, { cause });
  }
  const compilerURL = options.compilerBaseURL ?? artifact('../compiler/').href;
  let compiler: Compiler;
  try { compiler = options.compiler ?? await createCompiler(compilerURL); }
  catch (cause) {
    throw new Error(`Could not load the ANGLE Wasm compiler from ${compilerURL}. Run pnpm compiler:build or set compilerBaseURL.`, { cause });
  }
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
  if (limits.abi !== 8) throw new Error('The Node Dawn addon requires native ABI 8. Rebuild with pnpm native:build.');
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
  if (![...DRAW_RUN_POLICIES, 'pending', 'rejected', 'ready'].includes(policy))
    throw new RangeError('Invalid native draw-run policy.');
  const allowImplicitGradientDrawRuns = options.allowImplicitGradientDrawRuns === true;
  const separateImplicitGradientDrawRuns = allowImplicitGradientDrawRuns && options.separateImplicitGradientDrawRuns === true;
  let poll: ReturnType<typeof setInterval> | undefined;
  let replaceDevice = false;
  function observeLoss(generation: number) {
    return binding.deviceLoss && new Promise<{ message: string }>(resolve => {
      poll = setInterval(() => {
        const message = binding.deviceLoss!(generation);
        if (message === undefined) return;
        clearInterval(poll);
        replaceDevice = true;
        resolve({ message });
      }, 50);
      poll.unref();
    });
  }
  let lost = observeLoss(limits.deviceGeneration);
  return createRuntimeContextFactory({
    route: NODE_DAWN_ROUTE,
    shaderExtensionMask: compiler.shaderExtensionMask ?? 0,
    dispose() { clearInterval(poll); },
    create(canvas, attributes) {
      if (replaceDevice) {
        const next = binding.prepare();
        if (next.abi !== limits.abi || next.maxBufferSize < maxBufferSize ||
            next.maxTextureDimension2D < maxTextureDimension2D ||
            next.float32Filterable !== limits.float32Filterable || next.depthClipControl !== limits.depthClipControl)
          throw new Error('The replacement Dawn device does not support this profile.');
        replaceDevice = false;
        lost = observeLoss(next.deviceGeneration);
      }
      const dimension = (n: number) => {
        return Math.max(1, Math.min(n, maxTextureDimension2D));
      };
      const contextId = allocateContextId();
      const alpha = attributes.alpha ?? true, depth = attributes.depth ?? true;
      const revision = nodeCanvasRevision(canvas);
      let seenRevision = revision?.value;
      let rawWidth = canvas.width, rawHeight = canvas.height;
      let width = dimension(rawWidth), height = dimension(rawHeight);
      const native = binding.create({ width, height, alpha, depth, stencil: attributes.stencil ?? false, contextId,
        attributeLimit: COMPILER_LIMITS.vertexAttributes, maxBufferSize, policy, audit: options.audit ?? false,
        allowImplicitGradientDrawRuns, ...(separateImplicitGradientDrawRuns ? { separateImplicitGradientDrawRuns } : {}) });
      const registry = createCompilerRegistry(compiler);
      const batch = createNativeBatch(native, contextId, release, options.audit);
      let disposed = false, scheduled = false;
      function syncSurface() {
        if (revision) {
          if (seenRevision === revision.value) return;
          seenRevision = revision.value;
        }
        const w = canvas.width, h = canvas.height;
        if (w === rawWidth && h === rawHeight) return;
        batch.drain();
        rawWidth = w;
        rawHeight = h;
        width = dimension(w);
        height = dimension(h);
        native.resize(width, height);
      }
      function schedule() {
        if (options.autoFlush === false || scheduled || disposed) return;
        scheduled = true;
        queueMicrotask(() => {
          scheduled = false;
          if (disposed) return;
          try { if (!core.isContextLost()) native.flush(); }
          catch { /* Native execution records the loss/diagnostic. */ }
        });
      }
      function target(w: number, h: number, isDefault: boolean): TargetSnapshot {
        // Only the Rust/Dawn boundary uses the concrete image identity. This
        // facade target carries metadata for the synchronous capture adapter.
        return { width: w, height: h, isDefault, color: null, depth: null,
          depthGeneration: 0, colorOpaque: isDefault && !alpha };
      }
      function release() {
        const ids = native.takeReleases();
        if (!ids?.length) return;
        for (const id of ids) native.releaseArtifact(id);
        registry.release(ids);
      }
      function linkOrCompile(operation: string, args: unknown[]) {
        if (operation === 'compileShader') {
          const prepared = native.invoke('prepareCompileShader', args) as Compile | null;
          if (!prepared) return;
          const [request, shader, stage, source, extensions] = prepared;
          const { artifactId, result } = registry.compile(source, stage === GL.VERTEX_SHADER ? 'vertex' : 'fragment', extensions);
          // A supplied compiler can invoke GL while preparing its result.
          batch.drain();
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
            const runSafe = supported && allowsFragmentDrawRuns(result.fragmentUsesImplicitGradients, allowImplicitGradientDrawRuns);
            const both = runSafe && !(separateImplicitGradientDrawRuns && result.fragmentUsesImplicitGradients) && (policy === 'two-stage' || policy === 'auto-two-stage')
              ? result.buildTwoStageRunVariant?.(result) : null;
            const run = runSafe && policy !== 'ordinary' && policy !== 'two-stage'
              ? result.buildVertexRunVariant?.(result) : null;
            batch.drain();
            if (!native.commit(true, program, request, artifactId, supported, result.log, result, run, both) || !supported)
              registry.release([artifactId]);
          }
        }
        release();
      }
      function invoke(op: string, args: readonly unknown[]) {
        batch.drain();
        return native.invoke(op, args);
      }
      function vector(op: BatchOp.Uniform3fv | BatchOp.Uniform4fv | BatchOp.Matrix3fv | BatchOp.Matrix4fv,
        location: LogicalHandle | null, value: Float32Array, transpose = false) {
        if (batch.vector(op, location, value, transpose)) return;
        batch.fallback();
        const owner = location?.contextId ?? 0, slot = location?.slot ?? 0, gen = location?.generation ?? 0;
        switch (op) {
          case BatchOp.Uniform3fv: native.uniform3fvList(owner, slot, gen, value); break;
          case BatchOp.Uniform4fv: native.uniform4fv(owner, slot, gen, value); break;
          case BatchOp.Matrix3fv: native.uniformMatrix3fv(owner, slot, gen, transpose, value); break;
          case BatchOp.Matrix4fv: native.uniformMatrix4fv(owner, slot, gen, transpose, value); break;
        }
      }
      const core: DrawingCore = {
        kind: 'rust', contextId, maxBufferBytes: maxBufferSize,
        createBuffer: () => invoke('createBuffer', []) as BufferHandle | null,
        bindBuffer(t, h) { batch.bind(BatchOp.BindBuffer, t, h); },
        bufferData(t, data, u) {
          invoke('bufferData', [t,
            data instanceof Uint8Array ? safeBytes(data) : data, u]);
        },
        bufferSubData(t, offset, data) { batch.drain(); native.bufferSubData(t, offset, safeBytes(data)); },
        getBufferParameter: (t, p) => invoke('getBufferParameter', [t, p]) as number | null,
        getBinding: p => invoke('getBufferBinding', [p]) as BufferHandle | null,
        deleteBuffer(h) { invoke('deleteBuffer', [h]); },
        isBuffer: h => invoke('isBuffer', [h]) === true,
        getError: () => invoke('getError', []) as number,
        markLost: () => invoke('markLost', []) === true,
        isContextLost: () => disposed || invoke('isContextLost', []) === true,
        inspectBuffer(h) {
          const r = invoke('inspectBuffer', [h]) as Inspect | null;
          return r ? { handle: r[0], byteLength: r[1], usage: r[2], storageGeneration: r[3], contentVersion: r[4], data: r[5] } satisfies BufferSnapshot : null;
        },
        uniform1f: batch.uniform1f,
        uniform1i: batch.uniform1i,
        uniform3f: batch.uniform3f,
        uniform3fv(location, value) { batch.fixedVector(BatchOp.Uniform3fv, location, value); },
        uniform3fvList(location, value) { vector(BatchOp.Uniform3fv, location, value); },
        uniform4fvFixed(location, value) { batch.fixedVector(BatchOp.Uniform4fv, location, value); },
        uniform4fv(location, value) { vector(BatchOp.Uniform4fv, location, value); },
        uniformMatrix3fv(location, transpose, value) { vector(BatchOp.Matrix3fv, location, value, transpose); },
        uniformMatrix4fv(location, transpose, value) { vector(BatchOp.Matrix4fv, location, value, transpose); },
        bindTexture(target, texture) { batch.bind(BatchOp.BindTexture, target, texture); },
        activeTexture(texture) { batch.word(BatchOp.ActiveTexture, texture); },
        depthMask(enabled) { batch.word(BatchOp.DepthMask, +enabled); },
        colorMask(r, g, b, a) { batch.word(BatchOp.ColorMask, +r | (+g << 1) | (+b << 2) | (+a << 3)); },
        enable(capability) { batch.word(BatchOp.Enable, capability); },
        disable(capability) { batch.word(BatchOp.Disable, capability); },
        viewport(x, y, width, height) { batch.rect(BatchOp.Viewport, x, y, width, height); },
        scissor(x, y, width, height) { batch.rect(BatchOp.Scissor, x, y, width, height); },
        blendFunc: batch.blendFunc,
        depthFunc(func) { batch.word(BatchOp.DepthFunc, func); },
        cullFace(mode) { batch.word(BatchOp.CullFace, mode); },
        frontFace(mode) { batch.word(BatchOp.FrontFace, mode); },
        enqueueVertexArrayBind(handle, acknowledged) {
          // An extension object can outlive its context generation.
          if (!disposed) batch.bindVertexArray(handle, acknowledged);
          return true;
        },
        useProgram: batch.useProgram,
        clear(mask) {
          syncSurface();
          batch.word(BatchOp.Clear, mask);
          schedule();
        },
        drawArrays(mode, first, count) {
          syncSurface();
          batch.drawArrays(mode, first, count);
          schedule();
        },
        drawElements(mode, count, type, offset) {
          syncSurface();
          batch.drawElements(mode, count, type, offset);
          schedule();
        },
        flush() { batch.drain(); native.flush(); },
        finish() { batch.drain(); native.finish(); },
        captureTarget() {
          syncSurface();
          return target(...invoke('captureTarget', []) as TargetInfo);
        },
        prepareReadPixels(r) {
          syncSurface();
          const p = invoke('prepareReadPixels',
            [r.x, r.y, r.width, r.height, r.format, r.type, r.viewType, r.byteLength]) as ReadPlan | null;
          return p && { target: target(p[7], p[8], p[9]), sourceX: p[0], sourceY: p[1], copyWidth: p[2], copyHeight: p[3],
            destinationOffset: p[4], destinationStride: p[5], requiredBytes: p[6] };
        },
        prepareDomTextureUpload(r) {
          const p = invoke('prepareDomTextureUpload',
            [r.operation === 'texSubImage2D', r.target, r.level, r.internalFormat, r.x, r.y, r.width, r.height,
              r.format, r.type, r.sourceValid, r.sourceContextLost ?? false, r.closedVideoFrame ?? false]) as Int32Array | null;
          return p && { flipY: p[0] === 1, premultiplyAlpha: p[1] === 1, colorSpaceConversion: p[2]! };
        },
        invoke(op, args) {
          if (op === 'commandBatchStatsForTesting') return null;
          if (batch.state(op, args)) return;
          batch.drain();
          if (op === 'compileShader' || op === 'linkProgram') { linkOrCompile(op, args); return; }
          if (op === 'getTranslatedShaderSource') {
            if (disposed) return '';
            const id = native.invoke('getTranslatedShaderArtifact', args);
            return typeof id === 'number' ? registry.translatedShaderSource(id) : '';
          }
          if (op === 'texImage2D' || op === 'texSubImage2D') {
            const pixel = args[8] as PixelUpload | null;
            const flags = !pixel ? 0 : ({ Uint8Array: 0, Uint8ClampedArray: 0, Uint16Array: 1, Float32Array: 2 } as Record<string, number>)[pixel.viewType] ?? 3;
            native[op](...(args.slice(0, 8) as TextureNumbers),
              pixel ? safeBytes(pixel.bytes) : null, flags | (pixel?.source === 'dom' ? 4 : pixel?.source === 'dom-converted' ? 8 : 0));
            return;
          }
          if (disposed) {
            // A pre-loss extension object may outlive its generation.
            if (op === 'isVertexArrayOES') return false;
            if (op === 'createVertexArrayOES') return null;
            if (op === 'bindVertexArrayOES' || op === 'deleteVertexArrayOES' || op === 'polygonOffsetClampEXT') return;
          }
          if (op === 'drawingBufferStorage') {
            if (core.isContextLost()) return;
            throw new DOMException('drawingBufferStorage is outside the native WebGL1 profile', 'NotSupportedError');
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
      const unregister = (options.registerCanvasCapture ?? registerNodeCanvasCapture)(canvas, {
        snapshot() {
          syncSurface();
          batch.drain();
          const pixels = flipRows(native.read(0, 0, width, height, true), width, height);
          if (alpha && attributes.premultipliedAlpha) {
            for (let i = 0; i < pixels.length; i += 4) {
              const a = pixels[i + 3]!;
              if (a === 255) continue;
              for (let c = 0; c < 3; c++)
                pixels[i + c] = a ? Math.min(255, Math.round(pixels[i + c]! * 255 / a)) : 0;
            }
          }
          return pixels;
        },
        isLost: () => core.isContextLost(),
        resize() { if (!core.isContextLost()) syncSurface(); },
      });
      const host: FacadeRuntimeHost = {
        surface: { get width() { return dimension(canvas.width); }, get height() { return dimension(canvas.height); } },
        features: new Set<GPUFeatureName>([
          ...(limits.float32Filterable ? ['float32-filterable'] as const : []),
          ...(limits.depthClipControl ? ['depth-clip-control'] as const : []),
        ]),
        inspectImage: options.inspectImage ?? (value => inspectNodeImageData(value) ?? inspectNodeCanvas(value) ?? inspectNodeImage(value)),
        lost,
        recoverDevice: true,
        releaseLost() { batch.drain(); native.releaseLostHost?.(); },
        get stats() {
          batch.drain();
          const stats = native.stats();
          return options.audit ? { ...stats, ...batch.stats() } : stats;
        },
        get errors() { batch.drain(); return native.diagnostics(); },
        environment: { route: NODE_DAWN_ROUTE, adapter: limits.adapter, abi: limits.abi, runPolicy: policy,
          allowImplicitGradientDrawRuns, separateImplicitGradientDrawRuns,
          float32Filterable: limits.float32Filterable, depthClipControl: limits.depthClipControl },
        async capture(t) {
          batch.drain();
          return { width: t.width, height: t.height, data: flipRows(native.read(0, 0, t.width, t.height), t.width, t.height) };
        },
        captureCanvas(t, r = { x: 0, y: 0, width: t.width, height: t.height }) {
          batch.drain();
          return { width: r.width, height: r.height, data: native.read(r.x, r.y, r.width, r.height) };
        },
        async dispose() {
          try { batch.drain(); }
          finally { unregister(); native.dispose(); }
        },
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
export { NodeImageData, makeNodeImageDataClass } from './image-data.ts';
export { decodeNodeImage, makeNodeImageClass } from './images.ts';
export { adaptAngleTextureUploads } from './angle-textures.ts';
export { getRuntimeTestingHooks as getNodeTestingHooks } from '@refral/webgl';
export { GL };
