import { describe, expect, it } from 'vitest';
import { GL } from '@refral/core-api';
import type { Compiler, LogicalHandle } from '@refral/core-api';
import { getRuntimeTestingHooks } from '@refral/webgl';
import { NodeCanvas, prepareNodeContextFactory, prepareNodeRuntime } from './index.js';
import type { NativeBinding, NativeContext } from './index.js';

function recordingBinding() {
  const contexts: { contextId: number; calls: unknown[][]; disposed: boolean }[] = [];
  const binding: NativeBinding = {
    prepare: () => ({ abi: 1, adapter: 'recording-only', maxBufferSize: 4096, maxTextureDimension2D: 128 }),
    create(opts) {
      const record = { contextId: opts.contextId, calls: [] as unknown[][], disposed: false };
      contexts.push(record);
      let nextSlot = 1;
      const handle = (kind: LogicalHandle['kind']) =>
        ({ kind, contextId: opts.contextId, slot: nextSlot++, generation: 1 });
      const native: NativeContext = {
        invoke(op, args) {
          record.calls.push([op, ...args.map(a => a instanceof Uint8Array ? new Uint8Array(a) : a)]);
          if (op === 'getError') return 0;
          if (op === 'takeReleases') return [];
          if (op === 'createBuffer') return handle('buffer');
          if (op === 'createProgram') return handle('program');
          if (op === 'getUniformLocation') return handle('uniform-location');
          if (op === 'prepareReadPixels') return [0, 1, 1, 1, 4, 8, 8];
          return null;
        },
        commit: () => false,
        releaseArtifact() {},
        uniform1f(owner, slot, generation, value) { record.calls.push(['u1', owner, slot, generation, value]); },
        uniform3fv(owner, slot, generation, values) { record.calls.push(['u3', owner, slot, generation, Array.from(values)]); },
        drawArrays(m, f, n) { record.calls.push(['draw', m, f, n]); },
        drawElements(m, n, t, o) { record.calls.push(['indexed', m, n, t, o]); },
        resize(w, h) { record.calls.push(['resize', w, h]); },
        read(x, y, w, h) {
          record.calls.push(['read', x, y, w, h]);
          return new Uint8Array([200, 100, 50, 255]);
        },
        diagnostics: () => [],
        stats: () => ({}),
        dispose() { record.disposed = true; },
      };
      return native;
    },
  };
  return { binding, contexts };
}
const compiler: Compiler = {
  compile() { throw new Error('Not part of this mock.'); },
  link() { throw new Error('Not part of this mock.'); },
};

describe('portable Node facade runtime', () => {
  it('reports a lazy addon resolution failure only on preparation', async () => {
    await expect(prepareNodeContextFactory({ addonPath: '/refral-test-missing-addon.node', compiler }))
      .rejects.toThrow(/pnpm native:build/);
  });

  it('checks native ABI before construction', () => {
    const { binding } = recordingBinding();
    const old = binding.prepare();
    binding.prepare = () => ({ ...old, abi: 0 });
    expect(() => prepareNodeRuntime(binding, compiler)).toThrow(/ABI 1/);
  });

  it('reuses facade identity, conversion, binding scope, and generation disposal', async () => {
    const { binding, contexts } = recordingBinding();
    const factory = prepareNodeRuntime(binding, compiler, { autoFlush: false });
    const canvas = new NodeCanvas(factory, 8, 6);
    expect(canvas.getContext('webgl2')).toBeNull();
    const gl = canvas.getContext('webgl')!;
    expect(canvas.getContext('experimental-webgl')).toBe(gl);
    const other = new NodeCanvas(factory, 4, 4).getContext('webgl')!;
    expect(gl.canvas).toBe(canvas);
    expect(gl.getContextAttributes()?.antialias).toBe(false);
    expect(getRuntimeTestingHooks(gl)).toMatchObject({ route: 'node-rust-dawn', core: 'rust' });
    expect(gl.createBuffer()).not.toBe(other.createBuffer());
    const foreign = other.createBuffer()!;
    gl.bindBuffer(GL.ARRAY_BUFFER, foreign);
    expect(contexts[0]!.calls.at(-1)).toMatchObject(['bindBuffer', GL.ARRAY_BUFFER, { contextId: contexts[1]!.contextId }]);
    expect(() => gl.useProgram(foreign as WebGLProgram)).toThrow(TypeError);
    expect(() => gl.drawArrays.call({}, GL.TRIANGLES, 0, 3)).toThrow(TypeError);
    expect(() => (gl.drawArrays as () => void)()).toThrow(TypeError);
    const p = gl.createProgram()!;
    const loc = gl.getUniformLocation(p, 'v');
    gl.uniform1f(loc, { valueOf: () => 1 / 3 } as unknown as number);
    expect(contexts[0]!.calls.at(-1)).toMatchObject(['u1', contexts[0]!.contextId, 3, 1, Math.fround(1 / 3)]);
    const vector = new Float32Array([0, 1, 2, 3, 4]).subarray(1, 4);
    gl.uniform3fv(loc, vector);
    vector.fill(9);
    expect(contexts[0]!.calls.at(-1)).toMatchObject(['u3', contexts[0]!.contextId, 3, 1, [1, 2, 3]]);
    canvas.width = 10;
    gl.drawArrays(GL.TRIANGLES, 3, 6);
    expect(contexts[0]!.calls.slice(-2)).toEqual([['resize', 10, 6], ['draw', GL.TRIANGLES, 3, 6]]);
    await factory.dispose();
    expect(contexts.map(c => c.disposed)).toEqual([true, true]);
    expect(() => factory(canvas)).toThrow(/disposed/);
  });

  it('keeps caller-owned destination bytes and validates before capture', async () => {
    const { binding, contexts } = recordingBinding();
    const factory = prepareNodeRuntime(binding, compiler);
    try {
      const gl = new NodeCanvas(factory, 8, 6).getContext('webgl')!;
      const data = new Uint8Array(12).fill(231);
      gl.readPixels(-1, 1, 2, 1, GL.RGBA, GL.UNSIGNED_BYTE, data.subarray(2, 10));
      expect(contexts[0]!.calls.slice(-2)).toEqual([
        ['prepareReadPixels', -1, 1, 2, 1, GL.RGBA, GL.UNSIGNED_BYTE, 'Uint8Array', 8],
        ['read', 0, 1, 1, 1],
      ]);
      expect([...data]).toEqual([231, 231, 231, 231, 231, 231, 200, 100, 50, 255, 231, 231]);
      expect(() => gl.readPixels(0, 0, 1, 1, GL.RGBA, GL.UNSIGNED_BYTE, {} as ArrayBufferView))
        .toThrow(TypeError);
    } finally { await factory.dispose(); }
  });
});
