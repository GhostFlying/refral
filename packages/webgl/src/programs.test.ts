import { runInNewContext } from 'node:vm';
import { types } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { GL } from '@refral/core-api';
import type { DrawingCore, LogicalHandle } from '@refral/core-api';
import { createProgramFacade } from './programs.js';
import { createContextInterface, updateContextDispatch } from './interfaces.js';
import type { ContextDispatch } from './interfaces.js';

type Entries = Pick<DrawingCore, 'uniform1f' | 'uniform3fv' | 'uniform4fvFixed' | 'drawArrays' | 'drawElements'>;

function setup(contextId = 1, entries: Entries = {}) {
  const handle = (kind: LogicalHandle['kind']): LogicalHandle => ({
    kind, contextId, slot: 1, generation: 1,
  });
  const shader = handle('shader');
  const program = handle('program');
  const location = handle('uniform-location');
  const invoke = vi.fn((operation: string, _args: unknown[]) => {
    if (operation === 'createShader') return shader;
    if (operation === 'createProgram' || operation === 'getParameter') return program;
    if (operation === 'getUniformLocation') return location;
    if (operation === 'getAttachedShaders') return [shader];
    return undefined;
  });
  const facade = createProgramFacade({ invoke, contextId, isContextLost: () => false, ...entries } as unknown as DrawingCore);
  return { ...facade, invoke, shader, program, location };
}

