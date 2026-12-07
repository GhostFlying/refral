import type { ContextMethods } from "./interfaces.js";
import { GL, bufferHandleKey } from '@refral/core-api';
import type { BufferCore, BufferHandle } from '@refral/core-api';

import { createWrapperSlot, webglInterfaces } from './interfaces.js';

const handles = createWrapperSlot<BufferHandle>();
const byteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')!.get!;
const resizable = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'resizable')?.get;
let sharedByteLength = typeof SharedArrayBuffer === 'undefined' ? undefined
  : Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'byteLength')!.get!;
let growable = typeof SharedArrayBuffer === 'undefined' ? undefined
  : Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'growable')?.get;
const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
const typedBuffer = Object.getOwnPropertyDescriptor(typedArray, 'buffer')!.get!;
const typedOffset = Object.getOwnPropertyDescriptor(typedArray, 'byteOffset')!.get!;
const typedLength = Object.getOwnPropertyDescriptor(typedArray, 'byteLength')!.get!;
const viewBuffer = Object.getOwnPropertyDescriptor(DataView.prototype, 'buffer')!.get!;
const viewOffset = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteOffset')!.get!;
const viewLength = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteLength')!.get!;

function storage(value: unknown): { value: ArrayBufferLike; length: number; variable: boolean } | null {
  try {
    const length = byteLength.call(value) as number;
    return { value: value as ArrayBuffer, length, variable: resizable?.call(value) ?? false };
  } catch { /* Try the other AllowSharedBufferSource storage type. */ }
  if (!sharedByteLength && value !== null && typeof value === 'object') {
    try {
      // Ordinary pages can receive Wasm shared storage while its constructor is hidden.
      const buffer = new WebAssembly.Memory({ initial: 0, maximum: 0, shared: true }).buffer;
      const prototype = Object.getPrototypeOf(buffer);
      sharedByteLength = Object.getOwnPropertyDescriptor(prototype, 'byteLength')!.get!;
      growable = Object.getOwnPropertyDescriptor(prototype, 'growable')?.get;
    } catch { /* Shared storage is unavailable in this runtime. */ }
  }
  if (sharedByteLength) {
    try {
      const length = sharedByteLength.call(value) as number;
      return { value: value as SharedArrayBuffer, length, variable: growable?.call(value) ?? false };
    } catch { /* The value uses the numeric bufferData overload. */ }
  }
  return null;
}

export function requireArguments(name: string, args: ArrayLike<unknown>, minimum: number,
  ErrorType: TypeErrorConstructor = TypeError): void {
  requireArity(name, args.length, minimum, ErrorType);
}

export function requireArity(name: string, length: number, minimum: number,
  ErrorType: TypeErrorConstructor = TypeError): void {
  if (length < minimum) throw new ErrorType(`${name} requires at least ${minimum} arguments.`);
}

export function toEnum(value: unknown): number {
  return +(value as number) >>> 0;
}

export function toSize(value: unknown): number {
  const number = +(value as number);
  if (!Number.isFinite(number) || number === 0) return 0;
  const integer = Math.trunc(number) || 0; // IDL integer zero has no sign.
  return Number.isSafeInteger(integer) ? integer : Number(BigInt.asIntN(64, BigInt(integer)));
}

export function bufferSourceBytes(value: unknown, detachedAsEmpty = false,
  ErrorType: TypeErrorConstructor = TypeError): Uint8Array {
  if (ArrayBuffer.isView(value)) {
    let buffer: ArrayBufferLike;
    try { buffer = typedBuffer.call(value); }
    catch { buffer = viewBuffer.call(value); }
    const backing = storage(buffer)!;
    if (backing.variable) throw new ErrorType('WebGL buffer sources require fixed-length storage.');
    if (detachedAsEmpty && backing.length === 0) {
      try { new Uint8Array(buffer, 0, 0); }
      catch { return new Uint8Array(0); }
    }
    let offset: number;
    let length: number;
    try {
      offset = typedOffset.call(value);
      length = typedLength.call(value);
    } catch {
      offset = viewOffset.call(value);
      length = viewLength.call(value);
    }
    return new Uint8Array(buffer, offset, length);
  }
  const backing = storage(value);
  if (!backing || backing.variable) throw new ErrorType('Expected a fixed-length AllowSharedBufferSource.');
  return new Uint8Array(backing.value, 0, backing.length);
}

