import { expect, test } from '@playwright/test';

for (const core of ['native', 'js', 'rust'] as const) {
  test(`only contiguous array ranges grow a bounded vertex prefix on ${core}`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const result = await page.evaluate(async core => {
      const url = '/tests/fixtures/rtt-cases.ts';
      const { prepareRttContext, rttProgram } = await import(/* @vite-ignore */ url) as typeof import('../fixtures/rtt-cases');
      const { gl, hooks, dispose } = await prepareRttContext(core, 4, 4);
      const create = hooks && GPUDevice.prototype.createBuffer;
      try {
        const program = rttProgram(gl);
        gl.uniform4f(gl.getUniformLocation(program, 'u_color'), 1, 0, 0, 1);
        const bytes = new Int8Array(47); // Exactly twelve complete vertices with this stride and offset.
        const triangle = new Int8Array([-127, -127, 0, 0, 127, -127, 0, 0, -127, 127]);
        bytes.set(triangle, 25);
        gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.STATIC_DRAW);
        gl.vertexAttribPointer(gl.getAttribLocation(program, 'a_position'), 2, gl.BYTE, true, 4, 1);

        const values: number[] = [];
        const allocations: number[][] = [];
        let allocated: number[] = [];
        if (create) {
          GPUDevice.prototype.createBuffer = function (descriptor) {
            if (descriptor.usage & GPUBufferUsage.VERTEX) allocated.push(descriptor.size);
            return create.call(this, descriptor);
          };
        }
        const sample = (first: number) => {
          allocated = [];
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.drawArrays(gl.TRIANGLES, first, 3);
          const pixel = new Uint8Array(4);
          gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          values.push(pixel[0]);
          allocations.push(allocated);
        };
        sample(3); sample(6); sample(9);
        gl.bufferSubData(gl.ARRAY_BUFFER, 37, triangle);
        sample(9);
        const larger = new Int8Array(128);
        larger.set(bytes);
        larger.set(triangle, 77);
        gl.bufferData(gl.ARRAY_BUFFER, larger, gl.STATIC_DRAW);
        sample(9); sample(19); // Same version, but a gap. Do not round 22 vertices to 32.
        return { values, allocations, error: gl.getError(), gpuErrors: hooks?.errors ?? [] };
      } finally {
        if (create) GPUDevice.prototype.createBuffer = create;
        await dispose();
      }
    }, core);
    expect(result.values).toEqual([0, 255, 0, 255, 0, 255]);
    if (core !== 'native') expect(result.allocations).toEqual([[48], [96], [], [96], [96], [176]]);
    expect(result.error).toBe(0);
    expect(result.gpuErrors).toEqual([]);
  });
}

for (const core of ['js', 'rust'] as const) {
  test(`static vertex and index buffers survive flush on ${core}`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const result = await page.evaluate(async core => {
      const entry = '/examples/three-shapes/demo.ts';
      const { createShapesDemo }: typeof import('../../examples/three-shapes/demo') =
        await import(/* @vite-ignore */ entry);
      const canvas = document.createElement('canvas');
      document.body.append(canvas);
      const demo = await createShapesDemo(canvas, core);
      const createBuffer = GPUDevice.prototype.createBuffer;
      let vertex = 0;
      let index = 0;
      GPUDevice.prototype.createBuffer = function (descriptor) {
        if (descriptor.usage & GPUBufferUsage.VERTEX) vertex++;
        if (descriptor.usage & GPUBufferUsage.INDEX) index++;
        return createBuffer.call(this, descriptor);
      };
      try {
        function frame() {
          demo.render(0.2);
          demo.gl.flush();
          return { vertex, index, draws: demo.renderer.info.render.calls };
        }
        const first = frame();
        const second = frame();
        const third = frame();
        await demo.hooks?.device.queue.onSubmittedWorkDone();
        return { first, second, third, errors: demo.hooks?.errors, core: demo.backend };
      } finally {
        GPUDevice.prototype.createBuffer = createBuffer;
        await demo.dispose();
      }
    }, core);
    expect(result.core).toBe(core);
    expect(result.errors).toEqual([]);
    expect(result.first.vertex).toBeGreaterThan(0);
    expect(result.first.index).toBeGreaterThan(0);
    expect(result.first.draws).toBeGreaterThan(80);
    expect(result.second).toEqual(result.first);
    expect(result.third).toEqual(result.first);
  });
}

