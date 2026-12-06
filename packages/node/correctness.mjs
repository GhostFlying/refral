import assert from 'node:assert/strict';
import { GL, NodeCanvas, getNodeTestingHooks, prepareNodeContextFactory } from './index.mjs';

const { TRIANGLES, COLOR_BUFFER_BIT, FLOAT, RGBA, UNSIGNED_BYTE } = GL;
const red = [255, 0, 0, 255], green = [0, 255, 0, 255], blue = [0, 0, 255, 255], black = [0, 0, 0, 255];
const width = 64, height = 64;
function shader(gl, type, source, ok = true) {
  const handle = gl.createShader(type);
  gl.shaderSource(handle, source);
  gl.compileShader(handle);
  assert.equal(gl.getShaderParameter(handle, GL.COMPILE_STATUS), ok, gl.getShaderInfoLog(handle));
  if (!ok) assert(gl.getShaderInfoLog(handle).length > 0);
  return handle;
}
function program(gl, vs, fs) {
  const handle = gl.createProgram();
  const vertex = shader(gl, GL.VERTEX_SHADER, vs);
  const fragment = shader(gl, GL.FRAGMENT_SHADER, fs);
  gl.attachShader(handle, vertex);
  gl.attachShader(handle, fragment);
  gl.linkProgram(handle);
  assert.equal(gl.getProgramParameter(handle, GL.LINK_STATUS), true, gl.getProgramInfoLog(handle));
  gl.useProgram(handle);
  return { handle, vertex, fragment };
}
function pixel(gl, x, y) {
  const data = new Uint8Array(4);
  gl.readPixels(x, y, 1, 1, RGBA, UNSIGNED_BYTE, data);
  return [...data];
}
function attr(gl, program, data) {
  const index = gl.getAttribLocation(program, 'point');
  assert(index >= 0);
  const buffer = gl.createBuffer();
  gl.bindBuffer(GL.ARRAY_BUFFER, buffer);
  gl.bufferData(GL.ARRAY_BUFFER, data, GL.STATIC_DRAW);
  gl.vertexAttribPointer(index, 2, FLOAT, false, 0, 0);
  gl.enableVertexAttribArray(index);
}
const scalar = 'attribute vec2 point; uniform float x; void main(){gl_Position=vec4(point+vec2(x,0.0),0.0,1.0);}';
const vary = 'attribute vec2 point; uniform vec3 value; varying vec3 v; void main(){v=value;gl_Position=vec4(point,0.,1.);}';
const solid = 'precision mediump float; void main(){gl_FragColor=vec4(0.0,1.0,0.0,1.0);}';
const color = 'precision mediump float; varying vec3 v; void main(){gl_FragColor=vec4(v,1.0);}';
const lower = [-1, -1, 0, -1, -1, 0], upper = [0, 0, 1, 0, 0, 1];

