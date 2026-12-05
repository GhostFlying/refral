import { expect, test } from '@playwright/test';

type Route = 'native' | 'ordinary-js' | 'ordinary-rust' | 'ready-js' | 'ready-rust';

test('ordered vertex records match native and ordinary draws with padded ANGLE layouts', async ({ page }) => {
  await page.goto('/packages/compiler/test/browser.html');
  const results = await page.evaluate(async () => {
    const hostURL = '/packages/browser-host/src/draw-runs.ts';
    const runtimeURL = '/packages/webgl/src/index.ts';
    const { drawRunTesting } = await import(hostURL) as typeof import('../../packages/browser-host/src/draw-runs.js');
    const { createWebGLOnWebGPU, getTestingHooks } = await import(runtimeURL) as typeof import('../../packages/webgl/src/index.js');
    const vertex = `
      attribute vec2 p;
      struct S { float gain; mat2 transform; vec4 values[2]; };
      uniform S records[2];
      uniform float f[3]; uniform vec2 v[2]; uniform mat2 m[2];
      uniform mat3 m3; uniform mat4 m4; uniform vec3 packedValue; uniform float scalar;
      uniform bvec2 bits[2]; uniform int index;
      varying vec3 rgb;
      vec3 readValues(int i) {
        return vec3(f[i]+records[1].gain+records[1].transform[1][0]+records[1].values[1].x,
          v[i].y+m[i][1].y+m3[1].y, m4[0].x+packedValue.z+scalar+float(bits[i].x));
      }
      void main() { rgb=readValues(index); gl_Position=vec4(p,0.0,1.0); }`;
    const fragment = `precision mediump float; varying vec3 rgb;
      uniform float alpha; void main() { gl_FragColor=vec4(rgb,alpha); }`;
    const routes: Route[] = ['native', 'ordinary-js', 'ordinary-rust', 'ready-js', 'ready-rust'];
    const results = [];
    for (const route of routes) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 4;
      const native = route === 'native';
      const ready = route.startsWith('ready');
      let settle!: (value: string) => void;
      const verdict = new Promise<string>(resolve => { settle = resolve; });
      if (!native) drawRunTesting.set(canvas, { mode: ready ? 'ready' : 'ordinary', cutoff: 2,
        pipeline: status => settle(status) });
      const context = native ? canvas.getContext('webgl', { antialias: false, depth: false, preserveDrawingBuffer: true })!
        : await createWebGLOnWebGPU(canvas, { version: 1, core: route.endsWith('rust') ? 'rust' : 'js',
          depth: false, preserveDrawingBuffer: true });
      const hooks = native ? null : getTestingHooks(context as Awaited<ReturnType<typeof createWebGLOnWebGPU>>);
      const gl = context as WebGLRenderingContext;
      const compile = (stage: number, source: string) => {
        const shader = gl.createShader(stage)!;
        gl.shaderSource(shader, source); gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? '');
        return shader;
      };
      const program = gl.createProgram()!;
      const vs = compile(gl.VERTEX_SHADER, vertex), fs = compile(gl.FRAGMENT_SHADER, fragment);
      gl.attachShader(program, vs); gl.attachShader(program, fs); gl.linkProgram(program);
      const logs = [gl.getShaderInfoLog(vs), gl.getShaderInfoLog(fs), gl.getProgramInfoLog(program)].map(log => log ?? '');
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(logs.join('\n'));
      gl.useProgram(program);
      const b = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([8, 8, -1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const p = gl.getAttribLocation(program, 'p');
      gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(p);
      const f = gl.getUniformLocation(program, 'f[1]');
      const v = gl.getUniformLocation(program, 'v[1]');
      const m = gl.getUniformLocation(program, 'm[1]');
      const l = (name: string) => gl.getUniformLocation(program, name);
      gl.uniform1i(l('index'), 1);
      gl.uniform1f(l('alpha'), .5);
      gl.uniform1f(l('records[1].gain'), .125);
      gl.uniformMatrix2fv(l('records[1].transform'), false, [0, 0, .125, 0]);
      gl.uniform4f(l('records[1].values[1]'), .125, 0, 0, 0);
      gl.uniformMatrix2fv(m, false, [0, 0, 0, .125]);
      gl.uniformMatrix3fv(l('m3'), false, [0, 0, 0, 0, .125, 0, 0, 0, 0]);
      gl.uniformMatrix4fv(l('m4'), false, [.125, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
      gl.uniform3f(l('packedValue'), 0, 0, .125);
      gl.uniform2i(l('bits[1]'), 0, 1);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      const render = (red: number, green: number, blue: number) => {
        gl.uniform1f(f, red - .375);
        gl.uniform2f(v, 0, green - .25);
        gl.uniform1f(l('scalar'), blue - .25);
        gl.drawArrays(gl.TRIANGLES, 1, 3);
      };
      render(0, 0, 0); render(0, 0, 0);
      gl.flush();
      const pipeline = ready
        ? await Promise.race([verdict, new Promise<string>(resolve => setTimeout(() => resolve('unrequested'), 3000))])
        : 'ordinary';
      gl.clear(gl.COLOR_BUFFER_BIT);
      const before = hooks ? { ...hooks.stats } : null;
      render(0, 0, 0); // Establish the resolved template.
      render(1, 0, 0);
      render(0, .5, 1);
      const pixels = new Uint8Array(4);
      gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const error = gl.getError();
      const after = hooks ? { ...hooks.stats } : null;
      const errors = hooks ? [...hooks.errors] : [];
      await hooks?.dispose();
      results.push({ route, pipeline, logs, error, errors, pixels: Array.from(pixels),
        logical: after && before ? after.draws - before.draws : 3,
        fused: after && before ? after.fusedDraws - before.fusedDraws : 0,
        physical: after && before ? after.physicalDraws - before.physicalDraws : 3 });
    }
    return results;
  });
  for (const result of results) {
    expect(result, result.route).toMatchObject({ error: 0, errors: [], logs: ['', '', ''], logical: 3 });
    if (result.route.startsWith('ready')) {
      expect(result, result.route).toMatchObject({ pipeline: 'ready', fused: 2, physical: 2 });
    } else expect(result, result.route).toMatchObject({ fused: 0, physical: 3 });
  }
  for (const result of results.slice(1)) expect(result.pixels, result.route).toEqual(results[1]!.pixels);
  expect(results[1]!.pixels.slice(0, 3)).toEqual([64, 64, 128]);
  for (const [i, value] of results[0]!.pixels.entries())
    expect(Math.abs(value - results[1]!.pixels[i]!)).toBeLessThanOrEqual(1);
});

test('indexed nonzero starts and bounded chunks retain order through mutations, clears and resize', async ({ page }) => {
  await page.goto('/packages/compiler/test/browser.html');
  const results = await page.evaluate(async () => {
    const hostURL = '/packages/browser-host/src/draw-runs.ts';
    const runtimeURL = '/packages/webgl/src/index.ts';
    const { drawRunTesting } = await import(hostURL) as typeof import('../../packages/browser-host/src/draw-runs.js');
    const { createWebGLOnWebGPU, getTestingHooks } = await import(runtimeURL) as typeof import('../../packages/webgl/src/index.js');
    const routes: Route[] = ['native', 'ordinary-js', 'ordinary-rust', 'ready-js', 'ready-rust'];
    const results = [];
    for (const route of routes) {
      const native = route === 'native', ready = route.startsWith('ready');
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 8;
      document.body.append(canvas);
      const verdicts: string[] = [];
      if (!native) drawRunTesting.set(canvas, { mode: ready ? 'ready' : 'ordinary', cutoff: 2,
        bindingBytes: 64, pageBytes: 1024, pipeline: status => verdicts.push(status) });
      const attributes = { antialias: false, depth: true, stencil: true, preserveDrawingBuffer: true };
      const context = native ? canvas.getContext('webgl', attributes)!
        : await createWebGLOnWebGPU(canvas, { version: 1, core: route.endsWith('rust') ? 'rust' : 'js', ...attributes });
      const hooks = native ? null : getTestingHooks(context as Awaited<ReturnType<typeof createWebGLOnWebGPU>>);
      const gl = context as WebGLRenderingContext;
      const compile = (stage: number, source: string) => {
        const shader = gl.createShader(stage)!;
        gl.shaderSource(shader, source); gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? '');
        return shader;
      };
      const program = gl.createProgram()!;
      gl.attachShader(program, compile(gl.VERTEX_SHADER, 'attribute vec2 p; uniform vec4 rowValue; varying vec4 color; void main(){color=rowValue;gl_Position=vec4(p,0.,1.);}'));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, 'precision mediump float; varying vec4 color; uniform float scale; void main(){gl_FragColor=vec4(color.rgb*scale, color.a);}'));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? '');
      gl.useProgram(program);
      const row = gl.getUniformLocation(program, 'rowValue'), scale = gl.getUniformLocation(program, 'scale');
      gl.uniform1f(scale, 1);
      const p = gl.getAttribLocation(program, 'p');
      const vertices = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([8, 8, -1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0); gl.enableVertexAttribArray(p);
      const indexBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint8Array([0, 0, 0, 1, 2, 3]), gl.STATIC_DRAW);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
      let indexType: number = gl.UNSIGNED_BYTE, offset = 3;
      const draw = (r: number, g: number, b: number) => {
        gl.uniform4f(row, r, g, b, 1);
        gl.drawElements(gl.TRIANGLES, 3, indexType, offset);
      };
      const rows = (count: number, r: number, g: number, b: number) => {
        for (let i = 0; i < count; i++) draw(i === count - 1 ? r : 0, i === count - 1 ? g : 0, i === count - 1 ? b : 0);
      };
      const read = () => {
        const pixel = new Uint8Array(4);
        gl.readPixels(2, 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        return [...pixel];
      };
      draw(0, 0, 0); draw(0, 0, 0);
      gl.flush();
      if (ready) for (let i = 0; i < 100 && !verdicts.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
      for (let warm = 0; warm < 5; warm++) {
        rows(49, 0, 0, 0);
        gl.flush();
        await hooks?.device.queue.onSubmittedWorkDone();
      }
      const before = hooks ? { ...hooks.stats } : null;
      const pixels = [], errors = [];
      rows(55, 1, 0, 0); // 16-byte records, four rows per binding, then an aligned new range.
      pixels.push(read());
      gl.uniform1f(scale, 1); // Identical bytes on a new fragment snapshot.
      rows(3, 0, 1, 0);
      gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, new Uint8Array([1, 2, 3]));
      pixels.push(read());
      gl.uniform1f(scale, 0);
      rows(3, 0, 0, 1);
      pixels.push(read());

      gl.uniform1f(scale, 1);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 0, 0, 1, 2, 3]), gl.STATIC_DRAW);
      indexType = gl.UNSIGNED_SHORT; offset = 6;
      rows(3, 0, 0, 1);
      pixels.push(read());
      if (!gl.getExtension('OES_element_index_uint')) throw new Error('Expected uint element indices');
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array([0, 0, 0, 1, 2, 3]), gl.STATIC_DRAW);
      indexType = gl.UNSIGNED_INT; offset = 12;
      rows(3, 1, 1, 0);
      pixels.push(read());

      rows(4, 1, 0, 0);
      gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, 0, 0);
      rows(3, 0, 1, 0);
      gl.disable(gl.SCISSOR_TEST);
      gl.colorMask(true, false, false, false);
      gl.clearColor(0, 1, 1, 1); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.colorMask(true, true, true, true);
      pixels.push(read());

      rows(4, 0, 1, 1);
      gl.flush();
      pixels.push(read());
      rows(4, 1, 0, 1);
      canvas.width = 9; canvas.width = 8;
      pixels.push(read());

      rows(3, 1, 1, 1);
      gl.deleteBuffer(indexBuffer);
      gl.drawElements(gl.TRIANGLES, 3, gl.UNSIGNED_INT, 12);
      errors.push(gl.getError(), gl.getError());
      pixels.push(read());
      const after = hooks ? { ...hooks.stats } : null;
      const gpuErrors = hooks ? [...hooks.errors] : [];
      await hooks?.dispose();
      canvas.remove();
      results.push({ route, pixels, errors, gpuErrors, verdicts, fused: before && after ? after.fusedDraws - before.fusedDraws : 0 });
    }
    return results;
  });
  const expected = [
    [255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255],
    [0, 0, 0, 255], [0, 255, 255, 255], [0, 0, 0, 0], [255, 255, 255, 255],
  ];
  for (const result of results) {
    expect(result.pixels, result.route).toEqual(expected);
    expect(result.errors, result.route).toEqual([0x0502, 0]);
    expect(result.gpuErrors, result.route).toEqual([]);
    if (result.route.startsWith('ready')) {
      expect(result.verdicts, result.route).toContain('ready');
      expect(result.fused, result.route).toBeGreaterThan(24);
    } else expect(result.fused, result.route).toBe(0);
  }
});

