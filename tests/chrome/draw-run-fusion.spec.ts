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

for (const lod of ['explicit', 'implicit'] as const) test(
  `${lod} LOD texture writes, FBO transitions, copies and microtask publication preserve order`, async ({ page }) => {
  await page.goto('/packages/compiler/test/browser.html');
  const results = await page.evaluate(async lod => {
    const hostURL = '/packages/browser-host/src/draw-runs.ts', runtimeURL = '/packages/webgl/src/index.ts';
    const { drawRunTesting } = await import(hostURL) as typeof import('../../packages/browser-host/src/draw-runs.js');
    const { createWebGLOnWebGPU, getTestingHooks } = await import(runtimeURL) as typeof import('../../packages/webgl/src/index.js');
    const results = [];
    const routes = ['native', 'ordinary-js', 'ordinary-rust', 'ready-js', 'ready-rust'];
    if (lod === 'implicit') routes.push(
      'opt-in-js', 'opt-in-rust', 'opt-in-ordinary-js', 'opt-in-ordinary-rust',
      'opt-in-separate-js', 'opt-in-separate-rust', 'ready-separate-js', 'ready-separate-rust');
    for (const route of routes) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 4;
      const native = route === 'native', optIn = route.startsWith('opt-in'), ordinary = route.includes('ordinary');
      const ready = route.startsWith('ready') || optIn, separate = route.includes('separate');
      const expectSeparate = optIn && separate;
      const expectFusion = !ordinary && !separate && (optIn || (ready && lod === 'explicit'));
      const verdicts: string[] = [];
      if (!native) drawRunTesting.set(canvas, { mode: ready ? 'ready' : 'ordinary', cutoff: 2,
        pipeline: status => verdicts.push(status) });
      const attributes = { antialias: false, depth: false, preserveDrawingBuffer: true };
      const context = native ? canvas.getContext('webgl', attributes)!
        : await createWebGLOnWebGPU(canvas, { version: 1, core: route.endsWith('rust') ? 'rust' : 'js',
          runPolicy: ordinary ? 'ordinary' : 'auto', allowImplicitGradientDrawRuns: optIn,
          separateImplicitGradientDrawRuns: separate, ...attributes });
      const gl = context as WebGLRenderingContext;
      const hooks = native ? null : getTestingHooks(context as Awaited<ReturnType<typeof createWebGLOnWebGPU>>);
      const program = gl.createProgram()!;
      if (lod === 'explicit' && !gl.getExtension('EXT_shader_texture_lod')) throw new Error('Missing explicit LOD extension');
      const fragment = (lod === 'explicit' ? '#extension GL_EXT_shader_texture_lod : require\n' : '') +
        'precision mediump float; varying vec4 c; uniform sampler2D image; void main(){gl_FragColor=c*' +
        (lod === 'explicit' ? 'texture2DLodEXT(image,vec2(.5),0.)' : 'texture2D(image,vec2(.5))') + ';}';
      for (const [stage, source] of [
        [gl.VERTEX_SHADER, 'attribute vec2 p; uniform vec4 tint; varying vec4 c; void main(){c=tint;gl_Position=vec4(p,0.,1.);}'],
        [gl.FRAGMENT_SHADER, fragment],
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
      if (expectFusion || expectSeparate)
        for (let i = 0; i < 100 && !verdicts.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
      const before = hooks?.stats.fusedDraws ?? 0;
      const beforeSeparate = hooks?.stats.firstInstanceDraws ?? 0;
      const beforePhysical = hooks?.stats.physicalDraws ?? 0;
      const beforeLogical = hooks?.stats.draws ?? 0;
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
      const physical = (hooks?.stats.physicalDraws ?? 0) - beforePhysical;
      const logical = (hooks?.stats.draws ?? 0) - beforeLogical;
      const pixelCanvas = document.createElement('canvas');
      pixelCanvas.width = pixelCanvas.height = 4;
      const twoD = pixelCanvas.getContext('2d')!;
      twoD.drawImage(canvas, 0, 0);
      pixels.push([...twoD.getImageData(0, 0, 1, 1).data]);
      pixels.push(read());
      const errors = hooks ? [...hooks.errors] : [];
      await hooks?.dispose();
      const firstInstance = (hooks?.stats.firstInstanceDraws ?? 0) - beforeSeparate;
      results.push({ route, verdicts, pixels, feedback, errors, fused: stage - before, firstInstance,
        physical, logical, expectFusion, expectSeparate });
    }
    return results;
  }, lod);
  for (const result of results) {
    expect(result.pixels, result.route).toEqual([
      [255, 0, 0, 255], [0, 255, 0, 255], [0, 255, 0, 255], [0, 255, 0, 255], [0, 255, 0, 255],
    ]);
    expect(result.feedback, result.route).toBe(0x0502);
    expect(result.errors, result.route).toEqual([]);
    if (result.expectFusion) {
      expect(result.verdicts, result.route).toEqual(['ready']);
      expect(result.fused, result.route).toBeGreaterThanOrEqual(8);
      expect(result.physical, result.route).toBeLessThan(result.logical);
    } else {
      expect(result.verdicts, result.route).toEqual(result.expectSeparate ? ['ready'] : []);
      if (result.expectSeparate) expect(result.firstInstance, result.route).toBeGreaterThanOrEqual(8);
      else expect(result.firstInstance, result.route).toBe(0);
      expect(result.fused, result.route).toBe(0);
      expect(result.physical, result.route).toBe(result.logical);
    }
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

test('two-stage indexed rows preserve clipping, fragment branches and depth on both cores', async ({ page }) => {
  await page.goto('/packages/compiler/test/browser.html');
  const results = await page.evaluate(async () => {
    const hostURL = '/packages/browser-host/src/draw-runs.ts', runtimeURL = '/packages/webgl/src/index.ts';
    const { drawRunTesting } = await import(hostURL) as typeof import('../../packages/browser-host/src/draw-runs.js');
    const { createWebGLOnWebGPU, getTestingHooks } = await import(runtimeURL) as typeof import('../../packages/webgl/src/index.js');
    const arenaURL = '/packages/browser-host/src/uniform-arena.ts';
    const { UniformArena } = await import(arenaURL) as typeof import('../../packages/browser-host/src/uniform-arena.js');
    const results = [];
    for (const route of ['native', 'ordinary-js', 'ordinary-rust', 'ready-js', 'ready-rust', 'auto-js', 'auto-rust',
      'fallback-js', 'fallback-rust', 'slots-js', 'slots-rust']) {
      const canvas = document.createElement('canvas');
      canvas.width = 24; canvas.height = 4;
      const native = route === 'native', auto = route.startsWith('auto');
      const ordinary = route.startsWith('ordinary'), fallback = route.startsWith('fallback'), slots = route.startsWith('slots');
      const verdicts: string[] = [];
      if (!native) drawRunTesting.set(canvas, {
        ...(auto ? {} : { mode: ordinary ? 'ordinary' : 'ready' }),
        twoStage: true, cutoff: 2, bindingBytes: 96, pageBytes: 768,
        ...(slots ? { fragmentStorageSlots: 0 } : {}),
        pipeline: (status, mode) => verdicts.push(`${mode}:${status}`),
      });
      const attrs = { antialias: false, depth: true, preserveDrawingBuffer: true };
      const gl = native ? canvas.getContext('webgl', attrs) as WebGLRenderingContext : await createWebGLOnWebGPU(canvas,
        { version: 1, core: route.endsWith('rust') ? 'rust' : 'js', ...attrs });
      const hooks = native ? null : getTestingHooks(gl);
      const program = gl.createProgram()!;
      for (const [stage, source] of [
        [gl.VERTEX_SHADER, `attribute vec2 p;
          uniform vec4 transform; varying vec2 uv;
          void main(){ uv=p; gl_Position=vec4(p.x*transform.x+transform.y,p.y,transform.z,1.); }`],
        [gl.FRAGMENT_SHADER, `precision mediump float; varying vec2 uv;
          uniform vec3 diffuse; uniform vec3 emissive; uniform bool alternate;
          struct Lighting { vec3 color; };
          void shade(inout Lighting light, vec3 c) { light.color += c; }
          void main() {
            Lighting light; light.color = emissive;
            if (alternate && uv.x < 2.) { shade(light, diffuse.bgr); }
            else { shade(light, diffuse); }
            gl_FragColor=vec4(light.color,1.);
          }`],
      ] as const) {
        const shader = gl.createShader(stage)!;
        gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader)!);
      }
      gl.linkProgram(program); gl.useProgram(program);
      const linkLog = gl.getProgramInfoLog(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(linkLog ?? 'link failed');
      const uniform = (name: string) => gl.getUniformLocation(program, name);
      const transform = uniform('transform'), diffuse = uniform('diffuse'), emissive = uniform('emissive'), alternate = uniform('alternate');
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([4,4,-1,-1,1,-1,1,1,-1,1]), gl.STATIC_DRAW);
      const location = gl.getAttribLocation(program, 'p');
      gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0); gl.enableVertexAttribArray(location);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0,0,0,1,2,3,1,3,4]), gl.STATIC_DRAW);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
      const clear = () => gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      const row = (i: number, d: number, far = false) => {
        const shift = -1 + (i + .5) / 6;
        gl.uniform4f(transform, 1/12, shift, far ? .5 : 0, 0);
        gl.uniform3f(diffuse, far ? 0 : d, far ? 1 : 0, 0);
        gl.uniform1i(alternate, i & 1);
        gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 6);
      };
      const warm = () => {
        clear();
        for (let i = 0; i < (auto ? 1030 : 70); i++) row(i % 12, ((i % 7) + 1) / 8);
        gl.flush();
      };
      if (!native && !ordinary) {
        warm(); warm();
        for (let i = 0; i < 100 && !verdicts.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
        for (let i = 0; i < 4; i++) {
          warm();
          await hooks!.device.queue.onSubmittedWorkDone();
        }
      }
      let pairAttempts = 0;
      const stageRun = UniformArena.prototype.stageRun;
      // Warm exact-size groups are reused. Fault the second reservation's
      // uniform binding preparation even when no createBindGroup is needed.
      if (fallback) UniformArena.prototype.stageRun = function(...args) {
        if (args[4] && ++pairAttempts === 2) throw Error('forced second chunk failure');
        return stageRun.apply(this, args);
      };
      const before = hooks ? { ...hooks.stats } : null;
      clear();
      for (let i = -1; i <= 12; i++) {
        if (i === 2 || i === 8) gl.uniform3f(emissive, 0, i === 2 ? 1 : 0, 0);
        const d = (i + 2) / 16;
        row(i, d);
        row(i, 0, true); // A later farther instance must not cover the first.
      }
      gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, 2, 4);
      gl.uniform3f(emissive, 0, 0, 1);
      row(0, 1); row(1, 1); // First tile only, equal depth and a nonuniform state barrier.
      gl.disable(gl.SCISSOR_TEST);
      const pixels = new Uint8Array(24 * 4 * 4);
      gl.readPixels(0, 0, 24, 4, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const error = gl.getError();
      const after = hooks ? { ...hooks.stats } : null;
      const gpuErrors = hooks ? [...hooks.errors] : [];
      if (fallback) UniformArena.prototype.stageRun = stageRun;
      await hooks?.dispose();
      results.push({ route, pixels: [...pixels], error, linkLog, gpuErrors, verdicts, pairAttempts,
        fused: before && after ? after.fusedDraws - before.fusedDraws : 0,
        storage: before && after ? after.runStorageBytes - before.runStorageBytes : 0,
        logical: before && after ? after.draws - before.draws : 30,
        physical: before && after ? after.physicalDraws - before.physicalDraws : 30,
      });
    }
    return results;
  });
  for (const r of results) {
    expect(r, r.route).toMatchObject({ error: 0, linkLog: '', gpuErrors: [], logical: 30 });
    expect(r.pixels, r.route).toEqual(results[0]!.pixels);
    if (r.route.startsWith('ready') || r.route.startsWith('auto')) {
      expect(r.verdicts, r.route).toContain('both:ready');
      expect(r.fused, r.route).toBeGreaterThan(20);
      expect(r.physical, r.route).toBeLessThan(20);
      expect(r.storage, r.route).toBe(r.fused * 64);
    } else if (r.route.startsWith('fallback')) {
      expect(r.pairAttempts, r.route).toBe(2);
      expect(r.fused, r.route).toBe(2);
    } else {
      expect(r.fused, r.route).toBe(0);
      if (r.route.startsWith('slots')) expect(r.verdicts, r.route).toContain('both:limits');
    }
  }
  const rgba = (x: number) => results[0]!.pixels.slice(x * 4, x * 4 + 4);
  expect(rgba(0)).toEqual([255, 0, 255, 255]);
  expect(rgba(2)).toEqual([0, 0, 48, 255]);
  expect(rgba(4)).toEqual([64, 255, 0, 255]);
  expect(rgba(16)).toEqual([159, 0, 0, 255]);
});

