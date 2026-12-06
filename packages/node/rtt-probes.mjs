// Specification-derived probes shared unchanged between the Node and Chrome
// contexts. Coordinates and expected RGBA bytes below use GL row zero first.
export const probeAttributes = { alpha: true, depth: true, stencil: true,
  antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: true };
const vertex = `attribute vec2 p; uniform float z; varying vec2 uv;
void main() { gl_Position = vec4(p, z, 1.0); uv = p * 0.5 + 0.5; }`;
const solidShader = 'precision mediump float; uniform vec4 c; void main() { gl_FragColor = c; }';
const textureShader = `precision mediump float; varying vec2 uv; uniform sampler2D t;
void main() { gl_FragColor = texture2D(t, uv); }`;
const cubeShader = `precision mediump float; uniform vec3 d; uniform samplerCube t;
void main() { gl_FragColor = textureCube(t, d); }`;
const zero = [0, 0, 0, 0], black = [0, 0, 0, 255], red = [255, 0, 0, 255],
  green = [0, 255, 0, 255], blue = [0, 0, 255, 255], yellow = [255, 255, 0, 255];
const rgba = (w, h, pixel) => Uint8Array.from(Array.from({ length: w * h },
  (_, i) => typeof pixel === 'function' ? pixel(i % w, Math.floor(i / w)) : pixel).flat());

function tools(gl, check) {
  const error = (name, expected = gl.NO_ERROR, nativeAlternate) => check(name, gl.getError(), expected, nativeAlternate);
  const complete = (name, nativeAlternate) =>
    check(name, gl.checkFramebufferStatus(gl.FRAMEBUFFER), gl.FRAMEBUFFER_COMPLETE, nativeAlternate);
  const bind = fbo => gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  const attach = (texture, image = gl.TEXTURE_2D, mip = 0) =>
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, image, texture, mip);
  const attachment = (p, target = gl.COLOR_ATTACHMENT0) =>
    gl.getFramebufferAttachmentParameter(gl.FRAMEBUFFER, target, p);
  const parameter = (target, min = gl.NEAREST) => {
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, min);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  };
  const define = (target, w, h, data = null, level = 0, format = gl.RGBA) =>
    gl.texImage2D(target, level, format, w, h, 0, format, gl.UNSIGNED_BYTE, data);
  const texture = (w, h, data = null, format = gl.RGBA) => {
    const object = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, object);
    parameter(gl.TEXTURE_2D);
    define(gl.TEXTURE_2D, w, h, data, 0, format);
    return object;
  };
  const renderbuffer = (point, format, w, h, object = gl.createRenderbuffer()) => {
    gl.bindRenderbuffer(gl.RENDERBUFFER, object);
    gl.renderbufferStorage(gl.RENDERBUFFER, format, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, point, gl.RENDERBUFFER, object);
    return object;
  };
  const clear = (rgba, mask = gl.COLOR_BUFFER_BIT) => {
    gl.clearColor(...rgba.map(n => n / 255));
    gl.clear(mask);
  };
  const read = (name, expected, x, y, w, h, alignment = 4, source, nativeIncomplete = false) => {
    const stride = Math.ceil(w * 4 / alignment) * alignment;
    const required = w && h ? (h - 1) * stride + w * 4 : 0;
    const bytes = new Uint8Array(required + 11).fill(109);
    const wanted = bytes.slice();
    if (source) {
      for (let row = 0; row < h; row++) for (let col = 0; col < w; col++) {
        const sx = x + col, sy = y + row;
        if (sx < 0 || sy < 0 || sx >= source.w || sy >= source.h) continue;
        const i = (sy * source.w + sx) * 4;
        wanted.set(expected.subarray(i, i + 4), 5 + row * stride + col * 4);
      }
    } else {
      for (let row = 0; row < h; row++) wanted.set(expected.subarray(row * w * 4, (row + 1) * w * 4), 5 + row * stride);
    }
    gl.pixelStorei(gl.PACK_ALIGNMENT, alignment);
    const ret = gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes.subarray(5, 5 + required));
    check(name + ' is synchronous', ret === undefined, true);
    check(name + ' bytes', [...bytes], [...wanted], nativeIncomplete ? Array(bytes.length).fill(109) : undefined);
    error(name + ' GL error', gl.NO_ERROR, nativeIncomplete ? gl.INVALID_FRAMEBUFFER_OPERATION : undefined);
  };
  const programs = new Map();
  function program(fragment) {
    let linked = programs.get(fragment);
    if (!linked) {
      linked = gl.createProgram();
      for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
        gl.attachShader(linked, shader);
      }
      gl.bindAttribLocation(linked, 0, 'p');
      gl.linkProgram(linked);
      if (!gl.getProgramParameter(linked, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(linked));
      programs.set(fragment, linked);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    }
    gl.useProgram(linked);
    return name => gl.getUniformLocation(linked, name);
  }
  function color(c, z = 0) {
    const uniform = program(solidShader);
    gl.uniform4fv(uniform('c'), c.map(n => n / 255));
    gl.uniform1f(uniform('z'), z);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }
  function sample(texture, direction) {
    const uniform = program(direction ? cubeShader : textureShader);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(direction ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_2D, texture);
    gl.uniform1i(uniform('t'), 0);
    if (direction) gl.uniform3fv(uniform('d'), direction);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }
  return { bind, attach, attachment, parameter, define, texture, renderbuffer, clear, color, sample, read, error, complete };
}

