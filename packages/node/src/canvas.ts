import type { RuntimeCanvas, WebGL1PrototypeContext } from '@refral/webgl';
import type { NodeContextFactory } from './index.ts';

/** Minimal canvas surface for Node. No DOM/image-upload emulation is installed. */
export class NodeCanvas extends EventTarget implements RuntimeCanvas {
  #context: WebGL1PrototypeContext | null = null;
  readonly factory: NodeContextFactory;
  width: number;
  height: number;
  constructor(factory: NodeContextFactory, width = 300, height = 150) {
    super();
    this.factory = factory;
    this.width = width;
    this.height = height;
  }
  getContext(kind: string, attributes?: WebGLContextAttributes) {
    if (kind !== 'webgl' && kind !== 'experimental-webgl') return null;
    return this.#context ??= this.factory(this, attributes);
  }
}
