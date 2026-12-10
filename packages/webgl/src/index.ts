import { createContextInterface, updateContextDispatch, webglInterfaces } from './interfaces.js';
import type { ContextDispatch, ContextMethods, ContextSubmission } from './interfaces.js';
import { createVertexArrayExtension } from './vertex-arrays.js';
import { GL, SRGB, BLEND_MINMAX, SHADER_EXTENSIONS, DERIVATIVE_HINT_OES, VERTEX_ARRAY_BINDING_OES, allocateContextId, DRAW_RUN_POLICIES, ExecutionResources } from "@refral/core-api";
import type { BufferSnapshot, CoreKind, DrawingCore, DrawingSurface, DrawRunOptions } from "@refral/core-api";
import { createJsDrawingCore } from "@refral/core-js";
import { prepareRustDrawingCores, prepareRustModule } from "@refral/core-wasm";
import type { RustCommandBatchStats } from "@refral/core-wasm";
import { BrowserHost } from "@refral/browser-host";
import type { CapturedPixels } from "@refral/browser-host";
import { createCompiler, createCompilerRegistry, COMPILER_LIMITS } from "@refral/compiler";
import type { Compiler } from "@refral/compiler";
import { createBufferFacade, isBufferBinding, requireArguments, toEnum } from "./buffers.js";
import { createProgramFacade } from "./programs.js";
import { createResourceFacade, isResourceBinding } from './resources.js';
import { readPixels } from './readback.js';
import { registerCanvasSource } from './dom-upload.js';
import type { PlatformImageSource } from './dom-upload.js';
export type { PlatformImageSource } from './dom-upload.js';
import { createContextLoss } from './context-loss.js';

export interface ContextOptions extends WebGLContextAttributes, DrawRunOptions {
  version: 1;
  core?: CoreKind;
  coreWasmURL?: string;
  attributes?: WebGLContextAttributes;
  contextAttributes?: WebGLContextAttributes;
  compiler?: Compiler;
  compilerBaseURL?: string;
}

export interface RuntimeTestingHooks {
  readonly route: string;
  readonly core: CoreKind;
  inspectBuffer(buffer: WebGLBuffer): BufferSnapshot | null;
  capture(): Promise<CapturedPixels>;
  rustCommandBatchStats(): RustCommandBatchStats | null;
  readonly stats: object;
  readonly environment: Record<string, unknown>;
  readonly errors: string[];
  dispose(): Promise<void>;
}

export interface TestingHooks extends RuntimeTestingHooks {
  readonly stats: BrowserHost["stats"];
  readonly device: GPUDevice;
}

export interface RuntimeCanvas extends EventTarget {
  readonly width: number;
  readonly height: number;
}

export interface FacadeRuntimeHost extends Pick<BrowserHost, 'capture' | 'captureCanvas' | 'dispose'> {
  readonly surface: DrawingSurface;
  readonly features: { has(name: GPUFeatureName): boolean };
  readonly stats: object;
  readonly environment: Record<string, unknown>;
  readonly errors: string[];
  readonly device?: GPUDevice;
  readonly lost?: Promise<{ readonly message: string }>;
  /** Release execution state while leaving the lost semantic generation queryable. */
  releaseLost?(): void;
  readonly recoverDevice?: boolean;
  captureDomCanvas?: BrowserHost['captureDomCanvas'];
  readonly inspectImage?: PlatformImageSource;
}

export interface PreparedFacadeRuntime {
  readonly route: string;
  readonly shaderExtensionMask?: number;
  create(canvas: RuntimeCanvas, attributes: WebGLContextAttributes): {
    core: DrawingCore;
    host: FacadeRuntimeHost;
    releaseResources(): void;
  };
  dispose(): void;
}

export interface PreparedRealm {
  realm: typeof globalThis;
  queryResult(name: string, value: unknown): unknown;
}

export interface PreparedContextFactory {
  (canvas: HTMLCanvasElement | OffscreenCanvas, attributes?: WebGLContextAttributes, binding?: PreparedRealm): WebGL1PrototypeContext;
  dispose(): Promise<void>;
}

const hooks = new WeakMap<object, RuntimeTestingHooks & { readonly device?: GPUDevice }>();
const defaults: WebGLContextAttributes = {
  alpha: true, depth: true, stencil: false, antialias: false,
  premultipliedAlpha: true, preserveDrawingBuffer: false,
  powerPreference: "default", failIfMajorPerformanceCaveat: false, desynchronized: false,
};

