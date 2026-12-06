import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { decodeNodeImage, inspectNodeImage, makeNodeImageClass } from './images.ts';

const rgba = [60, 120, 180, 0, 240, 17, 65, 127, 77, 33, 200, 1, 4, 72, 9, 255];
const png = PNG.sync.write({ width: 2, height: 2, data: Buffer.from(rgba) } as PNG);
const origin = new URL('https://fixture.example/page/');
const event = (target: EventTarget, name: string) =>
  new Promise<Event>(resolve => target.addEventListener(name, resolve, { once: true }));

describe('portable Node image service', () => {
  it('decodes a PNG subview to unpremultiplied, top-left RGBA including zero-alpha RGB', () => {
    const storage = Buffer.concat([Buffer.alloc(7, 1), png, Buffer.alloc(3, 255)]);
    const decoded = decodeNodeImage(storage.subarray(7, -3));
    expect([decoded.width, decoded.height]).toEqual([2, 2]);
    expect([...decoded.bytes]).toEqual(rgba);
  });

  it('reports ready dimensions at load, rejects prototype/field spoofing and enforces origin', async () => {
    const seen: string[] = [];
    const Image = makeNodeImageClass(origin, url => { seen.push(url.href); return png; });
    const image = new Image(30, 40);
    const loaded = event(image, 'load');
    image.src = './a.png';
    expect(image.complete).toBe(false);
    expect(inspectNodeImage(image)?.valid).toBe(false);
    await loaded;
    expect(image.complete).toBe(true);
    expect(seen).toEqual(['https://fixture.example/page/a.png']);
    expect([image.width, image.height, image.naturalWidth, image.naturalHeight]).toEqual([30, 40, 2, 2]);
    Object.defineProperty(image, 'naturalWidth', { value: 999 });
    expect(inspectNodeImage(image)).toMatchObject({ width: 2, height: 2, valid: true });
    expect(inspectNodeImage(Object.create(Image.prototype))).toBeUndefined();
    expect(inspectNodeImage({ width: 2, height: 2, rgba: () => png })).toBeUndefined();
    const foreign = event(image, 'load');
    image.src = 'https://elsewhere.example/a.png';
    await foreign;
    expect(() => inspectNodeImage(image)).toThrow(expect.objectContaining({ name: 'SecurityError' }));
  });

  it('ignores obsolete requests and owns decoded bytes even when a decoder reuses storage', async () => {
    let release!: (bytes: Uint8Array) => void;
    const obsolete = new Promise<Uint8Array>(resolve => { release = resolve; });
    const scratch = Uint8Array.from([3, 4, 5, 127]);
    const Image = makeNodeImageClass(origin, url => url.pathname.endsWith('old.png') ? obsolete : Uint8Array.of(255, 216),
      () => ({ width: 1, height: 1, bytes: scratch }));
    const image = new Image();
    let calls = 0;
    image.onload = () => calls++;
    image.src = 'old.png';
    await Promise.resolve();
    const loaded = event(image, 'load');
    image.src = 'new.jpg';
    await loaded;
    scratch.fill(255);
    release(png);
    await obsolete;
    expect(calls).toBe(1);
    expect(image.currentSrc).toBe('https://fixture.example/page/new.jpg');
    expect([...inspectNodeImage(image)!.rgba(true)]).toEqual([3, 4, 5, 127]);
  });

  it('delivers an error asynchronously and exposes no image storage', async () => {
    const Image = makeNodeImageClass(origin, () => new Uint8Array(10));
    const image = new Image();
    const failed = event(image, 'error');
    image.src = 'bad.png';
    await failed;
    expect(image.complete).toBe(true);
    expect(image.naturalWidth).toBe(0);
    expect(inspectNodeImage(image)?.valid).toBe(false);
  });
});
