import { GL } from '@refral/core-api';
import { webgl1Methods } from './methods.js';

// WebGL objects have Web IDL interface prototypes. Branding is independent of their prototype.
export function webglInterfaces(realm: typeof globalThis = globalThis) {
  return {
    buffer: realm.WebGLBuffer?.prototype ?? Object.prototype,
    shader: realm.WebGLShader?.prototype ?? Object.prototype,
    program: realm.WebGLProgram?.prototype ?? Object.prototype,
    'uniform-location': realm.WebGLUniformLocation?.prototype ?? Object.prototype,
    texture: realm.WebGLTexture?.prototype ?? Object.prototype,
    framebuffer: realm.WebGLFramebuffer?.prototype ?? Object.prototype,
    renderbuffer: realm.WebGLRenderbuffer?.prototype ?? Object.prototype,
    activeInfo: realm.WebGLActiveInfo?.prototype ?? Object.prototype,
    precisionFormat: realm.WebGLShaderPrecisionFormat?.prototype ?? Object.prototype,
    context: realm.WebGLRenderingContext?.prototype,
  };
}

export function interfaceRecord(prototype: object, values: unknown): object | null {
  if (values == null) return null;
  const record: object = Object.create(prototype);
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(record, key, { value, enumerable: true, configurable: true });
  }
  return record;
}