function ordered(gl, check, stats, snapshots) {
  const p = tools(gl, check);
  snapshots.begin = stats?.();
  const fbo = gl.createFramebuffer(), source = p.texture(4, 4);
  check('new framebuffer must be bound before isFramebuffer', gl.isFramebuffer(fbo), false);
  p.bind(fbo);
  check('current framebuffer wrapper', gl.getParameter(gl.FRAMEBUFFER_BINDING) === fbo, true);
  check('bound framebuffer is live', gl.isFramebuffer(fbo), true);
  p.attach(source);
  const depth = p.renderbuffer(gl.DEPTH_ATTACHMENT, gl.DEPTH_COMPONENT16, 4, 4);
  check('bound depth storage width', gl.getRenderbufferParameter(gl.RENDERBUFFER, gl.RENDERBUFFER_WIDTH), 4);
  check('bound depth buffer is live', gl.isRenderbuffer(depth), true);
  p.complete('texture and depth target');
  gl.viewport(0, 0, 4, 4);
  gl.clearDepth(1);
  p.clear(black, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);
  p.color(red, -0.5);
  p.color(green, 0.5);
  gl.disable(gl.DEPTH_TEST);
  p.sample(source);
  p.error('draw feedback rejects exact attached image', gl.INVALID_OPERATION);
  gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, 1, 1);
  p.error('copy feedback rejects exact attached image', gl.INVALID_OPERATION);

  p.bind(null);
  gl.viewport(0, 0, 4, 4);
  p.sample(source);
  p.bind(fbo);
  gl.enable(gl.SCISSOR_TEST);
  gl.scissor(0, 1, 2, 2);
  gl.colorMask(false, true, false, false);
  p.clear(green);
  gl.colorMask(true, true, true, true);
  gl.disable(gl.SCISSOR_TEST);
  const pattern = (x, y) => x < 2 && y >= 1 && y < 3 ? yellow : red;
  p.bind(null);
  gl.viewport(4, 0, 4, 4);
  p.sample(source);

  p.bind(fbo);
  const copy = p.texture(4, 4);
  gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGBA, -1, -1, 4, 4, 0);
  p.clear(blue);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 2, 0, 3, 1);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  p.bind(null);
  gl.viewport(8, 0, 4, 4);
  p.sample(copy);
  const copied = (x, y) => y === 0 ? (x < 2 ? blue : zero) : (x ? pattern(x - 1, y - 1) : zero);
  const expected = rgba(12, 4, (x, y) => x < 4 ? red : x < 8 ? pattern(x - 4, y) : copied(x - 8, y));

  // Queue a new source generation and then delete both retained attachments.
  p.bind(fbo);
  gl.bindTexture(gl.TEXTURE_2D, source);
  p.define(gl.TEXTURE_2D, 4, 4);
  p.clear(green);
  p.bind(null);
  gl.deleteTexture(source);
  gl.deleteRenderbuffer(depth);
  p.bind(fbo);
  p.complete('deleted attachments retain unbound framebuffer storage');
  check('deleted texture wrapper remains attached', p.attachment(gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME) === source, true);
  check('deleted depth wrapper remains attached', p.attachment(gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME, gl.DEPTH_ATTACHMENT) === depth, true);
  check('deleted depth is not live', gl.isRenderbuffer(depth), false);
  p.error('ordered writes and copies accepted');
  snapshots.queued = stats?.();
  gl.flush();
  snapshots.submitted = stats?.();
  p.read('retained framebuffer green', rgba(4, 4, green), 0, 0, 4, 4);
  gl.deleteFramebuffer(fbo);
  check('deleting bound framebuffer restores logical default', gl.getParameter(gl.FRAMEBUFFER_BINDING), null);
  check('deleted framebuffer is not live', gl.isFramebuffer(fbo), false);
  p.read('earlier samples and clipped copies survive later writes', expected, 0, 0, 12, 4);
  const defaultCopy = p.texture(4, 4);
  gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 0, 0, 4, 4, 0);
  p.bind(gl.createFramebuffer());
  p.attach(defaultCopy);
  p.read('copy from logical default', rgba(4, 4, red), 0, 0, 4, 4);
  p.bind(null);
  gl.deleteTexture(defaultCopy);
  gl.deleteTexture(copy);
  snapshots.retired = stats?.();
}