function bufferDataSource(value: unknown): number | Uint8Array | null {
  if (value === null || value === undefined) return null;
  if (ArrayBuffer.isView(value) || storage(value)) return bufferSourceBytes(value);
  return toSize(value);
}

function unwrap(value: unknown): BufferHandle | null {
  if (value === null || value === undefined) return null;
  const handle = handles.get(value);
  if (!handle) throw new TypeError('Expected a Refral WebGLBuffer.');
  return handle;
}

export function createBufferFacade(core: BufferCore, interfaces = webglInterfaces()) {
  const wrappers = new Map<string, WeakRef<WebGLBuffer>>();
  const collected = new FinalizationRegistry<string>(key => {
    if (!wrappers.get(key)?.deref()) wrappers.delete(key);
  });

  function wrap(handle: BufferHandle | null): WebGLBuffer | null {
    if (!handle) return null;
    const key = bufferHandleKey(handle);
    let wrapper = wrappers.get(key)?.deref();
    if (!wrapper) {
      wrapper = Object.create(interfaces.buffer) as WebGLBuffer;
      handles.set(wrapper, handle);
      wrappers.set(key, new WeakRef(wrapper));
      collected.register(wrapper, key);
    }
    return wrapper;
  }

  const submitBindBuffer = core.bindBuffer.bind(core);
  function bindBuffer(length: number, target: unknown, buffer: unknown) {
    requireArity('bindBuffer', length, 2);
    submitBindBuffer(toEnum(target), unwrap(buffer));
  }
  const methods: ContextMethods = {
    createBuffer: () => {
      if (core.isContextLost()) {
        // Public WebGL objects created during loss exist in an invalidated state.
        // No logical resource is allocated; zero is never a live core handle.
        const wrapper = Object.create(interfaces.buffer) as WebGLBuffer;
        handles.set(wrapper, Object.freeze({ kind: 'buffer', contextId: core.contextId, slot: 0, generation: 0 }));
        return wrapper;
      }
      return wrap(core.createBuffer());
    },
    bindBuffer: args => bindBuffer(args.length, args[0], args[1]),
    bufferData: args => {
      requireArguments('bufferData', args, 3);
      const target = toEnum(args[0]);
      const source = bufferDataSource(args[1]);
      core.bufferData(target, source, toEnum(args[2]));
    },
    bufferSubData: args => {
      requireArguments('bufferSubData', args, 3);
      const target = toEnum(args[0]);
      const offset = toSize(args[1]);
      const source = bufferSourceBytes(args[2]);
      core.bufferSubData(target, offset, source);
    },
    getBufferParameter: args => {
      requireArguments('getBufferParameter', args, 2);
      return core.getBufferParameter(toEnum(args[0]), toEnum(args[1]));
    },
    deleteBuffer: args => {
      requireArguments('deleteBuffer', args, 1);
      const handle = unwrap(args[0]);
      core.deleteBuffer(handle);
    },
    isBuffer: args => {
      requireArguments('isBuffer', args, 1);
      return core.isBuffer(unwrap(args[0]));
    },
  };

  return {
    methods,
    bindBuffer,
    wrap,
    binding: (parameter: number) => wrap(core.getBinding(parameter)),
    inspect: (buffer: WebGLBuffer) => {
      const handle = unwrap(buffer);
      return handle ? core.inspectBuffer(handle) : null;
    },
    dispose: () => wrappers.clear(),
  };
}

export function isBufferBinding(parameter: number): boolean {
  return parameter === GL.ARRAY_BUFFER_BINDING || parameter === GL.ELEMENT_ARRAY_BUFFER_BINDING;
}
