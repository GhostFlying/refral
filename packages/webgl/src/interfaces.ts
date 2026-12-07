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

const receivers = createWrapperSlot<LiveDispatch>();
const contextPrototypes = new WeakMap<object, object>();
const attributes = ['canvas', 'drawingBufferWidth', 'drawingBufferHeight', 'drawingBufferFormat', 'drawingBufferColorSpace'];
const genericOnly = Symbol('generic fixed operation');
const useGeneric = () => genericOnly;

interface LiveDispatch {
  dispatch: ContextDispatch;
  fixed: ContextSubmission;
}

function contextDispatch(receiver: object): LiveDispatch {
  const live = receivers.get(receiver);
  if (!live) throw new TypeError('Expected a Refral WebGL context receiver.');
  return live;
}

function invokeDispatch(dispatch: ContextDispatch, name: string, args: unknown[]): unknown {
  const method = dispatch.methods[name];
  const result = method ? method(args) : dispatch.fallback(name, args);
  return dispatch.queryResult ? dispatch.queryResult(name, result) : result;
}

function bindFixedDispatch(dispatch: ContextDispatch): ContextSubmission {
  function bind<K extends keyof ContextSubmission>(key: K): ContextSubmission[K] {
    const entry = dispatch.submission?.[key];
    if (!entry) return useGeneric as ContextSubmission[K];
    const op = entry.bind(dispatch.submission);
    const adapt = dispatch.queryResult?.bind(dispatch);
    return (adapt ? (...args: unknown[]) => adapt(key, Reflect.apply(op, undefined, args)) : op) as ContextSubmission[K];
  }
  return {
    uniform1f: bind('uniform1f'),
    uniform1i: bind('uniform1i'),
    uniform3f: bind('uniform3f'),
    uniform3fv: bind('uniform3fv'),
    uniform4fv: bind('uniform4fv'),
    uniformMatrix3fv: bind('uniformMatrix3fv'),
    uniformMatrix4fv: bind('uniformMatrix4fv'),
    useProgram: bind('useProgram'),
    drawArrays: bind('drawArrays'),
    drawElements: bind('drawElements'),
    viewport: bind('viewport'),
    clear: bind('clear'),
    bindTexture: bind('bindTexture'),
    activeTexture: bind('activeTexture'),
    enable: bind('enable'),
    disable: bind('disable'),
    depthMask: bind('depthMask'),
    colorMask: bind('colorMask'),
    scissor: bind('scissor'),
    blendFunc: bind('blendFunc'),
    depthFunc: bind('depthFunc'),
    cullFace: bind('cullFace'),
    frontFace: bind('frontFace'),
    bindBuffer: bind('bindBuffer'),
    flush: bind('flush'),
    finish: bind('finish'),
  };
}

export function updateContextDispatch(context: object, dispatch: ContextDispatch): void {
  const live = contextDispatch(context);
  live.dispatch = dispatch;
  live.fixed = bindFixedDispatch(dispatch);
}