function cubemap(gl, check, stats, snapshots) {
  const p = tools(gl, check), target = gl.TEXTURE_CUBE_MAP, first = gl.TEXTURE_CUBE_MAP_POSITIVE_X;
  const cube = gl.createTexture(), fbo = gl.createFramebuffer();
  const colors = [red, green, blue, yellow, [255, 0, 255, 255], [0, 255, 255, 255]];
  const directions = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  gl.bindTexture(target, cube);
  p.parameter(target);
  for (let face = 0; face < 6; face++) p.define(first + face, 4, 4);
  for (let face = 0; face < 6; face++) {
    p.bind(fbo);
    p.attach(cube, first + face);
    p.complete('cube face ' + face);
    check('cube face enum ' + face, p.attachment(gl.FRAMEBUFFER_ATTACHMENT_TEXTURE_CUBE_MAP_FACE), first + face);
    p.clear(colors[face]);
  }
  p.sample(cube, directions[0]);
  p.error('cube feedback is texture-wide even when sampling another face', gl.INVALID_OPERATION);
  p.bind(null);
  for (let face = 0; face < 6; face++) {
    gl.viewport(face, 0, 1, 1);
    p.sample(cube, directions[face]);
  }
  p.bind(fbo);
  p.attach(cube, first + 1);
  p.clear(red);
  p.bind(null);
  gl.viewport(6, 0, 1, 1);
  p.sample(cube, directions[1]);
  const copied = gl.createTexture();
  gl.bindTexture(target, copied);
  p.parameter(target);
  for (let face = 0; face < 6; face++) p.define(first + face, 4, 4);
  p.bind(fbo);
  p.attach(cube, first + 2);
  gl.copyTexImage2D(first + 4, 0, gl.RGBA, 0, 0, 4, 4, 0);
  p.bind(null);
  gl.viewport(7, 0, 1, 1);
  p.sample(copied, directions[4]);
  snapshots.queued = stats?.();
  p.read('cube faces and updated aggregate', rgba(8, 1, x => [...colors, red, blue][x]), 0, 0, 8, 1);
  p.bind(fbo);
  p.attach(cube, first + 2);
  const mip = gl.getExtension('OES_fbo_render_mipmap');
  if (mip) {
    gl.bindTexture(target, cube);
    p.define(first + 2, 2, 2, null, 1);
    p.attach(cube, first + 2, 1);
    // ANGLE applies its GLES 3.0 mipmap-completeness check to the WebGL1
    // extension. Preserve that exact observation next to the Refral/WebGL1
    // expectation, then render into a complete chain on all four routes.
    p.complete('sparse nonzero cube face level complete', gl.FRAMEBUFFER_INCOMPLETE_ATTACHMENT);
    p.clear(yellow);
    p.error('sparse nonzero cube face clear GL error', gl.NO_ERROR, gl.INVALID_FRAMEBUFFER_OPERATION);
    p.read('sparse nonzero cube face', rgba(2, 2, yellow), 0, 0, 2, 2, 4, null, true);
    const defineMipChain = () => {
      for (let face = 0; face < 6; face++) for (const level of [1, 2])
        p.define(first + face, 4 >> level, 4 >> level, null, level);
    };
    defineMipChain();
    p.complete('nonzero cube face attachment on a complete chain');
    check('nonzero cube face level query', p.attachment(gl.FRAMEBUFFER_ATTACHMENT_TEXTURE_LEVEL), 1);
    p.clear(yellow);
    p.read('nonzero cube array image', rgba(2, 2, yellow), 0, 0, 2, 2);
    p.attach(cube, first + 2);
    p.read('base cube array image independent', rgba(4, 4, blue), 0, 0, 4, 4);
    gl.bindTexture(target, copied);
    defineMipChain();
    gl.copyTexSubImage2D(first + 4, 1, 1, 0, 0, 0, 1, 2);
    p.attach(copied, first + 4, 1);
    p.read('copyTexSubImage2D writes selected cube face mip', rgba(2, 2, x => x ? blue : zero), 0, 0, 2, 2);
    p.attach(copied, first + 4);
    p.read('cube copy leaves another level intact', rgba(4, 4, blue), 0, 0, 4, 4);
  }
  gl.bindTexture(target, cube);
  gl.texSubImage2D(first + 2, 0, 0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, Uint8Array.from(red));
  p.attach(cube, first + 2);
  p.read('typed subimage retains previous GPU-written neighbors',
    rgba(4, 4, (x, y) => x === 0 && y === 0 ? red : blue), 0, 0, 4, 4);
  return { renderMipmapExtension: Boolean(mip) };
}