test('a no-attribute entry can fuse, while insufficient granted storage and binding limits stay ordinary', async ({ page }) => {
  await page.goto('/packages/compiler/test/browser.html');
  const results = await page.evaluate(async () => {
    const hostURL = '/packages/browser-host/src/draw-runs.ts';
    const runtimeURL = '/packages/webgl/src/index.ts';
    const { drawRunTesting } = await import(hostURL) as typeof import('../../packages/browser-host/src/draw-runs.js');
    const { createWebGLOnWebGPU, getTestingHooks } = await import(runtimeURL) as typeof import('../../packages/webgl/src/index.js');
    const wasmURL = '/packages/core-wasm/src/render.ts';
    const { prepareRustModule } = await import(wasmURL) as typeof import('../../packages/core-wasm/src/render.js');
    const bulkRust = WebAssembly.Module.exports(await prepareRustModule())
      .some(entry => entry.name === 'rf_batch_optional_capabilities');
    const results = [];
    for (const core of ['js', 'rust'] as const) for (const limit of ['none', 'slots', 'bytes']) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 4;
      const verdicts: string[] = [];
      drawRunTesting.set(canvas, { mode: 'ready', cutoff: 2, pipeline: status => verdicts.push(status),
        ...(limit === 'slots' ? { storageSlots: 0 } : limit === 'bytes' ? { bindingBytes: 16 } : {}) });
      const context = await createWebGLOnWebGPU(canvas, { version: 1, core });
      const hooks = getTestingHooks(context), gl = context as WebGLRenderingContext;
      const p = gl.createProgram()!;
      for (const [stage, source] of [
        [gl.VERTEX_SHADER, 'uniform vec4 p; void main(){gl_Position=p;}'],
        [gl.FRAGMENT_SHADER, 'precision mediump float; void main(){gl_FragColor=vec4(1.);}'],
      ] as const) {
        const shader = gl.createShader(stage)!;
        gl.shaderSource(shader, source); gl.compileShader(shader);
        gl.attachShader(p, shader);
      }
      gl.linkProgram(p); gl.useProgram(p);
      gl.uniform4f(gl.getUniformLocation(p, 'p'), 0, 0, 0, 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.flush();
      if (limit !== 'slots') for (let i = 0; i < 100 && !verdicts.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
      for (let i = 0; i < 5; i++) gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.flush();
      const result = { core, limit, bulkRust, draws: hooks.stats.draws, fused: hooks.stats.fusedDraws, verdicts, gpuErrors: [...hooks.errors],
        error: gl.getError(), linked: gl.getProgramParameter(p, gl.LINK_STATUS) };
      await hooks.dispose();
      results.push(result);
    }
    return results;
  });
  for (const result of results) {
    expect(result).toMatchObject({ error: 0, gpuErrors: [], linked: true, draws: 7 });
    // The ready wire path already owns its first row. Ordinary host admission
    // still draws one row before it can compare the rest of the burst.
    const expectedFused = result.core === 'rust' && result.bulkRust ? 5 : 4;
    if (result.limit === 'none') expect(result).toMatchObject({ verdicts: ['ready'], fused: expectedFused });
    else expect(result).toMatchObject({ verdicts: result.limit === 'bytes' ? ['limits'] : [], fused: 0 });
  }
});

test('sampled texture writes, FBO transitions, copies and microtask publication drain earlier runs', async ({ page }) => {
  await page.goto('/packages/compiler/test/browser.html');
  const results = await page.evaluate(async () => {
    const hostURL = '/packages/browser-host/src/draw-runs.ts', runtimeURL = '/packages/webgl/src/index.ts';
    const { drawRunTesting } = await import(hostURL) as typeof import('../../packages/browser-host/src/draw-runs.js');
    const { createWebGLOnWebGPU, getTestingHooks } = await import(runtimeURL) as typeof import('../../packages/webgl/src/index.js');
    const results = [];
    for (const route of ['native', 'ordinary-js', 'ordinary-rust', 'ready-js', 'ready-rust'] as Route[]) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 4;
      const native = route === 'native', ready = route.startsWith('ready');
      const verdicts: string[] = [];
      if (!native) drawRunTesting.set(canvas, { mode: ready ? 'ready' : 'ordinary', cutoff: 2,
        pipeline: status => verdicts.push(status) });
      const attributes = { antialias: false, depth: false, preserveDrawingBuffer: true };
      const context = native ? canvas.getContext('webgl', attributes)!
        : await createWebGLOnWebGPU(canvas, { version: 1, core: route.endsWith('rust') ? 'rust' : 'js', ...attributes });
      const gl = context as WebGLRenderingContext;
      const hooks = native ? null : getTestingHooks(context as Awaited<ReturnType<typeof createWebGLOnWebGPU>>);
      const program = gl.createProgram()!;
      for (const [stage, source] of [
        [gl.VERTEX_SHADER, 'attribute vec2 p; uniform vec4 tint; varying vec4 c; void main(){c=tint;gl_Position=vec4(p,0.,1.);}'],
        [gl.FRAGMENT_SHADER, 'precision mediump float; varying vec4 c; uniform sampler2D image; void main(){gl_FragColor=c*texture2D(image,vec2(.5));}'],
      ] as const) {
        const shader = gl.createShader(stage)!;
        gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? '');
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
      const p = gl.getAttribLocation(program, 'p');
      gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0); gl.enableVertexAttribArray(p);
      const tint = gl.getUniformLocation(program, 'tint');
      const fill = (r: number, g: number, b: number) => new Uint8Array(Array.from({ length: 16 }, () => [r, g, b, 255]).flat());
      const texture = (data: Uint8Array | null) => {
        const t = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 4, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
        return t;
      };
      const source = texture(fill(255, 0, 0)), destination = texture(null);
      const copy = texture(null);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, destination, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, source);
      const draw = (n = 3) => {
        for (let i = 0; i < n; i++) {
          gl.uniform4f(tint, i === n - 1 ? 1 : 0, i === n - 1 ? 1 : 0, i === n - 1 ? 1 : 0, 1);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
      };
      const read = () => {
        const out = new Uint8Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
        return [...out];
      };
      draw(); gl.flush();
      if (ready) for (let i = 0; i < 100 && !verdicts.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
      const before = hooks?.stats.fusedDraws ?? 0;
      const pixels = [];
      draw();
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 4, 4, gl.RGBA, gl.UNSIGNED_BYTE, fill(0, 255, 0));
      pixels.push(read()); // The already admitted vertices sampled red.
      draw();
      gl.generateMipmap(gl.TEXTURE_2D);
      pixels.push(read());
      draw();
      gl.bindTexture(gl.TEXTURE_2D, copy);
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, 4, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      draw();
      pixels.push(read()); // Copied green before switching to the FBO.
      gl.bindTexture(gl.TEXTURE_2D, destination);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const feedback = gl.getError();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      draw();
      await new Promise<void>(resolve => queueMicrotask(resolve));
      const stage = hooks?.stats.fusedDraws ?? 0;
      const pixelCanvas = document.createElement('canvas');
      pixelCanvas.width = pixelCanvas.height = 4;
      const twoD = pixelCanvas.getContext('2d')!;
      twoD.drawImage(canvas, 0, 0);
      pixels.push([...twoD.getImageData(0, 0, 1, 1).data]);
      pixels.push(read());
      const errors = hooks ? [...hooks.errors] : [];
      await hooks?.dispose();
      results.push({ route, verdicts, pixels, feedback, errors, fused: stage - before });
    }
    return results;
  });
  for (const result of results) {
    expect(result.pixels, result.route).toEqual([
      [255, 0, 0, 255], [0, 255, 0, 255], [0, 255, 0, 255], [0, 255, 0, 255], [0, 255, 0, 255],
    ]);
    expect(result.feedback, result.route).toBe(0x0502);
    expect(result.errors, result.route).toEqual([]);
    if (result.route.startsWith('ready')) expect(result.fused, result.route).toBeGreaterThanOrEqual(8);
    else expect(result.fused, result.route).toBe(0);
  }
});

