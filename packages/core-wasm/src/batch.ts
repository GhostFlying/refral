import type { DrawOperation, DrawingSurface, LinkedProgram, RasterState, TargetSnapshot, TextureBinding, VertexArrayHandle } from '@refral/core-api';
import { handle, lists, littleEndian, scalars } from './direct.js';
import type { DrawGeometry } from './render.js';

const capacity = 128 * 1024;
const baseNumericCommands = new Map([
  ['clear', [23, 1]],
  ['viewport', [24, 4]], ['scissor', [25, 4]], ['enable', [26, 1]], ['disable', [27, 1]],
]);
const frontFaceOpcode = 28;
const uniform1fOpcode = 29;
const uniform1fLocalOpcode = 64;
const extendedNumericCommands = new Map(baseNumericCommands).set('frontFace', [frontFaceOpcode, 1]);
const bindBufferOpcode = 30;
const bindTextureOpcode = 31;
const bindFramebufferOpcode = 32;
// Opcodes 33 onward, in wire order. u/i/b are u32/i32/Boolean words; d is f64.
const stateCommands = new Map([
  ['enableVertexAttribArray', 'u'], ['disableVertexAttribArray', 'u'], ['vertexAttribPointer', 'uiubid'],
  ['activeTexture', 'u'], ['colorMask', 'bbbb'], ['depthMask', 'b'], ['depthFunc', 'u'],
  ['blendFunc', 'uu'], ['blendFuncSeparate', 'uuuu'], ['blendEquation', 'u'], ['blendEquationSeparate', 'uu'],
  ['cullFace', 'u'], ['clearColor', 'dddd'], ['clearDepth', 'd'], ['clearStencil', 'i'], ['blendColor', 'dddd'],
  ['polygonOffset', 'dd'], ['stencilFunc', 'uiu'], ['stencilFuncSeparate', 'uuiu'], ['stencilMask', 'u'],
  ['stencilMaskSeparate', 'uu'], ['stencilOp', 'uuu'], ['stencilOpSeparate', 'uuuu'], ['depthRange', 'dd'],
].map(([operation, signature], index) => [operation!, {
  opcode: 33 + index, signature: signature!,
  length: Array.from(signature!).reduce((size, kind) => size + (kind === 'd' ? 8 : 4), 4),
}]));

function isU32(value: unknown): value is number {
  return typeof value === 'number' && value === (value >>> 0);
}

// Typed call sites use the same wire descriptors as generic enqueue.
const activeTextureState = stateCommands.get('activeTexture')!;
const colorMaskState = stateCommands.get('colorMask')!;
const depthMaskState = stateCommands.get('depthMask')!;
const depthFuncState = stateCommands.get('depthFunc')!;
const blendFuncState = stateCommands.get('blendFunc')!;
const cullFaceState = stateCommands.get('cullFace')!;

export const rasterReference = 1;
export const geometryReference = 2;
export const textureReference = 4;
export const compactFragmentUniforms = 1 << 3;
export const drawReferenceMask = rasterReference | geometryReference | textureReference | compactFragmentUniforms;
export const validatedDrawRuns = 1 << 4;
export const validatedRangeRepeats = 1 << 5;
const maxRunRows = 4096;
const maxRunPayload = 8 * 1024 * 1024;

