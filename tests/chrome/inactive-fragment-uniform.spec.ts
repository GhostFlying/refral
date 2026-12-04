import { expect, test } from '@playwright/test';
import type * as RttCases from '../fixtures/rtt-cases';

for (const backend of ['native', 'js', 'rust'] as const) {
  test(`switches fragment uniform layouts without disturbing vertex updates on ${backend}`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const result = await page.evaluate(async backend => {
      const url = '/tests/fixtures/rtt-cases.ts';
      const { prepareRttContext, rttProgram } = await import(/* @vite-ignore */ url) as typeof RttCases;
      const { gl, selectedCore, dispose } = await prepareRttContext(backend, 3, 2);
      try {
        const vertex = 'attribute vec2 a_position; uniform vec4 tint; varying vec4 col; void main(){gl_Position=vec4(a_position,0.,1.);col=tint;}';
        const noFragment = rttProgram(gl, vertex, 'precision mediump float; varying vec4 col; uniform vec4 unused; void main(){gl_FragColor=col;}');
        const unusedLocation = gl.getUniformLocation(noFragment, 'unused');
        const tint = gl.getUniformLocation(noFragment, 'tint');
        const draw = (left: number) => {
          gl.viewport(left, 0, 1, 2); gl.drawArrays(gl.TRIANGLES, 0, 6);
        };
        gl.uniform4f(tint, 1, 0, 0, 1); draw(0);
        const both = rttProgram(gl, vertex, 'precision mediump float; varying vec4 col; uniform vec4 addend; void main(){gl_FragColor=col+addend;}');
        gl.uniform4f(gl.getUniformLocation(both, 'tint'), 0, 0, 0, 1);
        gl.uniform4f(gl.getUniformLocation(both, 'addend'), 0, 1, 0, 0); draw(1);
        gl.useProgram(noFragment); gl.uniform4f(tint, 0, 0, 1, 1); draw(2);
        const pixels = new Uint8Array(12);
        gl.readPixels(0, 0, 3, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return { selectedCore, unusedLocation, pixels: [...pixels], error: gl.getError() };
      } finally { await dispose(); }
    }, backend);
    expect(result).toEqual({ selectedCore: backend, unusedLocation: null,
      pixels: [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255], error: 0 });
  });
}