for (const core of ['native', 'js', 'rust'] as const) {
  test(`consecutive indexed and non-indexed draws use the active byte ranges and versions on ${core}`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const pixels = await page.evaluate(async core => {
      const url = '/tests/fixtures/rtt-cases.ts';
      const { prepareRttContext, rttProgram } =
        await import(/* @vite-ignore */ url) as typeof import('../fixtures/rtt-cases');
      const { gl, dispose } = await prepareRttContext(core, 4, 4);
      try {
        const program = rttProgram(gl);
        gl.uniform4f(gl.getUniformLocation(program, 'u_color'), 1, 0, 0, 1);
        const position = gl.getAttribLocation(program, 'a_position');
        const triangle = [-1, -1, 3, -1, -1, 3];
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([...triangle, 0, 0, 0, 0, 0, 0]), gl.STATIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint8Array([0, 1, 2, 2, 2, 2]), gl.STATIC_DRAW);
        const samples: number[] = [];
        function sample(offset = 0, mode: 'elements' | 'arrays' = 'elements') {
          gl.clear(gl.COLOR_BUFFER_BIT);
          if (mode === 'elements') gl.drawElements(gl.TRIANGLES, 3, gl.UNSIGNED_BYTE, offset);
          else gl.drawArrays(gl.TRIANGLES, offset, 3);
          const pixel = new Uint8Array(4);
          gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          samples.push(pixel[0]);
        }
        sample(); sample(); sample();
        sample(3);
        sample(0, 'arrays'); sample(0, 'arrays'); sample(0, 'arrays');
        sample(3, 'arrays');
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array(6));
        sample(0, 'arrays');
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array(triangle));
        sample(0, 'arrays');

        gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 24);
        sample();
        gl.bufferSubData(gl.ARRAY_BUFFER, 24, new Float32Array(triangle));
        sample();
        gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, new Uint8Array([2, 2, 2]));
        sample();
        gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, new Uint8Array([0, 1, 2]));
        sample(); sample(); sample();
        gl.disableVertexAttribArray(position);
        gl.vertexAttrib2f(position, 0, 0);
        sample();
        return { samples, error: gl.getError() };
      } finally { await dispose(); }
    }, core);
    expect(pixels).toEqual({ samples: [255, 255, 255, 0, 255, 255, 255, 0, 0, 255, 0, 255, 0, 255, 255, 255, 0], error: 0 });
  });
}