export interface BatchDrawReferences {
  supported: number;
  raster?: RasterState;
  geometry?: DrawGeometry;
  textures?: TextureBinding[];
  fragmentUniforms?: Uint8Array | undefined;
  fragmentToken?: object;
  executable?: { id: number; epoch: number; program: LinkedProgram };
  defaultTarget?: TargetSnapshot;
  rangeAnchor?: DrawOperation | undefined;
  rangeVertex?: Uint8Array | undefined;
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
  skipBytes(): void {
    this.skip(this.u32());
  }
  bytes(): Uint8Array {
    return this.take(this.u32());
  }
  take(length: number): Uint8Array {
    this.check(length);
    const value = new Uint8Array(this.data.buffer, this.data.byteOffset + this.offset, length);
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

/** Validate the entire outer frame before decoding or issuing the template. */
export function drawRunFrame(reader: Reader) {
  if (reader.remaining > maxRunPayload) throw new Error('Oversize Rust draw run.');
  const template = new Reader(reader.bytes());
  const extraCount = reader.u32();
  const stride = reader.u32();
  if (!extraCount || extraCount >= maxRunRows || !stride || stride % 4 ||
      extraCount > Math.floor(maxRunPayload / stride) || reader.remaining !== extraCount * stride)
    throw new Error('Invalid Rust draw run row count or stride.');
  const extraRows = reader.take(reader.remaining);
  reader.finish();
  return { template, extraCount, stride, extraRows };
}

export function resetDrawReferences(previous: BatchDrawReferences): void {
  previous.raster = previous.geometry = previous.textures = previous.fragmentUniforms =
    previous.fragmentToken = previous.executable = previous.defaultTarget = undefined;
  previous.rangeAnchor = previous.rangeVertex = undefined;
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
  apply: (kind: number, reader: Reader, previous: BatchDrawReferences) => void,
  surface: DrawingSurface, contextId: number) {
  const version = exports.rf_batch_protocol_version;
  const open = exports.rf_batch_input_pointer;
  const run = exports.rf_batch_run;
  const output = exports.rf_batch_output_pointer;
  if (!littleEndian || typeof version !== 'function' || version() !== 1 ||
      typeof open !== 'function' || typeof run !== 'function' || typeof output !== 'function') return null;

  const compact = exports.rf_batch_run_compact;
  const stateVersion = exports.rf_batch_state_opcodes;
  const stateRun = exports.rf_batch_run_state;
  const stateFinish = exports.rf_batch_finish_state_reply;
  const hasState = typeof stateVersion === 'function' && stateVersion() === 1 &&
    typeof stateRun === 'function' && typeof stateFinish === 'function';
  const optional = exports.rf_batch_optional_capabilities;
  const runSupport = hasState && typeof optional === 'function' ? optional() & (validatedDrawRuns | validatedRangeRepeats) : 0;
  const supported = hasState || typeof compact === 'function' ? drawReferenceMask | runSupport : 0;
  const runBatch = hasState ? stateRun : typeof compact === 'function' ? compact : run;
  const finish = hasState ? stateFinish : undefined;

  const numericMax = exports.rf_batch_numeric_opcode_max;
  const scalarOpcode = exports.rf_batch_uniform1f_opcode;
  const narrowScalar = typeof scalarOpcode === 'function' && scalarOpcode() === uniform1fOpcode;
  const localOpcode = exports.rf_batch_uniform1f_local_opcode;
  const localScalar = typeof localOpcode === 'function' && localOpcode() === uniform1fLocalOpcode;
  const hasFrontFace = typeof numericMax === 'function' && numericMax() >= frontFaceOpcode;
  const numericCommands = hasFrontFace ? extendedNumericCommands : baseNumericCommands;
  const pointer = open() as number;
  if (!pointer) return null;
  let bytes = memory(pointer, capacity);
  let words: Uint32Array | undefined;
  let ints: Int32Array | undefined;
  let floats: Float32Array | undefined;
  let doubles: Float64Array | undefined;
  let unaligned: DataView | undefined;
  let doubleOffset: number;
  const scratch = new Float64Array(4);
  const doubleWords = new Uint32Array(scratch.buffer);
  function bindViews(): void {
    const { buffer, byteOffset } = bytes;
    doubleOffset = byteOffset % 8;
    // Current Rust aligns the slab. Accept legacy allocations even when
    // their allocator provided only byte alignment.
    if (byteOffset % 4) {
      unaligned = new DataView(buffer, byteOffset, capacity);
      words = ints = floats = doubles = undefined;
    } else {
      unaligned = undefined;
      words = new Uint32Array(buffer, byteOffset, capacity / 4);
      ints = new Int32Array(buffer, byteOffset, capacity / 4);
      floats = new Float32Array(buffer, byteOffset, capacity / 4);
      doubles = new Float64Array(buffer, byteOffset - doubleOffset, capacity / 8);
    }
  }
  bindViews();

  function u32(at: number, value: number): void {
    if (words) words[at >>> 2] = value;
    else unaligned!.setUint32(at, value, true);
  }

  function f64(at: number, value: number): void {
    if (!words) {
      unaligned!.setFloat64(at, value, true);
    } else if ((at + doubleOffset) % 8 === 0) {
      doubles![(at + doubleOffset) >>> 3] = value;
    } else {
      // V1 records are word-aligned, so some doubles straddle two
      // aligned entries. Keep their original IEEE words and framing.
      scratch[0] = value;
      words[at >>> 2] = doubleWords[0]!;
      words[(at >>> 2) + 1] = doubleWords[1]!;
    }
  }
  let cursor = 0;
  let { width, height } = surface;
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
    try {
      const length = (runBatch as (length: number, width: number, height: number, supported: number) => number)
        (cursor, width, height, supported) >>> 0;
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
        const consume = () => {
          for (let kind; (kind = reader.nextRecord()) !== undefined;) {
            if (kind === 5) {
              previous.rangeAnchor = previous.rangeVertex = undefined;
              const callback = acknowledgments?.[acknowledged++];
              if (!callback || reader.remaining !== 4) throw new Error('Invalid Rust VAO acknowledgment.');
              callback(reader.u32() === 1);
            } else {
              apply(kind, reader, previous);
            }
          }
        };
        if (surface.runBatchReplay) surface.runBatchReplay(consume);
        else consume();
      }
      if (acknowledged !== (acknowledgments?.length ?? 0)) throw new Error('Missing Rust VAO acknowledgment.');
    } finally {
      finish?.();
    }
  }

