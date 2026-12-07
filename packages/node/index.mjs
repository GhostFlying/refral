// Raw Node entry. A worktree can import this module without any native or
// generated files present. The explicit build bundles the shared TS facade.
export { NodeCanvas, createNodeCanvasContext, notifyNodeCanvasResize, inspectNodeCanvas, registerNodeCanvasCapture } from './src/canvas.ts';
export { NodeImageData, makeNodeImageDataClass } from './src/image-data.ts';
import { inspectNodeImageData } from './src/image-data.ts';
import { inspectNodeCanvas, registerNodeCanvasCapture } from './src/canvas.ts';
export { flipRows } from './src/flip-rows.ts';
export { associateNodeImage, decodeNodeImage, makeNodeImageClass, inspectNodeImage } from './src/images.ts';
export { adaptAngleTextureUploads } from './src/angle-textures.ts';
export { angleBackendForRoute, createAngleContext, parseVerificationRoutes, verificationRoutes } from './src/angle.ts';
export { GL } from '../core-api/src/gl.ts';
import { inspectNodeImage } from './src/images.ts';
export const NODE_DAWN_ROUTE = 'node-rust-dawn';

let runtime;
export async function prepareNodeContextFactory(options) {
  if (!runtime) {
    try {
      runtime = await import('../../artifacts/node-dawn/refral-node.mjs');
    } catch (cause) {
      const location = new URL('../../artifacts/node-dawn/refral-node.mjs', import.meta.url);
      throw new Error(`Could not load the Node Refral runtime at ${location.href}. Run pnpm native:build in this worktree.`, { cause });
    }
  }
  return runtime.prepareNodeContextFactory({
    ...options, registerCanvasCapture: registerNodeCanvasCapture,
    inspectImage: value => inspectNodeImageData(value) ?? inspectNodeCanvas(value) ?? inspectNodeImage(value),
  });
}

export function getNodeTestingHooks(context) {
  if (!runtime) throw new TypeError('Expected a prepared Node Refral context.');
  return runtime.getNodeTestingHooks(context);
}