for (const core of ['native', 'js', 'rust'] as const) {
  test(`warm array prefixes survive frame clears without repacking or carrying stale VAO data on ${core}`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const result = await page.evaluate(async core => {
      const url = '/tests/fixtures/rtt-cases.ts';
      const { prepareRttContext, rttProgram } = await import(/* @vite-ignore */ url) as typeof import('../fixtures/rtt-cases');
      const { gl, hooks, dispose } = await prepareRttContext(core, 2, 2);
      const create = hooks && GPUDevice.prototype.createBuffer;
      const bind = hooks && GPURenderPassEncoder.prototype.setVertexBuffer;
      try {
        const program = rttProgram(gl,
          'attribute vec2 a_position; attribute vec2 a_dup; void main(){gl_Position=vec4(a_position+a_dup*0.25,0.,1.);}',
          'precision mediump float; void main(){gl_FragColor=vec4(1.,0.,0.,1.);}');
        const pos = gl.getAttribLocation(program, 'a_position'), dup = gl.getAttribLocation(program, 'a_dup');
        const vao = gl.getExtension('OES_vertex_array_object')!;
        const warmed = vao.createVertexArrayOES();
        const triangle = [-1, -1, 3, -1, -1, 3];
        const data = new Float32Array(512 * 6);
        for (let i = 0; i < data.length; i += 6) data.set(triangle, i);
        const buffer = gl.createBuffer();
        const attach = (input: WebGLBuffer | null, values: Float32Array) => {
          gl.bindBuffer(gl.ARRAY_BUFFER, input);
          gl.bufferData(gl.ARRAY_BUFFER, values, gl.STATIC_DRAW);
          for (const location of [pos, dup]) {
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
          }
        };
        vao.bindVertexArrayOES(warmed);
        attach(buffer, data);
        let packed = 0, binds = 0;
        if (create && bind) {
          GPUDevice.prototype.createBuffer = function (descriptor) {
            if (descriptor.usage & GPUBufferUsage.VERTEX) packed += descriptor.size;
            return create.call(this, descriptor);
          };
          GPURenderPassEncoder.prototype.setVertexBuffer = function (slot, input, offset, size) {
            binds++;
            return bind.call(this, slot, input, offset, size);
          };
        }
        const frame = (count: number, start = 0) => {
          packed = binds = 0;
          gl.clear(gl.COLOR_BUFFER_BIT);
          for (let i = 0; i < count; i++) gl.drawArrays(gl.TRIANGLES, start + i * 3, 3);
          gl.flush();
          const pixel = new Uint8Array(4);
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          return { packed, binds, pixel: [...pixel] };
        };
        const cold = frame(256), warm = frame(256);
        const other = vao.createVertexArrayOES();
        vao.bindVertexArrayOES(other);
        const small = gl.createBuffer();
        attach(small, new Float32Array(triangle));
        gl.disableVertexAttribArray(dup);
        gl.vertexAttrib2f(dup, 32, 32);
        const constant = frame(1);
        gl.deleteBuffer(small);
        vao.bindVertexArrayOES(warmed);
        const restored = frame(1);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array(6));
        const updated = frame(1);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        const replaced = frame(1);

        // Oversized backing with a sparse draw performs one exact pack for
        // that end, never a whole-buffer conversion or an upward warm drift.
        const large = new Float32Array(1024 * 1024);
        large.set(triangle, 1024 * 2);
        gl.bufferData(gl.ARRAY_BUFFER, large, gl.STATIC_DRAW);
        const sparse = frame(1, 1024);
        const repeated = frame(1, 1024);
        return { cold, warm, constant, restored, updated, replaced, sparse, repeated, error: gl.getError(),
          gpuErrors: hooks?.errors ?? [] };
      } finally {
        if (create) GPUDevice.prototype.createBuffer = create;
        if (bind) GPURenderPassEncoder.prototype.setVertexBuffer = bind;
        await dispose();
      }
    }, core);

    const red = [255, 0, 0, 255], black = [0, 0, 0, 255];
    expect([result.cold.pixel, result.warm.pixel, result.constant.pixel, result.restored.pixel,
      result.updated.pixel, result.replaced.pixel, result.sparse.pixel, result.repeated.pixel])
      .toEqual([red, red, black, red, black, red, red, red]);
    expect(result.error).toBe(0);
    expect(result.gpuErrors).toEqual([]);
    if (core !== 'native') {
      expect(result.cold.binds).toBe(18);
      expect(result.cold.packed).toBeGreaterThan(8192);
      expect(result.warm).toEqual({ packed: 0, binds: 2, pixel: red });
      expect(result.restored.packed).toBe(0);
      expect(result.updated.packed).toBe(24);
      expect(result.replaced.packed).toBe(24);
      expect(result.sparse.packed).toBe(1027 * 8);
      expect(result.repeated.packed).toBe(0);
    }
  });
}