async function checks() {
  const factory = await prepareNodeContextFactory({ runPolicy: 'ordinary', audit: true });
  try {
    const canvas = new NodeCanvas(factory, width, height);
    const gl = canvas.getContext('webgl');
    const other = new NodeCanvas(factory, width, height).getContext('webgl');
    const hooks = getNodeTestingHooks(gl);
    assert.equal(canvas.getContext('webgl2'), null);
    assert.equal(canvas.getContext('experimental-webgl'), gl);
    assert.equal(gl.getContextAttributes().antialias, false);
    assert.equal(hooks.route, 'node-rust-dawn');
    assert.throws(() => gl.drawArrays.call(other.createBuffer(), TRIANGLES, 0, 3), TypeError);
    const invalid = shader(gl, GL.VERTEX_SHADER, 'void main(){ broken text }', false);
    assert.match(gl.getShaderSource(invalid), /broken text/);
    const rejected = gl.createProgram();
    gl.attachShader(rejected, invalid);
    gl.linkProgram(rejected);
    assert.equal(gl.getProgramParameter(rejected, GL.LINK_STATUS), false);
    assert.notEqual(gl.getProgramInfoLog(rejected), '');
    assert.throws(() => gl.useProgram(invalid), TypeError);
    const foreignBuffer = other.createBuffer();
    gl.bindBuffer(GL.ARRAY_BUFFER, foreignBuffer);
    assert.equal(gl.getError(), GL.INVALID_OPERATION);
    assert.equal(other.getError(), GL.NO_ERROR);

    const p = program(gl, vary, color);
    const second = program(gl, scalar, solid);
    const external = program(other, scalar, solid);
    const foreignLoc = other.getUniformLocation(external.handle, 'x');
    gl.uniform1f(foreignLoc, 1);
    assert.equal(gl.getError(), GL.INVALID_OPERATION);
    gl.useProgram(p.handle);
    const loc = gl.getUniformLocation(p.handle, 'value');
    assert(loc);
    assert.notEqual(gl.getUniformLocation(p.handle, 'value'), loc);
    const sources = new Float32Array([99, 99, ...lower, ...upper, 99, 99]);
    attr(gl, p.handle, sources.subarray(2, 14));
    sources.fill(0); // The exact original bytes must have already been consumed.
    const v = new Float32Array([99, 1, 0, 0, 99]);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(COLOR_BUFFER_BIT);
    gl.uniform3fv(loc, v.subarray(1, 4));
    v.fill(0);
    gl.drawArrays(TRIANGLES, 0, 3);
    gl.uniform3fv(loc, [0, 0, 1]);
    gl.drawArrays(TRIANGLES, 3, 3);
    gl.drawArrays(TRIANGLES, 0, 0);
    gl.drawArrays(TRIANGLES, 4, 3);
    assert.equal(gl.getError(), GL.INVALID_OPERATION);
    gl.drawElements(TRIANGLES, 3, FLOAT, 0);
    assert.equal(gl.getError(), GL.INVALID_ENUM);
    assert.deepEqual(pixel(gl, 8, 8), red);
    assert.deepEqual(pixel(gl, 40, 40), blue);
    assert.deepEqual(pixel(gl, 55, 8), black);
    const top = await hooks.capture();
    assert.deepEqual([...top.data.subarray((55 * width + 8) * 4, (55 * width + 8) * 4 + 4)], red);
    assert.deepEqual([...top.data.subarray((23 * width + 40) * 4, (23 * width + 40) * 4 + 4)], blue);

    gl.useProgram(second.handle);
    gl.uniform3fv(loc, new Float32Array([0, 1, 0]));
    assert.equal(gl.getError(), GL.INVALID_OPERATION);
    gl.useProgram(p.handle);
    gl.linkProgram(p.handle);
    assert.equal(gl.getProgramParameter(p.handle, GL.LINK_STATUS), true);
    gl.uniform3fv(loc, new Float32Array([0, 1, 0]));
    assert.equal(gl.getError(), GL.INVALID_OPERATION);
    gl.uniform3fv(gl.getUniformLocation(p.handle, 'value'), new Float32Array([0, 1, 0]));
    const indices = gl.createBuffer();
    gl.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, indices);
    const src = new Uint8Array([99, 0, 1, 2, 3, 4, 5]);
    gl.bufferData(GL.ELEMENT_ARRAY_BUFFER, src, GL.STATIC_DRAW);
    src.fill(99);
    gl.drawElements(TRIANGLES, 3, UNSIGNED_BYTE, 4);
    assert.deepEqual(pixel(gl, 40, 40), green);
    gl.shaderSource(p.vertex, 'void main() { syntax error }');
    gl.compileShader(p.vertex);
    gl.linkProgram(p.handle);
    assert.equal(gl.getProgramParameter(p.handle, GL.LINK_STATUS), false);
    assert.equal(gl.getParameter(GL.CURRENT_PROGRAM), p.handle);
    gl.drawArrays(TRIANGLES, 0, 3);
    assert.equal(gl.getError(), GL.INVALID_OPERATION);
    assert.deepEqual(pixel(gl, 40, 40), green);

    gl.enable(GL.SCISSOR_TEST);
    gl.scissor(0, 0, 16, 16);
    gl.colorMask(false, true, false, true);
    gl.clearColor(0, 1, 0, 1);
    gl.clear(COLOR_BUFFER_BIT);
    assert.deepEqual(pixel(gl, 8, 8), [255, 255, 0, 255]);
    assert.deepEqual(pixel(gl, 40, 40), green);
    gl.disable(GL.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.pixelStorei(GL.PACK_ALIGNMENT, 8);
    const clipping = new Uint8Array(34).fill(31);
    gl.readPixels(-2, 7, 3, 2, RGBA, UNSIGNED_BYTE, clipping.subarray(2, 2 + 28));
    assert.deepEqual([...clipping.slice(10, 14)], [255, 255, 0, 255]);
    assert.deepEqual([...clipping.slice(2, 10)], Array(8).fill(31));
    assert.deepEqual([...clipping.slice(14, 18)], Array(4).fill(31));
    assert.deepEqual([...clipping.slice(18, 26)], Array(8).fill(31));
    assert.deepEqual([...clipping.slice(26, 30)], [255, 255, 0, 255]);
    assert.deepEqual([...clipping.slice(30)], Array(4).fill(31));
    assert.equal(gl.getError(), 0);
    assert.deepEqual(hooks.errors, []);
  } finally { await factory.dispose(); }
}
async function run(policy) {
  const factory = await prepareNodeContextFactory({ runPolicy: policy, audit: true });
  try {
    const gl = new NodeCanvas(factory, width, height).getContext('webgl');
    const hooks = getNodeTestingHooks(gl);
    const p = program(gl, scalar, solid);
    attr(gl, p.handle, new Float32Array(lower));
    const loc = gl.getUniformLocation(p.handle, 'x');
    gl.clearColor(0, 0, 0, 1);
    gl.clear(COLOR_BUFFER_BIT);
    for (let i = 0; i < 24; i++) {
      gl.uniform1f(loc, i < 16 ? 0 : 0.5);
      gl.drawArrays(TRIANGLES, 0, 3);
    }
    gl.flush();
    gl.finish();
    const pixels = (await hooks.capture()).data;
    const stats = hooks.stats;
    assert.deepEqual(hooks.errors, []);
    assert.equal(gl.getError(), 0);
    assert.equal(stats.fused_rows, policy === 'ready' ? 24 : 0);
    assert.equal(stats.physical_draws, policy === 'ready' ? 1 : 24);
    assert.deepEqual(pixel(gl, 8, 8), green);
    assert.deepEqual(pixel(gl, 24, 8), green);
    assert.deepEqual(pixel(gl, 52, 52), black);
    return pixels;
  } finally { await factory.dispose(); }
}
async function fencedRetirement() {
  const factory = await prepareNodeContextFactory({ runPolicy: 'ordinary', audit: true, autoFlush: false });
  try {
    const gl = new NodeCanvas(factory, width, height).getContext('webgl');
    const hooks = getNodeTestingHooks(gl);
    const { handle } = program(gl, scalar, solid);
    const data = new Float32Array(lower);
    attr(gl, handle, data);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(COLOR_BUFFER_BIT);
    for (let i = 0; i < 530; i++) {
      gl.bufferSubData(GL.ARRAY_BUFFER, 0, data);
      gl.drawArrays(TRIANGLES, 0, 3);
    }
    const beforeFlush = hooks.stats;
    assert(beforeFlush.retired_bytes > 0, 'Expected eviction of older exact geometry versions');
    gl.flush();
    const afterFlush = hooks.stats;
    gl.finish();
    const afterFence = hooks.stats;
    assert.equal(afterFence.retired_bytes, 0);
    assert(afterFence.peak_retired_bytes >= beforeFlush.retired_bytes);
    assert.equal(afterFence.logical_draws, 530);
    assert.deepEqual(pixel(gl, 8, 8), green);
    assert.deepEqual(hooks.errors, []);
    console.log('Native eviction retirement bytes before flush, after flush, after fence',
      beforeFlush.retired_bytes, afterFlush.retired_bytes, afterFence.retired_bytes);
  } finally { await factory.dispose(); }
}
await checks();
await fencedRetirement();
const ordinary = await run('ordinary');
for (const policy of ['pending', 'rejected', 'ready']) assert.deepEqual(await run(policy), ordinary);
console.log('Node Dawn correctness: context and handle isolation, shader/link failures, input snapshots, ordered ranges, clipped readback, and run replay');
