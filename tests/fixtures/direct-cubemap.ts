/** The same public GL assertions run on the two browser cores and Node Dawn. */
export function exerciseDirectCubemap(gl: WebGLRenderingContext, copies?: () => number) {
  const check = (ok: boolean, message: string) => { if (!ok) throw new Error(message); };
  const same = (expected: number[], x = 0, y = 0) => {
    const actual = new Uint8Array(4);
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, actual);
    const error = gl.getError();
    check(error === gl.NO_ERROR && actual.every((byte, i) => byte === expected[i]),
      `read (${x},${y}) expected ${expected}, got ${actual}, GL error ${error}`);
  };
  const rgba = (color: number[], size: number) =>
    Uint8Array.from({ length: size * size * 4 }, (_, i) => color[i % 4]!);
  const colors = [
    [255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255],
    [255, 255, 0, 255], [255, 0, 255, 255], [0, 255, 255, 255],
  ];
  const axes = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const framebuffers = colors.map(() => gl.createFramebuffer()!);
  const cube = gl.createTexture();
  const mipExtension = gl.getExtension('OES_fbo_render_mipmap');
  check(!!mipExtension, 'OES_fbo_render_mipmap is required for the Refral fixture');
  gl.bindTexture(gl.TEXTURE_CUBE_MAP, cube);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  const face = (i: number) => gl.TEXTURE_CUBE_MAP_POSITIVE_X + i;
  const define = (i: number, size: number, color: number[]) =>
    gl.texImage2D(face(i), 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba(color, size));
  const bind = (i: number) => gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffers[i]!);
  const complete = () => check(gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE, 'incomplete FBO');
  for (const [i, color] of colors.entries()) define(i, 4, color);
  for (const [i, color] of colors.entries()) {
    bind(i);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, face(i), cube, 0);
    complete();
    same(color);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const shader = (type: number, source: string) => {
    const value = gl.createShader(type)!;
    gl.shaderSource(value, source);
    gl.compileShader(value);
    check(!!gl.getShaderParameter(value, gl.COMPILE_STATUS), gl.getShaderInfoLog(value) ?? 'compile failed');
    return value;
  };
  const vs = shader(gl.VERTEX_SHADER, 'attribute vec2 p; void main() { gl_Position=vec4(p,0.,1.); }');
  const fs = shader(gl.FRAGMENT_SHADER, 'precision mediump float; uniform samplerCube c; uniform vec3 d; void main() { gl_FragColor=textureCube(c,d); }');
  const program = gl.createProgram()!;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  check(!!gl.getProgramParameter(program, gl.LINK_STATUS), gl.getProgramInfoLog(program) ?? 'link failed');
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, 'p');
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  gl.enableVertexAttribArray(position);
  const direction = gl.getUniformLocation(program, 'd');
  const draw = (i: number, x = 0, width = 4) => {
    gl.viewport(x, 0, width, width);
    gl.uniform3fv(direction, axes[i]!);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const before = copies?.();
  draw(5);
  gl.flush();
  const first = before === undefined ? undefined : copies!() - before;
  if (first !== undefined) check(first === 6, `initial promotion expected 6 copies, got ${first}`);
  same(colors[5]!);
  const warmBefore = copies?.();
  for (const [i, color] of colors.entries()) {
    bind(i);
    gl.clearColor(color[0]! / 255, color[1]! / 255, color[2]! / 255, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  draw(4);
  gl.flush();
  const warm = warmBefore === undefined ? undefined : copies!() - warmBefore;
  if (warm !== undefined) check(warm === 0, `warm direct rendering expected 0 copies, got ${warm}`);
  same(colors[4]!);
  for (const [i, color] of colors.entries()) {
    bind(i);
    same(color, 2, 3);
  }

  // Copy across two slices of the same backing and preserve destination pixels.
  bind(3);
  gl.copyTexSubImage2D(face(5), 0, 1, 1, 0, 0, 1, 1);
  bind(5);
  same(colors[3]!, 1, 1);
  same(colors[5]!, 0, 0);

  // A sample already encoded before a subimage upload still sees the old data.
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  draw(2, 0, 1);
  const uploaded = [31, 72, 121, 199];
  const bytes = rgba(uploaded, 4);
  gl.texSubImage2D(face(2), 0, 0, 0, 4, 4, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
  bytes.fill(0);
  draw(2, 1, 1);
  same(colors[2]!, 0);
  same(uploaded, 1);

  gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
  const mip = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, mip);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, face(2), cube, 1);
  complete();
  same(uploaded, 1, 1);
  // Sampling only level zero while drawing into mip one is not feedback.
  draw(0, 0, 2);
  same(colors[0]!, 1, 1);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST);
  draw(2);
  same(uploaded);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  draw(2);
  same(uploaded);

  // copyTexImage2D reads an aliased face and replaces another image.
  bind(1);
  gl.copyTexImage2D(face(2), 0, gl.RGBA, 0, 0, 4, 4, 0);
  bind(2);
  same(colors[1]!, 1, 1);
  bind(4);
  same(colors[4]!, 3, 3);
  // An unequal definition temporarily makes the cube incomplete.
  define(2, 2, uploaded);
  check(gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_INCOMPLETE_ATTACHMENT,
    'mismatched cube did not invalidate face attachments');
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  draw(0);
  same([0, 0, 0, 255]);
  define(2, 4, uploaded);
  bind(4);
  same(colors[4]!, 3, 3);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  draw(2);
  same(uploaded);

  // Deletion detaches the currently bound FBO. The other, unbound FBOs
  // retain their images until detached or deleted.
  bind(0);
  gl.deleteTexture(cube);
  check(gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_INCOMPLETE_MISSING_ATTACHMENT,
    'delete did not detach the bound face');
  bind(4);
  same(colors[4]!, 3, 3);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);

  // Shader sampling decodes sRGB. Framebuffer readback returns stored bytes,
  // including for nonzero array layers after promotion.
  const srgb = gl.getExtension('EXT_sRGB');
  if (!srgb) throw new Error('EXT_sRGB is required for the Refral fixture');
  const encodedCube = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_CUBE_MAP, encodedCube);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  const encodedColors = colors.map((_, i) => [26 + 11 * i, 38 + 15 * i, 53 + 19 * i, 127 + 7 * i]);
  for (const [i, color] of encodedColors.entries()) {
    gl.texImage2D(face(i), 0, srgb.SRGB_ALPHA_EXT, 2, 2, 0, srgb.SRGB_ALPHA_EXT, gl.UNSIGNED_BYTE, rgba(color, 2));
  }
  draw(0);
  for (const [i, color] of encodedColors.entries()) {
    bind(i);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, face(i), encodedCube, 0);
    complete();
    same(color, 1, 1);
  }
  gl.deleteTexture(encodedCube);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  for (const fbo of [...framebuffers, mip]) gl.deleteFramebuffer(fbo);
  gl.deleteBuffer(buffer);
  gl.deleteProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  gl.flush();
  const error = gl.getError();
  check(error === gl.NO_ERROR, `cubemap fixture GL error ${error}`);
  return { first, warm };
}
