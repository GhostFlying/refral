import { vi } from 'vitest';

/** Inspect the real encoder's ordered output before the adapter consumes it. */
export function observeBatchDraws<T>(create: () => T, options: {
  legacy?: boolean;
  runs?: boolean;
  ranges?: boolean;
  rangeRecord?: (records: DataView, offset: number, size: number) => void;
  runRecord?: (records: DataView, offset: number, size: number) => void;
  memory?: (memory: WebAssembly.Memory) => void;
  direct?: boolean;
  supported?: number;
  editSize?: (size: number, kind: number, offset: number) => number;
  editTag?: (tag: number) => number;
  drawRecord?: (records: DataView, offset: number, size: number) => void;
} = {}) {
  const batches: { compact: boolean; supported?: number; tags: number[]; kinds: number[] }[] = [];
  const prototype = WebAssembly.Instance.prototype;
  const getExports = Object.getOwnPropertyDescriptor(prototype, 'exports')!.get!;
  const spy = vi.spyOn(prototype, 'exports', 'get').mockImplementationOnce(function (this: WebAssembly.Instance) {
    const raw: WebAssembly.Exports = getExports.call(this);
    const wrapped = { ...raw };
    const capabilities = raw.rf_batch_optional_capabilities;
    if (typeof capabilities === 'function')
      wrapped.rf_batch_optional_capabilities = () => capabilities() & ((options.runs ? 16 : 0) | (options.ranges ? 32 : 0));
    options.memory?.(raw.memory as WebAssembly.Memory);
    if (options.legacy) {
      delete wrapped.rf_batch_run_compact;
      delete wrapped.rf_batch_state_opcodes;
    }
    if (options.direct) delete wrapped.rf_batch_protocol_version;
    for (const name of ['rf_batch_run', 'rf_batch_run_compact', 'rf_batch_run_state']) {
      const run = wrapped[name];
      if (typeof run !== 'function') continue;
      wrapped[name] = (...args: number[]) => {
        if (name !== 'rf_batch_run' && options.supported !== undefined)
          args[3] = options.supported;
        const length = run(...args) >>> 0;
        if (!length || length === 0xffff_ffff) return length;
        const pointer = (raw.rf_batch_output_pointer as () => number)();
        const records = new DataView((raw.memory as WebAssembly.Memory).buffer, pointer, length);
        const tags: number[] = [];
        const kinds: number[] = [];
        for (let offset = 0; offset < length;) {
          const kind = records.getUint32(offset, true);
          kinds.push(kind);
          const size = records.getUint32(offset + 4, true);
          if (kind === 1) {
            // Each record has an eight-byte header. The draw starts with its magic and version.
            const tagOffset = offset + 12;
            const tag = records.getUint32(tagOffset, true);
            tags.push(tag);
            options.drawRecord?.(records, offset, size);
            if (options.editTag) records.setUint32(tagOffset, options.editTag(tag), true);
          }
          if (kind === 6) options.runRecord?.(records, offset, size);
          if (kind === 7) options.rangeRecord?.(records, offset, size);
          if (options.editSize) records.setUint32(offset + 4, options.editSize(size, kind, offset), true);
          offset += 8 + size;
        }
        if (tags.length || options.runs && kinds.includes(6)) batches.push({ compact: name !== 'rf_batch_run', supported: args[3], tags, kinds });
        return length;
      };
    }
    return wrapped;
  });
  try { return { state: create(), batches }; }
  finally { spy.mockRestore(); }
}
