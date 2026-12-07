import type { LogicalHandle } from '@refral/core-api';

// Private native ABI 8. Sizes are bytes, including opcode and tail padding.
// All records begin on an 8-byte boundary. Keep in sync with crates/native/src/batch.rs.
export const enum BatchOp {
  Uniform1f = 1, Uniform1i, Uniform3f, Uniform3fv, Uniform4fv, Matrix3fv, Matrix4fv,
  DrawArrays, DrawElements, BindBuffer, BindTexture, BindVertexArray, UseProgram,
  ActiveTexture, Enable, Disable, DepthMask, ColorMask, DepthFunc, BlendFunc,
  CullFace, FrontFace, Viewport, Scissor, Clear,
  VertexAttribPointer, EnableVertexAttribArray, DisableVertexAttribArray, BindFramebuffer,
  BlendEquation, BlendFuncSeparate, BlendEquationSeparate, ClearColor, ClearDepth, ClearStencil,
  StencilMask, PolygonOffset, DepthRange, BlendColor, Uniform1fLocal,
}
const recordBytes = [0, 24, 24, 40, 32, 32, 56, 88, 16, 24, 24, 24, 24, 16,
  8, 8, 8, 8, 8, 8, 16, 8, 8, 24, 24, 8,
  32, 8, 8, 24, 8, 24, 16, 24, 8, 8, 8, 16, 16, 24, 16] as const;
const capacity = 128 * 1024;
const littleEndian = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1;
const typedArrayLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Float32Array.prototype), 'length')!.get!;
const copyFloats = Function.prototype.call.bind(Float32Array.prototype.set) as
  (destination: Float32Array, source: Float32Array, offset: number) => void;

type VectorOp = BatchOp.Uniform3fv | BatchOp.Uniform4fv | BatchOp.Matrix3fv | BatchOp.Matrix4fv;
type Acknowledge = (accepted: boolean) => void;
interface BatchBinding {
  setBatchBuffer(buffer: ArrayBuffer): void;
  drainBatch(byteLength: number): void;
}

