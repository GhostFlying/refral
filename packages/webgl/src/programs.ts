import type { ContextMethods, ContextSubmission } from "./interfaces.js";
import { interfaceRecord, webglInterfaces } from './interfaces.js';
import { GL } from '@refral/core-api';
import type { BufferHandle, DrawingCore, LogicalHandle } from '@refral/core-api';
import { requireArguments, toEnum, toSize } from './buffers.js';

type ObjectKind = 'shader' | 'program' | 'uniform-location';
const objects = new WeakMap<object, LogicalHandle>();
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
const typedArrayTag = Object.getOwnPropertyDescriptor(typedArrayPrototype, Symbol.toStringTag)!.get!;
const typedArrayBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'buffer')!.get!;
const typedArrayOffset = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'byteOffset')!.get!;
const typedArrayLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'length')!.get!;

const resizable = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'resizable')?.get;
let growable = typeof SharedArrayBuffer === 'undefined' ? undefined
  : Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'growable')?.get;
function isGrowable(buffer: ArrayBufferLike): boolean {
  if (!growable && typeof SharedArrayBuffer === 'undefined') {
    const shared = new WebAssembly.Memory({ initial: 0, maximum: 0, shared: true }).buffer;
    growable = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(shared), 'growable')?.get;
  }
  return growable?.call(buffer) ?? false;
}
const matrixViews = new WeakMap<object, Float32Array>();

function unwrap(value: unknown, kind: ObjectKind, nullable = false): LogicalHandle | null {
  if (nullable && (value === null || value === undefined)) return null;
  const handle = value !== null && (typeof value === 'object' || typeof value === 'function')
    ? objects.get(value) : undefined;
  if (!handle || handle.kind !== kind) throw new TypeError(`Expected a Refral WebGL ${kind}.`);
  return handle;
}

function domString(value: unknown): string {
  if (typeof value === 'symbol') throw new TypeError('A Symbol cannot be converted to DOMString.');
  return String(value);
}

function float(value: unknown): number { return Math.fround(+(value as number)); }
function integer(value: unknown): number { return +(value as number) | 0; }

const fixedVec3Views = new WeakSet<object>();
const isView = ArrayBuffer.isView;

function isFixedVec3(value: unknown): value is Float32Array {
  // Fixed attached views still have length 3. Detached ones cannot pass even on a cache hit.
  if (fixedVec3Views.has(value as object)) return typedArrayLength.call(value) === 3;
  if (!resizable || !isView(value) || typedArrayTag.call(value) !== 'Float32Array'
    || typedArrayLength.call(value) !== 3) return false;
  try {
    if (resizable.call(typedArrayBuffer.call(value))) return false;
  } catch {
    return false; // The ArrayBuffer getter rejects shared backing storage.
  }
  fixedVec3Views.add(value);
  return true;
}

function checkArity(name: string, length: number, minimum: number): void {
  if (length < minimum) throw new TypeError(`${name} requires at least ${minimum} arguments.`);
}

function list(value: unknown, integral: boolean, matrix = false): Float32Array | Int32Array {
  if (value === null || value === undefined
    || (typeof value !== 'object' && typeof value !== 'function')) {
    throw new TypeError('Expected an iterable uniform or attribute value list.');
  }
  if (matrix) {
    const view = matrixViews.get(value);
    // A fixed nonempty view becomes empty on detachment. Repeat conversion to report the error.
    if (view && typedArrayLength.call(view) > 0) return view;
  }
  // The union accepts fixed shared typed arrays. Resizable storage is excluded
  // by the pinned IDL, including views whose current length is fixed.
  const expectedType = integral ? 'Int32Array' : 'Float32Array';
  if (ArrayBuffer.isView(value) && typedArrayTag.call(value) === expectedType) {
    const buffer = typedArrayBuffer.call(value) as ArrayBufferLike;
    let ordinary = true;
    let variable: boolean;
    try { variable = resizable?.call(buffer) ?? false; }
    catch {
      ordinary = false;
      // Non-isolated pages may receive shared storage through Wasm even when
      // the SharedArrayBuffer constructor is not exposed.
      variable = isGrowable(buffer);
    }
    if (variable) throw new TypeError('WebGL value lists require fixed-length storage.');
    // The typed-array constructor reads internal slots, not a user iterator,
    // constructor/species or shadowed metadata. Vectors keep their owned snapshot,
    // including for shared backing storage, with one allocation.
    if (!matrix || !ordinary || !resizable) {
      return integral ? new Int32Array(value as Int32Array) : new Float32Array(value as Float32Array);
    }
    const length = typedArrayLength.call(value) as number;
    const view = new Float32Array(buffer, typedArrayOffset.call(value) as number, length);
    // Preserve the existing synchronous matrix view path.
    if (length > 0) matrixViews.set(value, view);
    return view;
  }
  if (typeof (value as Iterable<unknown>)[Symbol.iterator] !== 'function') {
    throw new TypeError('Expected an iterable uniform or attribute value list.');
  }
  const values = Array.from(value as Iterable<unknown>, integral ? integer : float);
  return integral ? Int32Array.from(values) : Float32Array.from(values);
}

