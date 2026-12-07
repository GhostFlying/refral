// Shared pixel and state assertions, with GL bottom-left sample coordinates.
const side = 64;
const rgba = (r, g, b) => [r, g, b, 255];
const black = rgba(0, 0, 0), red = rgba(255, 0, 0), green = rgba(0, 255, 0);
const clip = n => n / (side / 2) - 1;
const flat = 'attribute vec2 pos; void main(){gl_Position=vec4(pos,0.,1.);}';
const solid = 'precision mediump float; uniform vec3 rgb; void main(){gl_FragColor=vec4(rgb,1.);}';

function program(gl, vs = flat, fs = solid) {
  const p = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(p, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  gl.useProgram(p);
  return p;
}

function buffer(gl, target, bytes) {
  const b = gl.createBuffer();
  gl.bindBuffer(target, b);
  gl.bufferData(target, bytes, gl.STATIC_DRAW);
  return b;
}

function pos(gl, p, data) {
  const b = buffer(gl, gl.ARRAY_BUFFER, new Float32Array(data));
  const attr = gl.getAttribLocation(p, 'pos');
  gl.enableVertexAttribArray(attr);
  gl.vertexAttribPointer(attr, 2, gl.FLOAT, false, 0, 0);
  return b;
}

function pixel(gl, x, y) {
  const bytes = new Uint8Array(4);
  gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
  return Array.from(bytes);
}

function rgb(gl, p, color = [1, 0, 0]) {
  gl.uniform3fv(gl.getUniformLocation(p, 'rgb'), color);
}

function prefix(gl, check, stats) {
  const p = program(gl);
  rgb(gl, p);
  buffer(gl, gl.ARRAY_BUFFER, new Int8Array(47));
  const bytes = new Int8Array(47);
  const triangle = new Int8Array([-127, -127, 0, 0, 127, -127, 0, 0, -127, 127]);
  bytes.set(triangle, 25);
  gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.STATIC_DRAW);
  const index = gl.getAttribLocation(p, 'pos');
  gl.vertexAttribPointer(index, 2, gl.BYTE, true, 4, 1);
  gl.enableVertexAttribArray(index);
  const values = [], uploads = [];
  const sample = first => {
    const before = stats()?.geometry_upload_bytes;
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, first, 3);
    values.push(pixel(gl, 8, 8));
    if (before !== undefined) uploads.push(stats().geometry_upload_bytes - before);
  };
  sample(3); sample(6); sample(9);
  gl.bufferSubData(gl.ARRAY_BUFFER, 37, triangle);
  sample(9);
  const larger = new Int8Array(128);
  larger.set(bytes);
  larger.set(triangle, 77);
  gl.bufferData(gl.ARRAY_BUFFER, larger, gl.STATIC_DRAW);
  sample(9); sample(19);
  check('covering prefixes and exact source versions', values, [black, red, black, red, black, red]);
  return { uploads };
}