function unsupported(operation: string): never {
  throw new DOMException(`${operation} is outside the implemented WebGL1 profile`, "NotSupportedError");
}

/** A structural WebGL API facade. Runtime identity is provided by Refral wrappers. */
export type WebGL1PrototypeContext = WebGLRenderingContext;

function actualAttributes(requested: WebGLContextAttributes): WebGLContextAttributes {
  return { ...defaults, preserveDrawingBuffer: requested.preserveDrawingBuffer ?? false, premultipliedAlpha: requested.premultipliedAlpha ?? true, alpha: requested.alpha ?? true, depth: requested.depth ?? true, stencil: requested.stencil ?? false };
}

function trackBitmapTransfer(canvas: HTMLCanvasElement | OffscreenCanvas, currentHost: () => BrowserHost): () => void {
  if (!('transferToImageBitmap' in canvas)) return () => {};
  const previous = Object.getOwnPropertyDescriptor(canvas, 'transferToImageBitmap');
  const original = canvas.transferToImageBitmap;
  function transferToImageBitmap(this: OffscreenCanvas): ImageBitmap {
    if (this !== canvas) return original.call(this);
    const host = currentHost();
    host.prepareCanvasSource();
    const bitmap = original.call(this);
    host.resetDefaultDrawingBuffer();
    return bitmap;
  }
  Object.defineProperty(canvas, 'transferToImageBitmap', {
    value: transferToImageBitmap, configurable: true, writable: true, enumerable: previous?.enumerable ?? false,
  });
  return () => {
    if (canvas.transferToImageBitmap !== transferToImageBitmap) return;
    if (previous) Object.defineProperty(canvas, 'transferToImageBitmap', previous);
    else Reflect.deleteProperty(canvas, 'transferToImageBitmap');
  };
}

