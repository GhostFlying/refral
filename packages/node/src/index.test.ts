import { describe, expect, it, vi } from 'vitest';
import { GL } from '@refral/core-api';
import type { Compiler, LinkedProgram, LogicalHandle } from '@refral/core-api';
import { getRuntimeTestingHooks } from '@refral/webgl';
import {
  angleBackendForRoute, createAngleContext, makeNodeImageClass, NodeCanvas, NodeImageData,
  parseVerificationRoutes, prepareNodeContextFactory, prepareNodeRuntime,
} from './index.js';
import type { NativeBinding, NativeContext } from './index.js';
import { BatchOp } from './batch.js';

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

function recordingBinding(recordLinks = false) {
  const contexts: { contextId: number; calls: unknown[][]; disposed: boolean }[] = [];
  const binding: NativeBinding = {
    prepare: () => ({ abi: 8, deviceGeneration: 1, adapter: 'recording-only', maxBufferSize: 4096, maxTextureDimension2D: 128, float32Filterable: false, depthClipControl: false }),
    create(opts) {
      const record = { contextId: opts.contextId, calls: [] as unknown[][], disposed: false };
      contexts.push(record);
      let nextSlot = 1, error = GL.NO_ERROR as number;
      let slab: ArrayBuffer;
      let framebuffer: LogicalHandle | null = null;
      const handle = (kind: LogicalHandle['kind']) =>
        ({ kind, contextId: opts.contextId, slot: nextSlot++, generation: 1 });
      const native: NativeContext = {
        setBatchBuffer(buffer) { slab = buffer; },
        drainBatch(bytes) {
          const view = new DataView(slab, 0, bytes);
          for (let p = 0; p < bytes;) {
            const u = (i: number) => view.getUint32(p + i, true);
            const s = (i: number) => view.getInt32(p + i, true);
            const d = (i: number) => view.getFloat64(p + i, true);
            const f = (i: number, n: number) => new Float32Array(slab, p + i, n);
            switch (u(0)) {
              case BatchOp.Uniform1fLocal:
                native.uniform1f((u(4) | u(8)) ? opts.contextId : 0, u(4), u(8), view.getFloat32(p + 12, true));
                p += 16;
                break;
              case BatchOp.Uniform1f: native.uniform1f(u(4), u(8), u(12), d(16)); p += 24; break;
              case BatchOp.Uniform1i: native.uniform1i(u(4), u(8), u(12), s(16)); p += 24; break;
              case BatchOp.Uniform3fv: native.uniform3fv(u(4), u(8), u(12), f(16, 3)); p += 32; break;
              case BatchOp.Matrix3fv: native.uniformMatrix3fv(u(4), u(8), u(12), !!u(16), f(20, 9)); p += 56; break;
              case BatchOp.DrawArrays: native.drawArrays(u(4), s(8), s(12)); p += 16; break;
              case BatchOp.DrawElements: native.drawElements(u(4), s(8), u(12), d(16)); p += 24; break;
              case BatchOp.BindBuffer: native.bindBuffer(u(16), u(4) ? { kind: 'buffer', contextId: u(4), slot: u(8), generation: u(12) } : null); p += 24; break;
              case BatchOp.BindTexture: native.bindTexture(u(16), u(4) ? { kind: 'texture', contextId: u(4), slot: u(8), generation: u(12) } : null); p += 24; break;
              case BatchOp.BindFramebuffer: native.invoke('bindFramebuffer', [u(16), u(4) ? { kind: 'framebuffer', contextId: u(4), slot: u(8), generation: u(12) } : null]); p += 24; break;
              case BatchOp.Clear: native.clear(u(4)); p += 8; break;
              case BatchOp.UseProgram: native.useProgram(u(4) ? { kind: 'program', contextId: u(4), slot: u(8), generation: u(12) } : null); p += 16; break;
              default: throw new Error(`Unexpected mock batch opcode ${u(0)}`);
            }
          }
        },
        invoke(op, args) {
          record.calls.push([op, ...args.map(a => a instanceof Uint8Array ? new Uint8Array(a) : a)]);
          if (op === 'getError') { const previous = error; error = GL.NO_ERROR; return previous; }
          if (op === 'takeReleases') return [];
          if (op === 'createBuffer') return handle('buffer');
          if (op === 'createProgram') return handle('program');
          if (op === 'createShader') return handle('shader');
          if (op === 'prepareCompileShader') return [1, args[0], GL.VERTEX_SHADER, 'test shader', 0];
          if (op === 'prepareLinkProgram' && recordLinks) return [1, args[0], 1, 2, []];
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
        commit(...args) {
          record.calls.push(recordLinks ? ['commit', ...args] : ['commit']);
          return recordLinks;
        },
        releaseArtifact() {},
        uniform1f(owner, slot, generation, value) {
          record.calls.push(['u1', owner, slot, generation, value]);
          if (owner && owner !== opts.contextId) error = GL.INVALID_OPERATION;
        },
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
    expect(() => prepareNodeRuntime(binding, compiler)).toThrow(/ABI 8/);
  });

  it.each([
    { gradient: true, allow: undefined, separate: false, policy: 'auto', passesVariant: false },
    { gradient: true, allow: false, separate: false, policy: 'auto', passesVariant: false },
    { gradient: true, allow: true, separate: false, policy: 'auto', passesVariant: true },
    { gradient: true, allow: false, separate: true, policy: 'auto', passesVariant: false },
    { gradient: true, allow: true, separate: true, policy: 'auto-two-stage', passesVariant: true },
    { gradient: true, allow: true, separate: false, policy: 'ordinary', passesVariant: false },
    { gradient: false, allow: false, separate: false, policy: 'auto', passesVariant: true },
    { gradient: false, allow: true, separate: false, policy: 'auto', passesVariant: true },
    { gradient: undefined, allow: true, separate: false, policy: 'auto', passesVariant: false },
  ] as const)('sends only admitted vertex executables (gradient=$gradient allow=$allow policy=$policy)', async ({
    gradient, allow, separate, policy, passesVariant,
  }) => {
    const { binding, contexts } = recordingBinding(true);
    const create = vi.spyOn(binding, 'create');
    const variant = { wgsl: 'certified vertex', entryPoint: 'vs', stride: 16 };
    const linked: LinkedProgram = {
      success: true, log: '', attributes: [], uniforms: [], samplers: [], vertexWGSL: '', fragmentWGSL: '',
      vertexEntryPoint: 'vs', fragmentEntryPoint: 'fs', driverUniformBufferSize: 0,
      vertexUniformBufferSize: 16, fragmentUniformBufferSize: 0, fragmentUsesImplicitGradients: gradient,
      buildVertexRunVariant: vi.fn(() => variant),
    };
    const factory = prepareNodeRuntime(binding, {
      compile(source, stage) {
        return { success: true, log: '', source, stage, version: 1, wgsl: '',
          attributes: [], uniforms: [], varyings: [], outputs: [], uniformBufferSize: 0 };
      },
      link: () => linked,
    }, { autoFlush: false, runPolicy: policy, allowImplicitGradientDrawRuns: allow, separateImplicitGradientDrawRuns: separate });
    try {
      const gl = new NodeCanvas(factory, 8, 8).getContext('webgl')!;
      const program = gl.createProgram()!;
      for (const stage of [GL.VERTEX_SHADER, GL.FRAGMENT_SHADER]) {
        const shader = gl.createShader(stage)!;
        gl.compileShader(shader);
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      expect(create).toHaveBeenCalledWith(expect.objectContaining({
        policy, allowImplicitGradientDrawRuns: allow ?? false,
      }));
      expect(create.mock.lastCall![0].separateImplicitGradientDrawRuns === true).toBe(!!allow && separate);
      expect(linked.buildVertexRunVariant).toHaveBeenCalledTimes(passesVariant ? 1 : 0);
      const commit = contexts[0]!.calls.find(row => row[0] === 'commit' && row[1] === true);
      expect(commit?.slice(7)).toEqual([linked, passesVariant ? variant : null, null]);
    } finally { await factory.dispose(); }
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
    const calls = contexts[0]!.calls;
    const observe = () => {
      expect(gl.getError()).toBe(0);
      expect(calls.pop()).toEqual(['getError']);
    };
    observe();
    expect(contexts[0]!.calls.at(-1)).toMatchObject(['bindBuffer', GL.ARRAY_BUFFER, { contextId: contexts[1]!.contextId }]);
    expect(() => gl.useProgram(foreign as WebGLProgram)).toThrow(TypeError);
    expect(() => gl.drawArrays.call({}, GL.TRIANGLES, 0, 3)).toThrow(TypeError);
    expect(() => (gl.drawArrays as () => void)()).toThrow(TypeError);
    const p = gl.createProgram()!;
    const loc = gl.getUniformLocation(p, 'v');
    gl.uniform1f(loc, { valueOf: () => 1 / 3 } as unknown as number);
    observe();
    expect(contexts[0]!.calls.at(-1)).toMatchObject(['u1', contexts[0]!.contextId, 3, 1, Math.fround(1 / 3)]);
    const foreignLocation = other.getUniformLocation(other.createProgram()!, 'v');
    gl.uniform1f(foreignLocation, Infinity);
    expect(gl.getError()).toBe(GL.INVALID_OPERATION);
    expect(calls.splice(-2)).toEqual([['u1', contexts[1]!.contextId, 4, 1, Infinity], ['getError']]);
    observe();
    const vector = new Float32Array([0, 1, 2, 3, 4]).subarray(1, 4);
    gl.uniform3fv(loc, vector);
    vector.fill(9);
    observe();
    expect(contexts[0]!.calls.at(-1)).toMatchObject(['u3', contexts[0]!.contextId, 3, 1, [1, 2, 3]]);
    gl.uniform3fv(loc, [3, 2, 1, 6, 5, 4]);
    expect(contexts[0]!.calls.at(-1)).toEqual(['u3list', contexts[0]!.contextId, 3, 1, [3, 2, 1, 6, 5, 4]]);
    gl.uniform1i(loc, true as unknown as number);
    observe();
    expect(contexts[0]!.calls.at(-1)).toEqual(['u1i', contexts[0]!.contextId, 3, 1, 1]);
    const matrix = Float32Array.from({ length: 11 }, (_, i) => i);
    gl.uniformMatrix3fv(loc, 0 as unknown as boolean, matrix.subarray(1, 10));
    observe();
    expect(contexts[0]!.calls.at(-1)).toEqual(['mat3', contexts[0]!.contextId, 3, 1, false, [1, 2, 3, 4, 5, 6, 7, 8, 9]]);
    expect(Array.from(matrix)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    canvas.width = 10;
    gl.drawArrays(GL.TRIANGLES, 3, 6);
    observe();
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
      gl.flush();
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
      custom.flush();
      expect(second.slice(-6)).toEqual([['clear', GL.COLOR_BUFFER_BIT], ['resize', 1, 4],
        ['indexed', GL.TRIANGLES, 3, GL.UNSIGNED_SHORT, 0], ['resize', 128, 4], ['draw', GL.TRIANGLES, 0, 3], ['flush']]);
    } finally { await factory.dispose(); }
  });

  it('drains commands issued by a supplied compiler before committing the artifact', async () => {
    const { binding, contexts } = recordingBinding();
    let gl: WebGLRenderingContext;
    const factory = prepareNodeRuntime(binding, {
      ...compiler,
      compile(source, stage) {
        gl.clear(GL.DEPTH_BUFFER_BIT);
        return { success: false, log: '', source, stage, version: 1, wgsl: '',
          attributes: [], uniforms: [], varyings: [], outputs: [], uniformBufferSize: 0 };
      },
    }, { autoFlush: false });
    try {
      gl = new NodeCanvas(factory, 8, 6).getContext('webgl')!;
      const shader = gl.createShader(GL.VERTEX_SHADER)!;
      gl.clear(GL.COLOR_BUFFER_BIT);
      gl.compileShader(shader);
      expect(contexts[0]!.calls.slice(-4)).toEqual([
        ['clear', GL.COLOR_BUFFER_BIT],
        ['prepareCompileShader', { kind: 'shader', contextId: contexts[0]!.contextId, slot: 1, generation: 1 }],
        ['clear', GL.DEPTH_BUFFER_BIT],
        ['commit'],
      ]);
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