function rangeRepeat(gl, check, stats) {
  const p = program(gl, `
    attribute vec2 pos;
    uniform vec3 rgb;
    varying vec3 color;
    void main(){gl_Position=vec4(pos,0.,1.);color=rgb;}`,
  'precision mediump float; varying vec3 color; void main(){gl_FragColor=vec4(color,1.);}');
  pos(gl, p, [-1, -1, 0, -1, -1, 0, 0, -1, 1, -1, 0, 0,
    -1, 0, 0, 0, -1, 1, 0, 0, 1, 0, 0, 1]);
  const color = gl.getUniformLocation(p, 'rgb');
  gl.uniform3f(color, 1, 0, 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.drawArrays(gl.TRIANGLES, 3, 6); // Needs a larger packed prefix.
  gl.drawArrays(gl.TRIANGLES, 6, 3); // Covered, with an unchanged V row.
  gl.uniform3f(color, 0, 1, 0);
  gl.drawArrays(gl.TRIANGLES, 9, 3); // Covered, with a changed V row.
  const counters = stats();
  check('range changes preserve coverage and draw-time vertex rows',
    [pixel(gl, 8, 8), pixel(gl, 40, 8), pixel(gl, 8, 40), pixel(gl, 40, 40)],
    [red, red, red, green]);
  return counters && { misses: counters.range_prefix_misses, repeats: counters.range_repeats,
    clean: counters.clean_repeats, logical: counters.logical_draws, physical: counters.physical_draws,
    fused: counters.fused_rows, bytes: counters.vertex_uniform_bytes, slot0: counters.slot0_binds };
}

export function rangeCoalescing(gl, check, stats, contiguousDraws = 1) {
  const p = program(gl, `
    attribute vec2 pos;
    uniform vec3 rgb;
    varying vec3 color;
    void main(){gl_Position=vec4(pos,0.,1.); color=rgb;}`,
  'precision mediump float; varying vec3 color; void main(){gl_FragColor=vec4(color,1.);}');
  pos(gl, p, [-1, -1, 0, -1, -1, 0, 0, -1, 1, -1, 0, 0,
    -1, 0, 0, 0, -1, 1, 0, 0, 1, 0, 0, 1, ...new Array(16).fill(0)]);
  const color = gl.getUniformLocation(p, 'rgb');
  gl.uniform3f(color, 1, 0, 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.drawArrays(gl.TRIANGLES, 3, 6); // Warm a covering prefix of 16 vertices.
  gl.flush();
  const physical = () => {
    const row = stats();
    return row?.physical_draws ?? row?.physicalDraws;
  };
  const cases = [
    ['contiguous', [[0, 3], [3, 3], [6, 3]], [red, red, red, red], contiguousDraws],
    ['gap', [[0, 3], [6, 3]], [red, black, red, black], 2],
    ['overlap', [[0, 3], [1, 3]], [red, black, black, black], 2],
    ['trailing vertex', [[0, 4], [4, 3]], [red, black, black, red], 2],
    ['dirty V', [[0, 3], [3, 3, true]], [red, green, black, green], 2],
  ];
  const observations = {};
  for (const [name, ranges, expected, expectedDraws] of cases) {
    const sample = separate => {
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform3f(color, 1, 0, 0);
      const before = physical();
      for (const [first, count, dirty] of ranges) {
        if (dirty) gl.uniform3f(color, 0, 1, 0);
        gl.drawArrays(gl.TRIANGLES, first, count);
        if (separate) gl.flush();
      }
      if (separate || name !== 'contiguous') gl.flush();
      const bytes = new Uint8Array(side * side * 4);
      gl.readPixels(0, 0, side, side, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      const after = physical();
      return { bytes, draws: before === undefined ? undefined : after - before };
    };
    const { bytes, draws } = sample(false);
    const reference = sample(true);
    check(name + ' byte-exact versus individually submitted draws', bytes.every((value, i) => value === reference.bytes[i]), true);
    check(name + ' fixed interior pixels', [[8, 8], [40, 8], [8, 40], [50, 8]].map(([x, y]) => {
      const offset = (y * side + x) * 4;
      return Array.from(bytes.subarray(offset, offset + 4));
    }), expected);
    if (draws !== undefined) check(name + ' physical draws', draws, expectedDraws);
    observations[name] = draws;
  }
  const lines = separate => {
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform3f(color, 1, 0, 0);
    const before = physical();
    gl.drawArrays(gl.LINES, 0, 3);
    if (separate) gl.flush();
    gl.drawArrays(gl.LINES, 3, 3);
    gl.flush();
    const after = physical();
    const bytes = new Uint8Array(side * side * 4);
    gl.readPixels(0, 0, side, side, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    return { bytes, draws: before === undefined ? undefined : after - before };
  };
  const nonTriangles = lines(false);
  const separateLines = lines(true);
  check('lines preserve the primitive break and the dropped endpoints',
    nonTriangles.bytes.every((byte, i) => byte === separateLines.bytes[i]), true);
  if (nonTriangles.draws !== undefined) check('lines physical draws', nonTriangles.draws, 2);
  observations.lines = nonTriangles.draws;
  return observations;
}

function geometryEviction(gl, check) {
  const p = program(gl);
  const left = [-1, -1, 0, -1, -1, 0];
  pos(gl, p, left);
  rgb(gl, p);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  const point = new Float32Array(6);
  for (let n = 0; n < 520; ++n) {
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, point);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 0, 0]), gl.STATIC_DRAW);
  rgb(gl, p, [0, 1, 0]);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  check('encoded pixels survive geometry cache eviction and storage replacement',
    [pixel(gl, 8, 8), pixel(gl, 40, 8)], [red, green]);
}

function vaoMatrices(gl, check) {
  const p = program(gl, `
    attribute vec2 pos;
    attribute mat3 basis;
    attribute float scale;
    uniform mat3 colorMatrix;
    uniform mat4 transform;
    uniform vec3 color;
    uniform bool enabled;
    varying vec3 shade;
    void main() {
      vec3 point = basis * vec3(pos,1.);
      gl_Position = transform * vec4(point.xy,0.,1.);
      shade = enabled ? colorMatrix * color * scale : vec3(0.);
    }`,
  'precision mediump float; varying vec3 shade; void main(){gl_FragColor=vec4(shade,1.);}');
  const vao = gl.getExtension('OES_vertex_array_object');
  if (!vao) throw new Error('Missing OES_vertex_array_object');
  const loc = name => gl.getUniformLocation(p, name);
  const mat3 = new Float32Array([0, 1, 0, 1, 0, 0, 0, 0, 1]);
  const storage = new Float32Array([91, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 92]);
  const mat4 = storage.subarray(1, 17);
  gl.uniformMatrix3fv(loc('colorMatrix'), false, mat3);
  gl.uniformMatrix4fv(loc('transform'), 0, mat4);
  check('matrix storage stays unchanged', [mat3[1], mat3[3], ...storage.subarray(0, 2), ...storage.subarray(16)], [1, 1, 91, 1, 1, 92]);
  gl.uniformMatrix3fv(loc('colorMatrix'), true, mat3);
  check('Boolean matrix transpose validation', gl.getError(), gl.INVALID_VALUE);
  mat3.fill(0); mat4.fill(0);
  const color = [1, 0, 0];
  gl.uniform3fv(loc('color'), color);
  color.fill(0);
  gl.uniform1i(loc('enabled'), true);
  const basis = gl.getAttribLocation(p, 'basis');
  gl.vertexAttrib3f(basis, 1, 0, 0);
  gl.vertexAttrib3fv(basis + 2, new Float32Array([0, 0, 1]));
  gl.vertexAttrib1f(gl.getAttribLocation(p, 'scale'), 1);
  const setup = indices => {
    const object = vao.createVertexArrayOES();
    vao.bindVertexArrayOES(object);
    pos(gl, p, [-1, -1, 0, -1, -1, 0, 0, 0, 1, 0, 0, 1]);
    buffer(gl, gl.ARRAY_BUFFER, new Float32Array(Array.from({ length: 6 }, () => [0, 1, 0]).flat()));
    gl.vertexAttribPointer(basis + 1, 3, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(basis + 1);
    return [object, buffer(gl, gl.ELEMENT_ARRAY_BUFFER, indices)];
  };
  const [left, u16] = setup(new Uint16Array([9, 0, 1, 2]));
  const [right, u32] = setup(new Uint32Array([9, 3, 4, 5]));
  gl.drawElements(gl.TRIANGLES, 3, gl.UNSIGNED_INT, 4);
  check('u32 rejected before enabling', gl.getError(), gl.INVALID_ENUM);
  check('uint extension available', Boolean(gl.getExtension('OES_element_index_uint')), true);
  gl.drawElements(gl.TRIANGLES, 3, gl.UNSIGNED_INT, 4);
  vao.bindVertexArrayOES(left);
  check('left vao restores u16 binding', gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING) === u16, true);
  gl.drawElements(gl.TRIANGLES, 3, gl.UNSIGNED_SHORT, 2);
  check('matrix columns, list uniform and Boolean', [pixel(gl, 8, 8), pixel(gl, 40, 40), pixel(gl, 56, 8)], [green, green, black]);
  vao.bindVertexArrayOES(right);
  check('right vao restores u32 binding', gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING) === u32, true);
  gl.deleteBuffer(u32);
  check('deletion detaches active vao element', gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING), null);
  vao.deleteVertexArrayOES(right);
  check('deletion clears current vao', gl.getParameter(vao.VERTEX_ARRAY_BINDING_OES), null);
  check('vao lifetime', [vao.isVertexArrayOES(left), vao.isVertexArrayOES(right)], [true, false]);
  vao.bindVertexArrayOES(left);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.uniform3fv(loc('color'), { *[Symbol.iterator]() { yield 0; yield 1; yield 0; } });
  gl.drawElements(gl.TRIANGLES, 3, gl.UNSIGNED_SHORT, 2);
  check('iterable uniform on retained vao', pixel(gl, 8, 8), red);
}