  function begin(length: number, opcode: number): number {
    while (cursor + length > capacity) drain();
    if (bytes.byteLength === 0) {
      bytes = memory(pointer, capacity);
      bindViews();
    }
    u32(cursor, opcode);
    const start = cursor + 4;
    cursor += length;
    stats.commands++;
    return start;
  }

  function writeHandle(start: number, object: NonNullable<ReturnType<typeof handle>>): void {
    u32(start, object.contextId);
    u32(start + 4, object.slot);
    u32(start + 8, object.generation);
  }

  function writeFourDoubles(start: number, x: number, y: number, z: number, w: number): void {
    if (!words) {
      unaligned!.setFloat64(start, x, true);
      unaligned!.setFloat64(start + 8, y, true);
      unaligned!.setFloat64(start + 16, z, true);
      unaligned!.setFloat64(start + 24, w, true);
    } else if ((start + doubleOffset) % 8 === 0) {
      const i = (start + doubleOffset) >>> 3, f = doubles!;
      f[i] = x; f[i + 1] = y; f[i + 2] = z; f[i + 3] = w;
    } else {
      scratch[0] = x; scratch[1] = y; scratch[2] = z; scratch[3] = w;
      words.set(doubleWords, start >>> 2);
    }
  }

  function writeNumbers(start: number, args: unknown[], first: number): void {
    writeFourDoubles(start, args[first] as number, (args[first + 1] as number | undefined) ?? 0,
      (args[first + 2] as number | undefined) ?? 0, (args[first + 3] as number | undefined) ?? 0);
  }

  function writeNumeric(opcode: number, x: number, y: number = 0, z: number = 0, w: number = 0): boolean {
    writeFourDoubles(begin(36, opcode), x, y, z, w);
    return true;
  }

  function writeState(state: typeof activeTextureState, x: number, y?: number, z?: number, w?: number): boolean {
    if (!hasState) return false;
    const start = begin(state.length, state.opcode);
    u32(start, x);
    if (y !== undefined) u32(start + 4, y);
    if (z !== undefined) u32(start + 8, z);
    if (w !== undefined) u32(start + 12, w);
    return true;
  }

  function writeScalar(opcode: number, location: unknown, x: number, y = 0, z = 0): boolean {
    const object = handle(location, 'uniform-location');
    if (!object) return false;
    const start = begin(48, opcode);
    writeHandle(start, object);
    writeFourDoubles(start + 12, x, y, z, 0);
    return true;
  }

  function scalarArgs(args: unknown[], first: number, count: number): boolean {
    if (args.length !== first + count) return false;
    for (let i = first; i < args.length; i++) if (typeof args[i] !== 'number') return false;
    return true;
  }

  function bindState(opcode: number, kind: 'buffer' | 'texture' | 'framebuffer',
    target: unknown, value: unknown): boolean {
    if (!isU32(target)) return false;
    const object = handle(value, kind);
    // The opcode identifies the kind. Foreign or malformed inputs use the
    // immediate path, including its original error and validation order.
    if (!object || (value !== null && (object.contextId !== contextId || !object.slot || !object.generation))) return false;
    const start = begin(20, opcode);
    u32(start, target);
    writeHandle(start + 4, object);
    return true;
  }

