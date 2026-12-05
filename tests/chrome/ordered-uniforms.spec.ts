import { expect, test } from '@playwright/test';
import type * as RttCases from '../fixtures/rtt-cases';

for (const backend of ['native', 'js', 'rust'] as const) {
  test(`uniforms retain each draw's value across queued and submitted targets on ${backend}`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const result = await page.evaluate(async backend => {
      const url = '/tests/fixtures/rtt-cases.ts';
      const { prepareRttContext, rttProgram, rttTexture } = await import(/* @vite-ignore */ url) as typeof RttCases;
      const { gl, selectedCore, dispose } = await prepareRttContext(backend, 4, 4);
      try {
        const program = rttProgram(gl);
        const color = gl.getUniformLocation(program, 'u_color');
        const texture = rttTexture(gl, 4, 4, null);
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        gl.viewport(0, 0, 2, 4);
        gl.uniform4f(color, 1, 0, 0, 1);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        gl.viewport(2, 0, 2, 4);
        gl.uniform4f(color, 0, 1, 0, 1);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, 4, 4);
        gl.uniform4f(color, 0, 0, 1, 1);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        const pixel = (x: number) => {
          const bytes = new Uint8Array(4);
          gl.readPixels(x, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
          return [...bytes];
        };
        const output = pixel(1);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        return { selectedCore, output, left: pixel(0), right: pixel(3), error: gl.getError() };
      } finally { await dispose(); }
    }, backend);
    expect(result).toEqual({ selectedCore: backend, output: [0, 0, 255, 255], left: [255, 0, 0, 255],
      right: [0, 255, 0, 255], error: 0 });
  });
}

for (const backend of ['native', 'js', 'rust'] as const) {
  test(`matrix setters capture the current contents of a reused foreign subview on ${backend}`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const result = await page.evaluate(async backend => {
      const url = '/tests/fixtures/rtt-cases.ts';
      const { prepareRttContext, rttProgram } = await import(/* @vite-ignore */ url) as typeof RttCases;
      const { gl, dispose } = await prepareRttContext(backend, 4, 4);
      const iframe = document.createElement('iframe');
      document.body.append(iframe);
      try {
        const program = rttProgram(gl, undefined,
          'precision mediump float; uniform mat2 m; void main(){gl_FragColor=vec4(m[0],0.,1.);}');
        const m = gl.getUniformLocation(program, 'm')!;
        const ForeignFloats = (iframe.contentWindow as Window & typeof globalThis).Float32Array;
        const values = new ForeignFloats([12, 1, 0, 0, 1, 13]).subarray(1, 5);
        gl.uniformMatrix2fv(m, false, values);
        values.set([0, 1, 1, 0]);
        gl.viewport(0, 0, 2, 4);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        gl.uniformMatrix2fv(m, false, values);
        values.fill(0);
        gl.viewport(2, 0, 2, 4);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        const pixels = new Uint8Array(8);
        gl.readPixels(1, 1, 2, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        const query = Array.from(gl.getUniform(program, m));
        return { pixels: [...pixels], query, error: gl.getError() };
      } finally { iframe.remove(); await dispose(); }
    }, backend);
    expect(result).toEqual({ pixels: [255, 0, 0, 255, 0, 255, 0, 255], query: [0, 1, 1, 0], error: 0 });
  });
}