/** Facade-owned wrapper identity and WebIDL conversion for program operations. */
export function createProgramFacade(core: DrawingCore, interfaces = webglInterfaces(),
  wrapBuffer: (handle: BufferHandle | null) => unknown = handle => handle) {
  const wrappers = new Map<string, object>();
  function wrap(handle: LogicalHandle | null): object | null {
    if (!handle) return null;
    if (handle.kind !== 'shader' && handle.kind !== 'program' && handle.kind !== 'uniform-location') {
      throw new Error('Resource handle returned by a program operation.');
    }
    const key = `${handle.kind}/${handle.contextId}/${handle.slot}/${handle.generation}`;
    let wrapper = handle.kind === 'uniform-location' ? undefined : wrappers.get(key);
    if (!wrapper) {
      wrapper = Object.create(interfaces[handle.kind]) as object;
      objects.set(wrapper, handle);
      if (handle.kind !== 'uniform-location') wrappers.set(key, wrapper);
    }
    return wrapper;
  }

  const methods: ContextMethods = {};
  function method(name: string, minimum: number,
    normalize: (args: unknown[]) => unknown[], result?: (value: unknown, args: unknown[]) => unknown) {
    methods[name] = result ? args => {
      requireArguments(name, args, minimum);
      const normalized = normalize(args);
      return result(core.invoke(name, normalized), normalized);
    } : args => {
      requireArguments(name, args, minimum);
      return core.invoke(name, normalize(args));
    };
  }
  const shader = (value: unknown, nullable = false) => unwrap(value, 'shader', nullable);
  const program = (value: unknown, nullable = false) => unwrap(value, 'program', nullable);
  const location = (value: unknown, nullable = true) => unwrap(value, 'uniform-location', nullable);
  const wrapResult = (value: unknown) => wrap(value as LogicalHandle | null);

  function invalidated(kind: 'program' | 'shader') {
    const wrapper: object = Object.create(interfaces[kind]);
    objects.set(wrapper, { kind, contextId: core.contextId, slot: 0, generation: 0 });
    return wrapper;
  }
  methods.createShader = args => {
    requireArguments('createShader', args, 1);
    const type = toEnum(args[0]);
    if (core.isContextLost()) return type === GL.VERTEX_SHADER || type === GL.FRAGMENT_SHADER ? invalidated('shader') : null;
    return wrapResult(core.invoke('createShader', [type]));
  };
  methods.createProgram = () => core.isContextLost() ? invalidated('program') : wrapResult(core.invoke('createProgram', []));
  for (const name of ['compileShader', 'getShaderInfoLog', 'getShaderSource']) {
    method(name, 1, args => [shader(args[0])]);
  }
  method('getTranslatedShaderSource', 1, args => [shader(args[0])], value => value ?? '');
  method('shaderSource', 2, args => [shader(args[0]), domString(args[1])]);
  method('getShaderParameter', 2, args => [shader(args[0]), toEnum(args[1])]);
  for (const name of ['deleteShader', 'isShader']) method(name, 1, args => [shader(args[0], true)]);
  for (const name of ['linkProgram', 'validateProgram', 'getProgramInfoLog']) {
    method(name, 1, args => [program(args[0])]);
  }
  for (const name of ['deleteProgram', 'isProgram', 'useProgram']) {
    method(name, 1, args => [program(args[0], true)]);
  }
  for (const name of ['attachShader', 'detachShader']) {
    method(name, 2, args => [program(args[0]), shader(args[1])]);
  }
  method('getAttachedShaders', 1, args => [program(args[0])], value => (
    value === null ? null : (value as LogicalHandle[]).map(wrap)
  ));
  method('bindAttribLocation', 3, args => [program(args[0]), toEnum(args[1]), domString(args[2])]);
  method('getProgramParameter', 2, args => [program(args[0]), toEnum(args[1])]);
  for (const name of ['getActiveAttrib', 'getActiveUniform']) {
    method(name, 2, args => [program(args[0]), toEnum(args[1])],
      value => interfaceRecord(interfaces.activeInfo, value));
  }
  method('getAttribLocation', 2, args => [program(args[0]), domString(args[1])]);
  method('getUniformLocation', 2, args => [program(args[0]), domString(args[1])], wrapResult);
  method('getUniform', 2, args => [program(args[0]), location(args[1], false)]);
  method('getShaderPrecisionFormat', 2, args => [toEnum(args[0]), toEnum(args[1])],
    value => interfaceRecord(interfaces.precisionFormat, value));

  for (const type of ['f', 'i']) {
    const integral = type === 'i';
    const convert = integral ? integer : float;
    const scalars = [
      (args: unknown[]) => [location(args[0]), convert(args[1])],
      (args: unknown[]) => [location(args[0]), convert(args[1]), convert(args[2])],
      (args: unknown[]) => [location(args[0]), convert(args[1]), convert(args[2]), convert(args[3])],
      (args: unknown[]) => [location(args[0]), convert(args[1]), convert(args[2]), convert(args[3]), convert(args[4])],
    ];
    for (let width = 1; width <= 4; width++) {
      if (integral || width !== 1) method(`uniform${width}${type}`, width + 1, scalars[width - 1]!);
      if (integral || width !== 3) method(`uniform${width}${type}v`, 2, args => [location(args[0]), list(args[1], integral)]);
    }
  }
  for (let width = 1; width <= 4; width++) {
    if (width >= 2) method(`uniformMatrix${width}fv`, 3, args => [
      location(args[0]), Boolean(args[1]), list(args[2], false, true),
    ]);
    method(`vertexAttrib${width}f`, width + 1, args => [
      toEnum(args[0]), ...args.slice(1, width + 1).map(float),
    ]);
    method(`vertexAttrib${width}fv`, 2, args => [toEnum(args[0]), list(args[1], false)]);
  }
  method('vertexAttribPointer', 6, args => [toEnum(args[0]), integer(args[1]), toEnum(args[2]),
    Boolean(args[3]), integer(args[4]), toSize(args[5])]);
  for (const name of ['enableVertexAttribArray', 'disableVertexAttribArray']) {
    method(name, 1, args => [toEnum(args[0])]);
  }
  const submitUniform1f = core.uniform1f?.bind(core);
  const submitUniform3fv = core.uniform3fv?.bind(core);
  const submitDrawArrays = core.drawArrays?.bind(core);
  const submitDrawElements = core.drawElements?.bind(core);
  const submission: ContextSubmission = {
    uniform1f(length, wrapper, x) {
      checkArity('uniform1f', length, 2);
      const loc = location(wrapper);
      const value = float(x);
      if (submitUniform1f) submitUniform1f(loc, value);
      else return core.invoke('uniform1f', [loc, value]);
    },
    uniform3fv(length, wrapper, x) {
      checkArity('uniform3fv', length, 2);
      const loc = location(wrapper);
      if (submitUniform3fv && isFixedVec3(x)) submitUniform3fv(loc, x);
      else return core.invoke('uniform3fv', [loc, list(x, false)]);
    },
    drawArrays(length, mode, first, count) {
      checkArity('drawArrays', length, 3);
      const m = toEnum(mode), f = integer(first), n = integer(count);
      if (submitDrawArrays) submitDrawArrays(m, f, n);
      else return core.invoke('drawArrays', [m, f, n]);
    },
    drawElements(length, mode, count, type, offset) {
      checkArity('drawElements', length, 4);
      const m = toEnum(mode), n = integer(count), t = toEnum(type), o = toSize(offset);
      if (submitDrawElements) submitDrawElements(m, n, t, o);
      else return core.invoke('drawElements', [m, n, t, o]);
    },
  };
  methods.uniform1f = args => submission.uniform1f(args.length, args[0], args[1]);
  methods.uniform3fv = args => submission.uniform3fv(args.length, args[0], args[1]);
  methods.drawArrays = args => submission.drawArrays(args.length, args[0], args[1], args[2]);
  methods.drawElements = args => submission.drawElements(args.length, args[0], args[1], args[2], args[3]);
  method('viewport', 4, args => args.slice(0, 4).map(integer));
  method('clear', 1, args => [toEnum(args[0])]);
  method('clearColor', 4, args => args.slice(0, 4).map(float));
  method('clearDepth', 1, args => [float(args[0])]);
  method('getVertexAttrib', 2, args => [toEnum(args[0]), toEnum(args[1])],
    (value, args) => args[1] === GL.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING ? wrapBuffer(value as BufferHandle | null) : value);
  method('getVertexAttribOffset', 2, args => [toEnum(args[0]), toEnum(args[1])]);
  return {
    methods,
    submission,
    current: () => wrap(core.invoke('getParameter', [GL.CURRENT_PROGRAM]) as LogicalHandle | null),
    dispose: () => wrappers.clear(),
  };
}