function createGeneration(realm: typeof globalThis, host: FacadeRuntimeHost, core: DrawingCore, releaseResources: () => void,
  shaderExtensionMask: number) {
  const interfaces = webglInterfaces(realm);
  const bufferFacade = createBufferFacade(core, interfaces);
  const programFacade = createProgramFacade(core, interfaces, bufferFacade.wrap);
  const resourceFacade = createResourceFacade(core,
    (source, width, height, plan) => {
      if (!host.captureDomCanvas) return unsupported('DOM canvas upload');
      return host.captureDomCanvas(source, width, height, plan);
    },
    realm.TypeError, interfaces, host.inspectImage);
  const supportsSrgb = core.invoke('supportsSrgbTextures', []) === true;
  let srgbExtension: object | undefined;
  const supportsFloat = core.invoke('supportsFloatTextures', []) === true;
  let floatExtension: object | undefined;
  const supportsArrays = core.invoke('supportsVertexArrayObjects', []) === true;
  let arrays: ReturnType<typeof createVertexArrayExtension> | undefined;
  const coreExtensions: Record<string, { name: string; operation?: string; enums: Record<string, number>;
    args?: number[]; methods?: ContextMethods }>
    = core.invoke('supportsCoreExtensions', []) === true ? {
    ext_blend_minmax: { name: 'EXT_blend_minmax', operation: 'enableBlendMinmax', enums: BLEND_MINMAX },
    oes_element_index_uint: { name: 'OES_element_index_uint', operation: 'enableElementIndexUint', enums: {} },
    oes_fbo_render_mipmap: { name: 'OES_fbo_render_mipmap', operation: 'enableFramebufferMipmaps', enums: {} },
  } : {};
  if (!coreExtensions.oes_element_index_uint && core.invoke('supportsElementIndexUint', []) === true) {
    coreExtensions.oes_element_index_uint = { name: 'OES_element_index_uint', operation: 'enableElementIndexUint', enums: {} };
  }
  if (!coreExtensions.ext_blend_minmax && core.invoke('supportsBlendMinmax', []) === true) {
    coreExtensions.ext_blend_minmax = { name: 'EXT_blend_minmax', operation: 'enableBlendMinmax', enums: BLEND_MINMAX };
  }
  if (core.invoke('supportsPolygonOffsetClamp', []) === true) {
    coreExtensions.ext_polygon_offset_clamp = { name: 'EXT_polygon_offset_clamp',
      operation: 'enablePolygonOffsetClamp', enums: { POLYGON_OFFSET_CLAMP_EXT: 0x8e1b },
      methods: { polygonOffsetClampEXT: resourceFacade.methods.polygonOffsetClampEXT! } };
  }
  if (host.features.has('depth-clip-control') && core.invoke('supportsDepthClamp', []) === true) {
    coreExtensions.ext_depth_clamp = { name: 'EXT_depth_clamp', operation: 'enableDepthClamp',
      enums: { DEPTH_CLAMP_EXT: 0x864f } };
  }
  if (core.invoke('supportsDebugShaders', []) === true) {
    coreExtensions.webgl_debug_shaders = { name: 'WEBGL_debug_shaders', enums: {},
      methods: { getTranslatedShaderSource: programFacade.methods.getTranslatedShaderSource! } };
  }
  if (supportsFloat && host.features.has('float32-filterable')
    && core.invoke('supportsFloatLinearTextures', []) === true) {
    coreExtensions.oes_texture_float_linear = { name: 'OES_texture_float_linear',
      operation: 'enableFloatLinearTextures', enums: {} };
  }
  if (shaderExtensionMask && core.invoke('supportsShaderExtensions', []) === true) {
    for (const [name, bit, enums] of [
      ['OES_standard_derivatives', SHADER_EXTENSIONS.derivatives, { FRAGMENT_SHADER_DERIVATIVE_HINT_OES: DERIVATIVE_HINT_OES }],
      ['EXT_frag_depth', SHADER_EXTENSIONS.fragmentDepth, {}],
      ['EXT_shader_texture_lod', SHADER_EXTENSIONS.textureLod, {}],
    ] as const) {
      if (shaderExtensionMask & bit) coreExtensions[name.toLowerCase()] = {
        name, operation: 'enableShaderExtension', args: [bit], enums,
      };
    }
  }
  const enabledCoreExtensions = new Map<string, object>();
  let releasing: Promise<void> | undefined;
  let disposed = false;
  function releaseGPU() {
    if (!releasing) { releaseResources(); releasing = host.dispose(); }
    return releasing;
  }
  const methods = Object.assign(Object.create(null) as ContextMethods,
    resourceFacade.methods, programFacade.methods, bufferFacade.methods, {
      getError: () => core.getError(),
      isContextLost: () => core.isContextLost(),
      readPixels: (args: unknown[]) => readPixels(core, host, args),
    });
  const submission: ContextSubmission = {
    ...programFacade.submission, ...resourceFacade.submission, bindBuffer: bufferFacade.bindBuffer,
    flush: core.flush?.bind(core) ?? (() => core.invoke('flush', [])),
    finish: core.finish?.bind(core) ?? (() => core.invoke('finish', [])),
  };
  return { core, host, interfaces, bufferFacade, programFacade, resourceFacade, methods, submission, releaseGPU,
    supportsArrays, supportsFloat, supportsSrgb,
    coreExtensionNames: Object.values(coreExtensions).map(extension => extension.name),
    enableCoreExtension(name: string): object | null {
      if (!Object.hasOwn(coreExtensions, name)) return null;
      const spec = coreExtensions[name]!;
      let extension = enabledCoreExtensions.get(name);
      if (!extension) {
        if (spec.operation) core.invoke(spec.operation, spec.args ?? []);
        extension = new realm.Object();
        for (const [key, value] of Object.entries(spec.enums))
          Object.defineProperty(extension, key, { value, enumerable: true });
        for (const [key, call] of Object.entries(spec.methods ?? {})) {
          const method = function (this: unknown, ...args: unknown[]) {
            if (this !== extension) throw new realm.TypeError(`Expected a ${spec.name} receiver.`);
            return call(args);
          };
          Object.defineProperty(extension, key, { value: method, writable: true, configurable: true });
        }
        enabledCoreExtensions.set(name, extension);
      }
      return extension;
    },
    enableSrgbTextures() {
      if (!supportsSrgb) return null;
      if (!srgbExtension) {
        core.invoke('enableSrgbTextures', []);
        srgbExtension = new realm.Object();
        for (const [key, value] of Object.entries(SRGB))
          Object.defineProperty(srgbExtension, key, { value, enumerable: true });
      }
      return srgbExtension;
    },
    enableFloatTextures() {
      if (!supportsFloat) return null;
      if (!floatExtension) {
        core.invoke('enableFloatTextures', []);
        floatExtension = new realm.Object();
      }
      return floatExtension;
    },
    enableVertexArrays() {
      if (!supportsArrays) return null;
      arrays ??= createVertexArrayExtension(core, interfaces.buffer, realm.TypeError);
      return arrays.extension;
    },
    vertexArrayBinding() { return arrays ? arrays.binding() : core.invoke('getParameter', [VERTEX_ARRAY_BINDING_OES]); },
    dispose() {
      if (!disposed) {
        disposed = true;
        core.dispose();
        bufferFacade.dispose();
        programFacade.dispose();
        resourceFacade.dispose();
      }
      return releaseGPU();
    } };
}

