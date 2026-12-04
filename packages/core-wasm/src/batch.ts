import type { DrawingSurface, RasterState, TextureBinding, VertexArrayHandle } from '@refral/core-api';
import { handle, lists, littleEndian, scalars } from './direct.js';
import type { DrawGeometry } from './render.js';

const capacity = 128 * 1024;
const baseNumericCommands = new Map([
  ['drawArrays', [21, 3]], ['drawElements', [22, 4]], ['clear', [23, 1]],
  ['viewport', [24, 4]], ['scissor', [25, 4]], ['enable', [26, 1]], ['disable', [27, 1]],
]);
const frontFaceOpcode = 28;
const uniform1fOpcode = 29;
const extendedNumericCommands = new Map(baseNumericCommands).set('frontFace', [frontFaceOpcode, 1]);

export const rasterReference = 1;
export const geometryReference = 2;
export const textureReference = 4;

export interface BatchDrawReferences {
  supported: number;
  raster?: RasterState;
  geometry?: DrawGeometry;
  textures?: TextureBinding[];
}

export class Reader {
  private offset = 0;
  private limit: number;
  private readonly view: DataView;
  constructor(private readonly data: Uint8Array, framed = false) {
    this.limit = framed ? 0 : data.byteLength;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }
  // A drain has one Reader. A payload may not read into the next record.
  nextRecord(): number | undefined {
    this.finish();
    if (this.offset === this.data.byteLength) return undefined;
    this.limit = this.data.byteLength;
    const kind = this.u32();
    const size = this.u32();
    if (size > this.remaining) throw new Error('Invalid Rust batch record length.');
    this.limit = this.offset + size;
    return kind;
  }
  get remaining(): number {
    return this.limit - this.offset;
  }
  u32(): number {
    this.check(4);
    const value = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return value;
  }
  i32(): number {
    return this.u32() | 0;
  }
  f32(): number {
    this.check(4);
    const value = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return value;
  }
  u64(): number {
    const value = this.u32() + this.u32() * 0x1_0000_0000;
    if (!Number.isSafeInteger(value)) throw new Error('Unsafe Rust resource version.');
    return value;
  }
  skip(length: number): void {
    this.check(length);
    this.offset += length;
  }
  bytes(): Uint8Array {
    const length = this.u32();
    this.check(length);
    const value = this.data.subarray(this.offset, this.offset + length);
    this.offset += length;
    return value;
  }
  finish(): void {
    if (this.offset !== this.limit) throw new Error('Trailing Rust drawing reply bytes.');
  }
  private check(length: number): void {
    if (length > this.remaining) throw new Error('Truncated Rust drawing reply.');
  }
}

type Acknowledge = (accepted: boolean) => void;

export interface RustCommandBatchStats {
  commands: number;
  batches: number;
  inputBytes: number;
  outputBytes: number;
  bufferCopies: number;
  bufferBytes: number;
}

