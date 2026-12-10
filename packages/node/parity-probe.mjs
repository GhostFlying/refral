import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { getNodeTestingHooks, NodeCanvas, NodeImageData, prepareNodeContextFactory } from './index.mjs';
import { exerciseDirectCubemap } from '../../tests/fixtures/direct-cubemap.ts';

const output = resolve(process.argv[2] ?? 'artifacts/node-dawn/task-179/parity.json');
const extensions = ['EXT_blend_minmax', 'EXT_depth_clamp', 'EXT_frag_depth', 'EXT_polygon_offset_clamp',
  'EXT_shader_texture_lod', 'EXT_sRGB', 'OES_element_index_uint', 'OES_fbo_render_mipmap',
  'OES_standard_derivatives', 'OES_texture_float', 'OES_texture_float_linear',
  'OES_vertex_array_object', 'WEBGL_debug_shaders', 'WEBGL_lose_context'];
const addonPath = process.env.REFRAL_NODE_TEST_ADDON ?? resolve('artifacts/node-dawn/refral.node');
const addon = createRequire(import.meta.url)(addonPath);
const factory = await prepareNodeContextFactory({ audit: true, autoFlush: false, addonPath });
const canvas = new NodeCanvas(factory, 8, 8);
const gl = canvas.getContext('webgl', { stencil: true });
const isolatedFactory = await prepareNodeContextFactory({ audit: true, autoFlush: false, addonPath });
const reference = new NodeCanvas(isolatedFactory, 8, 8);
const other = reference.getContext('webgl');
const hooks = getNodeTestingHooks(gl), monitor = getNodeTestingHooks(other);
const result = { environment: hooks.environment, node: process.version, v8: process.versions.v8, extensions: [], phases: [] };
const error = (context, expected = context.NO_ERROR) => assert.equal(context.getError(), expected);
const read = (context, x = 0, y = 0) => {
  const bytes = new Uint8Array(4);
  context.readPixels(x, y, 1, 1, context.RGBA, context.UNSIGNED_BYTE, bytes);
  return Array.from(bytes);
};
function initializedTexture(context) {
  const texture = context.createTexture();
  context.bindTexture(context.TEXTURE_2D, texture);
  context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MIN_FILTER, context.NEAREST);
  context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MAG_FILTER, context.NEAREST);
  return texture;
}
function shader(context, type, source) {
  const shader = context.createShader(type);
  context.shaderSource(shader, source);
  context.compileShader(shader);
  assert.equal(context.getShaderParameter(shader, context.COMPILE_STATUS), true, context.getShaderInfoLog(shader));
  return shader;
}
function rgbaProgram(context) {
  const vs = shader(context, context.VERTEX_SHADER, 'attribute vec2 a; void main(){gl_Position=vec4(a,0.,1.);}');
  const fs = shader(context, context.FRAGMENT_SHADER, 'precision mediump float; uniform vec4 c; void main(){gl_FragColor=c;}');
  const program = context.createProgram();
  context.attachShader(program, vs);
  context.attachShader(program, fs);
  assert.deepEqual(new Set(context.getAttachedShaders(program)), new Set([vs, fs]));
  context.bindAttribLocation(program, 0, 'a');
  context.linkProgram(program);
  assert.equal(context.getProgramParameter(program, context.LINK_STATUS), true, context.getProgramInfoLog(program));
  context.useProgram(program);
  context.validateProgram(program);
  assert.equal(context.getProgramParameter(program, context.VALIDATE_STATUS), true);
  return { program, vs, fs, color: context.getUniformLocation(program, 'c') };
}
function retired(stats) {
  return ['retired_bytes', 'retired_texture_bytes', 'retired_views'].map(key => stats[key]);
}
function live(stats) {
  return ['live_dawn_buffers', 'live_dawn_buffer_bytes', 'live_dawn_textures', 'live_dawn_texture_bytes'].map(key => stats[key]);
}
async function event(target, name) {
  const abort = new AbortController();
  const deadline = setTimeout(() => abort.abort(new Error(`Timed out waiting for ${name}`)), 3000);
  try {
    const [value] = await once(target, name, { signal: abort.signal });
    return value;
  } finally { clearTimeout(deadline); }
}

