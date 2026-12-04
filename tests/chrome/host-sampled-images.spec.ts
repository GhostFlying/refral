import { expect, test } from '@playwright/test';
import type * as RttCases from '../fixtures/rtt-cases';

for (const backend of ['native', 'js', 'rust'] as const) {
  test(`mip sampling sees ordered framebuffer clear and draw without changing earlier draws on ${backend}`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const result = await page.evaluate(async backend => {
      const url = '/tests/fixtures/rtt-cases.ts';
      const { prepareRttContext, rttProgram, rttTexture } = await import(/* @vite-ignore */ url) as typeof RttCases;
      const { gl, selectedCore, dispose, hooks } = await prepareRttContext(backend, 8, 4);
      try {
        const red = new Uint8Array(4 * 4 * 4);
        for (let offset = 0; offset < red.length; offset += 4) red.set([255, 0, 0, 255], offset);
        const texture = rttTexture(gl, 4, 4, red);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST);
        gl.generateMipmap(gl.TEXTURE_2D);
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        const sample = rttProgram(gl, undefined, `precision mediump float;
          uniform sampler2D u_texture;
          void main() { gl_FragColor = texture2D(u_texture, vec2(0.5)); }`);
        const paint = rttProgram(gl, undefined, `precision mediump float;
          void main() { gl_FragColor = vec4(0., 0., 1., 1.); }`);
        const band = (x: number) => {
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.useProgram(sample);
          gl.viewport(x, 0, 2, 4);
          gl.drawArrays(gl.TRIANGLES, 0, 6);
        };
        band(0);
        band(2);

        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.clearColor(0, 1, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        band(4);

        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.useProgram(paint);
        gl.viewport(0, 0, 4, 4);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        band(6);

        const pixels = new Uint8Array(8 * 4);
        gl.readPixels(0, 1, 8, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return { selectedCore, complete: status === gl.FRAMEBUFFER_COMPLETE, pixels: [...pixels], error: gl.getError(),
          validation: hooks?.errors ?? [] };
      } finally { await dispose(); }
    }, backend);
    const red = [255, 0, 0, 255], green = [0, 255, 0, 255], blue = [0, 0, 255, 255];
    expect(result).toEqual({ selectedCore: backend, complete: true, error: 0, validation: [],
      pixels: [...red, ...red, ...red, ...red, ...green, ...green, ...blue, ...blue] });
  });
}