function observeDeviceLoss(lost: FacadeRuntimeHost['lost'], owner: WeakRef<ReturnType<typeof createContextLoss>>): void {
  void lost?.then(info => owner.deref()?.deviceLoss(info.message));
}

function wrapContext(canvas: RuntimeCanvas, attributes: WebGLContextAttributes,
  create: () => ReturnType<typeof createGeneration>, onDispose: () => void, route: string,
  binding?: PreparedRealm, browserCanvas?: HTMLCanvasElement | OffscreenCanvas,
  browserHost?: () => BrowserHost): WebGL1PrototypeContext {
  let current = create();
  const interfaces = current.interfaces;
  let disposed: Promise<void> | undefined;
  const realm = binding?.realm ?? (browserCanvas && 'ownerDocument' in browserCanvas ?
    browserCanvas.ownerDocument.defaultView : null) ?? globalThis;
  const Events = realm.WebGLContextEvent ?? class extends realm.Event {
    readonly statusMessage: string;
    constructor(type: string, init?: WebGLContextEventInit) {
      super(type, init);
      this.statusMessage = init?.statusMessage ?? '';
    }
  };
  const lost = createContextLoss(canvas, Events, realm.TypeError, {
    recoverDevice: current.host.recoverDevice,
    invalidOperation: () => current.core.invoke('recordContextLossError', []),
    lose() {
      if (!current.core.markLost() && !current.core.isContextLost()) return false;
      if (current.host.releaseLost) current.host.releaseLost();
      else void current.releaseGPU();
      return true;
    },
    async restore() {
      const previous = current;
      try {
        if (!previous.host.releaseLost) await previous.releaseGPU();
        if (!lost.canRestore()) return false;
        current = create();
        observeDeviceLoss(current.host.lost, new WeakRef(lost));
        updateContextDispatch(context, { ...dispatch, methods: current.methods, submission: current.submission });
        current.resourceFacade.domUploads.colorSpace = previous.resourceFacade.domUploads.colorSpace;
        await previous.dispose();
        return true;
      } catch (error) {
        current.host.errors.push(`Context restoration failed: ${String(error)}`);
        return false;
      }
    },
  });
  const captureHost = () => {
    current.core.drainPendingCommands?.();
    return browserHost!();
  };
  const untrackBitmap = browserCanvas ? trackBitmapTransfer(browserCanvas, captureHost) : () => {};
  const unregisterSource = browserCanvas ? registerCanvasSource(browserCanvas, {
    prepare() {
      captureHost().prepareCanvasSource();
    },
    isLost: () => current.core.isContextLost(),
  }) : () => {};
  observeDeviceLoss(current.host.lost, new WeakRef(lost));
  const fallback = (property: string, args: unknown[]): unknown => {
    const { core, host, bufferFacade, programFacade, resourceFacade } = current;
    if (property === 'canvas') return canvas;
    if (property === 'drawingBufferWidth') return core.isContextLost() ? 0 : host.surface.width;
    if (property === 'drawingBufferHeight') return core.isContextLost() ? 0 : host.surface.height;
    if (property === 'drawingBufferFormat') return attributes.alpha ? GL.RGBA8 : GL.RGB8;
    if (property === 'drawingBufferColorSpace') return 'srgb';
    if (property === 'unpackColorSpace') {
      if (!args.length) return resourceFacade.domUploads.colorSpace;
      return resourceFacade.setUnpackColorSpace(args[0]);
    }
    if (property === 'getParameter') {
      requireArguments(property, args, 1);
      const parameter = toEnum(args[0]);
      if (parameter === VERTEX_ARRAY_BINDING_OES) return current.vertexArrayBinding();
      if (isBufferBinding(parameter)) return bufferFacade.binding(parameter);
      if (parameter === GL.CURRENT_PROGRAM) return programFacade.current();
      if (isResourceBinding(parameter)) return resourceFacade.binding(parameter);
      args = [parameter];
    }
    if (property === 'getContextAttributes') return core.isContextLost() ? null : { ...attributes };
    if (property === 'getSupportedExtensions') return core.isContextLost() ? null :
      [...(current.supportsSrgb ? ['EXT_sRGB'] : []), ...(current.supportsFloat ? ['OES_texture_float'] : []), ...(current.supportsArrays ? ['OES_vertex_array_object'] : []), ...current.coreExtensionNames, 'WEBGL_lose_context'];
    if (property === 'getExtension') {
      requireArguments(property, args, 1);
      const name = `${args[0]}`.toLowerCase();
      if (core.isContextLost()) return null;
      if (name === 'ext_srgb') return current.enableSrgbTextures();
      if (name === 'oes_texture_float') return current.enableFloatTextures();
      if (name === 'oes_vertex_array_object') return current.enableVertexArrays();
      return name === 'webgl_lose_context' ? lost.extension : current.enableCoreExtension(name);
    }
    return core.invoke(property, args);
  };
  const dispatch: ContextDispatch = {
    methods: current.methods, submission: current.submission, fallback,
    queryResult: binding && ((name, result) => binding.queryResult(name, result)),
  };
  const context = createContextInterface(interfaces.context, dispatch);
  hooks.set(context, {
    core: current.core.kind, route,
    inspectBuffer: buffer => current.bufferFacade.inspect(buffer),
    capture: () => current.host.capture(current.core.captureTarget()),
    rustCommandBatchStats: () => current.core.kind === 'rust'
      ? current.core.invoke('commandBatchStatsForTesting', []) as RustCommandBatchStats | null : null,
    get stats() { return current.host.stats; },
    get environment() { return current.host.environment; },
    get errors() { return current.host.errors; },
    get device() { return current.host.device; },
    dispose() {
      if (!disposed) {
        lost.dispose();
        untrackBitmap();
        unregisterSource();
        disposed = current.dispose().finally(onDispose);
      }
      return disposed;
    },
  });
  return context as unknown as WebGL1PrototypeContext;
}

