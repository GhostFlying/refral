import { describe, expect, it, vi } from 'vitest';
import { GL } from '@refral/core-api';
import type { Compiler, LogicalHandle } from '@refral/core-api';
import { getRuntimeTestingHooks } from '@refral/webgl';
import {
  angleBackendForRoute, createAngleContext, makeNodeImageClass, NodeCanvas, NodeImageData,
  parseVerificationRoutes, prepareNodeContextFactory, prepareNodeRuntime,
} from './index.js';
import type { NativeBinding, NativeContext } from './index.js';

it('selects distinct verification routes in the requested order without loading native addons', () => {
  const routes = parseVerificationRoutes('rust-dawn,angle-metal,angle-dawn');
  expect(routes).toEqual(['rust-dawn', 'angle-metal', 'angle-dawn']);
  expect(routes.map(angleBackendForRoute)).toEqual([null, 'metal', 'dawn']);
  expect(parseVerificationRoutes('angle-dawn,angle-metal')).toEqual(['angle-dawn', 'angle-metal']);
  for (const invalid of ['', 'angle', 'angle-metal,angle-metal', 'angle-metal,', 'angle-dawn, rust-dawn'])
    expect(() => parseVerificationRoutes(invalid)).toThrow(RangeError);
  expect(() => createAngleContext(1, 1, { backend: 'other' as 'metal' })).toThrow(/Unknown ANGLE backend/);
  expect(() => createAngleContext(0, 1, { backend: 'metal' })).toThrow(/target dimensions/);
});