function primitives(gl, check, stats) {
  const p = program(gl);
  rgb(gl, p);
  const vertices = [[4.5, 5.5], [24.5, 5.5], [24.5, 18.5]];
  pos(gl, p, vertices.flatMap(pair => pair.map(clip)));
  const draw = (mode, vertices) => gl.drawArrays(mode, 0, vertices);
  gl.lineWidth(1);
  draw(gl.LINE_LOOP, 3);
  check('loop horizontal and vertical edges', [pixel(gl, 10, 5), pixel(gl, 24, 12)], [red, red]);
  // These samples avoid diamond-exit ties, endpoints and shared edges.
  const closing = Array.from({ length: 3 }, (_, i) => pixel(gl, 14, i + 11));
  check('loop closes the asymmetric diagonal', closing.filter(p => p[0] === 255).length, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  draw(gl.LINE_STRIP, 3);
  check('strip does not close', Array.from({ length: 3 }, (_, i) => pixel(gl, 14, i + 11)), [black, black, black]);
  gl.clear(gl.COLOR_BUFFER_BIT);
  draw(gl.LINES, 3);
  check('list ignores incomplete line', [pixel(gl, 10, 5), pixel(gl, 24, 12)], [red, black]);

  // The last edge/triangle arrives only in a second bounded expansion batch.
  const repeat = 8193;
  const corner = (x, y) => [clip(x), clip(y)];
  const big = new Float32Array(2 * (repeat + 3));
  for (let i = 0; i < repeat + 3; ++i) big.set(corner(34.5, 34.5), 2 * i);
  big.set(corner(57.5, 34.5), 2 * (repeat + 1));
  big.set(corner(34.5, 58.5), 2 * (repeat + 2));
  const b = pos(gl, p, big);
  gl.clear(gl.COLOR_BUFFER_BIT);
  const before = stats();
  gl.drawArrays(gl.TRIANGLE_FAN, 1, repeat + 2);
  const after = stats();
  const index = new Uint32Array(big.length / 2);
  index[0] = 999_999; // Padding must not be consumed.
  for (let i = 1; i < index.length; ++i) index[i] = i;
  gl.getExtension('OES_element_index_uint');
  buffer(gl, gl.ELEMENT_ARRAY_BUFFER, index);
  rgb(gl, p, [0, 1, 0]);
  gl.drawElements(gl.LINE_LOOP, index.length - 1, gl.UNSIGNED_INT, 4);
  check('large fan fill and second-batch loop closing edge', [pixel(gl, 38, 39), pixel(gl, 34, 49), pixel(gl, 59, 57)], [red, green, black]);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.drawElements(gl.TRIANGLE_FAN, index.length - 1, gl.UNSIGNED_INT, 4);
  rgb(gl, p);
  gl.drawArrays(gl.LINE_LOOP, 1, repeat + 2);
  check('indexed fan and array loop over the next batch', [pixel(gl, 38, 39), pixel(gl, 34, 49), pixel(gl, 59, 57)], [green, red, black]);
  gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array(corner(8, 8)));
  pos(gl, p, [-1, -1, 0, -1, -1, 0, 0, 0]);
  rgb(gl, p, [0, 1, 0]);
  draw(gl.TRIANGLE_STRIP, 4);
  check('strip after the mixed large topologies', pixel(gl, 8, 8), green);

  const points = program(gl,
    'attribute vec2 pos; uniform float diameter; void main(){gl_Position=vec4(pos,0.,1.);gl_PointSize=diameter;}',
    `precision mediump float; void main(){
      gl_FragColor=vec4(float(gl_PointCoord.x<0.5),float(gl_PointCoord.y<0.5),1.,1.);
    }`);
  pos(gl, points, [...corner(14, 38), ...corner(39, 16), ...corner(52, 48)]);
  gl.uniform1f(gl.getUniformLocation(points, 'diameter'), 12);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.drawArrays(gl.POINTS, 1, 1);
  buffer(gl, gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([1, 0, 2]));
  gl.drawElements(gl.POINTS, 2, gl.UNSIGNED_SHORT, 2);
  check('array and gathered indexed point size, coord and orientation',
    [pixel(gl, 36, 19), pixel(gl, 42, 13), pixel(gl, 10, 40), pixel(gl, 55, 46), pixel(gl, 45, 16)],
    [rgba(255, 255, 255), rgba(0, 0, 255), rgba(255, 255, 255), rgba(0, 0, 255), black]);
  return { fanPhysicalDraws: before && after.physical_draws - before.physical_draws };
}