test('the pinned Three.js Lambert workload fuses on both cores with the same pixels and work', async ({ page }) => {
  await page.goto('/packages/compiler/test/browser.html');
  const results = await page.evaluate(async () => {
    const hostURL = '/packages/browser-host/src/draw-runs.ts', runtimeURL = '/packages/webgl/src/index.ts';
    const sceneURL = '/benchmarks/three-large.ts', threeURL = '/node_modules/three/build/three.module.js';
    const { drawRunTesting } = await import(hostURL) as typeof import('../../packages/browser-host/src/draw-runs.js');
    const { createWebGLOnWebGPU, getTestingHooks } = await import(runtimeURL) as typeof import('../../packages/webgl/src/index.js');
    const { interactiveCubes } = await import(sceneURL) as typeof import('../../benchmarks/three-large');
    const { WebGL1Renderer } = await import(threeURL) as typeof import('three');
    const results = [];
    const width = 1280, height = 720;
    const attrs = { alpha: false, depth: true, antialias: false, preserveDrawingBuffer: true };
    const captures = new Map<string, Uint8Array[]>();
    for (const route of ['native', 'ordinary-js', 'ordinary-rust', 'auto-js', 'auto-rust'] as const) {
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      const verdicts: string[] = [];
      drawRunTesting.set(canvas, {
        ...(route.startsWith('ordinary') ? { mode: 'ordinary' } : {}),
        twoStage: true, pipeline: (status, mode) => verdicts.push(`${mode}:${status}`),
      });
      const backend = route.endsWith('rust') ? 'rust' : 'js';
      const gl = route === 'native' ? canvas.getContext('webgl', attrs) as WebGLRenderingContext
        : await createWebGLOnWebGPU(canvas, { version: 1, core: backend, ...attrs });
      const hooks = route === 'native' ? null : getTestingHooks(gl);
      const renderer = new WebGL1Renderer({ canvas, context: gl, ...attrs });
      renderer.setSize(width, height, false);
      const scene = interactiveCubes(renderer, width / height);
      const frame = (seconds: number) => { scene.render(seconds); gl.flush(); };
      for (let i = 0; i < 8; i++) {
        frame(i / 60);
        if (hooks) await hooks.device.queue.onSubmittedWorkDone();
        else gl.finish();
        if (route.startsWith('auto')) await new Promise(resolve => setTimeout(resolve, 10));
      }
      const poses = [];
      const pixels: Uint8Array[] = [];
      captures.set(route, pixels);
      for (const [i, seconds] of [0.5, 2.5, 6.5].entries()) {
        // The previous readback submits a small copy-only window. Re-establish
        // a busy scene window before asserting automatic admission at this pose.
        if (i) frame(seconds - 1 / 60);
        const before = hooks ? { ...hooks.stats } : null;
        frame(seconds);
        const after = hooks ? { ...hooks.stats } : null;
        const data = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
        if (!route.startsWith('auto')) pixels.push(data);
        const native = captures.get('native')![i]!;
        const ordinary = captures.get(backend === 'rust' ? 'ordinary-rust' : 'ordinary-js')?.[i];
        let differentNative = 0, differentOrdinary = 0, maxOrdinary = 0, nonFlat = false;
        for (let at = 0; at < data.length; at += 4) {
          nonFlat ||= data[at] !== data[0] || data[at + 1] !== data[1] || data[at + 2] !== data[2];
          if (Math.max(Math.abs(data[at]! - native[at]!), Math.abs(data[at + 1]! - native[at + 1]!),
            Math.abs(data[at + 2]! - native[at + 2]!)) > 2) differentNative++;
          if (ordinary) {
            const diff = Math.max(Math.abs(data[at]! - ordinary[at]!), Math.abs(data[at + 1]! - ordinary[at + 1]!),
              Math.abs(data[at + 2]! - ordinary[at + 2]!), Math.abs(data[at + 3]! - ordinary[at + 3]!));
            if (diff) differentOrdinary++;
            maxOrdinary = Math.max(maxOrdinary, diff);
          }
        }
        poses.push({ seconds, nonFlat, differentNative, differentOrdinary, maxOrdinary, logical: renderer.info.render.calls,
          physical: before && after ? after.physicalDraws - before.physicalDraws : renderer.info.render.calls,
          fused: before && after ? after.fusedDraws - before.fusedDraws : 0,
          bytes: before && after ? after.uploadedBytes - before.uploadedBytes : 0 });
      }
      const gpuErrors = hooks ? [...hooks.errors] : [];
      const error = gl.getError();
      scene.dispose(); renderer.dispose();
      await hooks?.dispose();
      results.push({ route, verdicts, gpuErrors, error, poses });
    }
    return results;
  });
  await test.info().attach('lambert-pose-comparison', { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
  for (const r of results) {
    expect(r, r.route).toMatchObject({ gpuErrors: [], error: 0 });
    for (const [i, pose] of r.poses.entries()) {
      const native = results[0]!.poses[i]!;
      expect(pose.logical, r.route).toBe(native.logical);
      expect(pose.nonFlat, r.route).toBe(true);
      expect(pose.differentNative / (1280 * 720), r.route).toBeLessThan(.002);
      if (!r.route.startsWith('auto')) continue;
      expect(r.verdicts).toContain('both:ready');
      expect(pose.fused / pose.logical).toBeGreaterThan(.95);
      expect(pose.physical).toBeLessThan(20);
      expect(pose.bytes).toBeLessThan(570_000);
      expect(pose, r.route).toMatchObject({ differentOrdinary: 0, maxOrdinary: 0 });
    }
  }
});

test('Wasm drains keep compatible V-only rows in one physical draw until readPixels', async ({ page }) => {
  await page.goto('/packages/compiler/test/browser.html');
  const result = await page.evaluate(async () => {
    const hostURL = '/packages/browser-host/src/draw-runs.ts';
    const runtimeURL = '/packages/webgl/src/index.ts';
    const { drawRunTesting } = await import(hostURL) as typeof import('../../packages/browser-host/src/draw-runs.js');
    const { createWebGLOnWebGPU, getTestingHooks } = await import(runtimeURL) as typeof import('../../packages/webgl/src/index.js');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 4;
    document.body.append(canvas);
    let settle!: (value: string) => void;
    const verdict = new Promise<string>(resolve => { settle = resolve; });
    drawRunTesting.set(canvas, { mode: 'ready', cutoff: 2, pipeline: settle });
    const context = await createWebGLOnWebGPU(canvas, { version: 1, core: 'rust', depth: false, preserveDrawingBuffer: true });
    const gl = context as unknown as WebGLRenderingContext;
    const hooks = getTestingHooks(context)!;
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      return shader;
    };
    const program = gl.createProgram()!;
    gl.attachShader(program, compile(gl.VERTEX_SHADER,
      'attribute vec2 p; uniform float r; varying float red; void main(){red=r;gl_Position=vec4(p,0.,1.);}'));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER,
      'precision mediump float; varying float red; void main(){gl_FragColor=vec4(red,0.,0.,1.);}'));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? '');
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const p = gl.getAttribLocation(program, 'p');
    const loc = gl.getUniformLocation(program, 'r');
    gl.enableVertexAttribArray(p);
    gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
    const rows = (values: number[]) => {
      for (const value of values) {
        gl.uniform1f(loc, value);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      return gl.getError();
    };
    gl.flush(); // Leave only numeric uniform writes and draws in subsequent drains.
    rows([0, 0, 0]);
    gl.flush();
    const pipeline = await Promise.race([verdict, new Promise(resolve => setTimeout(() => resolve('unrequested'), 3000))]);
    const before = { ...hooks.stats };
    const errors = [rows([0, 0.25, 0.5]), rows([0.5, 0.25, 1])];
    const beforeRead = hooks.stats.physicalDraws - before.physicalDraws;
    const pixels = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    errors.push(gl.getError());
    const result = { pipeline, errors, hostErrors: [...hooks.errors], pixels: [...pixels], beforeRead,
      logical: hooks.stats.draws - before.draws, physical: hooks.stats.physicalDraws - before.physicalDraws,
      fused: hooks.stats.fusedDraws - before.fusedDraws };
    await hooks.dispose();
    return result;
  });
  expect(result).toEqual({ pipeline: 'ready', errors: [0, 0, 0], hostErrors: [], pixels: [255, 0, 0, 255],
    beforeRead: 0, logical: 6, physical: 1, fused: 6 });
});