export function createCommandBatch(exports: WebAssembly.Exports,
  memory: (pointer: number, length: number) => Uint8Array,
  apply: (kind: number, reader: Reader, previous: BatchDrawReferences) => void, surface: DrawingSurface) {
  const version = exports.rf_batch_protocol_version;
  const open = exports.rf_batch_input_pointer;
  const run = exports.rf_batch_run;
  const output = exports.rf_batch_output_pointer;
  if (!littleEndian || typeof version !== 'function' || version() !== 1 ||
      typeof open !== 'function' || typeof run !== 'function' || typeof output !== 'function') return null;

  const compact = exports.rf_batch_run_compact;
  const supported = typeof compact === 'function' ? rasterReference | geometryReference | textureReference : 0;
  const runBatch = typeof compact === 'function'
    ? (length: number, width: number, height: number) => compact(length, width, height, supported)
    : run;

  const numericMax = exports.rf_batch_numeric_opcode_max;
  const scalarOpcode = exports.rf_batch_uniform1f_opcode;
  const narrowScalar = typeof scalarOpcode === 'function' && scalarOpcode() === uniform1fOpcode;
  const numericCommands = typeof numericMax === 'function' && numericMax() >= frontFaceOpcode
    ? extendedNumericCommands : baseNumericCommands;
  const pointer = open() as number;
  if (!pointer) return null;
  let bytes = memory(pointer, capacity);
  let view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const floatView = () => bytes.byteOffset % 4 === 0 ? new Float32Array(bytes.buffer, bytes.byteOffset, capacity / 4) : undefined;
  let floats = floatView();
  let cursor = 0;
  let width = surface.width;
  let height = surface.height;
  const pollResize = surface.bindResizeBarrier?.(replay);
  let pendingAcknowledgments: Acknowledge[] | undefined;
  const stats: RustCommandBatchStats = {
    commands: 0, batches: 0, inputBytes: 0, outputBytes: 0, bufferCopies: 0, bufferBytes: 0,
  };

  function drain(): void {
    if (!cursor) return;
    pollResize?.();
    replay();
  }

  function replay(): void {
    if (!cursor) return;
    const length = (runBatch as (length: number, width: number, height: number) => number)(cursor, width, height) >>> 0;
    stats.batches++;
    stats.inputBytes += cursor;
    cursor = 0;
    const acknowledgments = pendingAcknowledgments;
    pendingAcknowledgments = undefined;
    let acknowledged = 0;
    if (length === 0xffff_ffff) throw new Error('Rust rejected a command batch.');
    stats.outputBytes += length;
    if (length) {
      // Own one copy for the whole drain. Host-side consumers can use Wasm
      // exports while resolving the Buffer versions in these records.
      const reply = memory((output as () => number)(), length).slice();
      const reader = new Reader(reply, true);
      const previous: BatchDrawReferences = { supported };
      for (let kind; (kind = reader.nextRecord()) !== undefined;) {
        if (kind === 5) {
          const callback = acknowledgments?.[acknowledged++];
          if (!callback || reader.remaining !== 4) throw new Error('Invalid Rust VAO acknowledgment.');
          callback(reader.u32() === 1);
        } else {
          apply(kind, reader, previous);
        }
      }
    }
    if (acknowledged !== (acknowledgments?.length ?? 0)) throw new Error('Missing Rust VAO acknowledgment.');
  }

  function begin(length: number, opcode: number): number {
    if (cursor + length > capacity) drain();
    if (bytes.byteLength === 0) {
      bytes = memory(pointer, capacity);
      view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      floats = floatView();
    }
    view.setUint32(cursor, opcode, true);
    const start = cursor + 4;
    cursor += length;
    stats.commands++;
    return start;
  }

  function writeHandle(start: number, object: NonNullable<ReturnType<typeof handle>>): void {
    view.setUint32(start, object.contextId, true);
    view.setUint32(start + 4, object.slot, true);
    view.setUint32(start + 8, object.generation, true);
  }

  function writeNumbers(start: number, args: unknown[], first: number): void {
    for (let i = 0; i < 4; i++) view.setFloat64(start + 8 * i, (args[first + i] as number | undefined) ?? 0, true);
  }

  function scalarArgs(args: unknown[], first: number, count: number): boolean {
    if (args.length !== first + count) return false;
    for (let i = first; i < args.length; i++) if (typeof args[i] !== 'number') return false;
    return true;
  }

  return {
    stats,
    drain,
    discard() {
      cursor = 0;
      pendingAcknowledgments = undefined;
    },
    surface(nextWidth: number, nextHeight: number) {
      pollResize?.();
      if (width !== nextWidth || height !== nextHeight) {
        replay();
        width = nextWidth;
        height = nextHeight;
      }
    },
    bindVertexArray(value: VertexArrayHandle | null, acknowledgment: Acknowledge): boolean {
      const object = handle(value, 'vertex-array');
      if (!object) return false;
      writeHandle(begin(16, 19), object);
      (pendingAcknowledgments ??= []).push(acknowledgment);
      return true;
    },
    enqueue(operation: string, args: unknown[]): boolean {
      const numeric = numericCommands.get(operation);
      if (numeric) {
        if (!scalarArgs(args, 0, numeric[1]!)) return false;
        writeNumbers(begin(36, numeric[0]!), args, 0);
        return true;
      }
      if (operation === 'useProgram') {
        const object = handle(args[0], 'program');
        if (!object || args.length !== 1) return false;
        writeHandle(begin(16, 20), object);
        return true;
      }
      const scalar = scalars.get(operation);
      if (scalar !== undefined) {
        const object = handle(args[0], 'uniform-location');
        if (scalar === 0 && narrowScalar) {
          const value = args[1];
          if (!object || args.length !== 2 || typeof value !== 'number') return false;
          const start = begin(24, uniform1fOpcode);
          writeHandle(start, object);
          view.setFloat64(start + 12, value, true);
          return true;
        }
        if (!object || !scalarArgs(args, 1, scalar % 4 + 1)) return false;
        const start = begin(48, scalar);
        writeHandle(start, object);
        writeNumbers(start + 12, args, 1);
        return true;
      }
      const list = lists.get(operation);
      if (list === undefined) return false;
      const object = handle(args[0], 'uniform-location');
      const matrix = list >= 8;
      const integer = list >= 4 && list < 8;
      const transpose = matrix ? args[1] : false;
      const values = args[matrix ? 2 : 1];
      if (!object || typeof transpose !== 'boolean' || !(values instanceof (integer ? Int32Array : Float32Array))
        || values.byteLength + 24 > capacity) return false;
      const start = begin(24 + values.byteLength, 8 + list);
      writeHandle(start, object);
      view.setUint32(start + 12, Number(transpose), true);
      view.setUint32(start + 16, values.length, true);
      if (list === 2 && values.length === 3 && floats) floats.set(values, (start + 20) / 4);
      else bytes.set(new Uint8Array(values.buffer, values.byteOffset, values.byteLength), start + 20);
      return true;
    },
  };
}
