import type { ContextMethods, ContextSubmission } from './interfaces.js';
import { createWrapperSlot, webglInterfaces } from './interfaces.js';
import { GL } from '@refral/core-api';
import type {
  DrawingCore, FramebufferHandle, LogicalHandle, PixelUpload, RenderbufferHandle, TextureHandle,
} from '@refral/core-api';
import { bufferSourceBytes, requireArity, requireArguments, toEnum } from './buffers.js';
import { createDomTextureUploads } from './dom-upload.js';
import type { CanvasCapture, PlatformImageSource } from './dom-upload.js';

type ResourceHandle = TextureHandle | RenderbufferHandle | FramebufferHandle;
type ResourceKind = ResourceHandle['kind'];
const handles = createWrapperSlot<ResourceHandle>();
const typedArrayTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)!.get!;

function integer(value: unknown): number { return +(value as number) | 0; }
function float(value: unknown): number { return Math.fround(+(value as number)); }

function unwrap(value: unknown, kind: ResourceKind): ResourceHandle | null {
  if (value === null || value === undefined) return null;
  const handle = handles.get(value);
  if (!handle || handle.kind !== kind) throw new TypeError(`Expected a Refral WebGL ${kind}.`);
  return handle;
}

const littleEndian = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;

function pixels(value: unknown): PixelUpload | null {
  if (value === null || value === undefined) return null;
  if (!ArrayBuffer.isView(value)) throw new TypeError('Texture pixels require an ArrayBufferView.');
  const bytes = bufferSourceBytes(value);
  const viewType = typedArrayTag.call(value) ?? 'DataView';
  if (littleEndian) return { bytes, viewType };
  if (viewType === 'Float32Array') {
    const values = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    const canonical = new DataView(new ArrayBuffer(bytes.byteLength));
    for (let i = 0; i < values.length; i++) canonical.setFloat32(i * 4, values[i]!, true);
    return { bytes: new Uint8Array(canonical.buffer), viewType };
  }
  if (viewType !== 'Uint16Array') return { bytes, viewType };
  const words = new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
  const canonical = new DataView(new ArrayBuffer(bytes.byteLength));
  for (let i = 0; i < words.length; i++) canonical.setUint16(i * 2, words[i]!, true);
  return { bytes: new Uint8Array(canonical.buffer), viewType };
}

// No compressed format is enabled. Validate the required view without sending unused bytes to Wasm.
function compressedByteLength(source: unknown, ErrorType: TypeErrorConstructor): number {
  if (!ArrayBuffer.isView(source)) throw new ErrorType('Compressed texture data requires an ArrayBufferView.');
  return bufferSourceBytes(source, true, ErrorType).byteLength;
}

export function isResourceBinding(parameter: number): boolean {
  return parameter === GL.TEXTURE_BINDING_2D || parameter === GL.TEXTURE_BINDING_CUBE_MAP
    || parameter === GL.FRAMEBUFFER_BINDING
    || parameter === GL.RENDERBUFFER_BINDING;
}

