// This fixture runs unchanged against native Node and the three Chrome routes.
export const attributes = {
  alpha: true, antialias: false, depth: true, premultipliedAlpha: false,
  preserveDrawingBuffer: true,
};
export const probeWidth = 32, probeHeight = 8;

const vertex = `attribute vec2 a_position;
  varying highp vec2 v_uv;
  void main(){v_uv=a_position*.5+.5; gl_Position=vec4(a_position,0.,1.);}`;
const passColor = 'precision highp float; varying highp vec4 v_color; void main(){gl_FragColor=v_color;}';
const sampleVertex = (cube) => `
  attribute vec2 a_position;
  uniform vec4 u_probe;
  uniform ${cube ? 'samplerCube' : 'sampler2D'} u_texture;
  varying highp vec4 v_color;
  void main(){
    v_color=${cube ? 'textureCubeLod(u_texture,u_probe.xyz,u_probe.w)' : 'texture2DLod(u_texture,u_probe.xy,u_probe.w)'};
    gl_Position=vec4(a_position,0.,1.);
  }`;

function linked(gl, vertexSource, fragmentSource, data = [-1, -1, 3, -1, -1, 3]) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  const positions = gl.createBuffer();
  const index = gl.getAttribLocation(program, 'a_position');
  gl.bindBuffer(gl.ARRAY_BUFFER, positions);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
  return {
    program,
    use() {
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, positions);
      gl.vertexAttribPointer(index, 2, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(index);
    },
    uniform(name) {
      const loc = gl.getUniformLocation(program, name);
      if (!loc) throw new Error(`Missing probe uniform ${name}`);
      return loc;
    },
  };
}

