import { expect, test } from '@playwright/test';

for (const core of ['js', 'rust'] as const) for (const preserveDrawingBuffer of [false, true]) {
  test(`${core} chunk splits retain default color, depth and stencil (preserve: ${preserveDrawingBuffer})`, async ({ page }) => {
    await page.goto('/packages/compiler/test/browser.html');
    const result = await page.evaluate(async ({ core, preserveDrawingBuffer }) => {
      const hostURL = '/packages/browser-host/src/draw-runs.ts';
      const runtimeURL = '/packages/webgl/src/index.ts';
      const { chunkDrawTesting } = await import(hostURL) as typeof import('../../packages/browser-host/src/draw-runs.js');
      const { createWebGLOnWebGPU, getTestingHooks } = await import(runtimeURL) as typeof import('../../packages/webgl/src/index.js');
      const canvas = document.createElement('canvas');
      canvas.width = 4;
      canvas.height = 1;
      chunkDrawTesting.set(canvas, 2);
      const context = await createWebGLOnWebGPU(canvas, {
        version: 1, core, preserveDrawingBuffer, depth: true, stencil: true, antialias: false, runPolicy: 'ordinary',
      });
      const hooks = getTestingHooks(context);
      const gl = context as unknown as WebGLRenderingContext;
      const compile = (type: number, source: string) => {
        const shader = gl.createShader(type)!;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? '');
        return shader;
      };
      const program = gl.createProgram()!;
      gl.attachShader(program, compile(gl.VERTEX_SHADER, `
        attribute vec2 position; uniform float z;
        void main() { gl_Position = vec4(position, z, 1.0); }`));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, `
        precision mediump float; uniform vec4 color;
        void main() { gl_FragColor = color; }`));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? '');
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const position = gl.getAttribLocation(program, 'position');
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, Uint16Array.of(0, 1, 2), gl.STATIC_DRAW);
      const color = gl.getUniformLocation(program, 'color');
      const z = gl.getUniformLocation(program, 'z');
      const draw = () => gl.drawElements(gl.TRIANGLES, 3, gl.UNSIGNED_SHORT, 0);
      const read = () => {
        const pixels = new Uint8Array(16);
        gl.readPixels(0, 0, 4, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return [...pixels];
      };

      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.STENCIL_TEST);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(0, 0, 2, 1);
      gl.stencilFunc(gl.ALWAYS, 1, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
      gl.uniform4f(color, 1, 0, 0, 1);
      draw();
      draw(); // Hits threshold. Equal depth leaves the first draw intact.

      gl.scissor(2, 0, 1, 1);
      gl.clearColor(0, 1, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.scissor(0, 0, 1, 1);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
      gl.uniform4f(color, 0, 0, 1, 1);
      gl.uniform1f(z, 0.5);
      draw(); // Fails only if the previous depth was stored and loaded.
      gl.scissor(1, 0, 1, 1);
      gl.stencilFunc(gl.EQUAL, 1, 0xff);
      gl.uniform4f(color, 0, 1, 1, 1);
      gl.uniform1f(z, -0.5);
      draw(); // Passes only if the previous stencil was stored and loaded.

      const beforeFlush = read();
      gl.flush();
      const afterFlush = read();
      await hooks.device.queue.onSubmittedWorkDone();
      const evidence = { beforeFlush, afterFlush, error: gl.getError(),
        diagnostics: hooks.errors.slice(), chunks: hooks.stats.chunkSubmits };
      await hooks.dispose();
      return evidence;
    }, { core, preserveDrawingBuffer });
    const expected = [255, 0, 0, 255, 0, 255, 255, 255, 0, 255, 0, 255, 0, 0, 0, 255];
    expect(result).toEqual({ beforeFlush: expected, afterFlush: expected, error: 0, diagnostics: [], chunks: 2 });
  });
}
