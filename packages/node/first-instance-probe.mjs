import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { getNodeTestingHooks, NodeCanvas, prepareNodeContextFactory } from './index.mjs';

const out = resolve(process.argv[2] ?? 'artifacts/browser-sync/task-193/first-instance-native.json');
const rows = [];
for (const [policy, allow, separate] of [
  ['ready', false, true], ['ready', true, false], ['ordinary', true, true], ['ready', true, true],
]) {
  const factory = await prepareNodeContextFactory({ runPolicy: policy, audit: true, autoFlush: false,
    allowImplicitGradientDrawRuns: allow, separateImplicitGradientDrawRuns: separate });
  try {
    const gl = new NodeCanvas(factory, 4, 4).getContext('webgl', { depth: false });
    const hooks = getNodeTestingHooks(gl);
    const program = gl.createProgram();
    const vertex = 'attribute vec2 p; uniform vec4 tint[128]; varying vec4 c; ' +
      'void main(){c=tint[int(clamp(p.x,-.8,.8))];gl_Position=vec4(p,0.,1.);}';
    const fragment = 'precision mediump float; uniform sampler2D image; uniform float gain; varying vec4 c; ' +
      'void main(){gl_FragColor=c*texture2D(image,vec2(.5))*gain;}';
    for (const [stage, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(stage);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      assert(gl.getShaderParameter(shader, gl.COMPILE_STATUS), gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    assert(gl.getProgramParameter(program, gl.LINK_STATUS), gl.getProgramInfoLog(program));
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const p = gl.getAttribLocation(program, 'p');
    gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(p);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 0, 1, 2]), gl.STATIC_DRAW);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array([255, 255, 255, 255]));
    gl.uniform1f(gl.getUniformLocation(program, 'gain'), 1);
    const tint = gl.getUniformLocation(program, 'tint[0]');
    // 2,049 2 KiB rows exceed the 16-page storage cap. The F row must
    // be bound again after the mid-frame flush and the suffix must survive.
    const n = policy === 'ready' && allow && separate ? 2176 : 64;
    for (let i = 0; i < n; i++) {
      gl.uniform4f(tint, i === n - 1 ? 0 : 1, i === n - 1 ? 1 : 0, 0, 1);
      gl.drawElements(gl.TRIANGLES, 3, gl.UNSIGNED_SHORT, 2);
    }
    gl.finish();
    const stats = hooks.stats;
    assert.equal(stats.logical_draws, n);
    if (policy === 'ready' && allow && separate) {
      assert(stats.storage_upload_bytes > 4 * 1024 * 1024);
      assert(stats.submissions > 1);
      assert.equal(stats.first_instance_draws, n);
      assert.equal(stats.physical_draws, n);
      assert.equal(stats.fused_rows, 0);
    } else if (policy === 'ready' && allow) {
      assert.equal(stats.fused_rows, n);
      assert.equal(stats.first_instance_draws, 0);
      assert.equal(stats.physical_draws, 1);
    } else {
      assert.equal(stats.physical_draws, n);
      assert.equal(stats.first_instance_draws, 0);
      assert.equal(stats.fused_rows, 0);
    }
    const pixels = new Uint8Array(4 * 4 * 4);
    gl.readPixels(0, 0, 4, 4, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    assert.deepEqual([...pixels], Array.from({ length: 16 }, () => [0, 255, 0, 255]).flat());
    assert.equal(gl.getError(), 0);
    assert.deepEqual(hooks.errors, []);
    rows.push({ policy, allow, separate, environment: hooks.environment, stats, pixel: [...pixels.slice(0, 4)] });
  } finally {
    await factory.dispose();
  }
}
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(rows, null, 2) + '\n');
