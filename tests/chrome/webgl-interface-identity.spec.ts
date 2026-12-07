import { expect, test } from '@playwright/test';
import type { prepareRttContext } from '../fixtures/rtt-cases';

for (const backend of ['native', 'js', 'rust'] as const) {
  test(`webgl object prototypes and handle ownership on ${backend}`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const result = await page.evaluate(async backend => {
      const url = '/tests/fixtures/rtt-cases.ts';
      const fixture = await import(/* @vite-ignore */ url) as { prepareRttContext: typeof prepareRttContext };
      const { gl, selectedCore, dispose } = await fixture.prepareRttContext(backend);
      try {
        const owned = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, owned);
        const protoOnly: WebGLBuffer = Object.create(WebGLBuffer.prototype);
        let forgedRejected = false;
        try { gl.bindBuffer(gl.ARRAY_BUFFER, protoOnly); } catch (error) { forgedRejected = error instanceof TypeError; }
        const precision = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)!;
        const value = precision.precision;
        const readOnly = !Reflect.set(precision, 'precision', value + 1);
        const peer = await fixture.prepareRttContext(backend, 16, 16, true);
        const methods = Object.getPrototypeOf(gl) as WebGLRenderingContext;
        let receiverOK = false;
        let invalidReceiver = false;
        let formats: number[];
        try {
          const viaPrototype = methods.createBuffer.call(peer.gl);
          methods.bindBuffer.call(peer.gl, peer.gl.ARRAY_BUFFER, viaPrototype);
          receiverOK = methods.getParameter.call(peer.gl, peer.gl.ARRAY_BUFFER_BINDING) === viaPrototype
            && gl.getParameter(gl.ARRAY_BUFFER_BINDING) === owned;
          try { methods.getError.call(Object.create(methods)); } catch (error) { invalidReceiver = error instanceof TypeError; }
          formats = [Reflect.get(gl, 'drawingBufferFormat'), Reflect.get(peer.gl, 'drawingBufferFormat')];
        } finally { await peer.dispose(); }
        Object.preventExtensions(gl);
        return { selectedCore, receiverOK, invalidReceiver, formats, context: gl instanceof WebGLRenderingContext, buffer: owned instanceof WebGLBuffer,
          binding: owned === gl.getParameter(gl.ARRAY_BUFFER_BINDING), forgedRejected,
          record: precision instanceof WebGLShaderPrecisionFormat, readOnly, retained: precision.precision === value,
          error: gl.getError() };
      } finally { await dispose(); }
    }, backend);
    expect(result).toEqual({ selectedCore: backend, receiverOK: true, invalidReceiver: true, formats: [0x8051, 0x8058], context: true, buffer: true, binding: true,
      forgedRejected: true, record: true, readOnly: true, retained: true, error: 0 });
  });
}


for (const backend of ['js', 'rust'] as const) {
  test(`webgl prototype filtering, receiver brands and frozen wrappers on ${backend}`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const result = await page.evaluate(async backend => {
      const url = '/tests/fixtures/rtt-cases.ts';
      const fixture = await import(/* @vite-ignore */ url) as { prepareRttContext: typeof prepareRttContext };
      const { gl, dispose } = await fixture.prepareRttContext(backend);
      const peer = await fixture.prepareRttContext(backend);
      const throwsTypeError = (fn: () => unknown) => {
        try { fn(); return false; } catch (error) { return error instanceof TypeError; }
      };
      try {
        const key = 'makeXRCompatible';
        const parent = WebGLRenderingContext.prototype;
        const prototype = Object.getPrototypeOf(gl);
        const layer = Object.getPrototypeOf(prototype);
        const names: string[] = [];
        for (const name in gl) names.push(name);
        const profile = {
          nativeKey: Object.prototype.propertyIsEnumerable.call(parent, key),
          chain: Object.getPrototypeOf(layer) === parent && gl instanceof WebGLRenderingContext,
          constant: gl.TRIANGLES === 4 && names.includes('TRIANGLES'),
          attribute: gl.canvas !== undefined,
          excluded: !(key in gl) && Reflect.get(gl, key) === undefined && !names.includes(key),
          shadow: Object.getOwnPropertyDescriptor(layer, key)?.enumerable === false && !Object.hasOwn(prototype, key),
          empty: Object.keys(gl).length === 0 && Reflect.ownKeys(gl).length === 0,
        };
        const receivers = [{}, Object.create(gl), new Proxy(gl, {})];
        const badReceivers = receivers.every(receiver =>
          throwsTypeError(() => Reflect.apply(gl.bindBuffer, receiver, [gl.ARRAY_BUFFER, null])) &&
          throwsTypeError(() => Reflect.apply(gl.getError, receiver, [])) &&
          throwsTypeError(() => Reflect.apply(Object.getOwnPropertyDescriptor(prototype, 'canvas')!.get!, receiver, [])));
        Object.defineProperty(gl, key, { value: 19, enumerable: true });
        Object.freeze(gl);
        const buffer = Object.freeze(gl.createBuffer()!);
        const texture = Object.freeze(gl.createTexture()!);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        const bindings = gl.getParameter(gl.ARRAY_BUFFER_BINDING) === buffer &&
          gl.getParameter(gl.TEXTURE_BINDING_2D) === texture && gl.getError() === gl.NO_ERROR;
        const forged = throwsTypeError(() => gl.bindTexture(gl.TEXTURE_2D, Object.create(texture))) &&
          throwsTypeError(() => gl.bindBuffer(gl.ARRAY_BUFFER, new Proxy(buffer, {}))) &&
          throwsTypeError(() => gl.bindTexture(gl.TEXTURE_2D, new Proxy(texture, {})));
        Reflect.apply(gl.bindBuffer, peer.gl, [gl.ARRAY_BUFFER, buffer]);
        const foreignBuffer = peer.gl.getError() === gl.INVALID_OPERATION;
        Reflect.apply(gl.bindTexture, peer.gl, [gl.TEXTURE_2D, texture]);
        const foreignTexture = peer.gl.getError() === gl.INVALID_OPERATION;
        return { ...profile, badReceivers, bindings, forged, foreignBuffer, foreignTexture,
          frozen: Object.isFrozen(gl) && key in gl && (Reflect.get(gl, key) as unknown) === 19 && Object.keys(gl).join() === key,
          wrapperKeys: Reflect.ownKeys(buffer).length + Reflect.ownKeys(texture).length };
      } finally { await peer.dispose(); await dispose(); }
    }, backend);
    expect(result).toEqual({ nativeKey: true, chain: true, constant: true, attribute: true, excluded: true, shadow: true,
      empty: true, badReceivers: true, bindings: true, forged: true, foreignBuffer: true, foreignTexture: true,
      frozen: true, wrapperKeys: 0 });
  });
}
