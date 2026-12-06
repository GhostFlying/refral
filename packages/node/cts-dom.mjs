import { createCanvas, ImageData as RasterImageData } from '@napi-rs/canvas';
import { PNG } from 'pngjs';
import {
  GL, associateNodeImage, createNodeCanvasContext, getNodeTestingHooks, makeNodeImageClass,
  inspectNodeCanvas, inspectNodeImage, makeNodeImageDataClass, notifyNodeCanvasResize, registerNodeCanvasCapture,
} from './index.mjs';

export class PlatformUnavailable extends Error {
  constructor(feature) {
    super(feature);
    this.name = 'NodePlatformUnavailable';
  }
}

function define(prototype, name, descriptor) {
  Object.defineProperty(prototype, name, { configurable: true, ...descriptor });
}

export function installNodeRealm(window, factory, { loadImage, observeContext, platform }) {
  // Make the interface prototypes and results belong to this HTML document.
  // The shared facade supplies the operations and all WebGL object brands.
  for (const name of ['RenderingContext', 'Buffer', 'Shader', 'Program', 'UniformLocation', 'Texture',
    'Framebuffer', 'Renderbuffer', 'ActiveInfo', 'ShaderPrecisionFormat', 'VertexArrayObjectOES']) {
    const ctor = window.Function('throw new TypeError("Illegal constructor")');
    define(ctor, 'name', { value: 'WebGL' + name });
    window['WebGL' + name] = ctor;
    define(ctor.prototype, Symbol.toStringTag, { value: 'WebGL' + name });
    if (name === 'RenderingContext') for (const [key, value] of Object.entries(GL))
      Object.defineProperty(ctor, key, { value, enumerable: true });
  }
  window.WebGLContextEvent = class WebGLContextEvent extends window.Event {
    #status;
    constructor(type, init) { super(type, init); this.#status = String(init?.statusMessage ?? ''); }
    get statusMessage() { return this.#status; }
  };
  window.ImageData = makeNodeImageDataClass(window);
  // jsdom's postMessage does not provide event.source. CTS uses same-window
  // structured messages as an asynchronous task queue.
  window.postMessage = function(message, target = '/') {
    const origin = typeof target === 'object' ? (target.targetOrigin ?? '/') : String(target);
    if (origin !== '*' && origin !== '/' && new URL(origin).origin !== window.location.origin) return;
    const data = structuredClone(message);
    window.setTimeout(() => window.dispatchEvent(new window.MessageEvent('message', {
      source: window, origin: window.location.origin, data,
    })), 0);
  };
  const names = new Set(['getParameter', 'getVertexAttrib', 'getUniform', 'getAttachedShaders', 'getSupportedExtensions']);
  const typedTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get;
  const realm = { realm: window, queryResult(name, value) {
    if (!names.has(name)) return value;
    if (Array.isArray(value)) return window.Array.from(value);
    if (ArrayBuffer.isView(value)) return new window[typedTag.call(value)](value);
    return value;
  } };
  const canvases = new WeakMap();
  const prototype = window.HTMLCanvasElement.prototype;
  const dim = Object.getOwnPropertyDescriptor(prototype, 'width');
  function canvasState(canvas) {
    let state = canvases.get(canvas);
    if (!state) {
      state = { acquire: createNodeCanvasContext(canvas, factory, realm) };
      canvases.set(canvas, state);
    }
    return state;
  }
  define(prototype, 'getContext', { writable: true, value(kind, attrs) {
    dim.get.call(this);
    if (!arguments.length || typeof kind === 'symbol') throw new window.TypeError('Expected a canvas context type.');
    const name = String(kind);
    const state = canvasState(this);
    if (name === 'bitmaprenderer') {
      platform('ImageBitmap compositor context');
      return null;
    }
    if (name === '2d') {
      if (state.gl) return null;
      return state.twoD ??= rasterContext(this, state, attrs);
    }
    if (state.twoD) return null;
    const gl = state.acquire(name, attrs);
    if (gl) {
      state.gl = gl;
      observeContext(gl, getNodeTestingHooks(gl));
    }
    return gl;
  } });
  function resize(canvas) {
    const state = canvases.get(canvas);
    if (state?.raster) {
      state.raster.width = Math.max(1, canvas.width);
      state.raster.height = Math.max(1, canvas.height);
    }
    notifyNodeCanvasResize(canvas);
  }

  // A real Skia backing surface. Only DOM identity and the input/output
  // types need adapting, and the 2D raster never implements WebGL.
  function rasterContext(canvas, state, attrs) {
    const raster = state.raster = createCanvas(Math.max(1, canvas.width), Math.max(1, canvas.height));
    const context = raster.getContext('2d', attrs);
    function rasterSource(source) {
      const sourceState = canvases.get(source);
      if (sourceState?.raster) return sourceState.raster;
      const image = inspectNodeCanvas(source) ?? inspectNodeImage(source);
      if (!image?.valid || image.contextLost) throw new window.DOMException('Invalid image source.', 'InvalidStateError');
      const temporary = createCanvas(image.width, image.height);
      temporary.getContext('2d').putImageData(new RasterImageData(new Uint8ClampedArray(image.rgba(true)), image.width, image.height), 0, 0);
      return temporary;
    }
    const methods = {
      createImageData(w, h) {
        const data = typeof w === 'object' ? context.createImageData(w.width, w.height) : context.createImageData(w, h);
        return new window.ImageData(new window.Uint8ClampedArray(data.data), data.width, data.height);
      },
      getImageData(...args) {
        const data = context.getImageData(...args);
        return new window.ImageData(new window.Uint8ClampedArray(data.data), data.width, data.height);
      },
      putImageData(data, ...args) {
        return context.putImageData(new RasterImageData(new Uint8ClampedArray(data.data), data.width, data.height), ...args);
      },
      drawImage(source, ...args) { return context.drawImage(rasterSource(source), ...args); },
      createPattern(source, ...args) { return context.createPattern(rasterSource(source), ...args); },
    };
    registerNodeCanvasCapture(canvas, {
      snapshot: () => new Uint8Array(context.getImageData(0, 0, canvas.width, canvas.height).data),
      isLost: () => false,
      resize() {},
    });
    return new Proxy(context, {
      get(target, key) {
        if (key === 'canvas') return canvas;
        if (Object.hasOwn(methods, key)) return methods[key];
        const value = target[key];
        return typeof value === 'function' ? value.bind(target) : value;
      },
      set(target, key, value) { return Reflect.set(target, key, value); },
    });
  }

  for (const name of ['width', 'height']) {
    const original = Object.getOwnPropertyDescriptor(prototype, name);
    define(prototype, name, { ...original, set(value) {
      original.set.call(this, value);
      resize(this);
    } });
  }
  for (const operation of ['setAttribute', 'removeAttribute']) {
    const original = prototype[operation];
    define(prototype, operation, { writable: true, value(name, ...args) {
      const result = original.call(this, name, ...args);
      if (/^(width|height)$/i.test(name)) resize(this);
      return result;
    } });
  }
  function serialize(canvas, type, quality) {
    dim.get.call(canvas);
    if (!canvas.width || !canvas.height) return null;
    const state = canvasState(canvas);
    const { width, height } = canvas;
    const source = inspectNodeCanvas(canvas);
    const pixels = source.contextLost ? new Uint8Array(width * height * 4) : source.rgba(true);
    const format = type === 'image/jpeg' || type === 'image/webp' ? type : 'image/png';
    if (format === 'image/png') {
      // PNG consumes straight rows directly. Routing a straight-alpha
      // WebGL canvas through Skia would quantize RGB at low alpha.
      return { format, bytes: PNG.sync.write({ width, height, data: Buffer.from(pixels) }) };
    }
    const raster = state.raster ?? createCanvas(width, height);
    if (!state.raster) raster.getContext('2d').putImageData(
      new RasterImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
    return { format, bytes: raster.toBuffer(format, quality) };
  }
  define(prototype, 'toDataURL', { writable: true, value(type, quality) {
    const image = serialize(this, type, quality);
    return image ? `data:${image.format};base64,${image.bytes.toString('base64')}` : 'data:,';
  } });
  define(prototype, 'toBlob', { writable: true, value(callback, type, quality) {
    const image = serialize(this, type, quality);
    window.setTimeout(() => callback(image ? new window.Blob([image.bytes], { type: image.format }) : null), 0);
  } });
  for (const name of ['captureStream', 'transferControlToOffscreen']) {
    define(prototype, name, { writable: true, value() {
      const feature = `HTMLCanvasElement.${name} platform output`;
      platform(feature);
      throw new PlatformUnavailable(feature);
    } });
  }

  const Image = makeNodeImageClass(window.location.href, loadImage);
  const imagePrototype = window.HTMLImageElement.prototype;
  const sourceDescriptor = Object.getOwnPropertyDescriptor(imagePrototype, 'src');
  const backings = new WeakMap();
  function backing(element) {
    let source = backings.get(element);
    if (!source) {
      sourceDescriptor.get.call(element); // WebIDL brand.
      source = new Image();
      backings.set(element, source);
      associateNodeImage(element, source);
      for (const type of ['load', 'error']) {
        source.addEventListener(type, event => {
          if (!window.document) return;
          if (event.error instanceof PlatformUnavailable) platform(event.error.message);
          element.dispatchEvent(new window.Event(type));
        });
      }
      source.src = element.getAttribute('src') ?? '';
    }
    return source;
  }
  const createElement = window.Document.prototype.createElement;
  define(window.Document.prototype, 'createElement', { writable: true, value(...args) {
    const node = createElement.apply(this, args);
    if (node instanceof window.HTMLImageElement) backing(node);
    if (node instanceof window.HTMLCanvasElement) canvasState(node);
    return node;
  } });
  define(imagePrototype, 'src', { ...sourceDescriptor, set(url) {
    const value = backing(this);
    sourceDescriptor.set.call(this, url);
    value.src = this.getAttribute('src') ?? '';
  } });
  for (const name of ['width', 'height']) {
    const original = Object.getOwnPropertyDescriptor(imagePrototype, name);
    define(imagePrototype, name, { ...original, get() {
      const explicit = original.get.call(this);
      return this.hasAttribute(name) ? explicit : backing(this)[name];
    } });
  }
  for (const name of ['currentSrc', 'naturalWidth', 'naturalHeight', 'complete']) {
    define(imagePrototype, name, { get() { return backing(this)[name]; } });
  }
  define(imagePrototype, 'decode', { writable: true, value() {
    const image = backing(this);
    return new window.Promise((resolve, reject) => {
      const fail = () => reject(new window.DOMException('The image could not be decoded.', 'EncodingError'));
      if (image.complete) {
        if (image.naturalWidth) resolve();
        else fail();
        return;
      }
      const done = () => { cleanup(); resolve(); };
      const error = () => { cleanup(); fail(); };
      const cleanup = () => {
        this.removeEventListener('load', done);
        this.removeEventListener('error', error);
      };
      this.addEventListener('load', done);
      this.addEventListener('error', error);
    });
  } });
  window.Image = function Image(width, height) {
    const element = window.document.createElement('img');
    if (width !== undefined) element.width = width;
    if (height !== undefined) element.height = height;
    backing(element);
    return element;
  };
  window.Image.prototype = imagePrototype;
  function registerTree(node) {
    if (node instanceof window.HTMLImageElement) backing(node);
    if (node instanceof window.HTMLCanvasElement) canvasState(node);
    for (const child of node.querySelectorAll?.('canvas,img') ?? []) {
      if (child instanceof window.HTMLCanvasElement) canvasState(child);
      else backing(child);
    }
  }
  // Document.close() is also used by jsdom's resource queue. Deliver the
  // top-level load once, and only after markup images have their sizes.
  let loading = false, delivered = false, replaying = false;
  window.addEventListener('load', event => {
    if (event.target !== window && event.target !== window.document) return;
    if (delivered || (loading && !replaying)) {
      event.stopImmediatePropagation();
      return;
    }
    const pending = Array.from(window.document.images).filter(element => !backing(element).complete);
    if (pending.length && !replaying) {
      loading = true;
      event.stopImmediatePropagation();
      void Promise.allSettled(pending.map(image => image.decode())).then(() => {
        if (!window.document) return;
        replaying = true;
        window.dispatchEvent(new window.Event('load'));
      });
    } else {
      delivered = true;
    }
  }, true);
  new window.MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) registerTree(node);
  }).observe(window.document, { childList: true, subtree: true });
}