export type ContextMethods = Record<string, (args: unknown[]) => unknown>;
export interface ContextSubmission {
  uniform1f(length: number, location: unknown, x: unknown): unknown;
  uniform1i(length: number, location: unknown, x: unknown): unknown;
  uniform3f(length: number, location: unknown, x: unknown, y: unknown, z: unknown): unknown;
  uniform3fv(length: number, location: unknown, values: unknown): unknown;
  uniform4fv(length: number, location: unknown, values: unknown): unknown;
  uniformMatrix3fv(length: number, location: unknown, transpose: unknown, values: unknown): unknown;
  uniformMatrix4fv(length: number, location: unknown, transpose: unknown, values: unknown): unknown;
  useProgram(length: number, program: unknown): unknown;
  drawArrays(length: number, mode: unknown, first: unknown, count: unknown): unknown;
  drawElements(length: number, mode: unknown, count: unknown, type: unknown, offset: unknown): unknown;
  viewport(length: number, x: unknown, y: unknown, width: unknown, height: unknown): unknown;
  clear(length: number, mask: unknown): unknown;
  bindTexture(length: number, target: unknown, texture: unknown): unknown;
  activeTexture(length: number, texture: unknown): unknown;
  enable(length: number, capability: unknown): unknown;
  disable(length: number, capability: unknown): unknown;
  depthMask(length: number, enabled: unknown): unknown;
  colorMask(length: number, r: unknown, g: unknown, b: unknown, a: unknown): unknown;
  scissor(length: number, x: unknown, y: unknown, width: unknown, height: unknown): unknown;
  blendFunc(length: number, source: unknown, destination: unknown): unknown;
  depthFunc(length: number, func: unknown): unknown;
  cullFace(length: number, mode: unknown): unknown;
  frontFace(length: number, mode: unknown): unknown;
  bindBuffer(length: number, target: unknown, buffer: unknown): unknown;
  flush(): unknown;
  finish(): unknown;
}
export interface ContextDispatch {
  // Replaced on restoration. Prototype methods always use the receiver's live generation.
  methods: ContextMethods;
  submission?: Partial<ContextSubmission>;
  fallback(name: string, args: unknown[]): unknown;
  queryResult?(name: string, value: unknown): unknown;
}
// A private field can brand an existing wrapper without adding a reflective
// own property or using its prototype. Even a Proxy around it is not branded.
export function createWrapperSlot<T>() {
  class ExistingObject { constructor(target: object) { return target; } }
  class Slot extends ExistingObject {
    #value: T;
    constructor(target: object, value: T) {
      super(target);
      this.#value = value;
    }
    static get(target: unknown): T | undefined {
      if (target === null || (typeof target !== 'object' && typeof target !== 'function')) return;
      if (#value in target) return target.#value;
    }
  }
  return { get: Slot.get, set(target: object, value: T) { new Slot(target, value); } };
}

const receivers = createWrapperSlot<ContextDispatch>();
// Private field access on a Proxy is slower than a WeakMap lookup in V8.
// Select the common lookup once per prototype. The fallback lets a saved
// method still operate on an authentic receiver from either path.
const proxyReceivers = new WeakMap<object, ContextDispatch>();
const contextPrototypes = new WeakMap<object, { prototype: object; hidden: Set<string> }>();
const attributes = ['canvas', 'drawingBufferWidth', 'drawingBufferHeight', 'drawingBufferFormat', 'drawingBufferColorSpace'];

function plainDispatch(receiver: object): ContextDispatch {
  const dispatch = receivers.get(receiver) ?? proxyReceivers.get(receiver);
  if (!dispatch) throw new TypeError('Expected a Refral WebGL context receiver.');
  return dispatch;
}

function proxyDispatch(receiver: object): ContextDispatch {
  const dispatch = proxyReceivers.get(receiver) ?? receivers.get(receiver);
  if (!dispatch) throw new TypeError('Expected a Refral WebGL context receiver.');
  return dispatch;
}

function adaptResult(dispatch: ContextDispatch, name: string, result: unknown): unknown {
  return dispatch.queryResult ? dispatch.queryResult(name, result) : result;
}

function invokeDispatch(dispatch: ContextDispatch, name: string, args: unknown[]): unknown {
  const method = dispatch.methods[name];
  return adaptResult(dispatch, name, method ? method(args) : dispatch.fallback(name, args));
}

function invokeFixedFallback(dispatch: ContextDispatch, name: string, length: number,
  operands: unknown[], extra: unknown[]): unknown {
  if (length < operands.length) operands.length = length;
  return invokeDispatch(dispatch, name, extra.length ? operands.concat(extra) : operands);
}

// Fixed calls do not collect operands. The generic-only interface still sees
// the original argument vector (including missing and excess operands).
function createFixedOperations(contextDispatch: (receiver: object) => ContextDispatch) {
  return {
    uniform1f(this: object, location: unknown, x: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.uniform1f) return invokeFixedFallback(dispatch, 'uniform1f', arguments.length, [location, x], extra);
      const result = submission.uniform1f(arguments.length, location, x);
      return dispatch.queryResult ? dispatch.queryResult('uniform1f', result) : result;
    },
    uniform1i(this: object, location: unknown, x: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.uniform1i) return invokeFixedFallback(dispatch, 'uniform1i', arguments.length, [location, x], extra);
      const result = submission.uniform1i(arguments.length, location, x);
      return dispatch.queryResult ? dispatch.queryResult('uniform1i', result) : result;
    },
    uniform3f(this: object, location: unknown, x: unknown, y: unknown, z: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.uniform3f) return invokeFixedFallback(dispatch, 'uniform3f', arguments.length, [location, x, y, z], extra);
      const result = submission.uniform3f(arguments.length, location, x, y, z);
      return dispatch.queryResult ? dispatch.queryResult('uniform3f', result) : result;
    },
    uniform3fv(this: object, location: unknown, values: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.uniform3fv) return invokeFixedFallback(dispatch, 'uniform3fv', arguments.length, [location, values], extra);
      const result = submission.uniform3fv(arguments.length, location, values);
      return dispatch.queryResult ? dispatch.queryResult('uniform3fv', result) : result;
    },
    uniform4fv(this: object, location: unknown, values: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.uniform4fv) return invokeFixedFallback(dispatch, 'uniform4fv', arguments.length, [location, values], extra);
      const result = submission.uniform4fv(arguments.length, location, values);
      return dispatch.queryResult ? dispatch.queryResult('uniform4fv', result) : result;
    },
    uniformMatrix3fv(this: object, location: unknown, transpose: unknown, values: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.uniformMatrix3fv) return invokeFixedFallback(dispatch, 'uniformMatrix3fv', arguments.length, [location, transpose, values], extra);
      const result = submission.uniformMatrix3fv(arguments.length, location, transpose, values);
      return dispatch.queryResult ? dispatch.queryResult('uniformMatrix3fv', result) : result;
    },
    uniformMatrix4fv(this: object, location: unknown, transpose: unknown, values: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.uniformMatrix4fv) return invokeFixedFallback(dispatch, 'uniformMatrix4fv', arguments.length, [location, transpose, values], extra);
      const result = submission.uniformMatrix4fv(arguments.length, location, transpose, values);
      return dispatch.queryResult ? dispatch.queryResult('uniformMatrix4fv', result) : result;
    },
    useProgram(this: object, program: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.useProgram) return invokeFixedFallback(dispatch, 'useProgram', arguments.length, [program], extra);
      const result = submission.useProgram(arguments.length, program);
      return dispatch.queryResult ? dispatch.queryResult('useProgram', result) : result;
    },
    drawArrays(this: object, mode: unknown, first: unknown, count: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.drawArrays) return invokeFixedFallback(dispatch, 'drawArrays', arguments.length, [mode, first, count], extra);
      const result = submission.drawArrays(arguments.length, mode, first, count);
      return dispatch.queryResult ? dispatch.queryResult('drawArrays', result) : result;
    },
    drawElements(this: object, mode: unknown, count: unknown, type: unknown, offset: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.drawElements) return invokeFixedFallback(dispatch, 'drawElements', arguments.length, [mode, count, type, offset], extra);
      const result = submission.drawElements(arguments.length, mode, count, type, offset);
      return dispatch.queryResult ? dispatch.queryResult('drawElements', result) : result;
    },
    viewport(this: object, x: unknown, y: unknown, width: unknown, height: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.viewport) return invokeFixedFallback(dispatch, 'viewport', arguments.length, [x, y, width, height], extra);
      const result = submission.viewport(arguments.length, x, y, width, height);
      return dispatch.queryResult ? dispatch.queryResult('viewport', result) : result;
    },
    clear(this: object, mask: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.clear) return invokeFixedFallback(dispatch, 'clear', arguments.length, [mask], extra);
      const result = submission.clear(arguments.length, mask);
      return dispatch.queryResult ? dispatch.queryResult('clear', result) : result;
    },
    bindTexture(this: object, target: unknown, texture: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.bindTexture) return invokeFixedFallback(dispatch, 'bindTexture', arguments.length, [target, texture], extra);
      const result = submission.bindTexture(arguments.length, target, texture);
      return dispatch.queryResult ? dispatch.queryResult('bindTexture', result) : result;
    },
    activeTexture(this: object, texture: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.activeTexture) return invokeFixedFallback(dispatch, 'activeTexture', arguments.length, [texture], extra);
      const result = submission.activeTexture(arguments.length, texture);
      return dispatch.queryResult ? dispatch.queryResult('activeTexture', result) : result;
    },
    enable(this: object, capability: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.enable) return invokeFixedFallback(dispatch, 'enable', arguments.length, [capability], extra);
      const result = submission.enable(arguments.length, capability);
      return dispatch.queryResult ? dispatch.queryResult('enable', result) : result;
    },
    disable(this: object, capability: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.disable) return invokeFixedFallback(dispatch, 'disable', arguments.length, [capability], extra);
      const result = submission.disable(arguments.length, capability);
      return dispatch.queryResult ? dispatch.queryResult('disable', result) : result;
    },
    depthMask(this: object, enabled: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.depthMask) return invokeFixedFallback(dispatch, 'depthMask', arguments.length, [enabled], extra);
      const result = submission.depthMask(arguments.length, enabled);
      return dispatch.queryResult ? dispatch.queryResult('depthMask', result) : result;
    },
    colorMask(this: object, r: unknown, g: unknown, b: unknown, a: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.colorMask) return invokeFixedFallback(dispatch, 'colorMask', arguments.length, [r, g, b, a], extra);
      const result = submission.colorMask(arguments.length, r, g, b, a);
      return dispatch.queryResult ? dispatch.queryResult('colorMask', result) : result;
    },
    scissor(this: object, x: unknown, y: unknown, width: unknown, height: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.scissor) return invokeFixedFallback(dispatch, 'scissor', arguments.length, [x, y, width, height], extra);
      const result = submission.scissor(arguments.length, x, y, width, height);
      return dispatch.queryResult ? dispatch.queryResult('scissor', result) : result;
    },
    blendFunc(this: object, source: unknown, destination: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.blendFunc) return invokeFixedFallback(dispatch, 'blendFunc', arguments.length, [source, destination], extra);
      const result = submission.blendFunc(arguments.length, source, destination);
      return dispatch.queryResult ? dispatch.queryResult('blendFunc', result) : result;
    },
    depthFunc(this: object, func: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.depthFunc) return invokeFixedFallback(dispatch, 'depthFunc', arguments.length, [func], extra);
      const result = submission.depthFunc(arguments.length, func);
      return dispatch.queryResult ? dispatch.queryResult('depthFunc', result) : result;
    },
    cullFace(this: object, mode: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.cullFace) return invokeFixedFallback(dispatch, 'cullFace', arguments.length, [mode], extra);
      const result = submission.cullFace(arguments.length, mode);
      return dispatch.queryResult ? dispatch.queryResult('cullFace', result) : result;
    },
    frontFace(this: object, mode: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.frontFace) return invokeFixedFallback(dispatch, 'frontFace', arguments.length, [mode], extra);
      const result = submission.frontFace(arguments.length, mode);
      return dispatch.queryResult ? dispatch.queryResult('frontFace', result) : result;
    },
    bindBuffer(this: object, target: unknown, buffer: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.bindBuffer) return invokeFixedFallback(dispatch, 'bindBuffer', arguments.length, [target, buffer], extra);
      const result = submission.bindBuffer(arguments.length, target, buffer);
      return dispatch.queryResult ? dispatch.queryResult('bindBuffer', result) : result;
    },
    flush(this: object, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.flush) return invokeDispatch(dispatch, 'flush', extra);
      return adaptResult(dispatch, 'flush', submission.flush());
    },
    finish(this: object, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission?.finish) return invokeDispatch(dispatch, 'finish', extra);
      return adaptResult(dispatch, 'finish', submission.finish());
    },
  };
}