export async function createWebGLOnWebGPU(canvas: HTMLCanvasElement | OffscreenCanvas,
  options: ContextOptions = { version: 1 }): Promise<WebGL1PrototypeContext> {
  if (options.version !== 1) return unsupported("WebGL version");
  const prepared = await prepareRuntime(options);
  try {
    return prepared.create(canvas, { ...options, ...options.contextAttributes, ...options.attributes }, prepared.dispose);
  } catch (error) { prepared.dispose(); throw error; }
}

type RuntimeOptions = Pick<ContextOptions, 'core' | 'coreWasmURL' | 'compiler' | 'compilerBaseURL'> & DrawRunOptions;

async function prepareRuntime(options: RuntimeOptions) {
  const kind = options.core ?? 'js';
  if (kind !== 'js' && kind !== 'rust') return unsupported('core selection');
  const runPolicy = options.runPolicy ?? 'auto';
  if (!DRAW_RUN_POLICIES.includes(runPolicy)) throw new RangeError('Invalid draw-run policy.');
  const allowImplicitGradientDrawRuns = options.allowImplicitGradientDrawRuns === true;
  const separateImplicitGradientDrawRuns = allowImplicitGradientDrawRuns && options.separateImplicitGradientDrawRuns === true;
  const prepared = await Promise.allSettled([
    options.compiler ?? createCompiler(options.compilerBaseURL), BrowserHost.prepare(),
    kind === 'rust' ? prepareRustModule(options.coreWasmURL) : null,
  ]);
  const [compilerResult, hostResult, moduleResult] = prepared;
  const failure = prepared.find(result => result.status === 'rejected');
  if (failure?.status === 'rejected') {
    if (hostResult.status === 'fulfilled') hostResult.value.dispose();
    throw failure.reason;
  }
  if (compilerResult.status !== 'fulfilled' || hostResult.status !== 'fulfilled'
    || moduleResult.status !== 'fulfilled') throw new Error('Context preparation failed.');
  const compiler = compilerResult.value;
  const makeHost = hostResult.value;
  const makeCore = moduleResult.value ? prepareRustDrawingCores(moduleResult.value) : createJsDrawingCore;
  const create = (canvas: HTMLCanvasElement | OffscreenCanvas, requested: WebGLContextAttributes, onDispose: () => void, binding?: PreparedRealm) => {
    const realm = binding?.realm ?? ('ownerDocument' in canvas ? canvas.ownerDocument.defaultView : null) ?? globalThis;
    const attributes = actualAttributes(requested);
    const errors: string[] = [];
    let browserHost: BrowserHost;
    return wrapContext(canvas, attributes, () => {
      const host = browserHost = makeHost(canvas, { alpha: attributes.alpha!, depth: attributes.depth!, stencil: attributes.stencil, premultipliedAlpha: attributes.premultipliedAlpha, preserveDrawingBuffer: attributes.preserveDrawingBuffer, errors, runPolicy, allowImplicitGradientDrawRuns, separateImplicitGradientDrawRuns });
      const registry = createCompilerRegistry(compiler);
      const contextId = allocateContextId();
      const resources = new ExecutionResources(contextId, host);
      const coreOptions = {
        contextId, maxBufferBytes: host.limits.maxBufferSize,
        surface: host.surface, attributes, profile: COMPILER_LIMITS,
      };
      const services = { compiler: registry, host, resources };
      try {
        const core = makeCore(coreOptions, services);
        return createGeneration(realm, {
          surface: host.surface, features: host.device.features, device: host.device, lost: host.device.lost,
          get stats() { return host.stats; }, environment: host.environment, errors: host.errors,
          capture: target => host.capture(target),
          captureCanvas: (target, region) => host.captureCanvas(target, region),
          captureDomCanvas: (source, width, height, plan) => host.captureDomCanvas(source, width, height, plan),
          dispose: () => host.dispose(),
        }, core, () => { resources.dispose(); registry.dispose(); },
          compiler.shaderExtensionMask ?? 0);
      } catch (error) {
        registry.dispose();
        resources.dispose();
        void host.dispose();
        throw error;
      }
    }, onDispose, kind === 'rust' ? 'chrome-refral-rust-wasm' : 'chrome-refral-js', binding, canvas, () => browserHost);
  };
  return { create, dispose: makeHost.dispose };
}

