import type { LogicalHandle } from '@refral/core-api';

// Keep these selector orders in sync with direct command protocol v1 in Rust.
export const scalars = new Map([
  'uniform1f', 'uniform2f', 'uniform3f', 'uniform4f', 'uniform1i', 'uniform2i', 'uniform3i', 'uniform4i',
].map((name, index) => [name, index]));
export const lists = new Map([
  'uniform1fv', 'uniform2fv', 'uniform3fv', 'uniform4fv', 'uniform1iv', 'uniform2iv', 'uniform3iv', 'uniform4iv',
  'uniformMatrix2fv', 'uniformMatrix3fv', 'uniformMatrix4fv',
].map((name, index) => [name, index]));
export const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const bindVertexArray = 8;
const setSurfaceSize = 9;
const nullHandle = { contextId: 0, slot: 0, generation: 0 };
export const noDirectCommand = Symbol('no direct command');

function u32(value: unknown): value is number {
  return typeof value === 'number' && value === value >>> 0;
}

export function handle(arg: unknown, kind: LogicalHandle['kind']) {
  if (arg === null) return nullHandle;
  if (!arg || typeof arg !== 'object') return undefined;
  const value = arg as LogicalHandle;
  if (value.kind !== kind || !u32(value.contextId) || !u32(value.slot) || !u32(value.generation)) return undefined;
  // Only a null input may use the null sentinel.
  return value.contextId || value.slot || value.generation ? value : undefined;
}

/** Keep the shared-instance selection check without creating an argument
 * array or calling the Wasm hot exports with a spread. */
export function bindContextExport(entry: Function, select: () => void): WebAssembly.ExportValue {
  switch (entry.length) {
    case 0: return () => { select(); return entry(); };
    case 1: return (a: number) => { select(); return entry(a); };
    case 2: return (a: number, b: number) => { select(); return entry(a, b); };
    case 3: return (a: number, b: number, c: number) => { select(); return entry(a, b, c); };
    case 4: return (a: number, b: number, c: number, d: number) =>
      { select(); return entry(a, b, c, d); };
    case 5: return (a: number, b: number, c: number, d: number, e: number) =>
      { select(); return entry(a, b, c, d, e); };
    case 6: return (a: number, b: number, c: number, d: number, e: number, f: number) =>
      { select(); return entry(a, b, c, d, e, f); };
    case 8: return (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) =>
      { select(); return entry(a, b, c, d, e, f, g, h); };
    default: return function () { select(); return entry.apply(undefined, arguments); };
  }
}

export function createDirectCommands(exports: WebAssembly.Exports,
  memory: (pointer: number, bytes: number) => Uint8Array) {
  const version = exports.rf_direct_command_protocol_version;
  const scalar = exports.rf_direct_scalar as (opcode: number, context: number, slot: number, generation: number,
    x: number, y: number, z: number, w: number) => number;
  const prepare = exports.rf_direct_list_prepare as (length: number) => number;
  const commit = exports.rf_direct_list_commit as (opcode: number, context: number, slot: number, generation: number,
    transpose: number) => void;
  if (typeof version !== 'function' || version() !== 1 || typeof scalar !== 'function'
    || typeof prepare !== 'function' || typeof commit !== 'function') return null;

  function writeScalar(opcode: number, location: unknown, x: number, y = 0, z = 0, w = 0): boolean {
    const object = handle(location, 'uniform-location');
    if (!object) return false;
    scalar(opcode, object.contextId, object.slot, object.generation, x, y, z, w);
    return true;
  }
  function writeList(opcode: number, location: unknown, transpose: boolean, values: Float32Array | Int32Array): boolean {
    const object = handle(location, 'uniform-location');
    if (!object || !littleEndian || !u32(values.byteLength)) return false;
    const pointer = prepare(values.byteLength);
    if (pointer !== 0) {
      memory(pointer, values.byteLength).set(new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
      commit(opcode, object.contextId, object.slot, object.generation, Number(transpose));
    }
    return true;
  }
  function bindArray(value: unknown): boolean | typeof noDirectCommand {
    const object = handle(value, 'vertex-array');
    if (!object) return noDirectCommand;
    return scalar(bindVertexArray, object.contextId, object.slot, object.generation, 0, 0, 0, 0) === 1;
  }
  return {
    writeScalar,
    writeList,
    bindArray,
    surface(width: number, height: number): void {
      scalar(setSurfaceSize, 0, 0, 0, width, height, 0, 0);
    },
    invoke(operation: string, args: unknown[]): boolean | undefined | typeof noDirectCommand {
      if (operation === 'bindVertexArrayOES') return bindArray(args[0]);
      const scalarOpcode = scalars.get(operation);
      if (scalarOpcode !== undefined) {
        if (args.length !== scalarOpcode % 4 + 2) return noDirectCommand;
        const [, x, y = 0, z = 0, w = 0] = args;
        if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number' || typeof w !== 'number')
          return noDirectCommand;
        return writeScalar(scalarOpcode, args[0], x, y, z, w) ? undefined : noDirectCommand;
      }
      const listOpcode = lists.get(operation);
      if (listOpcode === undefined) return noDirectCommand;
      const matrix = listOpcode >= 8;
      const integer = listOpcode >= 4 && listOpcode < 8;
      const transpose = matrix ? args[1] : false;
      const values = args[matrix ? 2 : 1];
      if (typeof transpose !== 'boolean' || !(values instanceof (integer ? Int32Array : Float32Array)))
        return noDirectCommand;
      return writeList(listOpcode, args[0], transpose, values) ? undefined : noDirectCommand;
    },
  };
}