  function enqueueState(operation: string, args: unknown[]): boolean {
    if (operation === 'bindTexture' || operation === 'bindFramebuffer') {
      return args.length === 2 && (operation === 'bindTexture'
        ? bindState(bindTextureOpcode, 'texture', args[0], args[1])
        : bindState(bindFramebufferOpcode, 'framebuffer', args[0], args[1]));
    }
    const state = stateCommands.get(operation);
    if (!state || args.length !== state.signature.length) return false;
    for (let index = 0; index < args.length; index++) {
      const value = args[index];
      const kind = state.signature[index];
      if (kind === 'b' ? typeof value !== 'boolean' :
          kind === 'u' ? !isU32(value) :
          typeof value !== 'number' || (kind === 'i' && value !== (value | 0))) return false;
    }
    let start = begin(state.length, state.opcode);
    for (let index = 0; index < args.length; index++) {
      const value = args[index];
      const kind = state.signature[index];
      if (kind === 'd') {
        f64(start, value as number);
        start += 8;
      } else {
        if (kind === 'i' && ints) ints[start >>> 2] = value as number;
        else u32(start, kind === 'b' ? Number(value) : value as number);
        start += 4;
      }
    }
    return true;
  }

  function writeUniform1f(location: unknown, x: number): boolean {
    const object = handle(location, 'uniform-location');
    if (!object) return false;
    if (localScalar && (location === null || (object.contextId === contextId && object.slot && object.generation))) {
      const start = begin(16, uniform1fLocalOpcode);
      u32(start, object.slot);
      u32(start + 4, object.generation);
      if (floats) floats[(start + 8) >>> 2] = x;
      else unaligned!.setFloat32(start + 8, x, true);
    } else if (narrowScalar) {
      const start = begin(24, uniform1fOpcode);
      writeHandle(start, object);
      f64(start + 12, x);
    } else {
      return writeScalar(0, location, x);
    }
    return true;
  }

  function uniform1f(args: unknown[]): boolean {
    return (localScalar || narrowScalar) && args.length === 2 &&
      typeof args[1] === 'number' && writeUniform1f(args[0], args[1]);
  }

  function writeFixedFloatVector(location: unknown, values: Float32Array, width: 3 | 4): boolean {
    const object = handle(location, 'uniform-location');
    if (!object) return false;
    const length = 24 + width * 4;
    // The ordinary path consumes the typed words directly. Take a private
    // copy only if capacity can replay JS and detach/mutate the source.
    if (cursor + length > capacity) values = new Float32Array(values);
    const start = begin(length, width === 3 ? 10 : 11);
    writeHandle(start, object);
    u32(start + 12, 0);
    u32(start + 16, width);
    // Same-kind set preserves even noncanonical NaN payloads.
    if (floats) floats.set(values, (start + 20) >>> 2);
    else bytes.set(new Uint8Array(values.buffer, values.byteOffset, width * 4), start + 20);
    return true;
  }

  const writeUniform3fv = (location: unknown, values: Float32Array) => writeFixedFloatVector(location, values, 3);

  function uniform3fv(args: unknown[]): boolean {
    const values = args[1];
    if (args.length !== 2 || !(values instanceof Float32Array)
      || values.length !== 3 || values.byteLength !== 12) return enqueueList(2, args);
    return writeUniform3fv(args[0], values);
  }

  function writeDrawArrays(mode: number, first: number, count: number): boolean {
    return writeNumeric(21, mode, first, count);
  }

  function drawArrays(args: unknown[]): boolean {
    const mode = args[0], first = args[1], count = args[2];
    return args.length === 3 && typeof mode === 'number' && typeof first === 'number' && typeof count === 'number'
      && writeDrawArrays(mode, first, count);
  }

  function writeDrawElements(mode: number, count: number, type: number, offset: number): boolean {
    return writeNumeric(22, mode, count, type, offset);
  }

  function drawElements(args: unknown[]): boolean {
    const mode = args[0], count = args[1], type = args[2], offset = args[3];
    return args.length === 4 && typeof mode === 'number' && typeof count === 'number'
      && typeof type === 'number' && typeof offset === 'number' && writeDrawElements(mode, count, type, offset);
  }

  function enqueueList(list: number, args: unknown[]): boolean {
    const matrix = list >= 8;
    const integer = list >= 4 && list < 8;
    const transpose = matrix ? args[1] : false;
    const values = args[matrix ? 2 : 1];
    if (typeof transpose !== 'boolean' || !(values instanceof (integer ? Int32Array : Float32Array))) return false;
    return writeList(list, args[0], transpose, values);
  }