/** Harness-only synchronous construction after browser device/compiler initialization. */
export async function prepareContextFactory(options: RuntimeOptions = {}): Promise<PreparedContextFactory> {
  const prepared = await prepareRuntime(options);
  return managedFactory((canvas: HTMLCanvasElement | OffscreenCanvas, attrs, dispose, binding) =>
    prepared.create(canvas, attrs, dispose, binding), prepared.dispose);
}

export { prepareContextFactory as prepareWebGLOnWebGPU };

/** Construct the shared facade after a non-browser runtime has prepared its services. */
export function createRuntimeContextFactory(runtime: PreparedFacadeRuntime) {
  return managedFactory((canvas: RuntimeCanvas, requested, dispose, binding) => {
    const attributes = actualAttributes(requested);
    return wrapContext(canvas, attributes, () => {
      const { core, host, releaseResources } = runtime.create(canvas, attributes);
      try {
        return createGeneration(binding?.realm ?? globalThis, host, core, releaseResources,
          runtime.shaderExtensionMask ?? 0);
      } catch (error) {
        core.dispose();
        releaseResources();
        void host.dispose();
        throw error;
      }
    }, dispose, runtime.route, binding);
  }, () => runtime.dispose());
}

function managedFactory<C>(create: (canvas: C, attrs: WebGLContextAttributes, dispose: () => void,
  binding?: PreparedRealm) => WebGL1PrototypeContext, disposeRuntime: () => void) {
  const contexts = new Set<WeakRef<WebGL1PrototypeContext>>();
  let disposing: Promise<void> | undefined;
  const factory = (canvas: C, requested: WebGLContextAttributes = {}, binding?: PreparedRealm) => {
    if (disposing) throw new TypeError('The prepared context factory is disposed.');
    const context = create(canvas, requested, () => contexts.delete(reference), binding);
    const reference = new WeakRef(context);
    contexts.add(reference);
    return context;
  };
  factory.dispose = () => disposing ??= (async () => {
    try {
      await Promise.all([...contexts].map(ref => {
        const context = ref.deref();
        return context && getRuntimeTestingHooks(context).dispose();
      }));
    } finally {
      contexts.clear();
      disposeRuntime();
    }
  })();
  return factory;
}

export function getTestingHooks(context: WebGL1PrototypeContext): TestingHooks {
  const result = hooks.get(context);
  if (!result?.device) throw new TypeError("Expected a browser Refral context");
  return result as TestingHooks;
}

export function getRuntimeTestingHooks(context: WebGL1PrototypeContext): RuntimeTestingHooks {
  const result = hooks.get(context);
  if (!result) throw new TypeError("Expected a Refral context");
  return result;
}
