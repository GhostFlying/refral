import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { adaptAngleTextureUploads, createAngleContext, GL } from './index.mjs';

const first = createAngleContext(2, 2, { backend: 'metal', audit: true });
const second = createAngleContext(2, 2, { backend: 'metal', audit: true });
try {
  const initial = first.environment();
  assert.equal(initial.backend, 'metal');
  assert.match(initial.glRenderer, /ANGLE Metal Renderer/);
  assert.match(initial.glVersion, /OpenGL ES 2\.0/);
  assert(initial.glVendor);
  adaptAngleTextureUploads(first);
  for (const extension of ['EXT_sRGB', 'OES_vertex_array_object', 'OES_texture_float']) {
    assert(first.getSupportedExtensions().includes(extension));
    assert(initial.requestableExtensions.includes('GL_' + extension) ||
           initial.enabledExtensions.includes('GL_' + extension));
    assert(first.getExtension(extension));
    assert(first.environment().enabledExtensions.includes('GL_' + extension));
  }
  const vao = first.getExtension('OES_vertex_array_object');
  const array = vao.createVertexArrayOES();
  vao.bindVertexArrayOES(array);
  assert(vao.isVertexArrayOES(array));
  vao.deleteVertexArrayOES(array);
  assert(!vao.isVertexArrayOES(array));
  const texture = first.createTexture();
  first.bindTexture(GL.TEXTURE_2D, texture);
  first.texImage2D(GL.TEXTURE_2D, 0, GL.RGBA, 1, 1, 0, GL.RGBA, GL.FLOAT,
    new Float32Array([1, 0, 0, 1]));
  first.deleteTexture(texture);
  assert.equal(first.getExtension('REFRAL_unknown_extension'), null);
  first.clearColor(1, 0, 0, 1);
  first.clear(GL.COLOR_BUFFER_BIT);
  second.clearColor(0, 1, 0, 1);
  second.clear(GL.COLOR_BUFFER_BIT);
  const firstPixel = [...first.read(0, 0, 1, 1)];
  assert.deepEqual(firstPixel, [255, 0, 0, 255]);
  assert.equal(first.getError(), GL.NO_ERROR);
  assert.deepEqual(first.diagnostics(), []);
  const enabled = first.environment();
  first.dispose();
  const secondPixel = [...second.read(0, 0, 1, 1)];
  assert.deepEqual(secondPixel, [0, 255, 0, 255]);
  assert.equal(second.getError(), GL.NO_ERROR);
  assert.deepEqual(second.diagnostics(), []);
  const receipt = { initial, enabled, survivor: second.environment(), firstPixel, secondPixel };
  if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(receipt, null, 2) + '\n');
  console.log('ANGLE/Metal extensions and shared-display context lifetime verified.');
} finally {
  first.dispose();
  second.dispose();
}