for (const core of ['js', 'rust'] as const) {
  test(`wider ranges replay safely and V/F stay ordered on split and fallback layouts on ${core}`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const result = await page.evaluate(async core => {
      const runtimeURL = '/packages/webgl/src/index.ts', compilerURL = '/packages/compiler/src/index.ts';
      const fixturesURL = '/tests/fixtures/rtt-cases.ts';
      const { createWebGLOnWebGPU, getTestingHooks } = await import(/* @vite-ignore */ runtimeURL) as
        typeof import('../../packages/webgl/src/index');
      const { createCompiler } = await import(/* @vite-ignore */ compilerURL) as typeof import('../../packages/compiler/src/index');
      const { rttProgram } = await import(/* @vite-ignore */ fixturesURL) as typeof import('../fixtures/rtt-cases');
      const compiler = await createCompiler();
      async function run(fallback: boolean) {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 4;
        document.body.append(canvas);
        const gl = await createWebGLOnWebGPU(canvas, { version: 1, core, attributes: { preserveDrawingBuffer: true },
          compiler: {
            compile: compiler.compile.bind(compiler),
            link(...args) {
              const linked = compiler.link(...args);
              if (fallback) linked.fragmentWGSL = linked.fragmentWGSL.replace('@group(0) @binding(1)', '@group(0)  @binding(1)');
              return linked;
            },
          },
        });
        const hooks = getTestingHooks(gl);
        try {
          const program = rttProgram(gl, 'attribute vec2 a_position; uniform float z; void main(){gl_Position=vec4(a_position,z,1.); }');
          const tri = [-1, -1, 3, -1, -1, 3];
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([...tri, ...tri, ...tri, ...tri]), gl.STATIC_DRAW);
          const v = gl.getUniformLocation(program, 'z'), f = gl.getUniformLocation(program, 'u_color');
          gl.uniform4f(f, 1, 0, 0, 1);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          gl.flush(); // Warm the exact prefix without fusing the next row.
          const before = { ...hooks.stats };
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          gl.drawArrays(gl.TRIANGLES, 3, 3); // Valid semantic range, wider than the first GPU prefix.
          gl.drawArrays(gl.TRIANGLES, 0, 3); // Covered, clean V.
          gl.uniform1f(v, 0.5);
          gl.drawArrays(gl.TRIANGLES, 1, 3); // Covered, dirty V.
          gl.uniform4f(f, 0, 1, 0, 1);
          gl.drawArrays(gl.TRIANGLES, 3, 3); // Changed F must use an ordinary record.
          gl.drawArrays(gl.TRIANGLES, 10, 3);
          const error = gl.getError();
          const pixel = new Uint8Array(4);
          gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          const stats = Object.fromEntries((['rangePrefixMisses', 'rangeRepeats', 'cleanRangeRepeats', 'slot0Binds', 'slot3Binds'] as const)
            .map(key => [key, hooks.stats[key] - before[key]]));
          return { pixel: [...pixel], error, gpuErrors: hooks.errors.slice(),
            ...stats };
        } finally { await hooks.dispose(); canvas.remove(); }
      }
      return [await run(false), await run(true)];
    }, core);
    const common = { pixel: [0, 255, 0, 255], error: 0x502, gpuErrors: [],
      rangePrefixMisses: 1, rangeRepeats: 2, cleanRangeRepeats: 1 };
    expect(result).toEqual([
      { ...common, slot0Binds: 2, slot3Binds: 2 },
      { ...common, slot0Binds: 3, slot3Binds: 0 },
    ]);
  });
}

for (const core of ['native', 'js', 'rust'] as const) {
  test(`coalesces only clean contiguous complete triangle triples on ${core}`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const result = await page.evaluate(async core => {
      const url = '/tests/fixtures/rtt-cases.ts';
      const probe = '/packages/node/geometry-probes.mjs';
      const { prepareRttContext } = await import(/* @vite-ignore */ url) as typeof import('../fixtures/rtt-cases');
      const { rangeCoalescing } = await import(/* @vite-ignore */ probe);
      const { gl, hooks, dispose } = await prepareRttContext(core, 64, 64);
      const failures: unknown[] = [];
      try {
        const observations = rangeCoalescing(gl, (name: string, actual: unknown, expected: unknown) => {
          if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push({ name, actual, expected });
        }, () => hooks?.stats);
        return { failures, observations, error: gl.getError(), validation: hooks?.errors ?? [] };
      } finally { await dispose(); }
    }, core);
    expect(result.failures).toEqual([]);
    expect(result.error).toBe(0);
    expect(result.validation).toEqual([]);
    if (core !== 'native')
      expect(result.observations).toEqual({ contiguous: 1, gap: 2, overlap: 2, 'trailing vertex': 2, 'dirty V': 2, lines: 2 });
  });
}