describe('program facade boundary', () => {
  it('preserves shader/program identity and creates independent location wrappers', () => {
    const facade = setup();
    const shader = facade.methods.createShader!([GL.VERTEX_SHADER]);
    const program = facade.methods.createProgram!([]);
    expect(facade.methods.getAttachedShaders!([program])).toEqual([shader]);
    expect(facade.current()).toBe(program);
    const first = facade.methods.getUniformLocation!([program, 'color']);
    const second = facade.methods.getUniformLocation!([program, 'color']);
    expect(first).not.toBe(second);
    facade.methods.uniform4f!([first, 1, 2, 3, 4]);
    expect(facade.invoke).toHaveBeenLastCalledWith('uniform4f', [facade.location, 1, 2, 3, 4]);
  });

  it('carries foreign-context handles to core validation and rejects wrong wrapper kinds', () => {
    const first = setup(1);
    const second = setup(2);
    const foreign = first.methods.createProgram!([]);
    second.methods.useProgram!([foreign]);
    expect(second.invoke).toHaveBeenLastCalledWith('useProgram', [first.program]);
    const shader = first.methods.createShader!([GL.VERTEX_SHADER]);
    expect(() => second.methods.useProgram!([shader])).toThrow(TypeError);
    expect(() => first.methods.compileShader!([null])).toThrow(TypeError);
    expect(() => first.methods.attachShader!([foreign])).toThrow(TypeError);
    first.methods.useProgram!([null]);
    expect(first.invoke).toHaveBeenLastCalledWith('useProgram', [null]);
  });

  it('brands frozen uniform locations without reflective properties or Proxy access', () => {
    const { methods, invoke, location } = setup();
    const program = Object.seal(methods.createProgram!([]) as object);
    const uniform = Object.freeze(methods.getUniformLocation!([program, 'v']) as object);
    expect(Reflect.ownKeys(uniform)).toEqual([]);
    const poisoned = Proxy.revocable(uniform, {
      get() { throw new Error('a brand check must not invoke user code'); },
      getOwnPropertyDescriptor() { throw new Error('a brand check must not inspect public properties'); },
    });
    for (const invalid of [Object.create(uniform), poisoned.proxy]) {
      expect(() => methods.uniform1i!([invalid, 1])).toThrow(/uniform-location/);
    }
    poisoned.revoke();
    expect(() => methods.uniform1i!([poisoned.proxy, 1])).toThrow(/uniform-location/);
    const foreignRealm = runInNewContext('(call, wrapper) => call([wrapper, 2])');
    foreignRealm(methods.uniform1i, uniform);
    expect(invoke).toHaveBeenLastCalledWith('uniform1i', [location, 2]);
  });

  it('preserves DOMString code units and unrestricted float payloads', () => {
    const facade = setup();
    const shader = facade.methods.createShader!([GL.VERTEX_SHADER]);
    const source = '\ud800\0\udc00\r\n';
    facade.methods.shaderSource!([shader, { toString: () => source }]);
    expect(facade.invoke).toHaveBeenLastCalledWith('shaderSource', [facade.shader, source]);
    expect(() => facade.methods.shaderSource!([shader, Symbol()])).toThrow(TypeError);
    facade.methods.uniform3f!([null, NaN, Infinity, -Infinity]);
    expect(facade.invoke).toHaveBeenLastCalledWith('uniform3f', [null, NaN, Infinity, -Infinity]);
    const input = new Float32Array([0.5, NaN, Infinity, -Infinity]);
    facade.methods.uniform4fv!([null, input]);
    const values = facade.invoke.mock.calls.at(-1)![1] as unknown as unknown[];
    expect(values[1]).toEqual(input);
    expect(values[1]).not.toBe(input);
    input.fill(0);
    expect(values[1]).toEqual(new Float32Array([0.5, NaN, Infinity, -Infinity]));
  });

  it.each([
    ['uniform3fv', Float32Array], ['uniform3iv', Int32Array],
  ] as const)('takes intrinsic owned snapshots for reused, fresh and shared %s views', (setter, ArrayType) => {
    const facade = setup();
    const set = (view: unknown) => facade.methods[setter]!([null, view]);
    const last = () => facade.invoke.mock.lastCall![1][1] as Float32Array | Int32Array;
    const backing = new ArrayType([99, 1, 2, 3, 99]);
    const reused = backing.subarray(1, 4);
    const trap = () => { throw new Error('User-overridable typed array property'); };
    for (const key of ['buffer', 'byteOffset', 'byteLength', 'length', 'constructor', 'slice', Symbol.iterator,
      Symbol.toStringTag]) Object.defineProperty(reused, key, { get: trap });

    set(reused);
    const first = last();
    backing.set([4, 5, 6], 1);
    set(reused);
    const second = last();
    set(new ArrayType([7, 8, 9]));
    const third = last();
    expect(second).not.toBe(first);
    expect(first.buffer).not.toBe(backing.buffer);
    expect([first, second, third]).toEqual([[1, 2, 3], [4, 5, 6], [7, 8, 9]].map(values => new ArrayType(values)));
    structuredClone(backing.buffer, { transfer: [backing.buffer] });
    expect(() => set(reused)).toThrow(TypeError);
    const empty = new ArrayType(0);
    structuredClone(empty.buffer, { transfer: [empty.buffer] });
    expect(() => set(empty)).toThrow(TypeError);

    const variable = Reflect.construct(ArrayBuffer, [16, { maxByteLength: 32 }]);
    expect(() => set(new ArrayType(variable))).toThrow(TypeError);
    expect(() => set(new ArrayType(variable, 0, 3))).toThrow(TypeError);
    const shared = Reflect.construct(ArrayType, [new SharedArrayBuffer(16), 4, 3]) as Float32Array | Int32Array;
    shared.set([10, 11, 12]);
    set(shared);
    const owned = last();
    expect(owned.buffer).toBeInstanceOf(ArrayBuffer);
    shared.fill(0);
    expect(owned).toEqual(new ArrayType([10, 11, 12]));
    set(shared);
    expect(last()).toEqual(new ArrayType(3));
    const growable = Reflect.construct(SharedArrayBuffer, [16, { maxByteLength: 32 }]);
    expect(() => set(new ArrayType(growable))).toThrow(TypeError);
    expect(() => set(new ArrayType(growable, 0, 3))).toThrow(TypeError);
    expect(facade.invoke).toHaveBeenCalledTimes(5);
  });

  it('converts matrix storage before dispatch even after a previously accepted view detaches', () => {
    const facade = setup();
    const set = (view: Float32Array) => facade.methods.uniformMatrix2fv!([null, false, view]);
    const source = new Float32Array([1, 0, 0, 1]);
    const buffer = source.buffer;
    Object.defineProperty(source, 'buffer', { get() { throw new Error('shadowed buffer'); } });
    set(source);
    set(source);
    structuredClone(buffer, { transfer: [buffer] });
    expect(() => set(source)).toThrow(TypeError);
    const variable = Reflect.construct(ArrayBuffer, [16, { maxByteLength: 32 }]);
    expect(() => set(new Float32Array(variable, 0, 4))).toThrow(TypeError);
    const shared = new Float32Array(new SharedArrayBuffer(16));
    shared[0] = 2;
    set(shared);
    const dispatched = facade.invoke.mock.lastCall![1][2] as Float32Array;
    shared[0] = 3;
    expect(dispatched[0]).toBe(2);
    expect(() => set(new Float32Array(Reflect.construct(SharedArrayBuffer, [16, { maxByteLength: 32 }])))).toThrow(TypeError);
  });

  it('applies signed/unsigned numeric conversion before dispatch', () => {
    const facade = setup();
    facade.methods.drawArrays!([0x1_0000_0004, 0x1_0000_0001, 3.9]);
    expect(facade.invoke).toHaveBeenLastCalledWith('drawArrays', [GL.TRIANGLES, 1, 3]);
    facade.methods.vertexAttribPointer!([0x1_0000_0000, 3, GL.FLOAT, 1, 12, -1.9]);
    expect(facade.invoke).toHaveBeenLastCalledWith('vertexAttribPointer', [0, 3, GL.FLOAT, true, 12, -1]);
    expect(() => facade.methods.uniform1fv!([null, { length: 1, 0: 1 }])).toThrow(TypeError);
  });
});

