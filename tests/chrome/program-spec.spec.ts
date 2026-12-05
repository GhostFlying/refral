import { expect, test } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { programCaseNames } from '../fixtures/case-names';
import type { ProgramCaseName } from '../fixtures/case-names';
import type { runCase } from '../fixtures/runtime-cases';
import fixtures from '../../fixtures.lock.json' with { type: 'json' };

interface Region { x: number; width: number; color: readonly number[] }
const red = [255, 0, 0, 255];
const green = [0, 255, 0, 255];
const blue = [0, 0, 255, 255];
const black = [0, 0, 0, 255];
const expected: Record<ProgramCaseName, { observed: Record<string, unknown>; regions: Region[] }> = {
  'failed-current-program-relink': {
    observed: { replacementCompiled: true, linked: false, currentProgramRetained: true,
      linkError: 0, oldLocationError: 0x0502, drawError: 0x0502, finalError: 0 },
    regions: [{ x: 0, width: 64, color: [255, 127, 0, 255] }],
  },
  'successful-relink-reset': {
    observed: { linked: true, currentProgramRetained: true, linkError: 0,
      freshLocation: true, locationPresent: true, resetUniform: [0, 0, 0, 0], oldLocationError: 0x0502,
      resetDrawError: 0, finalError: 0 },
    regions: [{ x: 0, width: 16, color: red }, { x: 16, width: 16, color: black },
      { x: 32, width: 32, color: green }],
  },
  'shader-source-compile-executable': {
    observed: { sourceUpdated: true, linkedAfterSource: true, sourceDrawError: 0,
      replacementCompiled: true, linkedAfterCompile: true, compileDrawError: 0,
      invalidShaderCompiled: false, linkedAfterFailedCompile: true,
      failedCompileDrawError: 0, currentProgramRetained: true, finalError: 0 },
    regions: [{ x: 0, width: 16, color: red }, { x: 16, width: 16, color: green },
      { x: 32, width: 16, color: blue }, { x: 48, width: 16, color: [255, 255, 255, 255] }],
  },
  'detached-deleted-shader-executable': {
    observed: { attachedCount: 0, shadersDeleted: true, linked: true,
      currentProgramRetained: true, removalError: 0, drawError: 0, finalError: 0 },
    regions: [{ x: 0, width: 32, color: red }, { x: 32, width: 32, color: blue }],
  },
  'shader-source-code-units': {
    observed: { sourcePreserved: true, sourceError: 0, finalError: 0 },
    regions: [{ x: 0, width: 64, color: black }],
  },
};

type Result = Awaited<ReturnType<typeof runCase>>;

function regionDifferences(result: Result, regions: Region[]) {
  const failures: { x: number; mismatchedChannels: number; maxDifference: number }[] = [];
  for (const region of regions) {
    let mismatchedChannels = 0;
    let maxDifference = 0;
    for (let y = 0; y < result.height; y++) {
      for (let x = region.x; x < region.x + region.width; x++) {
        for (let channel = 0; channel < 4; channel++) {
          const difference = Math.abs(result.pixels[(y * result.width + x) * 4 + channel]! - region.color[channel]!);
          if (difference > 1) mismatchedChannels++;
          maxDifference = Math.max(maxDifference, difference);
        }
      }
    }
    failures.push({ x: region.x, mismatchedChannels, maxDifference });
  }
  return failures;
}

for (const name of programCaseNames) {
  test(`program specification ${name}`, async ({ page, browser }) => {
    await page.goto('/tests/fixtures/runner.html');
    const results: Result[] = [];
    for (const backend of ['native', 'refral'] as const) {
      const result = await page.evaluate(async ({ name, backend }) => {
        const path = '/tests/fixtures/runtime-cases.ts';
        const { runCase } = await import(/* @vite-ignore */ path);
        return runCase(name, backend);
      }, { name, backend });
      results.push(result);
    }
    const directory = `artifacts/program-spec/${name}`;
    await mkdir(directory, { recursive: true });
    const pixels = results.map(result => ({ backend: result.backend,
      regions: regionDifferences(result, expected[name].regions) }));
    const configuration = { width: 64, height: 64, tolerance: 1, dpr: 1,
      alpha: false, depth: true, stencil: false, antialias: false, preserveDrawingBuffer: true };
    await writeFile(`${directory}/result.json`, JSON.stringify({
      specificationRevision: fixtures.cts.revision, browserVersion: browser.version(),
      configuration, expected: expected[name], pixels, results,
    }, null, 2) + '\n');
    for (const result of results) {
      const png = new PNG({ width: result.width, height: result.height });
      for (let row = 0; row < result.height; row++) {
        png.data.set(result.pixels.slice(row * result.width * 4, (row + 1) * result.width * 4),
          (result.height - 1 - row) * result.width * 4);
      }
      await writeFile(`${directory}/${result.backend}.png`, PNG.sync.write(png));
    }
    for (const result of results) {
      expect(result.observed, `${result.backend} required program state`).toMatchObject(expected[name].observed);
      expect(result.validationErrors, `${result.backend} GPU diagnostics`).toEqual([]);
      if (name === 'shader-source-code-units') {
        expect((result.observed.codeUnits as number[]).slice(0, 13)).toEqual([
          47, 47, 32, 0xd800, 32, 0, 32, 0xdc00, 32, 0xd83d, 0xde80, 13, 10,
        ]);
      }
    }
    for (const result of pixels) {
      expect(result.regions.every(region => region.mismatchedChannels === 0), JSON.stringify(result)).toBe(true);
    }
    expect(results[1]!.observed).toEqual(results[0]!.observed);
  });
}