function raster(gl, check) {
  const p = program(gl);
  pos(gl, p, [-1, -1, 3, -1, -1, 3]);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.STENCIL_TEST);
  gl.enable(gl.SCISSOR_TEST);
  gl.enable(gl.CULL_FACE);
  gl.cullFace(gl.BACK);
  gl.depthFunc(gl.LESS);
  const colors = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0]];
  for (const [i, color] of colors.entries()) {
    const x = 32 * (i % 2), y = 32 * Math.floor(i / 2);
    gl.viewport(x, y, 32, 32);
    gl.scissor(x + 3, y + 3, 24, 24);
    gl.stencilMask(0xff);
    gl.clearStencil(3 + i);
    gl.depthMask(true);
    gl.clearDepth(1);
    gl.clear(gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.stencilMask(0);
    gl.stencilFunc(gl.EQUAL, 3 + i, 0xff);
    gl.frontFace(gl.CCW);
    rgb(gl, p, color);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.frontFace(gl.CW);
    gl.depthFunc(gl.ALWAYS);
    gl.depthMask(false);
    rgb(gl, p, [1, 1, 1]);
    gl.drawArrays(gl.TRIANGLES, 0, 3); // Winding, not depth, rejects this draw.
    gl.depthFunc(gl.LESS);
  }
  check('four viewport/scissor clears with depth, stencil, culling and opaque alpha',
    [pixel(gl, 12, 12), pixel(gl, 44, 12), pixel(gl, 12, 44), pixel(gl, 44, 44), pixel(gl, 1, 1), pixel(gl, 31, 35)],
    [red, green, rgba(0, 0, 255), rgba(255, 255, 0), black, black]);
}