function regional(gl, check) {
  const p = tools(gl, check);
  const source = rgba(4, 3, (x, y) => [x * 17, y * 91, (x + y) * 25, y * 100 + x]);
  p.bind(gl.createFramebuffer());
  p.attach(p.texture(4, 3, source));
  p.complete('regional read target complete');
  const dimensions = { w: 4, h: 3 };
  for (const [name, x, y, w, h] of [
    ['negative left and bottom', -1, -1, 3, 4], ['partial right and top', 2, 1, 3, 3],
    ['fully outside', -22, 7, 3, 2], ['empty', 0, 0, 0, 3],
  ]) p.read('offscreen ' + name, source, x, y, w, h, 8, dimensions);
  for (const alignment of [1, 2, 4, 8]) p.read('offscreen pack ' + alignment, source, 1, 0, 3, 3, alignment, dimensions);
  p.bind(gl.createFramebuffer());
  const untouched = Uint8Array.of(1, 2, 3, 4);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, untouched);
  p.error('incomplete framebuffer blocks read', gl.INVALID_FRAMEBUFFER_OPERATION);
  check('incomplete framebuffer preserves destination', [...untouched], [1, 2, 3, 4]);
  p.bind(null);
  p.clear([255, 0, 255, 0]);
  p.read('opaque default reports alpha one', rgba(4, 3, [255, 0, 255, 255]), -1, 1, 3, 4, 8, dimensions);
}