it('dispatches branded fixed methods through the live receiver and adapts results', () => {
  const scalar = vi.fn();
  const another = vi.fn();
  const entries: Entries = { uniform1f: scalar };
  const first = setup(1, entries);
  const second = setup(2, { uniform1f: another });
  const adapt = vi.fn((_name, result) => result);
  const dispatch: ContextDispatch = { ...first, fallback: first.invoke, queryResult: adapt };
  const context = createContextInterface(Object.prototype, dispatch) as WebGLRenderingContext;
  const other = createContextInterface(Object.prototype, { ...second, fallback: second.invoke });
  const distinctPrototype = createContextInterface({}, { ...second, fallback: second.invoke }) as WebGLRenderingContext;
  const { uniform1f } = context;
  expect(uniform1f).toBe((other as WebGLRenderingContext).uniform1f);
  expect(uniform1f).not.toBe(distinctPrototype.uniform1f);
  expect(uniform1f.name).toBe('uniform1f');
  expect(uniform1f.length).toBe(0);
  expect(Object.getOwnPropertyDescriptor(Object.getPrototypeOf(context), 'uniform1f'))
    .toEqual({ value: uniform1f, enumerable: true, writable: true, configurable: true });

  const p = first.methods.createProgram!([]);
  const location = first.methods.getUniformLocation!([p, 'a']) as WebGLUniformLocation;
  const x = { valueOf: vi.fn(() => -0) };
  expect(() => Reflect.apply(uniform1f, Object.create(context), [location, x])).toThrow(/receiver/);
  expect(() => Reflect.apply(uniform1f, context, [location])).toThrow(/at least 2/);
  expect(() => Reflect.apply(uniform1f, context, [p, x])).toThrow(/uniform-location/);
  expect(x.valueOf).not.toHaveBeenCalled();
  const extra = { valueOf: vi.fn(() => { throw new Error('extra'); }) };
  Reflect.apply(uniform1f, other, [location, x, extra]);
  expect(another).toHaveBeenLastCalledWith(first.location, -0);
  expect(scalar).not.toHaveBeenCalled();
  Reflect.apply(uniform1f, context, [undefined, x, extra]);
  expect(scalar).toHaveBeenLastCalledWith(null, -0);
  expect(x.valueOf).toHaveBeenCalledTimes(2);
  expect(extra.valueOf).not.toHaveBeenCalled();
  expect(adapt).toHaveBeenCalledExactlyOnceWith('uniform1f', undefined);

  // Same prototype function after the dispatch is replaced by a restored generation.
  updateContextDispatch(context, { ...dispatch, ...second });
  uniform1f.call(context, location, Infinity);
  expect(another).toHaveBeenLastCalledWith(first.location, Infinity);
  expect(scalar).toHaveBeenCalledTimes(1);
});

