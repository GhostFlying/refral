import { afterEach, expect, it, vi } from 'vitest';
import { GL } from '@refral/core-api';
import { JsDrawingCore } from '@refral/core-js';
import { prepareContextFactory } from './index.js';

vi.mock('@refral/browser-host', () => ({
  BrowserHost: {
    async prepare() {
      return Object.assign(() => ({
        device: { lost: new Promise(() => {}), features: new Set() },
        surface: { width: 4, height: 4 }, limits: { maxBufferSize: 4096 }, errors: [],
        async dispose() {},
      }), { dispose() {} });
    },
  },
}));

async function setup() {
  const factory = await prepareContextFactory({ compiler: {
    compile() { throw new Error('No shader compilation expected'); },
    link() { throw new Error('No program linking expected'); },
  } });
  const canvas = new EventTarget();
  const gl = factory(canvas as OffscreenCanvas);
  return { factory, canvas, gl };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('normalizes public draw and pointer arguments once before GL validation', async () => {
  // The fixed entries dispatch directly to the selected generation.
  const arrays = vi.spyOn(JsDrawingCore.prototype, 'drawArrays');
  const elements = vi.spyOn(JsDrawingCore.prototype, 'drawElements');
  const { factory, gl } = await setup();
  const invoke = vi.spyOn(JsDrawingCore.prototype, 'invoke');
  try {
    const order: string[] = [];
    const input = (name: string, value: number) => ({
      valueOf() { order.push(name); return value; },
    }) as unknown as number;
    gl.drawArrays(input('mode', 2 ** 32 + GL.TRIANGLES), input('first', 2 ** 32), input('count', 3.9));
    expect(order.splice(0)).toEqual(['mode', 'first', 'count']);
    expect(arrays).toHaveBeenCalledExactlyOnceWith(GL.TRIANGLES, 0, 3);
    expect(invoke).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(GL.INVALID_OPERATION); // No current program.

    const bigInt = vi.fn(BigInt);
    vi.stubGlobal('BigInt', Object.assign(bigInt, { asIntN: BigInt.asIntN }));
    gl.drawElements(input('mode', GL.TRIANGLES), input('count', 3), input('type', GL.UNSIGNED_SHORT), input('offset', 0.9));
    expect(order.splice(0)).toEqual(['mode', 'count', 'type', 'offset']);
    expect(elements).toHaveBeenCalledExactlyOnceWith(GL.TRIANGLES, 3, GL.UNSIGNED_SHORT, 0);
    expect(bigInt).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(GL.INVALID_OPERATION); // No element buffer.
    gl.drawElements(GL.TRIANGLES, 3, GL.UNSIGNED_SHORT, -0.9);
    const offset = elements.mock.lastCall![3];
    expect(Object.is(offset, 0)).toBe(true);
    expect(bigInt).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(GL.INVALID_OPERATION);

    gl.drawElements(GL.TRIANGLES, 3, GL.UNSIGNED_SHORT, 2 ** 63);
    expect(elements).toHaveBeenLastCalledWith(GL.TRIANGLES, 3, GL.UNSIGNED_SHORT, -(2 ** 63));
    expect(bigInt).toHaveBeenCalledTimes(1);
    expect(gl.getError()).toBe(GL.INVALID_VALUE);
    bigInt.mockClear();

    gl.bindBuffer(GL.ARRAY_BUFFER, gl.createBuffer());
    gl.vertexAttribPointer(input('index', 2 ** 32), input('size', 3), input('type', GL.FLOAT),
      { valueOf() { throw new Error('Boolean conversion must not coerce objects'); } } as unknown as boolean,
      input('stride', 12), input('offset', 12.9));
    expect(order.splice(0)).toEqual(['index', 'size', 'type', 'stride', 'offset']);
    expect(invoke).toHaveBeenLastCalledWith('vertexAttribPointer', [0, 3, GL.FLOAT, true, 12, 12]);
    expect(bigInt).not.toHaveBeenCalled();
    expect(gl.getVertexAttribOffset(0, GL.VERTEX_ATTRIB_ARRAY_POINTER)).toBe(12);
    expect(gl.getError()).toBe(GL.NO_ERROR);
    gl.vertexAttribPointer(0, 3, GL.FLOAT, false, 12, 2 ** 63);
    expect(invoke).toHaveBeenLastCalledWith('vertexAttribPointer', [0, 3, GL.FLOAT, false, 12, -(2 ** 63)]);
    expect(bigInt).toHaveBeenCalledTimes(1);
    expect(gl.getError()).toBe(GL.INVALID_VALUE);
    expect(gl.getVertexAttribOffset(0, GL.VERTEX_ATTRIB_ARRAY_POINTER)).toBe(12);

    invoke.mockClear();
    arrays.mockClear();
    elements.mockClear();
    const bad = 1n as unknown as number;
    expect(() => gl.drawArrays(GL.TRIANGLES, bad, 3)).toThrow(TypeError);
    expect(() => gl.drawElements(GL.TRIANGLES, 3, GL.UNSIGNED_SHORT, bad)).toThrow(TypeError);
    expect(() => gl.vertexAttribPointer(0, 3, GL.FLOAT, false, 0, bad)).toThrow(TypeError);
    const poison = { valueOf() { throw new Error('Arity and receiver checks must run before conversion'); } };
    expect(() => Reflect.apply(gl.drawArrays, gl, [poison])).toThrow(TypeError);
    expect(() => Reflect.apply(gl.drawElements, gl, [poison, 1, 1])).toThrow(TypeError);
    expect(() => Reflect.apply(gl.vertexAttribPointer, gl, [poison, 1, 1, false, 0])).toThrow(TypeError);
    for (const receiver of [null, {}, Object.create(gl), new Proxy(gl, {})]) {
      expect(() => Reflect.apply(gl.drawArrays, receiver, [poison, 0, 3])).toThrow(TypeError);
      expect(() => Reflect.apply(gl.uniform1f, receiver, [null, poison])).toThrow(TypeError);
      expect(() => Reflect.apply(gl.bindTexture, receiver, [poison, null])).toThrow(TypeError);
    }
    expect(invoke).not.toHaveBeenCalled();
    expect(arrays).not.toHaveBeenCalled();
    expect(elements).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(GL.NO_ERROR);
    expect(gl.getVertexAttribOffset(0, GL.VERTEX_ATTRIB_ARRAY_POINTER)).toBe(12);
  } finally { await factory.dispose(); }
});

it('routes saved and borrowed methods to the current receiver generation after restoration', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('WebGLContextEvent', class extends Event {});
  const { factory, canvas, gl } = await setup();
  try {
    const peer = factory(new EventTarget() as OffscreenCanvas);
    const { drawArrays, bindBuffer, activeTexture, uniform1f, uniform3fv } = gl;
    expect(drawArrays).toBe(peer.drawArrays);
    const old = gl.createBuffer()!;
    bindBuffer.call(gl, GL.ARRAY_BUFFER, old);

    const loss = gl.getExtension('WEBGL_lose_context')!;
    canvas.addEventListener('webglcontextlost', event => event.preventDefault());
    const restored = vi.fn();
    canvas.addEventListener('webglcontextrestored', restored);
    loss.loseContext();
    drawArrays.call(gl, -1, 0, 1);
    expect(gl.getError()).toBe(GL.CONTEXT_LOST_WEBGL);
    expect(gl.getError()).toBe(GL.NO_ERROR);
    drawArrays.call(peer, -1, 0, 1);
    expect(peer.getError()).toBe(GL.INVALID_ENUM);
    await vi.runAllTimersAsync();
    loss.restoreContext();
    await vi.runAllTimersAsync();

    expect(restored).toHaveBeenCalledTimes(1);
    expect(gl.drawArrays).toBe(drawArrays);
    expect(gl.uniform1f).toBe(uniform1f);
    expect(gl.uniform3fv).toBe(uniform3fv);
    const scalar = vi.spyOn(JsDrawingCore.prototype, 'uniform1f');
    const vector = vi.spyOn(JsDrawingCore.prototype, 'uniform3fv');
    const input = new Float32Array([1, 2, 3]);
    uniform1f.call(gl, null, -0);
    uniform3fv.call(peer, null, input);
    expect(scalar).toHaveBeenCalledExactlyOnceWith(null, -0);
    expect(vector).toHaveBeenCalledExactlyOnceWith(null, input);
    expect(vector.mock.lastCall![1]).toBe(input);
    structuredClone(input.buffer, { transfer: [input.buffer] });
    expect(() => uniform3fv.call(gl, null, input)).toThrow(TypeError);
    expect(vector).toHaveBeenCalledTimes(1);
    expect(gl.isContextLost()).toBe(false);
    expect(gl.getParameter(GL.ARRAY_BUFFER_BINDING)).toBeNull();
    bindBuffer.call(gl, GL.ARRAY_BUFFER, old);
    expect(gl.getError()).toBe(GL.INVALID_OPERATION);
    const fresh = gl.createBuffer()!;
    bindBuffer.call(gl, GL.ARRAY_BUFFER, fresh);
    expect(gl.getParameter(GL.ARRAY_BUFFER_BINDING)).toBe(fresh);
    expect(peer.getParameter(GL.ARRAY_BUFFER_BINDING)).toBeNull();
    activeTexture.call(gl, GL.TEXTURE0 + 1);
    expect(gl.getParameter(GL.ACTIVE_TEXTURE)).toBe(GL.TEXTURE0 + 1);
    expect(peer.getParameter(GL.ACTIVE_TEXTURE)).toBe(GL.TEXTURE0);
    drawArrays.call(gl, -1, 0, 1);
    expect(gl.getError()).toBe(GL.INVALID_ENUM);
  } finally { await factory.dispose(); }
});
