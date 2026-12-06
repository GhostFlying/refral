// Shared r162 inputs and frame work for Chrome and the Node native cells.
import { TextureLoader, WebGL1Renderer } from 'three';
import type { BufferGeometry, Texture } from 'three';
import { createShapesScene } from '../examples/three-shapes/scene.ts';
import { interactiveCubes, suzanneMeshes } from './three-large.ts';

export { interactiveCubes, suzanneMeshes };
export const frozenThreeScenes = {
  'suzanne-3000': { width: 1280, height: 720 },
  'interactive-cubes': { width: 1280, height: 720 },
  'shapes-four': { width: 1600, height: 1200 },
} as const;
export type FrozenThreeScene = keyof typeof frozenThreeScenes;
export const gridUrl = new URL('../examples/three-shapes/uv_grid_opengl.jpg', import.meta.url);
export const threeAttributes = { alpha: false, depth: true, stencil: false, antialias: false, preserveDrawingBuffer: false };

export function createThreeRenderer(canvas: HTMLCanvasElement, gl: WebGLRenderingContext,
  attributes: WebGLContextAttributes, width: number, height: number) {
  const renderer = new WebGL1Renderer({ canvas, context: gl, ...attributes });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  renderer.info.autoReset = false;
  renderer.debug.onShaderError = (context, program, vertex, fragment) => {
    const messages = [context.getProgramInfoLog(program), context.getShaderInfoLog(vertex), context.getShaderInfoLog(fragment)];
    throw new Error(messages.filter(Boolean).join('\n') || 'Three.js shader compilation failed.');
  };
  return renderer;
}

export async function shapesViews(renderer: WebGL1Renderer, width: number, height: number,
  load = () => new TextureLoader().loadAsync(gridUrl.href)) {
  const texture = await load();
  const { scene, camera, group } = createShapesScene(texture, width / height);
  const viewWidth = width / 2;
  const viewHeight = height / 2;
  renderer.setScissorTest(true);
  return {
    render(seconds: number) {
      for (let view = 0; view < 4; view++) {
        const x = (view % 2) * viewWidth;
        const y = Math.floor(view / 2) * viewHeight;
        renderer.setViewport(x, y, viewWidth, viewHeight);
        renderer.setScissor(x, y, viewWidth, viewHeight);
        group.rotation.y = 0.18 + Math.sin(seconds * 2.4 + view * 1.5) * 0.32;
        renderer.render(scene, camera);
      }
    },
    dispose() { texture.dispose(); },
  };
}

export function createFrozenThreeWork(name: FrozenThreeScene, renderer: WebGL1Renderer,
  load?: { geometry(): Promise<BufferGeometry>; texture(): Promise<Texture> }) {
  const { width, height } = frozenThreeScenes[name];
  switch (name) {
    case 'suzanne-3000': return suzanneMeshes(renderer, width / height, 3000, load?.geometry);
    case 'interactive-cubes': return interactiveCubes(renderer, width / height);
    case 'shapes-four': return shapesViews(renderer, width, height, load?.texture);
  }
}

export function threeFrame(renderer: WebGL1Renderer, gl: WebGLRenderingContext,
  scene: { render(seconds: number): void }, index: number) {
  const seconds = index / 60;
  renderer.info.reset();
  const before = performance.now();
  scene.render(seconds);
  gl.flush();
  const cpuMs = performance.now() - before;
  const { calls, triangles, lines, points } = renderer.info.render;
  return { seconds, cpuMs, calls, triangles, lines, points };
}
