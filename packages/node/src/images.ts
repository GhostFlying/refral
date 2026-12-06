import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { PNG } from 'pngjs';

interface DecodedImage {
  width: number;
  height: number;
  bytes: Uint8Array;
  srgb?: Uint8Array;
}

type JpegDecoder = (bytes: Uint8Array) => DecodedImage;
type AssetLoader = (url: URL) => Uint8Array | Promise<Uint8Array>;
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
interface ImageCodec {
  decodeJpeg: JpegDecoder;
  convertImageProfile(bytes: Uint8Array, icc: Uint8Array): Uint8Array | null;
}
let codec: ImageCodec | undefined;
function imageCodec(): ImageCodec {
  const from = import.meta.url.endsWith('/refral-node.mjs') ? './' : '../../../artifacts/node-dawn/';
  return codec ??= createRequire(import.meta.url)(fileURLToPath(new URL(from + 'refral.node', import.meta.url))) as ImageCodec;
}

export function decodeNodeImage(bytes: Uint8Array, jpeg: JpegDecoder = data => imageCodec().decodeJpeg(data)): DecodedImage {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpeg(bytes);
  if (!pngSignature.every((b, i) => b === bytes[i])) {
    throw new TypeError('Expected a PNG or JPEG image.');
  }
  const encoded = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (encoded.length < 33 || encoded.toString('ascii', 12, 16) !== 'IHDR')
    throw new TypeError('Invalid PNG header.');
  const w = encoded.readUInt32BE(16), h = encoded.readUInt32BE(20);
  if (!w || !h || w > 16384 || h > 16384 || w * h > (64 << 20))
    throw new TypeError('Invalid PNG dimensions.');
  const { width, height, data, gamma } = PNG.sync.read(encoded, { checkCRC: true });
  let srgb: Uint8Array | undefined;
  let icc: Buffer | undefined;
  let srgbChunk = false;
  for (let offset = 8; offset + 12 <= encoded.length;) {
    const size = encoded.readUInt32BE(offset), type = encoded.toString('ascii', offset + 4, offset + 8);
    const end = offset + 8 + size;
    if (end + 4 > encoded.length || type === 'IDAT') break;
    if (type === 'sRGB') srgbChunk = true;
    if (type === 'iCCP') {
      const chunk = encoded.subarray(offset + 8, end);
      const nameEnd = chunk.indexOf(0);
      if (nameEnd >= 0 && chunk[nameEnd + 1] === 0) icc = inflateSync(chunk.subarray(nameEnd + 2), { maxOutputLength: 4 << 20 });
    }
    offset = end + 4;
  }
  if (icc) srgb = imageCodec().convertImageProfile(data, icc) ?? undefined;
  else if (!srgbChunk && gamma > 0) {
    const transfer = Uint8Array.from({ length: 256 }, (_, i) => {
      const linear = (i / 255) ** (1 / gamma);
      return Math.round((linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055) * 255);
    });
    srgb = new Uint8Array(data);
    for (let i = 0; i < srgb.length; i++) if ((i & 3) !== 3) srgb[i] = transfer[srgb[i]!]!;
  }
  return { width, height, bytes: data, srgb };
}

interface State {
  src: string;
  currentSrc: string;
  generation: number;
  complete: boolean;
  clean: boolean;
  pixels?: DecodedImage;
}
const gallery = new WeakMap<object, State>();
const lookup = (value: unknown) =>
  (typeof value === 'object' && value !== null) ? gallery.get(value) : undefined;

/** This image class belongs to a single asset realm. Cross-origin data may load
 * but remains origin-unclean; the scoped fixture loader has no CORS fetch. */
export function makeNodeImageClass(baseURL: URL, loadBytes: AssetLoader, jpeg?: JpegDecoder) {
  const base = new URL(baseURL);
  return class NodeImage extends EventTarget {
    #width?: number;
    #height?: number;
    onload: ((event: Event) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    constructor(width?: number, height?: number) {
      super();
      this.#width = width;
      this.#height = height;
      gallery.set(this, { src: '', currentSrc: '', generation: 0, complete: true, clean: true });
    }
    get src() { return gallery.get(this)!.src; }
    get currentSrc() { return gallery.get(this)!.currentSrc; }
    get complete() { return gallery.get(this)!.complete; }
    get naturalWidth() { return gallery.get(this)!.pixels?.width ?? 0; }
    get naturalHeight() { return gallery.get(this)!.pixels?.height ?? 0; }
    get width() { return this.#width ?? this.naturalWidth; }
    set width(value: number) { this.#width = value >>> 0; }
    get height() { return this.#height ?? this.naturalHeight; }
    set height(value: number) { this.#height = value >>> 0; }
    set src(value: string) {
      const state = gallery.get(this)!;
      const input = String(value), generation = ++state.generation;
      state.src = input;
      state.currentSrc = '';
      state.complete = input === '';
      delete state.pixels;
      if (!input) return;
      void (async () => {
        let type: 'load' | 'error' = 'load';
        let failure: unknown;
        try {
          await Promise.resolve();
          const url = new URL(input, base);
          const pixels = decodeNodeImage(await loadBytes(url), jpeg);
          if (!Number.isSafeInteger(pixels.width) || pixels.width <= 0 ||
              !Number.isSafeInteger(pixels.height) || pixels.height <= 0 ||
              pixels.bytes.byteLength !== pixels.width * pixels.height * 4 ||
              (pixels.srgb && pixels.srgb.byteLength !== pixels.bytes.byteLength)) throw new TypeError('Invalid decoded image extent.');
          if (generation !== state.generation) return;
          state.clean = url.protocol === 'data:' || url.origin === base.origin;
          state.currentSrc = url.href;
          state.src = url.href;
          state.pixels = { width: pixels.width, height: pixels.height,
            bytes: new Uint8Array(pixels.bytes), srgb: pixels.srgb && new Uint8Array(pixels.srgb) };
        } catch (error) {
          if (generation !== state.generation) return;
          failure = error;
          type = 'error';
        }
        state.complete = true;
        // Dispatch on the next turn, once readiness and dimensions are visible.
        queueMicrotask(() => {
          if (generation !== state.generation) return;
          const event = new Event(type);
          if (type === 'error') Object.defineProperty(event, 'error', { value: failure });
          this.dispatchEvent(event);
          (type === 'load' ? this.onload : this.onerror)?.call(this, event);
        });
      })();
    }
  };
}

export function inspectNodeImage(value: unknown) {
  const state = lookup(value);
  if (!state) return undefined;
  if (state.pixels && !state.clean) throw new DOMException('The image is not origin-clean.', 'SecurityError');
  const pixels = state.pixels;
  return { width: pixels?.width ?? 0, height: pixels?.height ?? 0, valid: state.complete && !!pixels,
    rgba(convert: boolean) { return (convert ? pixels?.srgb : undefined) ?? pixels?.bytes ?? new Uint8Array(); } };
}

/** Bind a DOM image wrapper to the same decoded pixels and origin state. */
export function associateNodeImage(wrapper: object, image: object) {
  const state = gallery.get(image);
  if (!state) throw new TypeError('Expected a Node Image.');
  gallery.set(wrapper, state);
}