function recordingBinding() {
  const contexts: { contextId: number; calls: unknown[][]; disposed: boolean }[] = [];
  const binding: NativeBinding = {
    prepare: () => ({ abi: 6, deviceGeneration: 1, adapter: 'recording-only', maxBufferSize: 4096, maxTextureDimension2D: 128, float32Filterable: false, depthClipControl: false }),
    create(opts) {
      const record = { contextId: opts.contextId, calls: [] as unknown[][], disposed: false };
      contexts.push(record);
      let nextSlot = 1;
      let framebuffer: LogicalHandle | null = null;
      const handle = (kind: LogicalHandle['kind']) =>
        ({ kind, contextId: opts.contextId, slot: nextSlot++, generation: 1 });
      const native: NativeContext = {
        invoke(op, args) {
          record.calls.push([op, ...args.map(a => a instanceof Uint8Array ? new Uint8Array(a) : a)]);
          if (op === 'getError') return 0;
          if (op === 'takeReleases') return [];
          if (op === 'createBuffer') return handle('buffer');
          if (op === 'createProgram') return handle('program');
          if (op === 'createFramebuffer') return handle('framebuffer');
          if (op === 'bindFramebuffer') framebuffer = args[1] as LogicalHandle | null;
          if (op === 'getParameter' && args[0] === GL.FRAMEBUFFER_BINDING) return framebuffer;
          if (op === 'getUniformLocation') return handle('uniform-location');
          if (op === 'prepareReadPixels') return [0, 1, 1, 1, 4, 8, 8, opts.width, opts.height, true];
          if (op === 'captureTarget') return framebuffer ? [1, 1, false] : [opts.width, opts.height, true];
          if (op === 'prepareDomTextureUpload' && args[10]) return Int32Array.of(1, 1, GL.BROWSER_DEFAULT_WEBGL);
          if (op === 'getParameter' && args[0] === GL.UNPACK_COLORSPACE_CONVERSION_WEBGL) return GL.BROWSER_DEFAULT_WEBGL;
          return null;
        },
        takeReleases() { return []; },
        bindBuffer(t, h) { record.calls.push(['bindBuffer', t, h]); },
        bindTexture(t, h) { record.calls.push(['bindTexture', t, h]); },
        bindVertexArrayOES(h) { record.calls.push(['bindVertexArrayOES', h]); return true; },
        useProgram(h) { record.calls.push(['useProgram', h]); },
        uniform3f(h, x, y, z) { record.calls.push(['u3f', h, x, y, z]); },
        activeTexture(t) { record.calls.push(['activeTexture', t]); },
        depthMask(on) { record.calls.push(['depthMask', on]); },
        colorMask(r, g, b, a) { record.calls.push(['colorMask', r, g, b, a]); },
        enable(c) { record.calls.push(['enable', c]); },
        disable(c) { record.calls.push(['disable', c]); },
        viewport(x, y, w, h) { record.calls.push(['viewport', x, y, w, h]); },
        scissor(x, y, w, h) { record.calls.push(['scissor', x, y, w, h]); },
        clear(m) { record.calls.push(['clear', m]); },
        blendFunc(s, d) { record.calls.push(['blendFunc', s, d]); },
        depthFunc(f) { record.calls.push(['depthFunc', f]); },
        cullFace(m) { record.calls.push(['cullFace', m]); },
        frontFace(m) { record.calls.push(['frontFace', m]); },
        flush() { record.calls.push(['flush']); },
        finish() { record.calls.push(['finish']); },
        uniform3fvList(owner, slot, generation, values) {
          record.calls.push(['u3list', owner, slot, generation, Array.from(values)]);
        },
        commit: () => false,
        releaseArtifact() {},
        uniform1f(owner, slot, generation, value) { record.calls.push(['u1', owner, slot, generation, value]); },
        uniform1i(owner, slot, generation, value) { record.calls.push(['u1i', owner, slot, generation, value]); },
        uniform3fv(owner, slot, generation, values) { record.calls.push(['u3', owner, slot, generation, Array.from(values)]); },
        uniform4fv(owner, slot, generation, values) { record.calls.push(['u4', owner, slot, generation, Array.from(values)]); },
        uniformMatrix3fv(owner, slot, generation, transpose, values) { record.calls.push(['mat3', owner, slot, generation, transpose, Array.from(values)]); },
        uniformMatrix4fv(owner, slot, generation, transpose, values) { record.calls.push(['mat4', owner, slot, generation, transpose, Array.from(values)]); },
        bufferSubData(t, off, bytes) { record.calls.push(['sub', t, off, new Uint8Array(bytes)]); },
        texImage2D(...args) { record.calls.push(['image', ...args.slice(0, 8), args[8] && new Uint8Array(args[8]), args[9]]); },
        texSubImage2D(...args) { record.calls.push(['subimage', ...args.slice(0, 8), args[8] && new Uint8Array(args[8]), args[9]]); },
        drawArrays(m, f, n) { record.calls.push(['draw', m, f, n]); },
        drawElements(m, n, t, o) { record.calls.push(['indexed', m, n, t, o]); },
        resize(w, h) { record.calls.push(['resize', w, h]); },
        read(x, y, w, h, defaultFramebuffer) {
          record.calls.push(['read', x, y, w, h, ...(defaultFramebuffer ? [true] : [])]);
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
  it.each([
    ['darwin', 'arm64', /refral-test-missing-addon\.node.*pnpm native:build/],
    ['linux', 'x64', /locked arm64 macOS Node 24\.14\.0.*linux\/x64/],
  ] as const)('reports lazy preparation diagnostics for %s/%s', async (platform, arch, expected) => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: platform }, arch: { value: arch } }));
    try {
      await expect(prepareNodeContextFactory({ addonPath: '/refral-test-missing-addon.node', compiler }))
        .rejects.toThrow(expected);
      expect(() => createAngleContext(1, 1, { backend: 'metal', addonPath: '/refral-test-missing-addon.node' }))
        .toThrow(expected);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('checks native ABI before construction', () => {
    const { binding } = recordingBinding();
    const old = binding.prepare();
    binding.prepare = () => ({ ...old, abi: 0 });
    expect(() => prepareNodeRuntime(binding, compiler)).toThrow(/ABI 6/);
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
    gl.uniform3fv(loc, [3, 2, 1]);
    expect(contexts[0]!.calls.at(-1)).toEqual(['u3list', contexts[0]!.contextId, 3, 1, [3, 2, 1]]);
    gl.uniform1i(loc, true as unknown as number);
    expect(contexts[0]!.calls.at(-1)).toEqual(['u1i', contexts[0]!.contextId, 3, 1, 1]);
    const matrix = Float32Array.from({ length: 11 }, (_, i) => i);
    gl.uniformMatrix3fv(loc, 0 as unknown as boolean, matrix.subarray(1, 10));
    expect(contexts[0]!.calls.at(-1)).toEqual(['mat3', contexts[0]!.contextId, 3, 1, false, [1, 2, 3, 4, 5, 6, 7, 8, 9]]);
    expect(Array.from(matrix)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    canvas.width = 10;
    gl.drawArrays(GL.TRIANGLES, 3, 6);
    expect(contexts[0]!.calls.slice(-2)).toEqual([['resize', 10, 6], ['draw', GL.TRIANGLES, 3, 6]]);
    await factory.dispose();
    expect(contexts.map(c => c.disposed)).toEqual([true, true]);
    expect(() => factory(canvas)).toThrow(/disposed/);
  });

  it('keeps synchronous resize and falls back to polling structural canvases', async () => {
    const { binding, contexts } = recordingBinding();
    const factory = prepareNodeRuntime(binding, compiler, { autoFlush: false });
    try {
      const tracked = new NodeCanvas(factory, 8, 6);
      const gl = tracked.getContext('webgl')!;
      const first = contexts[0]!.calls;
      first.length = 0;
      tracked.width = { valueOf: () => {
        tracked.height = 10;
        gl.drawArrays(GL.TRIANGLES, 0, 3);
        return 12;
      } } as unknown as number;
      tracked.width = 12;
      gl.clear(GL.COLOR_BUFFER_BIT);
      expect(first.filter(([name]) => name === 'resize')).toEqual([['resize', 8, 10], ['resize', 12, 10]]);
      expect(first).toContainEqual(['clear', GL.COLOR_BUFFER_BIT]);
      expect(gl.drawingBufferWidth).toBe(12);

      let width = 8, reads = 0;
      class CustomCanvas extends EventTarget {
        get width() { reads++; return width; }
        height = 4;
      }
      const custom = factory(new CustomCanvas());
      const second = contexts[1]!.calls;
      reads = 0;
      custom.clear(GL.COLOR_BUFFER_BIT);
      width = 0;
      custom.drawElements(GL.TRIANGLES, 3, GL.UNSIGNED_SHORT, 0);
      width = 200;
      custom.drawArrays(GL.TRIANGLES, 0, 3);
      expect(reads).toBe(3);
      expect(second.slice(-5)).toEqual([['clear', GL.COLOR_BUFFER_BIT], ['resize', 1, 4],
        ['indexed', GL.TRIANGLES, 3, GL.UNSIGNED_SHORT, 0], ['resize', 128, 4], ['draw', GL.TRIANGLES, 0, 3]]);
    } finally { await factory.dispose(); }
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

  it('preflights branded images and transports straight DOM and typed subviews with distinct tags', async () => {
    const { binding, contexts } = recordingBinding();
    const factory = prepareNodeRuntime(binding, compiler);
    try {
      const gl = new NodeCanvas(factory, 8, 6).getContext('webgl')!;
      const Image = makeNodeImageClass(new URL('https://fixture.example/'),
        () => Uint8Array.of(255, 216), () => ({ width: 1, height: 2, bytes: Uint8Array.of(41, 60, 89, 0, 110, 3, 8, 127) }));
      const image = new Image();
      const upload = () => gl.texImage2D(GL.TEXTURE_2D, 0, GL.RGBA, GL.RGBA, GL.UNSIGNED_BYTE, image as unknown as HTMLImageElement);
      upload();
      expect(contexts[0]!.calls.at(-1)).toEqual(['prepareDomTextureUpload', false,
        GL.TEXTURE_2D, 0, GL.RGBA, 0, 0, 0, 0, GL.RGBA, GL.UNSIGNED_BYTE, false, false, false]);
      const loaded = new Promise<void>(resolve => { image.onload = () => resolve(); });
      image.src = 'source.jpg';
      await loaded;
      expect(() => gl.texImage2D(GL.TEXTURE_2D, 0, GL.RGBA, GL.RGBA, GL.UNSIGNED_BYTE,
        Object.create(Image.prototype) as HTMLImageElement)).toThrow(TypeError);
      upload();
      expect(contexts[0]!.calls.at(-1)).toEqual(['image', GL.TEXTURE_2D, 0, GL.RGBA,
        1, 2, 0, GL.RGBA, GL.UNSIGNED_BYTE, Uint8Array.of(41, 60, 89, 0, 110, 3, 8, 127), 4]);
      const words = Uint16Array.of(0xaaaa, 0x123f, 0xbbbb);
      const bytes = new Uint8Array(words.buffer, 2, 2).slice();
      gl.texSubImage2D(GL.TEXTURE_2D, 0, 0, 0, 1, 1, GL.RGBA, GL.UNSIGNED_SHORT_4_4_4_4, words.subarray(1, 2));
      words.fill(0xffff);
      expect(contexts[0]!.calls.at(-1)).toEqual(['subimage', GL.TEXTURE_2D, 0, 0, 0,
        1, 1, GL.RGBA, GL.UNSIGNED_SHORT_4_4_4_4, bytes, 1]);
    } finally { await factory.dispose(); }
  });

  it('passes the framebuffer wrapper and captures the bound target rather than the canvas extent', async () => {
    const { binding, contexts } = recordingBinding();
    const factory = prepareNodeRuntime(binding, compiler, { autoFlush: false });
    try {
      const gl = new NodeCanvas(factory, 8, 6).getContext('webgl', { stencil: true })!;
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(GL.FRAMEBUFFER, fbo);
      expect(gl.getParameter(GL.FRAMEBUFFER_BINDING)).toBe(fbo);
      expect(gl.getContextAttributes()?.stencil).toBe(true);
      expect(await getRuntimeTestingHooks(gl)!.capture()).toMatchObject({
        width: 1, height: 1, data: new Uint8Array([200, 100, 50, 255]),
      });
      expect(contexts[0]!.calls.slice(-2)).toEqual([['captureTarget'], ['read', 0, 0, 1, 1]]);
    } finally { await factory.dispose(); }
  });
  it('snapshots branded ImageData on the DOM path and the default target of another canvas', async () => {
    const { binding, contexts } = recordingBinding();
    const factory = prepareNodeRuntime(binding, compiler, { autoFlush: false });
    try {
      const source = new NodeCanvas(factory, 1, 1);
      const sourceGL = source.getContext('webgl', { premultipliedAlpha: false })!;
      sourceGL.bindFramebuffer(GL.FRAMEBUFFER, sourceGL.createFramebuffer());
      const destination = new NodeCanvas(factory, 1, 1).getContext('webgl')!;
      const data = new NodeImageData(Uint8ClampedArray.of(10, 20, 30, 40), 1, 1);
      destination.texImage2D(GL.TEXTURE_2D, 0, GL.RGBA, GL.RGBA, GL.UNSIGNED_BYTE, data as ImageData);
      data.data.fill(255);
      expect(contexts[1]!.calls.at(-1)).toEqual(['image', GL.TEXTURE_2D, 0, GL.RGBA,
        1, 1, 0, GL.RGBA, GL.UNSIGNED_BYTE, Uint8Array.of(10, 20, 30, 40), 4]);
      destination.texImage2D(GL.TEXTURE_2D, 0, GL.RGBA, GL.RGBA, GL.UNSIGNED_BYTE, source as unknown as HTMLCanvasElement);
      expect(contexts[0]!.calls.at(-1)).toEqual(['read', 0, 0, 1, 1, true]);
      expect(contexts[1]!.calls.at(-1)).toEqual(['image', GL.TEXTURE_2D, 0, GL.RGBA,
        1, 1, 0, GL.RGBA, GL.UNSIGNED_BYTE, Uint8Array.of(200, 100, 50, 255), 4]);
      destination.texSubImage2D(GL.TEXTURE_2D, 0, 0, 0, 1, 1, GL.RGBA,
        GL.UNSIGNED_BYTE, Uint8ClampedArray.of(1, 2, 3, 4));
      expect(contexts[1]!.calls.at(-1)).toEqual(['subimage', GL.TEXTURE_2D, 0, 0, 0,
        1, 1, GL.RGBA, GL.UNSIGNED_BYTE, Uint8Array.of(1, 2, 3, 4), 0]);
      const bindingBefore = sourceGL.getParameter(GL.FRAMEBUFFER_BINDING);
      expect(bindingBefore).not.toBeNull();
      expect(contexts[0]!.calls.filter(call => call[0] === 'bindFramebuffer')).toHaveLength(1);
    } finally { await factory.dispose(); }
  });

});
