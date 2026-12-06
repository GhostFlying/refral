import { GL } from '../../core-api/src/gl.ts';
import { inspectNodeImage } from './images.ts';

type Angle = {
  texImage2D(...args: unknown[]): void;
  texSubImage2D(...args: unknown[]): void;
  pixelStorei(target: number, value: number): void;
  getParameter(target: number): unknown;
  enableExtensionForControl(name: string): boolean;
  createVertexArrayOES?(): unknown;
  bindVertexArrayOES?(vao: unknown): void;
  deleteVertexArrayOES?(vao: unknown): void;
  isVertexArrayOES?(vao: unknown): boolean;
  getExtension?: (name: string) => object | null;
};
const channels = (format: number) =>
  format === GL.RGBA || format === 0x8c42 ? 4 : format === GL.RGB || format === 0x8c40 ? 3 : format === GL.LUMINANCE_ALPHA ? 2 : 1;
const mul = (color: number, alpha: number) => Math.floor((color * alpha + 127) / 255);

/** The dynamic control has its own GL state, validation and compiler. This
 * adapter handles the browser-only part of GLES image arguments. */
export function adaptAngleTextureUploads(gl: Angle): void {
  let flip = false, premultiply = false, color: number = GL.BROWSER_DEFAULT_WEBGL;
  const pixelStore = gl.pixelStorei.bind(gl);
  const parameter = gl.getParameter.bind(gl);
  const extensions = new Map<string, object | null>();
  gl.getExtension = name => {
    const key = String(name).toLowerCase();
    if (!extensions.has(key)) extensions.set(key, gl.enableExtensionForControl(key)
      ? Object.freeze(key === 'ext_blend_minmax' ? { MIN_EXT: 0x8007, MAX_EXT: 0x8008 } :
          key === 'webgl_depth_texture' ? { UNSIGNED_INT_24_8_WEBGL: 0x84fa } :
          key === 'ext_srgb' ? { SRGB_EXT: 0x8c40, SRGB_ALPHA_EXT: 0x8c42, SRGB8_ALPHA8_EXT: 0x8c43,
            FRAMEBUFFER_ATTACHMENT_COLOR_ENCODING_EXT: 0x8210 } :
          key === 'oes_standard_derivatives' ? { FRAGMENT_SHADER_DERIVATIVE_HINT_OES: 0x8b8b } :
          key === 'oes_vertex_array_object' ? { VERTEX_ARRAY_BINDING_OES: 0x85b5,
            createVertexArrayOES: gl.createVertexArrayOES!.bind(gl), bindVertexArrayOES: gl.bindVertexArrayOES!.bind(gl),
            deleteVertexArrayOES: gl.deleteVertexArrayOES!.bind(gl), isVertexArrayOES: gl.isVertexArrayOES!.bind(gl) } : {})
      : null);
    return extensions.get(key)!;
  };
  gl.getParameter = p => {
    if (p === GL.UNPACK_FLIP_Y_WEBGL) return flip;
    if (p === GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL) return premultiply;
    if (p === GL.UNPACK_COLORSPACE_CONVERSION_WEBGL) return color;
    return parameter(p);
  };
  gl.pixelStorei = (p, n) => {
    if (p === GL.UNPACK_FLIP_Y_WEBGL) flip = Boolean(n);
    else if (p === GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL) premultiply = Boolean(n);
    else if (p === GL.UNPACK_COLORSPACE_CONVERSION_WEBGL) {
      if (n === GL.NONE || n === GL.BROWSER_DEFAULT_WEBGL) color = n;
      else pixelStore(p, n);
    } else pixelStore(p, n);
  };
  for (const sub of [false, true]) {
    const name = sub ? 'texSubImage2D' : 'texImage2D';
    const upload = gl[name].bind(gl);
    gl[name] = (...args: unknown[]) => {
      if (args.length === (sub ? 7 : 6)) {
        const image = inspectNodeImage(args.at(-1));
        if (!image) throw new TypeError('Expected a branded Node image.');
        if (!image.valid) throw new DOMException('The ANGLE fixture image has not decoded.', 'InvalidStateError');
        const { width, height } = image;
        const format = args[sub ? 4 : 3] as number, type = args[sub ? 5 : 4] as number;
        const bytes = image.rgba(color !== GL.NONE);
        const count = channels(format);
        const pixels = type === GL.UNSIGNED_BYTE ? new Uint8Array(width * height * count) :
          type === GL.FLOAT ? new Float32Array(width * height * count) : new Uint16Array(width * height);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const from = ((flip ? height - 1 - y : y) * width + x) * 4;
            const i = y * width + x;
            let r = bytes[from]!, g = bytes[from + 1]!, b = bytes[from + 2]!;
            const a = bytes[from + 3]!;
            if (premultiply) { r = mul(r, a); g = mul(g, a); b = mul(b, a); }
            if (pixels instanceof Uint16Array) {
              if (type === GL.UNSIGNED_SHORT_5_6_5) pixels[i] = (r >> 3) << 11 | (g >> 2) << 5 | b >> 3;
              else if (type === GL.UNSIGNED_SHORT_4_4_4_4) pixels[i] = (r >> 4) << 12 | (g >> 4) << 8 | (b >> 4) << 4 | a >> 4;
              else if (type === GL.UNSIGNED_SHORT_5_5_5_1) pixels[i] = (r >> 3) << 11 | (g >> 3) << 6 | (b >> 3) << 1 | a >> 7;
            } else {
              const scale = type === GL.FLOAT ? 1 / 255 : 1;
              const out = i * count;
              pixels[out] = (format === GL.ALPHA ? a : r) * scale;
              if (count >= 2) pixels[out + 1] = (format === GL.LUMINANCE_ALPHA ? a : g) * scale;
              if (count >= 3) pixels[out + 2] = b * scale;
              if (count === 4) pixels[out + 3] = a * scale;
            }
          }
        }
        const alignment = parameter(GL.UNPACK_ALIGNMENT) as number;
        pixelStore(GL.UNPACK_ALIGNMENT, 1);
        try {
          if (sub) upload(...args.slice(0, 4), width, height, format, type, pixels);
          else upload(...args.slice(0, 3), width, height, 0, format, type, pixels);
        } finally { pixelStore(GL.UNPACK_ALIGNMENT, alignment); }
        return;
      }
      if ((!flip && !premultiply) || !(args[8] instanceof Uint8Array) || args[7] !== GL.UNSIGNED_BYTE) {
        upload(...args);
        return;
      }
      const width = args[sub ? 4 : 3] as number, height = args[sub ? 5 : 4] as number, format = args[6] as number;
      const count = channels(format), row = width * count, alignment = parameter(GL.UNPACK_ALIGNMENT) as number;
      const stride = Math.ceil(row / alignment) * alignment, source = args[8];
      if (width <= 0 || height <= 0 || (height - 1) * stride + row > source.byteLength) { upload(...args); return; }
      const data = new Uint8Array(source.byteLength);
      for (let y = 0; y < height; y++) {
        const start = (flip ? height - 1 - y : y) * stride, out = y * stride;
        data.set(source.subarray(start, start + row), out);
        if (premultiply && (count === 4 || count === 2)) {
          for (let x = out; x < out + row; x += count) {
            const a = data[x + count - 1]!;
            for (let c = 0; c < count - 1; c++) data[x + c] = mul(data[x + c]!, a);
          }
        }
      }
      args[8] = data;
      upload(...args);
    };
  }
}