function fusion(gl, check, stats) {
  const p = program(gl, `attribute vec2 pos; uniform float x;
    void main(){gl_Position=vec4(pos+vec2(x,0.),0.,1.);}`);
  pos(gl, p, [-1, -1, -.9375, -1, -1, -.5]);
  const x = gl.getUniformLocation(p, 'x');
  const before = stats();
  rgb(gl, p);
  for (let i = 0; i < 20; ++i) {
    gl.uniform1f(x, i / 16);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  rgb(gl, p, [0, 1, 0]);
  for (let i = 0; i < 20; ++i) {
    gl.uniform1f(x, i / 16);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  gl.flush();
  const after = stats();
  check('ordered vertex rows and fragment change', Array.from({ length: 21 }, (_, i) => pixel(gl, 2 * i, 2)),
    [...Array.from({ length: 20 }, () => green), black]);
  return { logical: before && after.logical_draws - before.logical_draws,
    physical: before && after.physical_draws - before.physical_draws,
    fused: before && after.fused_rows - before.fused_rows };
}

// Independent control for the front/back color reversal observed in ANGLE
// Suzanne and Cubes. Keep the caller's GL winding and cull modes unchanged.
export function winding(gl) {
  const p = program(gl, flat,
    'precision mediump float; void main(){gl_FragColor=gl_FrontFacing?vec4(1,0,0,1):vec4(0,1,0,1);}');
  pos(gl, p, [-1, -1, 1, -1, -1, 1]);
  const values = [];
  for (const cull of [false, true]) {
    if (cull) gl.enable(gl.CULL_FACE);
    else gl.disable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    for (const face of [gl.CCW, gl.CW]) {
      gl.frontFace(face);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      values.push(pixel(gl, 8, 8));
    }
  }
  return values;
}

export async function runGeometryProbes(acquire, { contiguousDraws = 1 } = {}) {
  const results = {};
  for (const [name, exercise] of Object.entries({ prefix, rangeRepeat, rangeCoalescing, geometryEviction, vaoMatrices, primitives, raster, fusion,
    winding: (gl, check) => check('front-facing color and cull order', winding(gl), [red, green, red, black]) })) {
    const api = acquire(side, side, { alpha: false, antialias: false, depth: true, stencil: true, preserveDrawingBuffer: true });
    const checks = [];
    function check(name, actual, expected) {
      checks.push({ name, actual, expected, passed: JSON.stringify(actual) === JSON.stringify(expected) });
    }
    let observations, failure;
    try {
      observations = exercise(api.gl, check, api.stats, contiguousDraws);
      check('GL error queue empty', api.gl.getError(), 0);
      api.gl.flush();
      await api.complete();
    } catch (error) {
      failure = String(error);
    }
    results[name] = { checks, observations, failure, environment: api.environment,
      errors: api.diagnostics(), fenced: api.stats() };
    await api.dispose();
  }
  return results;
}