test('instances preserve equal-depth and stencil ordering across finish and raster changes', async ({ page }) => {
  await page.goto('/packages/compiler/test/browser.html');
  const records = await page.evaluate(async () => {
    const hostURL = '/packages/browser-host/src/draw-runs.ts', runtimeURL = '/packages/webgl/src/index.ts';
    const { drawRunTesting } = await import(hostURL) as typeof import('../../packages/browser-host/src/draw-runs.js');
    const { createWebGLOnWebGPU, getTestingHooks } = await import(runtimeURL) as typeof import('../../packages/webgl/src/index.js');
    const wasmURL = '/packages/core-wasm/src/render.ts';
    const { prepareRustModule } = await import(wasmURL) as typeof import('../../packages/core-wasm/src/render.js');
    const bulkRust = WebAssembly.Module.exports(await prepareRustModule())
      .some(entry => entry.name === 'rf_batch_optional_capabilities');
    const records = [];
    for (const route of ['native', 'ordinary-js', 'ordinary-rust', 'ready-js', 'ready-rust'] as Route[]) {
      const native = route === 'native', ready = route.startsWith('ready');
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 4;
      const verdicts: string[] = [];
      if (!native) drawRunTesting.set(canvas, { mode: ready ? 'ready' : 'ordinary', cutoff: 2, bindingBytes: 64,
        pipeline: status => verdicts.push(status) });
      const attributes = { antialias: false, depth: true, stencil: true, preserveDrawingBuffer: true };
      const context = native ? canvas.getContext('webgl', attributes)!
        : await createWebGLOnWebGPU(canvas, { version: 1, core: route.endsWith('rust') ? 'rust' : 'js', ...attributes });
      const gl = context as WebGLRenderingContext;
      const hooks = native ? null : getTestingHooks(context as Awaited<ReturnType<typeof createWebGLOnWebGPU>>);
      const program = gl.createProgram()!;
      for (const [stage, source] of [
        [gl.VERTEX_SHADER, 'attribute vec2 p; uniform vec4 rowValue; varying vec4 c; void main(){c=rowValue;gl_Position=vec4(p,0.,1.);}'],
        [gl.FRAGMENT_SHADER, 'precision mediump float; varying vec4 c; void main(){gl_FragColor=c;}'],
      ] as const) {
        const shader = gl.createShader(stage)!;
        gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? '');
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
      const p = gl.getAttribLocation(program, 'p');
      gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0); gl.enableVertexAttribArray(p);
      const row = gl.getUniformLocation(program, 'rowValue');
      const frameClear = gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT;
      const draw = (r: number, g: number, b: number) => {
        gl.uniform4f(row, r, g, b, 1); gl.drawArrays(gl.TRIANGLES, 0, 3);
      };
      const read = () => {
        const data = new Uint8Array(4);
        gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, data);
        return [...data];
      };
      const samples = [];
      const errors = [];
      const finish = [];
      for (const [func, expectedStencil] of [[gl.LESS, 1], [gl.LEQUAL, 4]] as const) {
        gl.enable(gl.DEPTH_TEST); gl.depthFunc(func);
        gl.enable(gl.STENCIL_TEST); gl.stencilMask(0xff); gl.stencilFunc(gl.ALWAYS, 0, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);
        gl.clear(frameClear);
        draw(0, 0, 0); draw(0, 0, 0); gl.flush();
        const pipelineCount = expectedStencil === 1 ? 1 : 2;
        if (ready) for (let i = 0; i < 100 && verdicts.length < pipelineCount; i++)
          await new Promise(resolve => setTimeout(resolve, 10));
        gl.clear(frameClear);
        const before = hooks?.stats.fusedDraws ?? 0;
        const beforeDraws = hooks?.stats.draws;
        draw(1, 0, 0); draw(0, 1, 0); draw(0, 1, 0); draw(0, 0, 1);
        try { gl.finish(); finish.push('completed'); }
        catch (error) {
          if (!(error instanceof DOMException) || error.name !== 'NotSupportedError' || native) throw error;
          finish.push('submitted');
        }
        const fused = (hooks?.stats.fusedDraws ?? 0) - before;
        samples.push({ fused, draws: hooks ? hooks.stats.draws - beforeDraws! : 4, depth: read() });
        gl.disable(gl.DEPTH_TEST);
        gl.stencilFunc(gl.EQUAL, expectedStencil, 0xff);
        gl.stencilMask(0);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        draw(1, 1, 0);
        samples.push({ stencil: read() });
        errors.push(gl.getError());
      }
      const gpuErrors = hooks ? [...hooks.errors] : [];
      await hooks?.dispose();
      records.push({ route, bulkRust, verdicts, samples, finish, errors, gpuErrors });
    }
    return records;
  });
  for (const result of records) {
    const fused = result.route === 'ready-rust' && result.bulkRust ? 4 : result.route.startsWith('ready') ? 3 : 0;
    expect(result.samples, result.route).toEqual([
      { fused, draws: 4, depth: [255, 0, 0, 255] }, { stencil: [255, 255, 0, 255] },
      { fused, draws: 4, depth: [0, 0, 255, 255] }, { stencil: [255, 255, 0, 255] },
    ]);
    expect(result.errors, result.route).toEqual([0, 0]);
    expect(result.gpuErrors, result.route).toEqual([]);
  }
});
