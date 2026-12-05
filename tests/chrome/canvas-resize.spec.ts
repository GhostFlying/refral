import { expect, test } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';

test('HTML canvas assignments preserve equal-size attachments and the GL viewport', async ({ page }) => {
  await page.goto('/tests/fixtures/runner.html');
  const rows = await page.evaluate(async () => {
    const path = '/packages/webgl/src/index.ts';
    const { createWebGLOnWebGPU, getTestingHooks }: typeof import('@refral/webgl') = await import(/* @vite-ignore */ path);
    const rows = [];
    for (const visibility of ['visible', 'hidden', 'detached'] as const) for (const core of ['native', 'js', 'rust'] as const) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 3;
      canvas.hidden = visibility === 'hidden';
      if (visibility !== 'detached') document.body.appendChild(canvas);
      const attributes = { antialias: false, preserveDrawingBuffer: false };
      const gl = core === 'native' ? (canvas.getContext('webgl', attributes) as WebGLRenderingContext) :
        await createWebGLOnWebGPU(canvas, { version: 1, core, ...attributes });
      const hooks = core === 'native' ? null : getTestingHooks(gl);
      try {
        const surface = hooks ? canvas.getContext('webgpu') : null;
        const pixel = () => {
          const result = new Uint8Array(4);
          gl.readPixels(1, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, result);
          return [...result];
        };
        const sink = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
        const copy = () => {
          sink.globalCompositeOperation = 'copy';
          sink.drawImage(canvas, 0, 0);
          return Array.from(sink.getImageData(1, 0, 1, 1).data);
        };
        const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        gl.viewport(1, 0, 2, 2);
        gl.clearColor(0, 1, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        const green = pixel();
        const published = surface?.getCurrentTexture();
        canvas.width = canvas.width;
        const replaced = surface ? published !== surface.getCurrentTexture() : null;
        const afterWidth = pixel();
        const afterWidthCopy = copy();
        canvas.setAttribute('height', String(canvas.height));
        const afterHeight = pixel();
        gl.clearColor(1, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        canvas.width = 5;
        const afterResize = pixel();
        gl.clear(gl.COLOR_BUFFER_BIT);
        canvas.width = 6;
        canvas.width = 5;
        const afterRoundTrip = pixel();
        gl.clear(gl.COLOR_BUFFER_BIT);
        await Promise.resolve();
        canvas.height = canvas.height;
        await Promise.resolve();
        const microtaskCopy = copy();
        const afterMicrotask = pixel();
        gl.clear(gl.COLOR_BUFFER_BIT);
        await frame();
        await frame();
        canvas.width = canvas.width;
        const composedCopy = copy();
        const afterComposite = pixel();
        const size = [gl.drawingBufferWidth, gl.drawingBufferHeight];
        const viewport = Array.from(gl.getParameter(gl.VIEWPORT) as Int32Array);
        await hooks?.device.queue.onSubmittedWorkDone();
        const error = gl.getError();
        const errors = hooks ? [...hooks.errors] : [];
        gl.clearColor(0, 1, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        canvas.width = canvas.width;
        // The sole consumer following this assignment is the unmodified platform Canvas2D API.
        const domOnly = copy();
        rows.push({ core, actual: hooks?.core ?? 'native', visibility, green, replaced, afterWidth, afterHeight, afterResize,
          domOnly, afterWidthCopy, microtaskCopy, composedCopy, afterRoundTrip, afterMicrotask, afterComposite,
          size, viewport, error, errors });
      } finally {
        if (hooks) await hooks.dispose();
        canvas.remove();
      }
    }
    return rows;
  });
  await mkdir('artifacts/resize', { recursive: true });
  await writeFile('artifacts/resize/attachment-observation.json', JSON.stringify(rows, null, 2) + '\n');
  for (const row of rows) {
    expect(row.actual).toBe(row.core);
    expect(row.green).toEqual([0, 255, 0, 255]);
    expect(row.afterWidth, row.core).toEqual(row.green);
    expect(row.afterWidthCopy, row.core).toEqual(row.green);
    expect(row.microtaskCopy, row.core).toEqual([255, 0, 0, 255]);
    expect(row.afterHeight, row.core).toEqual(row.green);
    expect(row.afterResize, row.core).toEqual([0, 0, 0, 0]);
    expect(row.afterRoundTrip, row.core).toEqual([0, 0, 0, 0]);
    expect(row.afterMicrotask, row.core).toEqual([255, 0, 0, 255]);
    expect(row.afterComposite, row.core).toEqual(row.visibility === 'visible' ? [0, 0, 0, 0] : [255, 0, 0, 255]);
    if (row.core === 'native') expect(row.domOnly).toEqual(row.green);
    expect(row.size).toEqual([5, 3]);
    expect(row.viewport).toEqual([1, 0, 2, 2]);
    expect(row.error).toBe(0);
    expect(row.errors).toEqual([]);
  }
});

for (const core of ['js', 'rust'] as const) {
  test(`synchronous resize guard avoids stable polls and backs off under DOM churn on ${core}`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const result = await page.evaluate(async core => {
      const path = '/packages/webgl/src/index.ts';
      const { createWebGLOnWebGPU, getTestingHooks }: typeof import('@refral/webgl') = await import(/* @vite-ignore */ path);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 4;
      const unrelated = document.createElement('div');
      document.body.append(canvas, unrelated);
      const gl = await createWebGLOnWebGPU(canvas, {
        version: 1, core, antialias: false, preserveDrawingBuffer: true, depth: true, stencil: true,
      });
      const hooks = getTestingHooks(gl);
      const nativeTakeRecords = MutationObserver.prototype.takeRecords;
      let nativePolls = 0;
      MutationObserver.prototype.takeRecords = function () {
        nativePolls++;
        return nativeTakeRecords.call(this);
      };
      const counters = () => ({
        hits: hooks.stats.canvasResizeGuardHits, polls: hooks.stats.canvasResizePolls,
        invalidations: hooks.stats.canvasResizeFalseInvalidations, rearms: hooks.stats.canvasResizeRearms, nativePolls,
      });
      const pixel = () => {
        const out = new Uint8Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
        return [...out];
      };
      const draw = () => gl.drawArrays(gl.TRIANGLES, 0, 3);
      try {
        const program = gl.createProgram()!;
        for (const [kind, code] of [[gl.VERTEX_SHADER,
          'attribute vec2 pos; void main() { gl_Position = vec4(pos, 0.0, 1.0); }'], [gl.FRAGMENT_SHADER,
          'precision mediump float; void main() { gl_FragColor = vec4(0.0, 1.0, 0.0, 1.0); }']] as const) {
          const shader = gl.createShader(kind)!;
          gl.shaderSource(shader, code);
          gl.compileShader(shader);
          gl.attachShader(program, shader);
        }
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'link failed');
        gl.useProgram(program);
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, Float32Array.of(-1, -1, 3, -1, -1, 3), gl.STATIC_DRAW);
        const loc = gl.getAttribLocation(program, 'pos');
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
        gl.enableVertexAttribArray(loc);

        const before = counters();
        const drawStart = hooks.stats.draws;
        for (let i = 0; i < 20_000; i++) draw();
        gl.flush();
        const stable = counters();
        const draws = hooks.stats.draws - drawStart;
        const stablePixel = pixel();
        await hooks.device.queue.onSubmittedWorkDone();

        const startChurn = counters();
        const textureBytes = hooks.stats.allocatedTextureBytes;
        for (let i = 0; i < 2_048; i++) {
          unrelated.toggleAttribute('data-churn');
          draw();
        }
        gl.flush();
        const churn = counters();
        const churnPixel = pixel();
        await hooks.device.queue.onSubmittedWorkDone();
        const churnTextureBytes = hooks.stats.allocatedTextureBytes;

        // Force four consecutive false invalidations from a stable token.
        for (let i = 0; i < 70; i++) draw();
        gl.flush();
        for (let i = 0; i < 4; i++) {
          unrelated.toggleAttribute('data-churn');
          draw();
        }
        gl.flush();
        const beforeResize = counters();
        canvas.width = 5;
        canvas.width = 4;
        const resizedPixel = pixel();
        const backoffResize = counters();

        for (let i = 0; i < 70; i++) draw();
        gl.flush();
        const recovered = counters();
        const restoredPixel = pixel();

        // Prove equal-size writes retain both attachments independently, and
        // that an effective resize round trip also resets both independently.
        gl.clearColor(1, 0, 0, 1);
        gl.clearDepth(0.25);
        gl.clearStencil(3);
        const reset = () => gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
        reset();
        gl.enable(gl.DEPTH_TEST);
        canvas.width = canvas.width;
        draw();
        const retainedDepth = pixel();
        canvas.width = 5;
        canvas.width = 4;
        draw();
        const resetDepth = pixel();
        gl.disable(gl.DEPTH_TEST);
        reset();
        gl.enable(gl.STENCIL_TEST);
        gl.stencilFunc(gl.EQUAL, 0, 255);
        canvas.height = canvas.height;
        draw();
        const retainedStencil = pixel();
        canvas.height = 5;
        canvas.height = 4;
        draw();
        const resetStencil = pixel();
        return {
          core: hooks.core, before, stable, draws, stablePixel, churnPixel, startChurn, churn, textureBytes, churnTextureBytes,
          beforeResize, resizedPixel, backoffResize, recovered, restoredPixel, retainedDepth, resetDepth,
          retainedStencil, resetStencil, error: gl.getError(), errors: [...hooks.errors],
        };
      } finally {
        MutationObserver.prototype.takeRecords = nativeTakeRecords;
        await hooks.dispose();
        canvas.remove();
        unrelated.remove();
      }
    }, core);
    const directory = 'artifacts/perf-investigation/task-168';
    await mkdir(directory, { recursive: true });
    await writeFile(`${directory}/resize-counters-${core}.json`, JSON.stringify(result, null, 2) + '\n');
    const green = [0, 255, 0, 255];
    const red = [255, 0, 0, 255];
    expect(result.core).toBe(core);
    expect(result.draws).toBe(20_000);
    expect(result.stable.hits - result.before.hits).toBeGreaterThanOrEqual(19_999);
    expect(result.stable.polls - result.before.polls).toBeLessThanOrEqual(2);
    expect(result.stablePixel).toEqual(green);
    expect(result.churn.rearms - result.startChurn.rearms).toBeLessThan(140);
    expect(result.churn.invalidations - result.startChurn.invalidations).toBeGreaterThan(60);
    expect(result.churn.polls - result.startChurn.polls).toBeGreaterThanOrEqual(2_048);
    expect(result.churnPixel).toEqual(green);
    expect(result.churnTextureBytes).toBe(result.textureBytes);
    expect(result.resizedPixel).toEqual([0, 0, 0, 0]);
    expect(result.backoffResize.rearms).toBe(result.beforeResize.rearms);
    expect(result.backoffResize.polls).toBeGreaterThan(result.beforeResize.polls);
    expect(result.recovered.rearms).toBeGreaterThan(result.backoffResize.rearms);
    expect(result.recovered.hits).toBeGreaterThan(result.backoffResize.hits);
    expect(result.restoredPixel).toEqual(green);
    expect(result.retainedDepth).toEqual(red);
    expect(result.resetDepth).toEqual(green);
    expect(result.retainedStencil).toEqual(red);
    expect(result.resetStencil).toEqual(green);
    for (const snapshot of [result.before, result.stable, result.startChurn, result.churn, result.beforeResize,
      result.backoffResize, result.recovered]) expect(snapshot.polls).toBe(snapshot.nativePolls);
    expect(result.error).toBe(0);
    expect(result.errors).toEqual([]);
  });

  test(`synchronous resize observation follows HTML attributes and light-tree eligibility on ${core}`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const result = await page.evaluate(async core => {
      const path = '/packages/webgl/src/index.ts';
      const { createWebGLOnWebGPU, getTestingHooks }: typeof import('@refral/webgl') = await import(/* @vite-ignore */ path);
      const canvas = document.createElement('canvas');
      canvas.width = 4;
      canvas.height = 2;
      const parent = document.createElement('div');
      const shadow = document.createElement('div');
      const root = shadow.attachShadow({ mode: 'open' });
      const iframe = document.createElement('iframe');
      parent.append(canvas);
      document.body.append(parent, shadow, iframe);
      const gl = await createWebGLOnWebGPU(canvas, {
        version: 1, core, antialias: false, preserveDrawingBuffer: true,
      });
      const hooks = getTestingHooks(gl);
      const pixel = () => {
        const out = new Uint8Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
        return [...out];
      };
      const sink = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
      sink.globalCompositeOperation = 'copy';
      const copy = () => {
        sink.drawImage(canvas, 0, 0);
        return [...sink.getImageData(0, 0, 1, 1).data];
      };
      const red = (width = 4) => {
        canvas.width = width;
        gl.clearColor(1, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.flush();
      };
      const cases: [string, number, () => void][] = [
        ['namedNodeMap', 4, () => {
          const attr = document.createAttribute('width');
          attr.value = '5';
          canvas.attributes.setNamedItem(attr);
        }],
        ['attrValue', 4, () => { canvas.attributes.getNamedItem('width')!.value = '5'; }],
        ['setAttribute', 4, () => canvas.setAttribute('width', '5')],
        ['nullNamespace', 4, () => canvas.setAttributeNS(null, 'width', '5')],
        ['otherNamespace', 4, () => canvas.setAttributeNS('urn:refral:test', 'x:width', '99')],
        ['noncanonical', 4, () => canvas.setAttribute('width', '0004')],
        ['removeAttribute', 4, () => canvas.removeAttribute('width')],
        ['absentSameEffective', 300, () => canvas.attributes.removeNamedItem('width')],
        ['invalidSameEffective', 300, () => canvas.setAttribute('width', 'not a dimension')],
        ['zero', 4, () => { canvas.width = 0; }],
        ['oversize', 4, () => { canvas.width = hooks.device.limits.maxTextureDimension2D + 1; }],
      ];
      try {
        gl.viewport(0, 0, 3, 2);
        const mutations = cases.map(([label, width, change]) => {
          red(width);
          change();
          return { label, pixel: pixel(), width: canvas.width, buffer: gl.drawingBufferWidth };
        });
        const roundTrip = () => { canvas.width = 5; canvas.width = 4; };
        red();
        const connectedHits = hooks.stats.canvasResizeGuardHits;
        pixel();
        const hitWhileConnected = hooks.stats.canvasResizeGuardHits > connectedHits;
        red();
        const startTransitions = hooks.stats.canvasResizeGuardHits;
        parent.remove();
        roundTrip();
        const detached = pixel();
        red();
        root.append(canvas);
        roundTrip();
        const shadowed = pixel();
        red();
        iframe.contentDocument!.body.append(canvas);
        roundTrip();
        const adopted = pixel();
        const endTransitions = hooks.stats.canvasResizeGuardHits;
        parent.append(canvas);
        document.body.append(parent);
        red();
        const beforeReattachHit = hooks.stats.canvasResizeGuardHits;
        pixel();
        const hitAfterReattach = hooks.stats.canvasResizeGuardHits > beforeReattachHit;

        // An overridden XPath surface is not eligible for rearming after a
        // dirty token. The override itself must never be invoked by the host.
        let overrideCalls = 0;
        Object.defineProperty(document, 'evaluate', { configurable: true, get() { overrideCalls++; throw new Error(); } });
        const rearmsBeforeOverride = hooks.stats.canvasResizeRearms;
        try {
          roundTrip();
          const overridden = pixel();
          const rearmsDuringOverride = hooks.stats.canvasResizeRearms;
          red();
          await Promise.resolve();
          canvas.width = canvas.width;
          await Promise.resolve();
          const retainedPublication = copy();
          await hooks.device.queue.onSubmittedWorkDone();
          return { mutations, detached, shadowed, adopted, startTransitions, endTransitions, hitWhileConnected,
            hitAfterReattach, overridden, overrideCalls, rearmsBeforeOverride, rearmsDuringOverride, retainedPublication,
            limit: hooks.device.limits.maxTextureDimension2D,
            viewport: Array.from(gl.getParameter(gl.VIEWPORT) as Int32Array), error: gl.getError(), errors: [...hooks.errors] };
        } finally {
          Reflect.deleteProperty(document, 'evaluate');
        }
      } finally {
        await hooks.dispose();
        parent.remove();
        shadow.remove();
        iframe.remove();
      }
    }, core);
    const transparent = [0, 0, 0, 0];
    const red = [255, 0, 0, 255];
    expect(result.mutations).toEqual([
      { label: 'namedNodeMap', pixel: transparent, width: 5, buffer: 5 },
      { label: 'attrValue', pixel: transparent, width: 5, buffer: 5 },
      { label: 'setAttribute', pixel: transparent, width: 5, buffer: 5 },
      { label: 'nullNamespace', pixel: transparent, width: 5, buffer: 5 },
      { label: 'otherNamespace', pixel: red, width: 4, buffer: 4 },
      { label: 'noncanonical', pixel: red, width: 4, buffer: 4 },
      { label: 'removeAttribute', pixel: transparent, width: 300, buffer: 300 },
      { label: 'absentSameEffective', pixel: red, width: 300, buffer: 300 },
      { label: 'invalidSameEffective', pixel: red, width: 300, buffer: 300 },
      { label: 'zero', pixel: transparent, width: 0, buffer: 1 },
      { label: 'oversize', pixel: transparent, width: result.limit + 1, buffer: result.limit },
    ]);
    expect(result.hitWhileConnected).toBe(true);
    expect(result.detached).toEqual(transparent);
    expect(result.shadowed).toEqual(transparent);
    expect(result.adopted).toEqual(transparent);
    expect(result.endTransitions).toBe(result.startTransitions);
    expect(result.hitAfterReattach).toBe(true);
    expect(result.overridden).toEqual(transparent);
    expect(result.overrideCalls).toBe(0);
    expect(result.rearmsDuringOverride).toBe(result.rearmsBeforeOverride);
    expect(result.retainedPublication).toEqual(red);
    expect(result.viewport).toEqual([0, 0, 3, 2]);
    expect(result.error).toBe(0);
    expect(result.errors).toEqual([]);
  });
}