it('normalizes typed and invoke-only draws and scalars once, in reentrant conversion order', () => {
  const scalar = vi.fn(), arrays = vi.fn(), elements = vi.fn();
  const typed = setup(1, { uniform1f: scalar, drawArrays: arrays, drawElements: elements });
  const generic = setup();
  const order: string[] = [];
  for (const current of [typed, generic]) {
    const step = (key: string, result: number) => ({ valueOf() { order.push(key); return result; } });
    const input = [step('mode', 0x1_0000_0004), step('count', 3.9), step('type', GL.UNSIGNED_SHORT),
      { valueOf() {
        order.push('offset');
        current.submission.drawArrays(3, GL.TRIANGLES, -0, 3);
        return 2 ** 63 + 4096;
      } }] as const;
    current.submission.drawElements(4, ...input);
    current.submission.uniform1f(2, null, step('value', 1 / 3));
    current.submission.uniform1f(2, null, NaN);
    current.submission.uniform1f(2, null, -Infinity);
  }
  expect(order).toEqual(['mode', 'count', 'type', 'offset', 'value', 'mode', 'count', 'type', 'offset', 'value']);
  expect(generic.invoke.mock.calls).toEqual([
    ['drawArrays', arrays.mock.lastCall], ['drawElements', elements.mock.lastCall],
    ...scalar.mock.calls.map(args => ['uniform1f', args]),
  ]);
  expect(elements).toHaveBeenCalledExactlyOnceWith(GL.TRIANGLES, 3, GL.UNSIGNED_SHORT, -(2 ** 63) + 4096);
  expect(scalar.mock.calls).toEqual([[null, Math.fround(1 / 3)], [null, NaN], [null, -Infinity]]);
});

it('borrows exact intrinsic vec3s but keeps shared, iterable, empty and other lengths on the old path', () => {
  const seen: number[][] = [];
  const fast = vi.fn((_location, values: Float32Array) => { seen.push([values[0]!, values[1]!, values[2]!]); });
  const facade = setup(1, { uniform3fv: fast });
  const submit = (values: unknown) => facade.submission.uniform3fv(2, null, values);
  const data = runInNewContext('new Float32Array([0, -0, Infinity, NaN, 0]).subarray(1, 4)') as Float32Array;
  const backing = data.buffer;
  for (const key of ['length', 'byteOffset', 'byteLength', 'buffer', 'constructor', Symbol.iterator, Symbol.toStringTag]) {
    Object.defineProperty(data, key, { get() { throw new Error('shadowed intrinsic'); } });
  }
  submit(data);
  data[0] = -Infinity;
  submit(data);
  expect(seen).toEqual([[-0, Infinity, NaN], [-Infinity, Infinity, NaN]]);
  structuredClone(backing, { transfer: [backing] });
  expect(() => submit(data)).toThrow(TypeError);
  const empty = new Float32Array();
  submit(empty);
  submit(new Float32Array(6));
  const shared = new Float32Array(new SharedArrayBuffer(12));
  shared[0] = 7;
  submit(shared);
  shared[0] = 0;
  expect(facade.invoke.mock.lastCall![1][1]).toEqual(new Float32Array([7, 0, 0]));
  const rab = Reflect.construct(ArrayBuffer, [16, { maxByteLength: 32 }]) as ArrayBuffer & { resize(n: number): void };
  expect(() => submit(new Float32Array(rab, 0, 3))).toThrow(/fixed-length/);
  const gsab = Reflect.construct(SharedArrayBuffer, [16, { maxByteLength: 32 }]) as SharedArrayBuffer;
  expect(() => submit(new Float32Array(gsab, 0, 3))).toThrow(/fixed-length/);

  const readIterator = vi.fn();
  const hook = vi.fn(() => {
    rab.resize(0);
    facade.submission.uniform3fv(2, undefined, new Float32Array([1, 2, 3]));
    return 4;
  });
  const otherView = new DataView(new ArrayBuffer(0));
  Object.defineProperty(otherView, Symbol.iterator, {
    get() {
      readIterator();
      return function* () { yield { valueOf: hook }; yield -0; yield NaN; };
    },
  });
  submit(otherView);
  // The existing sequence path tests for an iterator then acquires it for Array.from.
  expect(readIterator).toHaveBeenCalledTimes(2);
  expect(hook).toHaveBeenCalledTimes(1);
  expect(rab.byteLength).toBe(0);
  expect(fast).toHaveBeenCalledTimes(3);
  expect(facade.invoke).toHaveBeenCalledTimes(4);
  expect(facade.invoke.mock.lastCall![1][1]).toEqual(new Float32Array([4, -0, NaN]));
});

