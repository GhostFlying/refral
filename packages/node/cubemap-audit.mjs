// Shared Node/Chrome instrumentation. Installation, draws and reads here run
// only in audit processes. No alternate rendering path is used to read a face.
export const faceNames = ['px', 'nx', 'py', 'ny', 'pz', 'nz'];
export const faceSize = 256;

export function cubeReadiness(gl, scope) {
  return { size: scope.g_cubeMapSize, lobbyUrls: scope.g_skyBoxUrls?.slice() ?? [],
    loadingImages: gl?.tdl?.textures?.loadingImages?.length ?? null };
}

export function installCubeAudit(gl) {
  let bound = null;
  let colorMask = [true, true, true, true];
  let viewport = [0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight];
  const attached = new Map(), statuses = [];
  let draws, clears;
  const face = () => attached.get(bound)?.face ?? (bound === null ? 'default' : 'other');
  function wrap(name, observe) {
    const method = gl[name];
    gl[name] = function(...args) {
      const result = method.apply(this, args);
      observe(args, result);
      return result;
    };
  }
  wrap('bindFramebuffer', ([, value]) => { bound = value; });
  wrap('framebufferTexture2D', ([, attachment, target, texture, level]) => {
    const index = target - gl.TEXTURE_CUBE_MAP_POSITIVE_X;
    if (attachment === gl.COLOR_ATTACHMENT0 && faceNames[index])
      attached.set(bound, { face: faceNames[index], target, level, texture });
  });
  wrap('checkFramebufferStatus', ([,], status) => { statuses.push({ face: face(), status }); });
  wrap('viewport', args => { viewport = args; });
  wrap('colorMask', args => { colorMask = args; });
  wrap('clear', ([mask]) => clears?.push({ face: face(), mask, colorMask, viewport }));
  return {
    draw() {
      if (!draws) return;
      const name = face();
      const entry = draws[name] ??= { count: 0, viewports: [] };
      entry.count++;
      if (!entry.viewports.some(v => v.every((n, i) => n === viewport[i]))) entry.viewports.push(viewport);
    },
    beginFrame() { draws = {}; clears = []; },
    work() { return { draws, clears, statuses: statuses.slice() }; },
    readFaces() {
      const original = gl.getParameter(gl.FRAMEBUFFER_BINDING);
      const results = [];
      try {
        for (const [fbo, { face: name, target, level, texture }] of attached) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
          const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
          const attachment = p => gl.getFramebufferAttachmentParameter(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, p);
          const query = { objectMatches: attachment(gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME) === texture,
            face: attachment(gl.FRAMEBUFFER_ATTACHMENT_TEXTURE_CUBE_MAP_FACE),
            level: attachment(gl.FRAMEBUFFER_ATTACHMENT_TEXTURE_LEVEL) };
          const data = new Uint8Array(faceSize * faceSize * 4);
          gl.readPixels(0, 0, faceSize, faceSize, gl.RGBA, gl.UNSIGNED_BYTE, data);
          results.push({ name, target, level, status, query, glError: gl.getError(), data });
        }
      } finally {
        gl.bindFramebuffer(gl.FRAMEBUFFER, original);
      }
      return results;
    },
  };
}

export function describeFace(data) {
  const histograms = Array.from({ length: 4 }, () => Array(16).fill(0));
  const pixels = new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4);
  let horizontalAsymmetry = 0, verticalAsymmetry = 0;
  for (let y = 0; y < faceSize; y++) for (let x = 0; x < faceSize; x++) {
    const i = y * faceSize + x;
    for (let c = 0; c < 4; c++) histograms[c][data[i * 4 + c] >>> 4]++;
    if (x < faceSize / 2 && pixels[i] !== pixels[y * faceSize + faceSize - 1 - x]) horizontalAsymmetry++;
    if (y < faceSize / 2 && pixels[i] !== pixels[(faceSize - 1 - y) * faceSize + x]) verticalAsymmetry++;
  }
  return { dimensions: [faceSize, faceSize], distinctPixels: new Set(pixels).size,
    horizontalAsymmetry, verticalAsymmetry, histograms };
}