export function createContextInterface(parent: object = Object.prototype, dispatch: ContextDispatch): object {
  let entry = contextPrototypes.get(parent);
  if (!entry) {
    const prototype: object = Object.create(parent);
    for (const [key, value] of Object.entries(GL)) {
      Object.defineProperty(prototype, key, { value, enumerable: true });
    }
    const hidden = new Set(Object.keys(parent).filter(key => !Object.hasOwn(prototype, key)
      && !webgl1Methods.has(key) && !attributes.includes(key) && key !== 'unpackColorSpace'));
    const contextDispatch = hidden.size === 0 ? plainDispatch : proxyDispatch;
    const fixedOperations = createFixedOperations(contextDispatch);
    const invokeContext = (receiver: object, name: string, args: unknown[]) =>
      invokeDispatch(contextDispatch(receiver), name, args);
    for (const key of webgl1Methods) {
      const fixed = Object.hasOwn(fixedOperations, key) ? fixedOperations[key as keyof ContextSubmission] : undefined;
      // Preserve the existing rest-handler length, independent of the fixed JS signature.
      if (fixed) Object.defineProperty(fixed, 'length', { value: 0 });
      const operation = fixed
        ?? { [key](this: object, ...args: unknown[]) { return invokeContext(this, key, args); } }[key];
      Object.defineProperty(prototype, key, { value: operation, enumerable: true, writable: true, configurable: true });
    }
    for (const key of attributes) {
      Object.defineProperty(prototype, key, {
        get(this: object) { return invokeContext(this, key, []); }, enumerable: true, configurable: true,
      });
    }
    Object.defineProperty(prototype, 'unpackColorSpace', {
      get(this: object) { return invokeContext(this, 'unpackColorSpace', []); },
      set(this: object, value: unknown) { invokeContext(this, 'unpackColorSpace', [value]); },
      enumerable: true, configurable: true,
    });
    for (const key of hidden) {
      // Hide browser-only APIs from enumeration while retaining the realm's instanceof chain.
      Object.defineProperty(prototype, key, { value: undefined, writable: true, configurable: true });
    }
    entry = { prototype, hidden };
    contextPrototypes.set(parent, entry);
  }
  const { prototype, hidden } = entry;
  const target = Object.create(prototype) as object;
  const context = hidden.size === 0 ? target : new Proxy(target, {
    has(target, key) {
      if (typeof key === 'string' && hidden.has(key) && !Object.hasOwn(target, key)) return false;
      return Reflect.has(target, key);
    },
  });
  if (hidden.size === 0) receivers.set(context, dispatch);
  else proxyReceivers.set(context, dispatch);
  return context;
}