export function createNativeBatch(native: BatchBinding, contextId: number, release: () => void, audit = false, byteCapacity = capacity) {
  if (!littleEndian || byteCapacity < 88 || byteCapacity % 8)
    throw new RangeError('Native batching requires little-endian storage and an aligned command slab.');
  const buffer = new ArrayBuffer(byteCapacity);
  const u32 = new Uint32Array(buffer);
  const i32 = new Int32Array(buffer);
  const f32 = new Float32Array(buffer);
  const f64 = new Float64Array(buffer);
  native.setBatchBuffer(buffer);
  const words = u32.length;
  const acknowledgements: Acknowledge[] = [];
  const ackWords: number[] = [];
  let cursor = 0, releaseAfterDrain = false;
  const stats = { batch_commands: 0, batch_drains: 0, batch_bytes: 0, batch_fallbacks: 0 };

  function drain(): void {
    if (!cursor) return;
    const used = cursor;
    const releases = releaseAfterDrain;
    // Native never reenters JS. Reset before calling it so a failed drain is
    // never replayed, including one that consumed only a prefix.
    cursor = 0;
    releaseAfterDrain = false;
    if (audit) {
      stats.batch_drains++;
      stats.batch_bytes += used * 4;
      for (let i = 0; i < used; i += recordBytes[u32[i]! as BatchOp] / 4) stats.batch_commands++;
    }
    try {
      native.drainBatch(used * 4);
    } finally {
      // Only accepted binds replace the facade's retained wrapper. In-place
      // replies start at zero, including commands skipped after failure.
      for (let i = 0; i < acknowledgements.length; i++)
        acknowledgements[i]!(u32[ackWords[i]!] === 1);
      acknowledgements.length = ackWords.length = 0;
    }
    if (releases) release();
  }

  function begin(op: BatchOp, size: number): number {
    if (cursor + size > words) drain();
    const i = cursor;
    cursor += size;
    u32[i] = op;
    return i;
  }

  function handle(i: number, object: LogicalHandle | null): void {
    u32[i + 1] = object?.contextId ?? 0;
    u32[i + 2] = object?.slot ?? 0;
    u32[i + 3] = object?.generation ?? 0;
  }

  function fixedVector(op: BatchOp.Uniform3fv | BatchOp.Uniform4fv, location: LogicalHandle | null,
    value: Float32Array): void {
    // Snapshot before begin(), which may drain and acknowledge earlier work.
    const x = value[0]!, y = value[1]!, z = value[2]!;
    const w = op === BatchOp.Uniform4fv ? value[3]! : 0;
    const i = begin(op, 8);
    handle(i, location);
    f32[i + 4] = x;
    f32[i + 5] = y;
    f32[i + 6] = z;
    f32[i + 7] = w;
  }

  return {
    drain,
    stats: () => ({ ...stats }),
    // Only called with facade-normalized arguments. GL scalars passed here
    // as f32 have already undergone WebIDL float conversion.
    state(operation: string, args: readonly unknown[]): boolean {
      const n = args as readonly number[];
      let op: BatchOp, i: number;
      switch (operation) {
        case 'vertexAttribPointer':
          i = begin(BatchOp.VertexAttribPointer, 8);
          u32[i + 1] = n[0]!;
          i32[i + 2] = n[1]!;
          u32[i + 3] = n[2]!;
          u32[i + 4] = +(args[3] as boolean);
          i32[i + 5] = n[4]!;
          f64[(i + 6) >>> 1] = n[5]!;
          return true;
        case 'bindFramebuffer':
          i = begin(BatchOp.BindFramebuffer, 6);
          handle(i, args[1] as LogicalHandle | null);
          u32[i + 4] = n[0]!;
          return true;
        case 'enableVertexAttribArray': op = BatchOp.EnableVertexAttribArray; break;
        case 'disableVertexAttribArray': op = BatchOp.DisableVertexAttribArray; break;
        case 'blendEquation': op = BatchOp.BlendEquation; break;
        case 'stencilMask': op = BatchOp.StencilMask; break;
        case 'clearStencil':
          i32[begin(BatchOp.ClearStencil, 2) + 1] = n[0]!;
          return true;
        case 'clearDepth':
          f32[begin(BatchOp.ClearDepth, 2) + 1] = n[0]!;
          return true;
        case 'blendEquationSeparate':
          i = begin(BatchOp.BlendEquationSeparate, 4);
          u32[i + 1] = n[0]!;
          u32[i + 2] = n[1]!;
          return true;
        case 'blendFuncSeparate':
          i = begin(BatchOp.BlendFuncSeparate, 6);
          for (let j = 0; j < 4; ++j) u32[i + 1 + j] = n[j]!;
          return true;
        case 'polygonOffset':
        case 'depthRange':
          i = begin(operation === 'polygonOffset' ? BatchOp.PolygonOffset : BatchOp.DepthRange, 4);
          f32[i + 1] = n[0]!;
          f32[i + 2] = n[1]!;
          return true;
        case 'clearColor':
        case 'blendColor':
          i = begin(operation === 'clearColor' ? BatchOp.ClearColor : BatchOp.BlendColor, 6);
          for (let j = 0; j < 4; ++j) f32[i + 1 + j] = n[j]!;
          return true;
        default: return false;
      }
      u32[begin(op, 2) + 1] = n[0]!;
      return true;
    },
    fallback() {
      if (audit) stats.batch_fallbacks++;
      drain();
    },
    uniform1f(location: LogicalHandle | null, value: number) {
      if (!location || (location.contextId === contextId && (location.slot | location.generation) !== 0)) {
        const i = begin(BatchOp.Uniform1fLocal, 4);
        u32[i + 1] = location?.slot ?? 0;
        u32[i + 2] = location?.generation ?? 0;
        f32[i + 3] = value;
      } else {
        // Keep the full owner on the FIFO so Rust rejects foreign handles in order.
        const i = begin(BatchOp.Uniform1f, 6);
        handle(i, location);
        f64[(i + 4) >>> 1] = value;
      }
    },
    uniform1i(location: LogicalHandle | null, value: number) {
      const i = begin(BatchOp.Uniform1i, 6);
      handle(i, location);
      i32[i + 4] = value;
    },
    uniform3f(location: LogicalHandle | null, x: number, y: number, z: number) {
      const i = begin(BatchOp.Uniform3f, 10);
      handle(i, location);
      const p = (i + 4) >>> 1;
      f64[p] = x;
      f64[p + 1] = y;
      f64[p + 2] = z;
    },
    fixedVector,
    vector(op: VectorOp, location: LogicalHandle | null, value: Float32Array, transpose = false): boolean {
      const size = op === BatchOp.Uniform3fv ? 3 : op === BatchOp.Uniform4fv ? 4 : op === BatchOp.Matrix3fv ? 9 : 16;
      if (typedArrayLength.call(value) !== size) return false;
      if (op === BatchOp.Uniform3fv || op === BatchOp.Uniform4fv) {
        fixedVector(op, location, value);
      } else {
        // A capacity drain can run acknowledgements. Borrow matrix storage
        // only when it can be copied into the slab without that boundary.
        if (cursor + recordBytes[op] / 4 > words) value = new Float32Array(value);
        const i = begin(op, recordBytes[op] / 4);
        handle(i, location);
        u32[i + 4] = +transpose;
        copyFloats(f32, value, i + 5);
      }
      return true;
    },
    drawArrays(mode: number, first: number, count: number) {
      const i = begin(BatchOp.DrawArrays, 4);
      u32[i + 1] = mode;
      i32[i + 2] = first;
      i32[i + 3] = count;
    },
    drawElements(mode: number, count: number, type: number, offset: number) {
      const i = begin(BatchOp.DrawElements, 6);
      u32[i + 1] = mode;
      i32[i + 2] = count;
      u32[i + 3] = type;
      f64[(i + 4) >>> 1] = offset;
    },
    bind(op: BatchOp.BindBuffer | BatchOp.BindTexture, target: number, object: LogicalHandle | null) {
      const i = begin(op, 6);
      handle(i, object);
      u32[i + 4] = target;
    },
    bindVertexArray(object: LogicalHandle | null, acknowledge: Acknowledge) {
      const i = begin(BatchOp.BindVertexArray, 6);
      handle(i, object);
      u32[i + 4] = 0;
      ackWords.push(i + 4);
      acknowledgements.push(acknowledge);
    },
    useProgram(program: LogicalHandle | null) {
      handle(begin(BatchOp.UseProgram, 4), program);
      releaseAfterDrain = true;
    },
    word(op: BatchOp.ActiveTexture | BatchOp.Enable | BatchOp.Disable | BatchOp.DepthMask |
      BatchOp.ColorMask | BatchOp.DepthFunc | BatchOp.CullFace | BatchOp.FrontFace | BatchOp.Clear, value: number) {
      u32[begin(op, 2) + 1] = value;
    },
    blendFunc(source: number, destination: number) {
      const i = begin(BatchOp.BlendFunc, 4);
      u32[i + 1] = source;
      u32[i + 2] = destination;
    },
    rect(op: BatchOp.Viewport | BatchOp.Scissor, x: number, y: number, width: number, height: number) {
      const i = begin(op, 6);
      i32[i + 1] = x;
      i32[i + 2] = y;
      i32[i + 3] = width;
      i32[i + 4] = height;
    },
  };
}
