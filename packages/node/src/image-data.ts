interface Pixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}
const images = new WeakMap<object, Pixels>();
const size = (n: number) => n >>> 0;

export function makeNodeImageDataClass(realm = globalThis) {
  return class ImageData {
    constructor(data: Uint8ClampedArray | number, width: number, height?: number) {
      let pixels: Uint8ClampedArray, w: number, h: number;
      if (typeof data === 'number') {
        w = size(data);
        h = size(width);
        if (!w || !h) throw new realm.DOMException('Empty ImageData.', 'IndexSizeError');
        pixels = new realm.Uint8ClampedArray(w * h * 4);
      } else {
        const tag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8ClampedArray.prototype), Symbol.toStringTag)!.get!;
        if (tag.call(data) !== 'Uint8ClampedArray') throw new realm.TypeError('Expected Uint8ClampedArray.');
        pixels = data;
        w = size(width);
        h = height === undefined ? pixels.length / (w * 4) : size(height);
        if (!w || !h || pixels.length !== w * h * 4)
          throw new realm.DOMException('ImageData size does not match the data.', 'IndexSizeError');
      }
      images.set(this, { width: w, height: h, data: pixels });
    }
    get width() { return images.get(this)!.width; }
    get height() { return images.get(this)!.height; }
    get data() { return images.get(this)!.data; }
    get colorSpace() { return 'srgb'; }
  };
}

export const NodeImageData = makeNodeImageDataClass();

export function inspectNodeImageData(value: unknown) {
  const image = images.get(value as object);
  if (!image) return;
  return { width: image.width, height: image.height, valid: image.data.byteLength > 0,
    rgba: () => new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength) };
}
