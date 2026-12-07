import type { DrawOperation, DrawingSurface, LinkedProgram, RasterState, TargetSnapshot, TextureBinding, VertexArrayHandle } from '@refral/core-api';
import { handle, lists, littleEndian, scalars } from './direct.js';
import type { DrawGeometry } from './render.js';

const capacity = 128 * 1024;
const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
const typedArrayBuffer = Object.getOwnPropertyDescriptor(typedArray, 'buffer')!.get!;
const typedArrayOffset = Object.getOwnPropertyDescriptor(typedArray, 'byteOffset')!.get!;
const fixedVectorWords = new WeakMap<Float32Array, Uint32Array>();
const baseNumericCommands = new Map([
  ['clear', [23, 1]],
  ['viewport', [24, 4]], ['scissor', [25, 4]], ['enable', [26, 1]], ['disable', [27, 1]],
]);
const frontFaceOpcode = 28;
const uniform1fOpcode = 29;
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
  const hasFrontFace = typeof numericMax === 'function' && numericMax() >= frontFaceOpcode;
  const numericCommands = hasFrontFace ? extendedNumericCommands : baseNumericCommands;
  const pointer = open() as number;
  if (!pointer) return null;
  let bytes = memory(pointer, capacity);
  let view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const floatView = () => bytes.byteOffset % 4 === 0 ? new Float32Array(bytes.buffer, bytes.byteOffset, capacity / 4) : undefined;
  let floats = floatView();
  const intView = () => floats && new Int32Array(floats.buffer, floats.byteOffset, floats.length);
  let ints = intView();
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
      view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      floats = floatView();
      ints = intView();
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

  function writeNumeric(opcode: number, x: number, y = 0, z = 0, w = 0): boolean {
    const start = begin(36, opcode);
    view.setFloat64(start, x, true);
    view.setFloat64(start + 8, y, true);
    view.setFloat64(start + 16, z, true);
    view.setFloat64(start + 24, w, true);
    return true;
  }

  function writeState(state: typeof activeTextureState, x: number, y?: number, z?: number, w?: number): boolean {
    if (!hasState) return false;
    const start = begin(state.length, state.opcode);
    view.setUint32(start, x, true);
    if (y !== undefined) view.setUint32(start + 4, y, true);
    if (z !== undefined) view.setUint32(start + 8, z, true);
    if (w !== undefined) view.setUint32(start + 12, w, true);
    return true;
  }

  function writeScalar(opcode: number, location: unknown, x: number, y = 0, z = 0): boolean {
    const object = handle(location, 'uniform-location');
    if (!object) return false;
    const start = begin(48, opcode);
    writeHandle(start, object);
    view.setFloat64(start + 12, x, true);
    view.setFloat64(start + 20, y, true);
    view.setFloat64(start + 28, z, true);
    view.setFloat64(start + 36, 0, true);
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
    view.setUint32(start, target, true);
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
        view.setFloat64(start, value as number, true);
        start += 8;
      } else {
        view.setUint32(start, kind === 'b' ? Number(value) : value as number, true);
        start += 4;
      }
    }
    return true;
  }

  function writeUniform1f(location: unknown, x: number): boolean {
    const object = handle(location, 'uniform-location');
    if (!object) return false;
    const start = narrowScalar ? begin(24, uniform1fOpcode) : begin(48, 0);
    writeHandle(start, object);
    view.setFloat64(start + 12, x, true);
    if (!narrowScalar) {
      view.setFloat64(start + 20, 0, true);
      view.setFloat64(start + 28, 0, true);
      view.setFloat64(start + 36, 0, true);
    }
    return true;
  }

  function uniform1f(args: unknown[]): boolean {
    return narrowScalar && args.length === 2 && typeof args[1] === 'number' && writeUniform1f(args[0], args[1]);
  }

  function writeFixedFloatVector(location: unknown, values: Float32Array, width: 3 | 4): boolean {
    let words = fixedVectorWords.get(values);
    if (!words) {
      words = new Uint32Array(typedArrayBuffer.call(values) as ArrayBufferLike,
        typedArrayOffset.call(values) as number, width);
      fixedVectorWords.set(values, words);
    }
    // Reserve only after consumption. begin() can drain, reenter JS and grow Wasm memory.
    // Read the original words, including noncanonical NaNs, without converting to JS floats.
    const x = words[0]!, y = words[1]!, z = words[2]!, w = width === 4 ? words[3]! : 0;
    const object = handle(location, 'uniform-location');
    if (!object) return false;
    const start = begin(24 + width * 4, width === 3 ? 10 : 11);
    writeHandle(start, object);
    view.setUint32(start + 12, 0, true);
    view.setUint32(start + 16, width, true);
    view.setUint32(start + 20, x, true);
    view.setUint32(start + 24, y, true);
    view.setUint32(start + 28, z, true);
    if (width === 4) view.setUint32(start + 32, w, true);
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
    const start = begin(36, 21);
    view.setFloat64(start, mode, true);
    view.setFloat64(start + 8, first, true);
    view.setFloat64(start + 16, count, true);
    view.setFloat64(start + 24, 0, true);
    return true;
  }

  function drawArrays(args: unknown[]): boolean {
    const mode = args[0], first = args[1], count = args[2];
    return args.length === 3 && typeof mode === 'number' && typeof first === 'number' && typeof count === 'number'
      && writeDrawArrays(mode, first, count);
  }

  function writeDrawElements(mode: number, count: number, type: number, offset: number): boolean {
    const start = begin(36, 22);
    view.setFloat64(start, mode, true);
    view.setFloat64(start + 8, count, true);
    view.setFloat64(start + 16, type, true);
    view.setFloat64(start + 24, offset, true);
    return true;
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
    // Matrices can still reference caller storage. A full arena drains and
    // may run JavaScript before returning the writable command region.
    if (list >= 8 && cursor + 24 + values.byteLength > capacity) {
      values = new Float32Array(values);
    }
    const start = begin(24 + values.byteLength, 8 + list);
    writeHandle(start, object);
    view.setUint32(start + 12, Number(transpose), true);
    view.setUint32(start + 16, values.length, true);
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
        if (scalar === 0 && narrowScalar) return uniform1f(args);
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