function clearStream(gl, check, stats, snapshots) {
  const p = tools(gl, check);
  const fbo = gl.createFramebuffer();
  p.bind(fbo);
  const color = p.renderbuffer(gl.COLOR_ATTACHMENT0, gl.RGBA4, 20, 2);
  p.renderbuffer(gl.DEPTH_STENCIL_ATTACHMENT, gl.DEPTH_STENCIL, 20, 2);
  p.complete('packed depth-stencil and color buffers complete');
  gl.viewport(0, 0, 20, 2);
  gl.clearStencil(0xff);
  p.clear(blue, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
  gl.enable(gl.SCISSOR_TEST);
  gl.stencilMask(0x0f);
  gl.clearStencil(0);
  for (let x = 0; x < 20; x++) {
    gl.scissor(x, x % 2, 1, 1);
    gl.colorMask(true, true, x % 2 === 0, x % 2 === 0);
    p.clear(x % 2 ? green : red, gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
  }
  gl.disable(gl.SCISSOR_TEST);
  gl.colorMask(true, true, true, true);
  snapshots.queued = stats?.();
  p.read('masked/scissored clear stream beyond one page',
    rgba(20, 2, (x, y) => y === x % 2 ? (x % 2 ? [0, 255, 255, 255] : red) : blue), 0, 0, 20, 2);
  gl.stencilMask(0xff);
  gl.stencilFunc(gl.EQUAL, 0xf0, 0xff);
  gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
  gl.enable(gl.STENCIL_TEST);
  p.color(yellow);
  gl.disable(gl.STENCIL_TEST);
  p.read('masked stencil clear tested by raster',
    rgba(20, 2, (x, y) => y === x % 2 ? yellow : blue), 0, 0, 20, 2);

  gl.bindRenderbuffer(gl.RENDERBUFFER, color);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGB565, 20, 2);
  p.read('RGB565 storage initializes opaque black', rgba(20, 2, black), 0, 0, 20, 2);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGB5_A1, 20, 2);
  p.read('replacement RGB5_A1 initializes transparent', rgba(20, 2, zero), 0, 0, 20, 2);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, null);
  p.renderbuffer(gl.STENCIL_ATTACHMENT, gl.STENCIL_INDEX8, 20, 2);
  p.complete('separate stencil-only target');
  gl.clearStencil(2);
  gl.clear(gl.STENCIL_BUFFER_BIT);
  gl.stencilFunc(gl.EQUAL, 2, 0xff);
  gl.enable(gl.STENCIL_TEST);
  p.color(green);
  p.read('stencil-only clear and raster', rgba(20, 2, green), 0, 0, 20, 2);
  gl.disable(gl.STENCIL_TEST);
  p.bind(null);
  p.clear([255, 0, 255, 0]);
  gl.colorMask(false, false, false, true);
  p.clear(green);
  p.read('alpha-only clear preserves RGB', rgba(20, 2, [255, 0, 255, 255]), 0, 0, 20, 2);
}

const cases = [
  ['ordered-color-copies-retirement', 12, 4, true, ordered],
  ['cube-face-mip-write-to-sample', 8, 2, true, cubemap],
  ['read-pixels-pack-clip-opaque', 4, 3, false, regional],
  ['masked-scissored-depth-stencil-stream', 20, 2, true, clearStream],
];
export async function runRttProbes(open) {
  const results = {};
  for (const [name, width, height, alpha, run] of cases) {
    const checks = [], snapshots = {};
    const check = (name, actual, expected, nativeAlternate) => checks.push({ name, actual, expected, nativeAlternate,
      passed: JSON.stringify(actual) === JSON.stringify(expected) });
    let failure, observations, errors, context;
    try {
      context = await open(width, height, { ...probeAttributes, alpha });
      const { gl, complete, stats, diagnostics } = context;
      observations = run(gl, check, stats, snapshots);
      gl.flush();
      await complete();
      await new Promise(resolve => setTimeout(resolve, 0));
      snapshots.fenced = stats?.();
      errors = diagnostics();
    } catch (error) {
      failure = String(error);
      errors = context?.diagnostics();
    } finally {
      await context?.dispose();
    }
    results[name] = { checks, snapshots, observations, environment: context?.environment, failure, errors };
  }
  return results;
}