// Only generic-only contexts collect the original vector (including missing
// and excess operands). Fixed dispatch is selected once per generation.
function createFixedOperations() {
  return {
    uniform1f(this: object, location: unknown, x: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.uniform1f(arguments.length, location, x);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'uniform1f', Array.from(arguments)) : result;
    },
    uniform1i(this: object, location: unknown, x: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.uniform1i(arguments.length, location, x);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'uniform1i', Array.from(arguments)) : result;
    },
    uniform3f(this: object, location: unknown, x: unknown, y: unknown, z: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.uniform3f(arguments.length, location, x, y, z);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'uniform3f', Array.from(arguments)) : result;
    },
    uniform3fv(this: object, location: unknown, values: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.uniform3fv(arguments.length, location, values);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'uniform3fv', Array.from(arguments)) : result;
    },
    uniform4fv(this: object, location: unknown, values: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.uniform4fv(arguments.length, location, values);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'uniform4fv', Array.from(arguments)) : result;
    },
    uniformMatrix3fv(this: object, location: unknown, transpose: unknown, values: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.uniformMatrix3fv(arguments.length, location, transpose, values);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'uniformMatrix3fv', Array.from(arguments)) : result;
    },
    uniformMatrix4fv(this: object, location: unknown, transpose: unknown, values: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.uniformMatrix4fv(arguments.length, location, transpose, values);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'uniformMatrix4fv', Array.from(arguments)) : result;
    },
    useProgram(this: object, program: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.useProgram(arguments.length, program);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'useProgram', Array.from(arguments)) : result;
    },
    drawArrays(this: object, mode: unknown, first: unknown, count: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.drawArrays(arguments.length, mode, first, count);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'drawArrays', Array.from(arguments)) : result;
    },
    drawElements(this: object, mode: unknown, count: unknown, type: unknown, offset: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.drawElements(arguments.length, mode, count, type, offset);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'drawElements', Array.from(arguments)) : result;
    },
    viewport(this: object, x: unknown, y: unknown, width: unknown, height: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.viewport(arguments.length, x, y, width, height);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'viewport', Array.from(arguments)) : result;
    },
    clear(this: object, mask: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.clear(arguments.length, mask);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'clear', Array.from(arguments)) : result;
    },
    bindTexture(this: object, target: unknown, texture: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.bindTexture(arguments.length, target, texture);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'bindTexture', Array.from(arguments)) : result;
    },
    activeTexture(this: object, texture: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.activeTexture(arguments.length, texture);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'activeTexture', Array.from(arguments)) : result;
    },
    enable(this: object, capability: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.enable(arguments.length, capability);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'enable', Array.from(arguments)) : result;
    },
    disable(this: object, capability: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.disable(arguments.length, capability);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'disable', Array.from(arguments)) : result;
    },
    depthMask(this: object, enabled: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.depthMask(arguments.length, enabled);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'depthMask', Array.from(arguments)) : result;
    },
    colorMask(this: object, r: unknown, g: unknown, b: unknown, a: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.colorMask(arguments.length, r, g, b, a);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'colorMask', Array.from(arguments)) : result;
    },
    scissor(this: object, x: unknown, y: unknown, width: unknown, height: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.scissor(arguments.length, x, y, width, height);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'scissor', Array.from(arguments)) : result;
    },
    blendFunc(this: object, source: unknown, destination: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.blendFunc(arguments.length, source, destination);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'blendFunc', Array.from(arguments)) : result;
    },
    depthFunc(this: object, func: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.depthFunc(arguments.length, func);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'depthFunc', Array.from(arguments)) : result;
    },
    cullFace(this: object, mode: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.cullFace(arguments.length, mode);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'cullFace', Array.from(arguments)) : result;
    },
    frontFace(this: object, mode: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.frontFace(arguments.length, mode);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'frontFace', Array.from(arguments)) : result;
    },
    bindBuffer(this: object, target: unknown, buffer: unknown) {
      const live = contextDispatch(this);
      const result = live.fixed.bindBuffer(arguments.length, target, buffer);
      return result === genericOnly ? invokeDispatch(live.dispatch, 'bindBuffer', Array.from(arguments)) : result;
    },
    flush(this: object) {
      const live = contextDispatch(this);
      const result = live.fixed.flush();
      return result === genericOnly ? invokeDispatch(live.dispatch, 'flush', Array.from(arguments)) : result;
    },
    finish(this: object) {
      const live = contextDispatch(this);
      const result = live.fixed.finish();
      return result === genericOnly ? invokeDispatch(live.dispatch, 'finish', Array.from(arguments)) : result;
    },
  };
}

function filterPrototype(parent: object): object {
  const hidden = new Set(Object.keys(parent).filter(key => !Object.hasOwn(GL, key)
    && !webgl1Methods.has(key) && !attributes.includes(key) && key !== 'unpackColorSpace'));
  if (!hidden.size) return parent;
  const shadow: object = Object.create(parent);
  for (const key of hidden) {
    // Nonenumerable own keys suppress those inherited names in for..in.
    Object.defineProperty(shadow, key, { value: undefined, writable: true, configurable: true });
  }
  return new Proxy(shadow, {
    get: Reflect.get,
    has(target, key) {
      if (typeof key === 'string' && hidden.has(key)) {
        const own = Reflect.getOwnPropertyDescriptor(target, key);
        // Respect the Proxy invariants even when the exposed layer is modified.
        if (!own || (own.configurable && Reflect.isExtensible(target))) return false;
      }
      return Reflect.has(target, key);
    },
  });
}

export function createContextInterface(parent: object = Object.prototype, dispatch: ContextDispatch): object {
  let prototype = contextPrototypes.get(parent);
  if (!prototype) {
    prototype = Object.create(filterPrototype(parent)) as object;
    for (const [key, value] of Object.entries(GL)) {
      Object.defineProperty(prototype, key, { value, enumerable: true });
    }
    const invokeContext = (receiver: object, name: string, args: unknown[]) =>
      invokeDispatch(contextDispatch(receiver).dispatch, name, args);
    const fixedOperations = createFixedOperations();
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
    contextPrototypes.set(parent, prototype);
  }
  const context: object = Object.create(prototype);
  receivers.set(context, { dispatch, fixed: bindFixedDispatch(dispatch) });
  return context;
}