it.each([
  ['uniform1f', 2], ['uniform3fv', 2], ['drawArrays', 3], ['drawElements', 4],
] as const)('preserves exact generic arguments and result adaptation for %s', (name, arity) => {
  const fallback = vi.fn((_name, args: unknown[]) => args);
  const method = vi.fn((args: unknown[]) => args);
  const queryResult = vi.fn((_name, value) => ({ value }));
  const dispatch: ContextDispatch = { methods: { [name]: method }, fallback, queryResult };
  const context = createContextInterface(Object.prototype, dispatch) as WebGLRenderingContext;
  const operation = context[name];
  expect(operation.length).toBe(0);
  expect(operation.name).toBe(name);
  const args = [null, undefined, {}, 4, 5, 6];
  for (const count of [0, arity - 1, arity, arity + 2]) {
    const input = args.slice(0, count);
    expect(Reflect.apply(operation, context, input)).toEqual({ value: input });
    expect(method).toHaveBeenLastCalledWith(input);
    expect(queryResult).toHaveBeenLastCalledWith(name, input);
  }
  dispatch.methods = {};
  expect(Reflect.apply(operation, context, args)).toEqual({ value: args });
  expect(fallback).toHaveBeenCalledExactlyOnceWith(name, args);
  expect(() => Reflect.apply(operation, new Proxy(context, {}), args)).toThrow(/receiver/);
});

it.each([false, true])('preserves the interface with hidden browser keys = %s', hidden => {
  class Parent {}
  if (hidden) Object.assign(Parent.prototype, { browserOnly: () => undefined });
  const fallback = vi.fn((_name, args: unknown[]) => args);
  const gl = createContextInterface(Parent.prototype, { methods: {}, fallback }) as WebGLRenderingContext;
  const prototype = Object.getPrototypeOf(gl);
  const parentLayer = Object.getPrototypeOf(prototype);
  expect(types.isProxy(gl)).toBe(false);
  expect(types.isProxy(prototype)).toBe(false);
  expect(types.isProxy(parentLayer)).toBe(hidden);
  expect(hidden ? Object.getPrototypeOf(parentLayer) : parentLayer).toBe(Parent.prototype);
  expect(Object.getOwnPropertyDescriptor(parentLayer, 'browserOnly')?.enumerable).toBe(hidden ? false : undefined);
  expect(gl).toBeInstanceOf(Parent);
  expect(Reflect.ownKeys(gl)).toEqual([]);
  expect(Object.keys(gl)).toEqual([]);
  expect('browserOnly' in gl).toBe(false);
  expect(Reflect.get(gl, 'browserOnly')).toBeUndefined();
  expect(Reflect.ownKeys(prototype)).not.toContain('browserOnly');
  expect('clear' in gl).toBe(true);
  const inherited: string[] = [];
  for (const key in gl) inherited.push(key);
  expect(inherited).toContain('clear');
  expect(inherited).not.toContain('browserOnly');
  Object.defineProperty(gl, 'browserOnly', { value: 11, enumerable: true });
  expect('browserOnly' in gl).toBe(true);
  expect(Object.keys(gl)).toEqual(['browserOnly']);
  Object.freeze(gl);
  gl.clear(7);
  expect(fallback).toHaveBeenLastCalledWith('clear', [7]);
  const proxy = new Proxy(gl, { get() { throw new Error('unexpected receiver property access'); } });
  expect(() => Reflect.apply(gl.clear, proxy, [7])).toThrow(/receiver/);
  expect(() => Reflect.apply(gl.clear, Object.create(gl), [7])).toThrow(/receiver/);
  expect(() => Reflect.apply(gl.clear, {}, [7])).toThrow(/receiver/);
  if (hidden) {
    // The trap must respect immutable own keys if the filter itself is frozen.
    Object.freeze(parentLayer);
    expect('browserOnly' in parentLayer).toBe(true);
  }
});

