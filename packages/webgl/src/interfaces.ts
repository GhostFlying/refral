import { GL } from '@refral/core-api';
import { webgl1Methods } from './methods.js';

// WebGL objects have Web IDL interface prototypes. Capability and ownership checks use facade WeakMaps.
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
  uniform3fv(length: number, location: unknown, values: unknown): unknown;
  drawArrays(length: number, mode: unknown, first: unknown, count: unknown): unknown;
  drawElements(length: number, mode: unknown, count: unknown, type: unknown, offset: unknown): unknown;
}
export interface ContextDispatch {
  // Replaced on restoration. Prototype methods always use the receiver's live generation.
  methods: ContextMethods;
  submission?: ContextSubmission;
  fallback(name: string, args: unknown[]): unknown;
  queryResult?(name: string, value: unknown): unknown;
}
const receivers = new WeakMap<object, ContextDispatch>();
const contextPrototypes = new WeakMap<object, { prototype: object; hidden: Set<string> }>();
const attributes = ['canvas', 'drawingBufferWidth', 'drawingBufferHeight', 'drawingBufferFormat', 'drawingBufferColorSpace'];

function contextDispatch(receiver: object): ContextDispatch {
  const dispatch = receivers.get(receiver);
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

function invokeContext(receiver: object, name: string, args: unknown[]): unknown {
  return invokeDispatch(contextDispatch(receiver), name, args);
}

// Keep collection in the generic route. Fixed calls read only the actual
// arity and named operands; excess operands are needed only by generic dispatch.
function invokeFixedFallback(dispatch: ContextDispatch, name: string, length: number,
  operands: unknown[], extra: unknown[]): unknown {
  if (length < operands.length) operands.length = length;
  return invokeDispatch(dispatch, name, extra.length ? operands.concat(extra) : operands);
}

function createFixedOperations() {
  return {
    uniform1f(this: object, location: unknown, x: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission) return invokeFixedFallback(dispatch, 'uniform1f', arguments.length, [location, x], extra);
      return adaptResult(dispatch, 'uniform1f', submission.uniform1f(arguments.length, location, x));
    },
    uniform3fv(this: object, location: unknown, values: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission) return invokeFixedFallback(dispatch, 'uniform3fv', arguments.length, [location, values], extra);
      return adaptResult(dispatch, 'uniform3fv', submission.uniform3fv(arguments.length, location, values));
    },
    drawArrays(this: object, mode: unknown, first: unknown, count: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission) return invokeFixedFallback(dispatch, 'drawArrays', arguments.length, [mode, first, count], extra);
      return adaptResult(dispatch, 'drawArrays', submission.drawArrays(arguments.length, mode, first, count));
    },
    drawElements(this: object, mode: unknown, count: unknown, type: unknown, offset: unknown, ...extra: unknown[]) {
      const dispatch = contextDispatch(this);
      const submission = dispatch.submission;
      if (!submission) return invokeFixedFallback(dispatch, 'drawElements', arguments.length, [mode, count, type, offset], extra);
      return adaptResult(dispatch, 'drawElements', submission.drawElements(arguments.length, mode, count, type, offset));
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
    const hidden = new Set<string>();
    for (const key of Object.keys(parent)) {
      if (!Object.hasOwn(prototype, key)) {
        // Hide browser-only APIs from enumeration while retaining the realm's instanceof chain.
        Object.defineProperty(prototype, key, { value: undefined, writable: true, configurable: true });
        hidden.add(key);
      }
    }
    entry = { prototype, hidden };
    contextPrototypes.set(parent, entry);
  }
  const { prototype, hidden } = entry;
  const context = new Proxy(Object.create(prototype) as object, {
    has(target, key) {
      if (typeof key === 'string' && hidden.has(key) && !Object.hasOwn(target, key)) return false;
      return Reflect.has(target, key);
    },
  });
  receivers.set(context, dispatch);
  return context;
}
