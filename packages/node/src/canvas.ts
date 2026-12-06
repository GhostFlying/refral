import type { PreparedRealm, RuntimeCanvas, WebGL1PrototypeContext } from '@refral/webgl';
import type { NodeContextFactory } from './index.ts';

interface CanvasSnapshot {
  snapshot(): Uint8Array;
  isLost(): boolean;
  resize(): void;
}

const surfaces = new WeakMap<object, { capture?: CanvasSnapshot }>();

export function registerNodeCanvasCapture(canvas: RuntimeCanvas, capture: CanvasSnapshot) {
  const entry = surfaces.get(canvas);
  if (entry) entry.capture = capture;
  return () => { if (entry?.capture === capture) delete entry.capture; };
}

export function notifyNodeCanvasResize(canvas: RuntimeCanvas) {
  surfaces.get(canvas)?.capture?.resize();
}

export function inspectNodeCanvas(value: unknown) {
  const canvas = value as RuntimeCanvas;
  const entry = surfaces.get(canvas);
  if (!entry) return;
  const { width, height } = canvas;
  const lost = entry.capture?.isLost() ?? false;
  return { width, height, valid: width > 0 && height > 0, contextLost: lost,
    rgba() { return entry.capture?.snapshot() ?? new Uint8Array(width * height * 4); } };
}

/** Couple a canvas surface and the selected WebGL1 context without changing its realm. */
export function createNodeCanvasContext(canvas: RuntimeCanvas, factory: NodeContextFactory, binding?: PreparedRealm) {
  surfaces.set(canvas, {});
  let context: WebGL1PrototypeContext | null = null;
  return (kind: string, attributes?: WebGLContextAttributes) => {
    if (kind !== 'webgl' && kind !== 'experimental-webgl') return null;
    return context ??= factory(canvas, attributes, binding);
  };
}

export class NodeCanvas extends EventTarget implements RuntimeCanvas {
  #width: number;
  #height: number;
  readonly factory: NodeContextFactory;
  readonly #acquire: ReturnType<typeof createNodeCanvasContext>;
  constructor(factory: NodeContextFactory, width = 300, height = 150) {
    super();
    this.factory = factory;
    this.#width = width >>> 0;
    this.#height = height >>> 0;
    this.#acquire = createNodeCanvasContext(this, factory);
  }
  get width() { return this.#width; }
  set width(value: number) { this.#width = value >>> 0; notifyNodeCanvasResize(this); }
  get height() { return this.#height; }
  set height(value: number) { this.#height = value >>> 0; notifyNodeCanvasResize(this); }
  getContext(kind: string, attributes?: WebGLContextAttributes) { return this.#acquire(kind, attributes); }
}