for (const backend of ['native', 'js', 'rust'] as const) {
  test(`keeps fragment colors across vertex page rollovers, clipped writes and flushes on ${backend}`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const result = await page.evaluate(async backend => {
      const url = '/tests/fixtures/rtt-cases.ts';
      const { prepareRttContext, rttProgram } = await import(/* @vite-ignore */ url) as typeof RttCases;
      const { gl, hooks, selectedCore, dispose } = await prepareRttContext(backend, 6, 2);
      try {
        const active = rttProgram(gl);
        const z = gl.getUniformLocation(active, 'u_z');
        const color = gl.getUniformLocation(active, 'u_color');
        const other = rttProgram(gl);
        const otherColor = gl.getUniformLocation(other, 'u_color');
        const inactive = rttProgram(gl, undefined, 'precision mediump float; void main(){gl_FragColor=vec4(1.,1.,0.,1.);}');
        const setColor = (r: number, g: number, b: number) => gl.uniform4f(color, r, g, b, 1);
        const draw = () => gl.drawArrays(gl.TRIANGLES, 0, 6);
        const viewport = (x: number) => gl.viewport(x, 0, 1, 2);
        gl.useProgram(active);
        viewport(0);
        setColor(1, 0, 0);
        draw();
        gl.flush();
        const many = (rewriteFragment: boolean, x: number) => {
          viewport(x);
          const before = hooks?.stats.uploadedBytes ?? 0;
          for (let i = 0; i < 1100; i++) {
            if (rewriteFragment) setColor(1, 0, 0);
            gl.uniform1f(z, i % 2 === 0 ? 0 : 0.5);
            draw();
          }
          gl.flush();
          return (hooks?.stats.uploadedBytes ?? 0) - before;
        };
        const reused = many(false, 1);
        const rewritten = many(true, 1);
        viewport(2);
        draw(); // An unchanged JS hint on the first draw after upload.
        viewport(6);
        setColor(0, 1, 0);
        draw(); // Emitted by the core but clipped by BrowserHost before staging.
        viewport(3);
        draw();
        gl.useProgram(other);
        viewport(4);
        gl.uniform4f(otherColor, 0, 0, 1, 1);
        draw();
        gl.useProgram(inactive);
        viewport(5);
        draw();
        gl.useProgram(active);
        viewport(3);
        draw();
        const pixels = new Uint8Array(24);
        gl.readPixels(0, 0, 6, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return { selectedCore, pixels: [...pixels], reused, rewritten, error: gl.getError(), gpuErrors: hooks?.errors ?? [] };
      } finally { await dispose(); }
    }, backend);
    expect(result.selectedCore).toBe(backend);
    expect(result.error).toBe(0);
    expect(result.gpuErrors).toEqual([]);
    expect(result.pixels).toEqual([
      255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255,
      0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255,
    ]);
    if (backend !== 'native') {
      expect(result.reused).toBeGreaterThan(0);
      expect(result.reused).toBeLessThan(result.rewritten * 0.6);
    }
  });
}

for (const backend of ['native', 'js', 'rust'] as const) {
  test(`256 equal vertex blocks use one scene binding and retain exact pixels on ${backend}`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const result = await page.evaluate(async backend => {
      const url = '/tests/fixtures/rtt-cases.ts';
      const { prepareRttContext, rttProgram } = await import(/* @vite-ignore */ url) as typeof RttCases;
      const { gl, hooks, dispose } = await prepareRttContext(backend, 2, 2);
      const original = hooks && GPURenderPassEncoder.prototype.setBindGroup;
      try {
        const program = rttProgram(gl,
          'attribute vec2 a_position; uniform vec4 u_rgba; varying mediump vec4 color;' +
          'void main(){gl_Position=vec4(a_position,0.,1.);color=u_rgba;}',
          'precision mediump float; varying mediump vec4 color; void main(){gl_FragColor=color;}');
        const location = gl.getUniformLocation(program, 'u_rgba');
        const triangle = [-1, -1, 3, -1, -1, 3];
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([...triangle, ...triangle]), gl.STATIC_DRAW);
        const draw = (i: number) => gl.drawArrays(gl.TRIANGLES, (i % 2) * 3, 3);
        // Warm both footprints and the persistent driver buffer separately.
        gl.uniform4f(location, 0, 0, 1, 1);
        draw(0); draw(1); gl.flush();
        let sceneBinds = 0;
        if (original) GPURenderPassEncoder.prototype.setBindGroup = function (
          this: GPURenderPassEncoder, ...args: unknown[]) {
          if (args[0] === 0 && args[2] !== undefined) sceneBinds++;
          Reflect.apply(original, this, args);
        };
        const before = hooks && { ...hooks.stats };
        const reused = new Float32Array(6).subarray(1, 5);
        for (let i = 0; i < 256; i++) {
          const values = i % 2 ? reused : new Float32Array(4);
          values.set([1, 0, 1, 1]);
          gl.uniform4fv(location, values);
          values.fill(0);
          draw(i);
        }
        gl.flush();
        const measured = before && hooks && { bytes: hooks.stats.uploadedBytes - before.uploadedBytes,
          draws: hooks.stats.physicalDraws - before.physicalDraws, sceneBinds };
        gl.flush();
        const pixels = new Uint8Array(16);
        gl.readPixels(0, 0, 2, 2, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return { measured, pixels: [...pixels], error: gl.getError(), gpuErrors: hooks?.errors ?? [] };
      } finally {
        if (original) GPURenderPassEncoder.prototype.setBindGroup = original;
        await dispose();
      }
    }, backend);
    expect(result.pixels).toEqual(Array.from({ length: 4 }, () => [255, 0, 255, 255]).flat());
    expect(result.error).toBe(0);
    expect(result.gpuErrors).toEqual([]);
    if (backend !== 'native') expect(result.measured).toEqual({ bytes: 16, draws: 256, sceneBinds: 1 });
  });
}