it('borrows fixed methods between contexts with filtered and unfiltered prototypes', () => {
  const plainSubmit = vi.fn(), proxySubmit = vi.fn();
  const plain = createContextInterface({}, { methods: {}, fallback: vi.fn(),
    submission: { clear: plainSubmit } }) as WebGLRenderingContext;
  const proxy = createContextInterface({ browserOnly: 0 }, { methods: {}, fallback: vi.fn(),
    submission: { clear: proxySubmit } }) as WebGLRenderingContext;
  const boundPlain = plain.clear, boundProxy = proxy.clear;
  boundPlain.call(proxy, 1);
  boundProxy.call(plain, 2);
  expect(proxySubmit).toHaveBeenCalledExactlyOnceWith(1, 1);
  expect(plainSubmit).toHaveBeenCalledExactlyOnceWith(1, 2);
});

it('converts null and foreign locations in order even when conversion replaces the live dispatch', () => {
  const firstSetter = vi.fn();
  const secondSetter = vi.fn();
  const first = setup(1, { uniform1f: firstSetter });
  const second = setup(2, { uniform1f: secondSetter });
  const dispatch: ContextDispatch = { ...first, fallback: first.invoke };
  const context = createContextInterface(Object.prototype, dispatch) as WebGLRenderingContext;
  const op = context.uniform1f;
  const p = first.methods.createProgram!([]);
  const old = first.methods.getUniformLocation!([p, 'u_value']);
  const fresh = first.methods.getUniformLocation!([p, 'u_value']);
  const error = new Error('poison');
  const throwing = { valueOf: vi.fn(() => { throw error; }) };
  expect(() => Reflect.apply(op, context, [old])).toThrow(/at least 2/);
  expect(() => Reflect.apply(op, context, [p, throwing])).toThrow(/uniform-location/);
  expect(throwing.valueOf).not.toHaveBeenCalled();
  expect(() => Reflect.apply(op, context, [null, throwing])).toThrow(error);
  expect(firstSetter).not.toHaveBeenCalled();
  Reflect.apply(op, context, [old, { valueOf() {
    updateContextDispatch(context, { ...dispatch, ...second });
    Reflect.apply(op, context, [fresh, -0]);
    return 1 / 3;
  } }]);
  expect(firstSetter).toHaveBeenCalledExactlyOnceWith(first.location, Math.fround(1 / 3));
  expect(secondSetter).toHaveBeenCalledExactlyOnceWith(first.location, -0);
  expect(firstSetter.mock.contexts[0]).toMatchObject({ contextId: 1 });
  expect(secondSetter.mock.contexts[0]).toMatchObject({ contextId: 2 });
});


it('borrows only attached fixed nonshared vec4 views with intrinsic width', () => {
  const fixed = vi.fn();
  const facade = setup(1, { uniform4fvFixed: fixed });
  const set = (view: unknown) => facade.submission.uniform4fv(2, null, view);
  const view = runInNewContext('new Float32Array([9, 1, -0, NaN, Infinity]).subarray(1)') as Float32Array;
  for (const name of ['buffer', 'length', 'byteLength', Symbol.iterator]) {
    Object.defineProperty(view, name, { get() { throw Error('shadowed attribute'); } });
  }
  set(view);
  set(view);
  expect(fixed).toHaveBeenCalledTimes(2);
  expect(fixed.mock.calls[0]![1]).toBe(view);
  expect(fixed.mock.lastCall![1]).toBe(view);
  const buffer = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Float32Array.prototype), 'buffer')!.get!.call(view);
  structuredClone(buffer, { transfer: [buffer] });
  expect(() => set(view)).toThrow(TypeError);
  const Resizable = ArrayBuffer as unknown as new (length: number, options: { maxByteLength: number }) => ArrayBuffer;
  expect(() => set(new Float32Array(new Resizable(16, { maxByteLength: 32 })))).toThrow(TypeError);
  const shared = new Float32Array(new SharedArrayBuffer(16));
  set(shared);
  expect(facade.invoke).toHaveBeenLastCalledWith('uniform4fv', [null, new Float32Array(4)]);
  expect(facade.invoke.mock.lastCall![1][1]).not.toBe(shared);
  set(Float32Array.of(1, 2, 3, 4, 5, 6, 7, 8));
  expect(facade.invoke).toHaveBeenLastCalledWith('uniform4fv', [null, Float32Array.of(1, 2, 3, 4, 5, 6, 7, 8)]);
  expect(fixed).toHaveBeenCalledTimes(2);
});