for (const kind of ['js', 'rust'] as const) {
  test(`${kind} typed submission observes reentrant resize, relink, loss and restore`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const actual = await page.evaluate(async core => {
      const path = '/packages/webgl/src/index.ts';
      const { createWebGLOnWebGPU, getTestingHooks }: typeof import('@refral/webgl') = await import(/* @vite-ignore */ path);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 2;
      document.body.append(canvas);
      const gl = await createWebGLOnWebGPU(canvas, { version: 1, core, antialias: false, preserveDrawingBuffer: true });
      const hooks = getTestingHooks(gl);
      const shader = (type: number, source: string) => {
        const s = gl.createShader(type)!;
        gl.shaderSource(s, source);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? '');
        return s;
      };
      const setup = () => {
        const p = gl.createProgram()!;
        gl.attachShader(p, shader(gl.VERTEX_SHADER,
          'attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }'));
        gl.attachShader(p, shader(gl.FRAGMENT_SHADER,
          'precision mediump float; uniform vec3 tint; uniform float scale; void main() { gl_FragColor = vec4(tint * scale, 1.0); }'));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? '');
        gl.useProgram(p);
        return p;
      };
      try {
        const p = setup();
        const tint = gl.getUniformLocation(p, 'tint')!;
        const scale = gl.getUniformLocation(p, 'scale')!;
        const { uniform1f, uniform3fv, drawArrays } = gl;
        const location = gl.getAttribLocation(p, 'p');
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
        gl.enableVertexAttribArray(location);
        const color = new Float32Array([1, 0, 0]);
        uniform3fv.call(gl, tint, color);
        uniform1f.call(gl, scale, 1);
        drawArrays.call(gl, gl.TRIANGLES, 0, 3);
        const calls: string[] = [];
        Reflect.apply(drawArrays, gl, [{ valueOf() {
          calls.push('resize');
          canvas.width = 4;
          gl.viewport(0, 0, 4, 2);
          color.set([0, 1, 0]);
          uniform3fv.call(gl, tint, color);
          color.fill(0);
          return gl.TRIANGLES;
        } }, 0, 3]);
        const rgba = new Uint8Array(4);
        gl.readPixels(3, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
        const errors = [gl.getError()];
        Reflect.apply(uniform1f, gl, [scale, { valueOf() { calls.push('relink'); gl.linkProgram(p); return 1; } }]);
        errors.push(gl.getError());
        const reset = gl.getUniform(p, gl.getUniformLocation(p, 'scale')!);

        const loss = gl.getExtension('WEBGL_lose_context')!;
        const lost = new Promise<void>(resolve => canvas.addEventListener('webglcontextlost', event => {
          event.preventDefault();
          resolve();
        }, { once: true }));
        const restored = new Promise<void>(resolve =>
          canvas.addEventListener('webglcontextrestored', () => resolve(), { once: true }));
        Reflect.apply(uniform1f, gl, [gl.getUniformLocation(p, 'scale'), {
          valueOf() { calls.push('lose'); loss.loseContext(); return 1; },
        }]);
        Reflect.apply(uniform1f, gl, [undefined, { valueOf() { calls.push('lost conversion'); return -0; } }]);
        errors.push(gl.getError(), gl.getError());
        await lost;
        loss.restoreContext();
        await restored;
        uniform1f.call(gl, scale, 1);
        errors.push(gl.getError());
        const fresh = setup();
        const freshScale = gl.getUniformLocation(fresh, 'scale')!;
        uniform1f.call(gl, freshScale, -0);
        const negativeZero = Object.is(gl.getUniform(fresh, freshScale), -0);
        errors.push(gl.getError());
        return { core: hooks.core, calls, rgba: [...rgba], reset, errors, negativeZero, diagnostics: [...hooks.errors] };
      } finally {
        await hooks.dispose();
        canvas.remove();
      }
    }, kind);
    expect(actual).toEqual({ core: kind, calls: ['resize', 'relink', 'lose', 'lost conversion'],
      rgba: green, reset: 0, errors: [0, 0x502, 0x9242, 0, 0x502, 0], negativeZero: true, diagnostics: [] });
  });
}