function row(gl, x, y, width, height = 1) {
  const data = new Uint8Array(width * height * 4);
  gl.readPixels(x, y, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
  return data;
}
function check(gl, label, expected = gl.NO_ERROR) {
  const code = gl.getError();
  if (code !== expected) throw new Error(`${label} GL error ${code.toString(16)} expected ${expected.toString(16)}`);
}
function repeated(rgba, count) {
  return Uint8Array.from({ length: count * 4 }, (_, i) => rgba[i % 4]);
}
const black = [0, 0, 0, 255];
const faces = [[192, 0, 0, 255], [0, 192, 0, 255], [0, 0, 192, 255], [192, 192, 0, 255],
  [0, 192, 192, 255], [192, 0, 192, 255]];
export const expectedSamples = [
  black, [40, 80, 120, 255], [16, 32, 48, 255], [10, 20, 30, 255],
  [104, 144, 184, 255], [16, 32, 48, 255], [32, 48, 64, 255],
  black, black, [7, 60, 84, 255], black, ...faces,
  [40, 80, 120, 255], [16, 32, 48, 255], [3, 6, 9, 255], [4, 8, 12, 255],
].flat();

export function textureProbes(gl, stats = () => null) {
  const t2d = gl.TEXTURE_2D, cube = gl.TEXTURE_CUBE_MAP;
  const set = (target, name, value) => gl.texParameteri(target, name, value);
  const definition = (target, w, h, data, level = 0) =>
    gl.texImage2D(target, level, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  const min = (target, filter) => set(target, gl.TEXTURE_MIN_FILTER, filter);
  const wrap = target => {
    set(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    set(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  };
  const nearest = target => set(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  const bind = target => {
    const texture = gl.createTexture();
    gl.bindTexture(target, texture);
    return texture;
  };
  const sampler = linked(gl, sampleVertex(false), passColor);
  const dirSampler = linked(gl, sampleVertex(true), passColor);
  const UV = sampler.uniform('u_probe'), DIR = dirSampler.uniform('u_probe');
  const slot = sampler.uniform('u_texture'), dirSlot = dirSampler.uniform('u_texture');
  const band = (x, uv, loc = UV, y = 0) => {
    gl.viewport(x, y, 1, 2);
    gl.uniform4fv(loc, uv);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  sampler.use();
  gl.uniform1i(slot, 0);
  const pot = bind(t2d);
  nearest(t2d);
  const owned = repeated([8, 16, 24, 255], 18);
  const base = owned.subarray(4, 68);
  base.set([40, 80, 120, 255]);
  definition(t2d, 4, 4, base);
  owned.fill(0);
  const probe = [0.125, 0.125, 0, 0];
  band(0, probe); // Missing levels under the default mip-requiring min filter.
  min(t2d, gl.NEAREST);
  band(1, probe);
  gl.generateMipmap(t2d);
  min(t2d, gl.NEAREST_MIPMAP_NEAREST);
  band(2, [0.25, 0.25, 0, 1]);
  band(3, [0.5, 0.5, 0, 2]);
  const patch = new Uint8Array([0, 104, 144, 184, 255, 0]);
  gl.texSubImage2D(t2d, 0, 0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, patch.subarray(1, 5));
  patch.fill(0);
  band(4, probe);
  band(5, [0.25, 0.25, 0, 1]); // Replacing level zero did not regenerate level one.
  gl.generateMipmap(t2d);
  band(6, [0.25, 0.25, 0, 1]);
  gl.deleteTexture(pot); // The previous columns still own their sampled images.

  const npot = bind(t2d);
  definition(t2d, 3, 2, repeated([7, 60, 84, 255], 6));
  band(7, probe);
  gl.generateMipmap(t2d);
  check(gl, 'NPOT mipmap', gl.INVALID_OPERATION);
  min(t2d, gl.NEAREST);
  band(8, probe); // Repeat still makes this NPOT texture incomplete.
  wrap(t2d);
  band(9, probe);
  gl.deleteTexture(npot);

  dirSampler.use();
  gl.uniform1i(dirSlot, 0);
  const cubemap = bind(cube);
  nearest(cube);
  wrap(cube);
  min(cube, gl.NEAREST_MIPMAP_NEAREST);
  const directions = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  for (let i = 0; i < 5; i++)
    definition(gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, 2, 2, repeated(faces[i], 4));
  band(10, [...directions[0], 0], DIR);
  definition(gl.TEXTURE_CUBE_MAP_NEGATIVE_Z, 2, 2, repeated(faces[5], 4));
  gl.generateMipmap(cube);
  directions.forEach((dir, i) => band(11 + i, [...dir, 1], DIR));
  gl.deleteTexture(cubemap);

  sampler.use();
  const copy = bind(t2d);
  gl.copyTexImage2D(t2d, 0, gl.RGBA, 1, 0, 1, 1, 0);
  min(t2d, gl.NEAREST);
  nearest(t2d);
  band(17, probe);
  gl.copyTexSubImage2D(t2d, 0, 0, 0, 2, 0, 1, 1);
  band(18, probe);
  gl.deleteTexture(copy);

  // Define levels before level zero, then make the queued sample distinct
  // from the same logical level after a redefinition.
  const manual = bind(t2d);
  definition(t2d, 1, 1, new Uint8Array([3, 6, 9, 255]), 1);
  definition(t2d, 2, 2, repeated([1, 2, 3, 255], 4));
  nearest(t2d);
  min(t2d, gl.NEAREST_MIPMAP_NEAREST);
  band(19, [0.5, 0.5, 0, 1]);
  definition(t2d, 1, 1, new Uint8Array([4, 8, 12, 255]), 1);
  band(20, [0.5, 0.5, 0, 1]);
  gl.deleteTexture(manual);
  check(gl, 'ordered samples');
  const beforeFence = stats();
  gl.flush();
  const afterFlush = stats();
  const samples = [...row(gl, 0, 0, 21)];
  if (beforeFence) gl.finish();
  const afterRead = stats();

  // Exceed the global group capacity across two reflected layouts. A
  // surviving texture's 2D view stays reusable when only its group evicts.
  const other = linked(gl, sampleVertex(false), passColor);
  const otherUV = other.uniform('u_probe');
  const textureBindings = [];
  for (let i = 0; i < 66; i++) {
    const target = i % 2 ? other : sampler;
    target.use();
    const texture = bind(t2d);
    textureBindings.push(texture);
    min(t2d, gl.NEAREST);
    definition(t2d, 1, 1, new Uint8Array([i, 1, 2, 255]));
    band(i % probeWidth, [0.5, 0.5, 0, 0], i % 2 ? otherUV : UV, 2);
  }
  const beforeReuse = stats();
  sampler.use();
  gl.bindTexture(t2d, textureBindings[0]);
  band(0, [0.5, 0.5, 0, 0], UV, 2);
  band(0, [0.5, 0.5, 0, 0], UV, 2);
  other.use();
  gl.bindTexture(t2d, textureBindings[65]);
  band(1, [0.5, 0.5, 0, 0], otherUV, 2);
  const afterReuse = stats();
  const cachedPixels = [...row(gl, 0, 2, 2)];
  textureBindings.forEach(texture => gl.deleteTexture(texture));
  check(gl, 'sampled cache');
  return { samples, cachedPixels, beforeFence, afterFlush, afterRead, beforeReuse, afterReuse };
}

export const expectedRaster = [
  128, 0, 127, 255, 128, 0, 127, 255, // Translucent red over blue with depth writes disabled.
  0, 255, 0, 255, 0, 255, 0, 255, // A nearer different F row; farther yellow fails depth.
  0, 0, 0, 255, 0, 0, 0, 255, // Updated index version selects an off-canvas triangle.
  0, 0, 255, 255, 0, 0, 255, 255, // Masked red leaves previous blue.
];
export function rasterProbes(gl) {
  const p = linked(gl, `attribute vec2 a_position;
    uniform mat4 u_transform; uniform float u_z;
    void main(){gl_Position=u_transform*vec4(a_position,u_z,1.);}`,
  'precision highp float; uniform vec4 u_color; void main(){gl_FragColor=u_color;}',
  [-1, -1, 3, -1, -1, 3, 2, 2, 4, 2, 2, 4]);
  p.use();
  const location = p.uniform('u_transform'), color = p.uniform('u_color'), z = p.uniform('u_z');
  const matrix = new Float32Array([99, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 99]);
  gl.uniformMatrix4fv(location, false, matrix.subarray(1, 17));
  matrix.fill(0);
  gl.clearColor(0, 0, 0, 1);
  gl.clearDepth(1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LESS);
  gl.depthRange(0.25, 0.75);
  const indices = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
  const initial = new Uint16Array([91, 51, 0, 1, 2, 13]);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, initial.subarray(1, 5), gl.DYNAMIC_DRAW);
  initial.fill(9);
  const index = (depth, value) => {
    gl.uniform1f(z, depth);
    gl.uniform4fv(color, value);
    gl.drawElements(gl.TRIANGLES, 3, gl.UNSIGNED_SHORT, 2);
    value.fill(0);
  };
  const blue = () => new Float32Array([0, 0, 1, 1]);
  const red = () => new Float32Array([1, 0, 0, 1]);
  gl.viewport(-1, 0, 3, 3);
  index(0, blue());
  gl.depthMask(false);
  gl.enable(gl.BLEND);
  gl.blendEquation(gl.FUNC_ADD);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  index(-0.5, new Float32Array([1, 0, 0, 128 / 255]));
  gl.disable(gl.BLEND);
  gl.depthMask(true);

  gl.viewport(2, 0, 2, 3);
  index(0.25, blue());
  index(0, new Float32Array([0, 1, 0, 1]));
  index(0.5, new Float32Array([1, 1, 0, 1]));
  gl.viewport(6, 0, 2, 3);
  index(0, blue());
  gl.viewport(6, 0, 1, 3);
  gl.cullFace(gl.BACK);
  gl.frontFace(gl.CW);
  gl.enable(gl.CULL_FACE);
  index(-0.5, red()); // Culled by the opposite front face winding.
  gl.disable(gl.CULL_FACE);
  gl.viewport(7, 0, 1, 3);
  gl.colorMask(false, true, false, true);
  index(-0.5, red()); // Can change green/alpha only, so the blue remains.
  gl.colorMask(true, true, true, true);

  const change = new Uint16Array([97, 3, 4, 5, 12]);
  gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 2, change.subarray(1, 4));
  change.fill(0);
  gl.viewport(4, 0, 2, 3);
  index(-0.5, red());
  check(gl, 'indexed raster');
  return [...row(gl, 0, 0, 8)];
}

/** Full base and first mip readback of a decoded DOM image. */
export function scanImage(gl, img, { mip, flip, pma }, encode = bytes => bytes.toBase64()) {
  const width = img.naturalWidth, height = img.naturalHeight;
  const p = linked(gl, vertex, `precision highp float; varying highp vec2 v_uv;
    uniform sampler2D u_texture; void main(){gl_FragColor=texture2D(u_texture,v_uv);}`);
  p.use();
  gl.uniform1i(p.uniform('u_texture'), 0);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, pma);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 8);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  check(gl, 'DOM upload');
  const levels = [];
  for (let level = 0; level <= Number(mip); level++) {
    if (level) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST);
    }
    const w = width >> level, h = height >> level;
    gl.viewport(0, 0, w, h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    levels.push({ width: w, height: h, rgba: encode(row(gl, 0, 0, w, h)) });
    check(gl, `DOM level ${level}`);
  }
  return levels;
}