/** New resource wrappers and pixel-view conversion stay at the shared facade. */
export function createResourceFacade(core: DrawingCore, captureCanvas: CanvasCapture,
  ErrorType: TypeErrorConstructor = TypeError, interfaces = webglInterfaces(), platformImage?: PlatformImageSource) {
  const wrappers = new Map<string, object>();
  const domUploads = createDomTextureUploads(core, captureCanvas, platformImage);
  function wrap(value: unknown): object | null {
    if (value === null || value === undefined) return null;
    const handle = value as LogicalHandle;
    if (handle.kind !== 'texture' && handle.kind !== 'renderbuffer' && handle.kind !== 'framebuffer') {
      throw new Error('Non-resource handle returned by a resource query.');
    }
    const key = `${handle.kind}/${handle.contextId}/${handle.slot}/${handle.generation}`;
    let wrapper = wrappers.get(key);
    if (!wrapper) {
      wrapper = Object.create(interfaces[handle.kind]) as object;
      handles.set(wrapper, handle as ResourceHandle);
      wrappers.set(key, wrapper);
    }
    return wrapper;
  }

  const methods: ContextMethods = {};
  function method(name: string, minimum: number, normalize: (args: unknown[]) => unknown[],
    result?: (value: unknown, args: unknown[]) => unknown) {
    methods[name] = result ? args => {
      requireArguments(name, args, minimum, ErrorType);
      const normalized = normalize(args);
      return result(core.invoke(name, normalized), normalized);
    } : args => {
      requireArguments(name, args, minimum, ErrorType);
      return core.invoke(name, normalize(args));
    };
  }
  for (const [suffix, kind] of [['Texture', 'texture'], ['Renderbuffer', 'renderbuffer'],
    ['Framebuffer', 'framebuffer']] as const) {
    methods[`create${suffix}`] = () => {
      if (core.isContextLost()) {
        const wrapper = Object.create(interfaces[kind]) as object;
        handles.set(wrapper, { kind, contextId: core.contextId, slot: 0, generation: 0 });
        return wrapper;
      }
      return wrap(core.invoke(`create${suffix}`, []));
    };
    if (suffix !== 'Texture') method(`bind${suffix}`, 2, args => [toEnum(args[0]), unwrap(args[1], kind)]);
    method(`delete${suffix}`, 1, args => [unwrap(args[0], kind)]);
    method(`is${suffix}`, 1, args => [unwrap(args[0], kind)]);
  }
  method('generateMipmap', 1, args => [toEnum(args[0])]);
  method('texParameteri', 3, args => [toEnum(args[0]), toEnum(args[1]), integer(args[2])]);
  method('texParameterf', 3, args => [toEnum(args[0]), toEnum(args[1]), float(args[2])]);
  method('pixelStorei', 2, args => [toEnum(args[0]), integer(args[1])]);
  method('getTexParameter', 2, args => [toEnum(args[0]), toEnum(args[1])]);
  method('compressedTexImage2D', 7, args => [toEnum(args[0]), integer(args[1]), toEnum(args[2]),
    integer(args[3]), integer(args[4]), integer(args[5]), compressedByteLength(args[6], ErrorType)]);
  method('compressedTexSubImage2D', 8, args => [toEnum(args[0]), integer(args[1]), integer(args[2]),
    integer(args[3]), integer(args[4]), integer(args[5]), toEnum(args[6]), compressedByteLength(args[7], ErrorType)]);
  methods.texImage2D = args => {
    requireArguments('texImage2D', args, 6);
    if (args.length === 6) return domUploads.upload({
      operation: 'texImage2D', target: toEnum(args[0]), level: integer(args[1]), internalFormat: integer(args[2]),
      x: 0, y: 0, format: toEnum(args[3]), type: toEnum(args[4]),
    }, args[5]);
    requireArguments('texImage2D', args, 9);
    return core.invoke('texImage2D', [toEnum(args[0]), integer(args[1]), integer(args[2]), integer(args[3]), integer(args[4]),
      integer(args[5]), toEnum(args[6]), toEnum(args[7]), pixels(args[8])]);
  };
  methods.texSubImage2D = args => {
    requireArguments('texSubImage2D', args, 7);
    if (args.length === 7) {
      const target = toEnum(args[0]);
      const level = integer(args[1]);
      const x = integer(args[2]);
      const y = integer(args[3]);
      const format = toEnum(args[4]);
      const type = toEnum(args[5]);
      return domUploads.upload({ operation: 'texSubImage2D', target, level,
        internalFormat: format, x, y, format, type }, args[6]);
    }
    requireArguments('texSubImage2D', args, 9);
    return core.invoke('texSubImage2D', [toEnum(args[0]), integer(args[1]), integer(args[2]), integer(args[3]), integer(args[4]),
      integer(args[5]), toEnum(args[6]), toEnum(args[7]), pixels(args[8])]);
  };
  method('framebufferTexture2D', 5, args => [toEnum(args[0]), toEnum(args[1]), toEnum(args[2]),
    unwrap(args[3], 'texture'), integer(args[4])]);
  method('copyTexImage2D', 8, args => [toEnum(args[0]), integer(args[1]), toEnum(args[2]),
    ...args.slice(3, 8).map(integer)]);
  method('copyTexSubImage2D', 8, args => [toEnum(args[0]), ...args.slice(1, 8).map(integer)]);
  method('framebufferRenderbuffer', 4, args => [toEnum(args[0]), toEnum(args[1]), toEnum(args[2]),
    unwrap(args[3], 'renderbuffer')]);
  method('renderbufferStorage', 4, args => [toEnum(args[0]), toEnum(args[1]), integer(args[2]), integer(args[3])]);
  method('getRenderbufferParameter', 2, args => [toEnum(args[0]), toEnum(args[1])]);
  method('checkFramebufferStatus', 1, args => [toEnum(args[0])]);
  method('getFramebufferAttachmentParameter', 3, args => [toEnum(args[0]), toEnum(args[1]), toEnum(args[2])],
    (value, args) => args[2] === GL.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME ? wrap(value) : value);

  for (const name of ['isEnabled', 'blendEquation']) {
    method(name, 1, args => [toEnum(args[0])]);
  }
  method('hint', 2, args => [toEnum(args[0]), toEnum(args[1])]);
  method('polygonOffset', 2, args => [float(args[0]), float(args[1])]);
  method('polygonOffsetClampEXT', 3, args => [float(args[0]), float(args[1]), float(args[2])]);
  method('sampleCoverage', 2, args => [float(args[0]), Boolean(args[1])]);
  method('lineWidth', 1, args => [float(args[0])]);
  method('clearStencil', 1, args => [integer(args[0])]);
  method('stencilMask', 1, args => [toEnum(args[0])]);
  method('stencilMaskSeparate', 2, args => args.slice(0, 2).map(toEnum));
  method('stencilFunc', 3, args => [toEnum(args[0]), integer(args[1]), toEnum(args[2])]);
  method('stencilFuncSeparate', 4, args => [toEnum(args[0]), toEnum(args[1]), integer(args[2]), toEnum(args[3])]);
  method('stencilOp', 3, args => args.slice(0, 3).map(toEnum));
  method('stencilOpSeparate', 4, args => args.slice(0, 4).map(toEnum));
  method('depthRange', 2, args => args.slice(0, 2).map(float));
  method('blendColor', 4, args => args.slice(0, 4).map(float));
  method('blendEquationSeparate', 2, args => args.slice(0, 2).map(toEnum));
  method('blendFuncSeparate', 4, args => args.slice(0, 4).map(toEnum));
  const submitBindTexture = core.bindTexture?.bind(core)
    ?? ((targetValue: number, textureValue: TextureHandle | null) => core.invoke('bindTexture', [targetValue, textureValue]));
  const submitActiveTexture = core.activeTexture?.bind(core)
    ?? ((textureValue: number) => core.invoke('activeTexture', [textureValue]));
  const submitEnable = core.enable?.bind(core)
    ?? ((capabilityValue: number) => core.invoke('enable', [capabilityValue]));
  const submitDisable = core.disable?.bind(core)
    ?? ((capabilityValue: number) => core.invoke('disable', [capabilityValue]));
  const submitDepthMask = core.depthMask?.bind(core)
    ?? ((enabledValue: boolean) => core.invoke('depthMask', [enabledValue]));
  const submitColorMask = core.colorMask?.bind(core)
    ?? ((rValue: boolean, gValue: boolean, bValue: boolean, aValue: boolean) => core.invoke('colorMask', [rValue, gValue, bValue, aValue]));
  const submitScissor = core.scissor?.bind(core)
    ?? ((xValue: number, yValue: number, widthValue: number, heightValue: number) => core.invoke('scissor', [xValue, yValue, widthValue, heightValue]));
  const submitBlendFunc = core.blendFunc?.bind(core)
    ?? ((sourceValue: number, destinationValue: number) => core.invoke('blendFunc', [sourceValue, destinationValue]));
  const submitDepthFunc = core.depthFunc?.bind(core)
    ?? ((funcValue: number) => core.invoke('depthFunc', [funcValue]));
  const submitCullFace = core.cullFace?.bind(core)
    ?? ((modeValue: number) => core.invoke('cullFace', [modeValue]));
  const submitFrontFace = core.frontFace?.bind(core)
    ?? ((modeValue: number) => core.invoke('frontFace', [modeValue]));
  const submission = {
    bindTexture(length, target, texture) {
      requireArity('bindTexture', length, 2, ErrorType);
      const targetValue = toEnum(target), textureValue = unwrap(texture, 'texture') as TextureHandle | null;
      return submitBindTexture(targetValue, textureValue);
    },
    activeTexture(length, texture) {
      requireArity('activeTexture', length, 1, ErrorType);
      const textureValue = toEnum(texture);
      return submitActiveTexture(textureValue);
    },
    enable(length, capability) {
      requireArity('enable', length, 1, ErrorType);
      const capabilityValue = toEnum(capability);
      return submitEnable(capabilityValue);
    },
    disable(length, capability) {
      requireArity('disable', length, 1, ErrorType);
      const capabilityValue = toEnum(capability);
      return submitDisable(capabilityValue);
    },
    depthMask(length, enabled) {
      requireArity('depthMask', length, 1, ErrorType);
      const enabledValue = Boolean(enabled);
      return submitDepthMask(enabledValue);
    },
    colorMask(length, r, g, b, a) {
      requireArity('colorMask', length, 4, ErrorType);
      const rValue = Boolean(r), gValue = Boolean(g), bValue = Boolean(b), aValue = Boolean(a);
      return submitColorMask(rValue, gValue, bValue, aValue);
    },
    scissor(length, x, y, width, height) {
      requireArity('scissor', length, 4, ErrorType);
      const xValue = integer(x), yValue = integer(y), widthValue = integer(width), heightValue = integer(height);
      return submitScissor(xValue, yValue, widthValue, heightValue);
    },
    blendFunc(length, source, destination) {
      requireArity('blendFunc', length, 2, ErrorType);
      const sourceValue = toEnum(source), destinationValue = toEnum(destination);
      return submitBlendFunc(sourceValue, destinationValue);
    },
    depthFunc(length, func) {
      requireArity('depthFunc', length, 1, ErrorType);
      const funcValue = toEnum(func);
      return submitDepthFunc(funcValue);
    },
    cullFace(length, mode) {
      requireArity('cullFace', length, 1, ErrorType);
      const modeValue = toEnum(mode);
      return submitCullFace(modeValue);
    },
    frontFace(length, mode) {
      requireArity('frontFace', length, 1, ErrorType);
      const modeValue = toEnum(mode);
      return submitFrontFace(modeValue);
    },
  } satisfies Partial<ContextSubmission>;
  methods.bindTexture = args => submission.bindTexture(args.length, args[0], args[1]);
  methods.activeTexture = args => submission.activeTexture(args.length, args[0]);
  methods.enable = args => submission.enable(args.length, args[0]);
  methods.disable = args => submission.disable(args.length, args[0]);
  methods.depthMask = args => submission.depthMask(args.length, args[0]);
  methods.colorMask = args => submission.colorMask(args.length, args[0], args[1], args[2], args[3]);
  methods.scissor = args => submission.scissor(args.length, args[0], args[1], args[2], args[3]);
  methods.blendFunc = args => submission.blendFunc(args.length, args[0], args[1]);
  methods.depthFunc = args => submission.depthFunc(args.length, args[0]);
  methods.cullFace = args => submission.cullFace(args.length, args[0]);
  methods.frontFace = args => submission.frontFace(args.length, args[0]);
  return {
    methods, submission,
    domUploads,
    setUnpackColorSpace(value: unknown) {
      const colorSpace = `${value}`;
      if (colorSpace !== 'srgb' && colorSpace !== 'display-p3') {
        throw new ErrorType('Expected srgb or display-p3 for unpackColorSpace.');
      }
      domUploads.colorSpace = colorSpace;
    },
    binding: (parameter: number) => wrap(core.invoke('getParameter', [parameter])),
    dispose: () => { wrappers.clear(); domUploads.dispose(); },
  };
}