async function implicitGradientRuns() {
  const lanes = [];
  for (const [runPolicy, allowImplicitGradientDrawRuns] of [['ready', false], ['ready', true], ['ordinary', true]]) {
    const factory = await prepareNodeContextFactory({ addonPath, runPolicy, allowImplicitGradientDrawRuns,
      audit: true, autoFlush: false });
    try {
      const gl = new NodeCanvas(factory, 4, 4).getContext('webgl', { depth: false });
      const hooks = getNodeTestingHooks(gl);
      const program = gl.createProgram();
      gl.attachShader(program, shader(gl, gl.VERTEX_SHADER, `
        attribute vec2 p; uniform vec4 tint; varying vec4 c; varying vec2 uv;
        void main(){c=tint;uv=(p+1.)*.5;gl_Position=vec4(p,0.,1.);}`));
      gl.attachShader(program, shader(gl, gl.FRAGMENT_SHADER, `
        precision mediump float; varying vec4 c; varying vec2 uv; uniform sampler2D image;
        void main(){gl_FragColor=c*texture2D(image,uv);}`));
      gl.linkProgram(program);
      assert(gl.getProgramParameter(program, gl.LINK_STATUS), gl.getProgramInfoLog(program));
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const p = gl.getAttribLocation(program, 'p');
      gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(p);
      initializedTexture(gl);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
      const tint = gl.getUniformLocation(program, 'tint');
      for (let i = 0; i < 64; i++) {
        gl.uniform4f(tint, i === 63 ? 0 : 1, i === 63 ? 1 : 0, 0, 1);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl.finish();
      const pixel = read(gl);
      assert.deepEqual(pixel, [0, 255, 0, 255]);
      error(gl);
      assert.deepEqual(hooks.errors, []);
      const { logical_draws, physical_draws, fused_rows, two_stage_rows } = hooks.stats;
      assert.equal(logical_draws, 64);
      assert.equal(two_stage_rows, 0);
      if (runPolicy === 'ready' && allowImplicitGradientDrawRuns) {
        assert(physical_draws < logical_draws);
        assert(fused_rows > 0);
      } else assert.deepEqual([physical_draws, fused_rows], [logical_draws, 0]);
      lanes.push({ runPolicy, allowImplicitGradientDrawRuns, logical_draws, physical_draws, fused_rows, pixel });
    } finally {
      await factory.dispose();
    }
  }
  return { name: 'implicit-gradient draw runs opt-in and ordinary override', lanes, pass: true };
}

try {
  result.phases.push(await implicitGradientRuns());
  const cubeGl = new NodeCanvas(factory, 4, 4).getContext('webgl');
  const cubeHooks = getNodeTestingHooks(cubeGl);
  try {
    const counts = exerciseDirectCubemap(cubeGl, () => cubeHooks.stats.texture_to_texture_copies);
    cubeGl.finish();
    assert.deepEqual(counts, { first: 6, warm: 0 });
    assert.deepEqual(cubeHooks.errors, []);
    assert.deepEqual(retired(cubeHooks.stats), [0, 0, 0]);
    result.phases.push({ name: 'direct cubemap face slices', ...counts, pass: true });
  } finally {
    await cubeHooks.dispose();
  }
  // Check the signed addon callbacks separately from the public WebGL
  // receiver and value-list conversions.
  const raw = addon.create({ width: 1, height: 1, alpha: true, depth: false, stencil: false,
    contextId: 0xffff_fffe, attributeLimit: 16, maxBufferSize: 4096, policy: 'ordinary', audit: false });
  const rawPeer = addon.create({ width: 1, height: 1, alpha: true, depth: false, stencil: false,
    contextId: 0xffff_ffff, attributeLimit: 16, maxBufferSize: 4096, policy: 'ordinary', audit: false });
  try {
    const draw = raw.drawArrays, matrix = raw.uniformMatrix4fv, active = raw.activeTexture;
    for (const receiver of [null, {}, Object.create(raw), new Proxy(raw, {})]) {
      assert.throws(() => draw.call(receiver, 4, 0, 0), TypeError);
      assert.throws(() => active.call(receiver, 0x84c0), TypeError);
    }
    assert.throws(() => new draw(), TypeError);
    assert.throws(() => new active(), TypeError);
    assert.throws(() => draw.call(new raw.constructor(), 4, 0, 0), TypeError);
    active.call(rawPeer, 0x84c1);
    assert.equal(rawPeer.getParameter(0x84e0), 0x84c1);
    assert.equal(raw.getParameter(0x84e0), 0x84c0);

    const offset = new Float32Array(new ArrayBuffer(72), 8, 16);
    const exact = offset.subarray(13, 16);
    raw.uniform3fv(0, 0, 0, exact);
    raw.uniform4fv(0, 0, 0, offset.subarray(12));
    matrix.call(raw, 0, 0, 0, false, offset);
    raw.uniform4fv(0, 0, 0, new Float32Array(0));
    raw.uniform4fv(0, 0, 0, offset.subarray(16));
    assert.throws(() => raw.uniform3fv(0, 0, 0, offset), TypeError);
    const detached = new Float32Array(16);
    structuredClone(detached.buffer, { transfer: [detached.buffer] });
    const resizable = new ArrayBuffer(64, { maxByteLength: 128 });
    const outOfBounds = new Float32Array(resizable, 8, 3);
    resizable.resize(0);
    for (const invalid of [detached, new Float32Array(new SharedArrayBuffer(64)),
      new Float32Array(new ArrayBuffer(64, { maxByteLength: 128 }), 4, 3), outOfBounds]) {
      assert.throws(() => raw.uniform3fv(0, 0, 0, invalid), /attached, fixed, non-shared/);
      assert.throws(() => raw.uniform4fv(0, 0, 0, invalid), /attached, fixed, non-shared/);
      assert.throws(() => matrix.call(raw, 0, 0, 0, false, invalid), /attached, fixed, non-shared/);
    }
    assert.equal(raw.invoke('getError', []), 0);
    raw.dispose();
    raw.dispose();
    assert.throws(() => draw.call(raw, 4, 0, 0), { name: 'TypeError', message: /disposed/ });
    assert.throws(() => active.call(raw, 0x84c0), { name: 'TypeError', message: /disposed/ });
    assert.equal(rawPeer.getParameter(0x84e0), 0x84c1);
    result.phases.push({ name: 'signed receivers, disposal, subviews and invalid native storage', pass: true });
  } finally {
    raw.dispose();
    rawPeer.dispose();
  }
  assert.deepEqual(gl.getSupportedExtensions().toSorted(), extensions.toSorted());
  error(gl);
  assert.equal(gl.isEnabled(0x864f), false);
  error(gl, gl.INVALID_ENUM);
  for (const name of extensions) {
    const extension = gl.getExtension(name);
    assert(extension, name);
    assert.equal(gl.getExtension(name.toLowerCase()), extension);
    result.extensions.push(name);
  }
  assert.equal(canvas.getContext('experimental-webgl'), gl);
  gl.blendColor(-1, 0.25, 0.5, 2);
  assert.deepEqual(Array.from(gl.getParameter(gl.BLEND_COLOR)), [0, 0.25, 0.5, 1]);
  gl.blendEquationSeparate(gl.getExtension('EXT_blend_minmax').MAX_EXT, gl.FUNC_SUBTRACT);
  gl.blendFuncSeparate(gl.ONE, gl.ZERO, gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthRange(0.25, 0.75);
  gl.getExtension('EXT_polygon_offset_clamp').polygonOffsetClampEXT(1, 2, -0.5);
  assert.equal(gl.getParameter(0x8e1b), -0.5);
  gl.polygonOffset(3, 4);
  assert.equal(gl.getParameter(0x8e1b), 0);
  gl.sampleCoverage(3, true);
  assert.equal(gl.getParameter(gl.SAMPLE_COVERAGE_VALUE), 1);
  assert.equal(gl.getParameter(gl.SAMPLE_COVERAGE_INVERT), true);
  gl.hint(gl.getExtension('OES_standard_derivatives').FRAGMENT_SHADER_DERIVATIVE_HINT_OES, gl.NICEST);
  gl.stencilFuncSeparate(gl.FRONT, gl.GEQUAL, 2, 0x3f);
  gl.stencilMaskSeparate(gl.BACK, 15);
  gl.stencilOpSeparate(gl.BACK, gl.REPLACE, gl.INCR, gl.KEEP);
  assert.equal(gl.getParameter(gl.STENCIL_BACK_WRITEMASK), 15);
  assert.equal(gl.getParameter(gl.STENCIL_REF), 2);
  gl.vertexAttrib4fv(2, [1, 2, 3, 4]);
  gl.vertexAttrib2f(2, 5, 6);
  assert.deepEqual(Array.from(gl.getVertexAttrib(2, gl.CURRENT_VERTEX_ATTRIB)), [5, 6, 0, 1]);
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  assert.equal(gl.isBuffer(vbo), true);
  assert.equal(other.isBuffer(vbo), false);
  other.bindBuffer(other.ARRAY_BUFFER, vbo);
  error(other, other.INVALID_OPERATION);
  const { program, color, vs, fs } = rgbaProgram(other);
  other.uniform4fv(color, Float32Array.of(1, 0, 0, 1));
  gl.uniform1f(color, Infinity);
  error(gl, gl.INVALID_OPERATION);
  assert.deepEqual(Array.from(other.getUniform(program, color)), [1, 0, 0, 1]);
  other.useProgram(null);
  other.deleteProgram(program);
  other.deleteShader(vs);
  other.deleteShader(fs);
  error(other);
  result.phases.push({ name: 'foreign uniform1f owner rejected', pass: true });
  const vertices = new Float32Array([-1, -1, 3, -1, -1, 3]);
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.enableVertexAttribArray(0);
  assert.equal(gl.getVertexAttribOffset(0, gl.VERTEX_ATTRIB_ARRAY_POINTER), 0);
  assert.equal(gl.getBufferParameter(gl.ARRAY_BUFFER, gl.BUFFER_SIZE), vertices.byteLength);
  // User conversion runs outside an active native borrow and can re-enter.
  gl.blendColor({ valueOf() { other.clearColor(1, 0, 1, 1); other.clear(other.COLOR_BUFFER_BIT); return 0.5; } }, 0, 0, 1);
  assert.deepEqual(read(other), [255, 0, 255, 255]);
  const p = rgbaProgram(gl);
  assert.match(gl.getShaderSource(p.vs), /gl_Position/);
  assert.match(gl.getExtension('WEBGL_debug_shaders').getTranslatedShaderSource(p.vs), /@vertex/);
  gl.uniform4fv(p.color, [0, 1, 0, 1]);
  assert.deepEqual(Array.from(gl.getUniform(p.program, p.color)), [0, 1, 0, 1]);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  assert.deepEqual(read(gl), [0, 255, 0, 255]);
  gl.detachShader(p.program, p.vs);
  gl.deleteShader(p.vs);
  assert.equal(gl.isShader(p.vs), false);
  const texture = initializedTexture(gl);
  const image = new NodeImageData(Uint8ClampedArray.of(20, 100, 128, 255), 1, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image);
  assert.equal(gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER), gl.NEAREST);
  gl.compressedTexImage2D(gl.TEXTURE_2D, 0, 0x83f0, 4, 4, 0, new Uint8Array(8));
  error(gl, gl.INVALID_ENUM);
  gl.compressedTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 4, 4, 0x83f0, new Uint8Array(8));
  error(gl, gl.INVALID_ENUM);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, reference);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  assert.deepEqual(read(gl), [255, 0, 255, 255]);
  gl.deleteFramebuffer(fbo);
  gl.deleteTexture(texture);
  gl.deleteProgram(p.program);
  gl.deleteBuffer(vbo);
  for (let i = 0; i < 40; i++) {
    canvas.width = 1 + (i % 8);
    canvas.height = 3 + (i % 4);
    gl.clearColor(0, 0, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    assert.deepEqual(read(gl), [0, 0, 255, 255]);
  }
  error(gl);
  result.phases.push({ name: 'state, multi-context, reentry and 40 resizes', pass: true });

  other.finish();
  const beforeRetention = live(monitor.stats);
  for (const stride of [1, 16]) {
    const stress = new NodeCanvas(factory, 16, 16).getContext('webgl');
    const state = getNodeTestingHooks(stress);
    const retention = { stride, frames: 256, writes: 0, postFenceRetired: [], beforeRetention };
    const fbo = stress.createFramebuffer();
    for (let frame = 0; frame < 256; frame++) {
      if (frame % stride === 0) {
        const texture = initializedTexture(stress);
        stress.texImage2D(stress.TEXTURE_2D, 0, stress.RGBA, 16, 16, 0, stress.RGBA, stress.UNSIGNED_BYTE, null);
        stress.bindFramebuffer(stress.FRAMEBUFFER, fbo);
        stress.framebufferTexture2D(stress.FRAMEBUFFER, stress.COLOR_ATTACHMENT0, stress.TEXTURE_2D, texture, 0);
        stress.clearColor((frame & 1) ? 1 : 0, 1, 0, 1);
        stress.clear(stress.COLOR_BUFFER_BIT);
        stress.deleteTexture(texture);
        stress.framebufferTexture2D(stress.FRAMEBUFFER, stress.COLOR_ATTACHMENT0, stress.TEXTURE_2D, null, 0);
        stress.bindFramebuffer(stress.FRAMEBUFFER, null);
        retention.writes++;
      }
      stress.flush();
      if (frame % 16 === 15) {
        stress.finish();
        const counts = retired(state.stats);
        assert.deepEqual(counts, [0, 0, 0]);
        retention.postFenceRetired.push(counts);
      }
    }
    stress.deleteFramebuffer(fbo);
    stress.finish();
    error(stress);
    assert.deepEqual(state.errors, []);
    await state.dispose();
    retention.afterDispose = live(monitor.stats);
    assert.deepEqual(retention.afterDispose, beforeRetention);
    result.phases.push(retention);
  }

  const previous = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, previous);
  canvas.addEventListener('webglcontextlost', e => e.preventDefault(), { once: true });
  const loss = gl.getExtension('WEBGL_lose_context');
  const lost = event(canvas, 'webglcontextlost');
  const restored = event(canvas, 'webglcontextrestored');
  loss.loseContext();
  assert.equal(gl.isContextLost(), true);
  error(gl, gl.CONTEXT_LOST_WEBGL);
  error(gl);
  assert.equal(other.isContextLost(), false);
  await lost;
  loss.restoreContext();
  await restored;
  assert.equal(gl.isContextLost(), false);
  assert.equal(gl.isTexture(previous), false);
  error(gl);
  result.phases.push({ name: 'simulated loss and restore', pass: true });

  // Inject an actual Dawn device loss through Dawn's test procedure. All
  // contexts sharing that device receive the regular callback, not the
  // simulated WebGL extension. Only canceled contexts recover.
  canvas.addEventListener('webglcontextlost', e => e.preventDefault(), { once: true });
  const deviceLost = event(canvas, 'webglcontextlost');
  const otherLost = event(reference, 'webglcontextlost');
  const deviceRestored = event(canvas, 'webglcontextrestored');
  addon.forceDeviceLossForTesting();
  const real = await deviceLost;
  assert.match(real.statusMessage, /Refral loss probe/);
  await otherLost;
  await deviceRestored;
  assert.equal(gl.isContextLost(), false);
  assert.equal(other.isContextLost(), true);
  gl.clearColor(1, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  assert.deepEqual(read(gl), [255, 0, 0, 255]);
  result.phases.push({ name: 'Dawn device loss callback and replacement device', statusMessage: real.statusMessage, pass: true });
} catch (error) {
  result.failure = error.stack;
  process.exitCode = 1;
} finally {
  await Promise.all([factory.dispose(), isolatedFactory.dispose()]);
  await mkdir(resolve(output, '..'), { recursive: true });
  await writeFile(output, JSON.stringify(result, null, 2) + '\n');
  console.log(result.failure ?? 'Native parity and retention passed.');
}