  function writeList(list: number, location: unknown, transpose: boolean, values: Float32Array | Int32Array): boolean {
    const object = handle(location, 'uniform-location');
    if (!object || values.byteLength + 24 > capacity) return false;
    const integer = list >= 4 && list < 8;
    // A full arena may run JavaScript before the writable region is ready.
    if (cursor + 24 + values.byteLength > capacity) {
      values = integer ? new Int32Array(values) : new Float32Array(values);
    }
    const start = begin(24 + values.byteLength, 8 + list);
    writeHandle(start, object);
    u32(start + 12, Number(transpose));
    u32(start + 16, values.length);
    if (integer && ints) ints.set(values, (start + 20) / 4);
    else if (!integer && floats) floats.set(values, (start + 20) / 4);
    else bytes.set(new Uint8Array(values.buffer, values.byteOffset, values.byteLength), start + 20);
    return true;
  }

  return {
    stats,
    drain,
    uniform1f,
    uniform3fv,
    writeUniform1f,
    writeUniform3fv,
    writeUniform4fvFixed: (location: unknown, values: Float32Array) => writeFixedFloatVector(location, values, 4),
    writeUniform1i: (location: unknown, x: number) => writeScalar(4, location, x),
    writeUniform3f: (location: unknown, x: number, y: number, z: number) => writeScalar(2, location, x, y, z),
    writeUniform3fvList: (location: unknown, values: Float32Array) => writeList(2, location, false, values),
    writeUniform4fv: (location: unknown, values: Float32Array) => writeList(3, location, false, values),
    writeUniformMatrix3fv: (location: unknown, transpose: boolean, values: Float32Array) => writeList(9, location, transpose, values),
    writeUniformMatrix4fv: (location: unknown, transpose: boolean, values: Float32Array) => writeList(10, location, transpose, values),
    writeDrawArrays,
    writeDrawElements,
    uniform4fv: (args: unknown[]) => enqueueList(3, args),
    uniformMatrix3fv: (args: unknown[]) => enqueueList(9, args),
    uniformMatrix4fv: (args: unknown[]) => enqueueList(10, args),
    drawArrays,
    drawElements,
    discard() {
      cursor = 0;
      pendingAcknowledgments = undefined;
    },
    surface() {
      const dimensions = surface.readSize?.();
      const nextWidth = (dimensions ?? surface).width;
      const nextHeight = (dimensions ?? surface).height;
      if (!dimensions) pollResize?.();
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
    bindBuffer(target: number, value: unknown): boolean {
      return hasState && bindState(bindBufferOpcode, 'buffer', target, value);
    },
    bindTexture(target: number, value: unknown): boolean {
      return hasState && bindState(bindTextureOpcode, 'texture', target, value);
    },
    useProgram(value: unknown): boolean {
      const object = handle(value, 'program');
      if (!object) return false;
      writeHandle(begin(16, 20), object);
      return true;
    },
    clear: (mask: number) => writeNumeric(23, mask),
    viewport: (x: number, y: number, width: number, height: number) => writeNumeric(24, x, y, width, height),
    scissor: (x: number, y: number, width: number, height: number) => writeNumeric(25, x, y, width, height),
    enable: (capability: number) => writeNumeric(26, capability),
    disable: (capability: number) => writeNumeric(27, capability),
    frontFace: (mode: number) => hasFrontFace && writeNumeric(frontFaceOpcode, mode),
    activeTexture: (unit: number) => writeState(activeTextureState, unit),
    colorMask: (r: boolean, g: boolean, b: boolean, a: boolean) => writeState(colorMaskState, +r, +g, +b, +a),
    depthMask: (enabled: boolean) => writeState(depthMaskState, +enabled),
    depthFunc: (func: number) => writeState(depthFuncState, func),
    blendFunc: (src: number, dst: number) => writeState(blendFuncState, src, dst),
    cullFace: (mode: number) => writeState(cullFaceState, mode),
    enqueue(operation: string, args: unknown[]): boolean {
      if (operation === 'drawArrays') return drawArrays(args);
      if (operation === 'drawElements') return drawElements(args);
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
        if (scalar === 0 && (localScalar || narrowScalar)) return uniform1f(args);
        const object = handle(args[0], 'uniform-location');
        if (!object || !scalarArgs(args, 1, scalar % 4 + 1)) return false;
        const start = begin(48, scalar);
        writeHandle(start, object);
        writeNumbers(start + 12, args, 1);
        return true;
      }
      const list = lists.get(operation);
      if (list === undefined) return hasState && enqueueState(operation, args);
      return list === 2 ? uniform3fv(args) : enqueueList(list, args);
    },
  };
}
