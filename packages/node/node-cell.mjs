import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInThisContext } from 'node:vm';
import { setTimeout as delay } from 'node:timers/promises';
import { PNG } from 'pngjs';
import { createNodeTimerPacer } from './node-pacing.mjs';
import { cubeReadiness, describeFace, faceSize, installCubeAudit } from './cubemap-audit.mjs';
import { FixtureDocument, fixtureComputedStyle, fixtureXMLHttpRequest } from './fixture-dom.mjs';
import { assertOpaqueRgba, assetPath, epoch, hash, height, lobbyImages, presentCanvas, seed as initialSeed, source,
  sourceAsset, tickDuration, width } from './fixture.mjs';

import { frameTiming } from './src/pacing.ts';

const [scene, route, policy, mode, stem, w, n, ...flags] = process.argv.slice(2);
// Paired campaigns use the same sampling code with the runtime in each
// selected worktree. Fixture and bundle loading both follow that checkout.
const api = await import(pathToFileURL(resolve('packages/node/index.mjs')).href);
const backend = api.angleBackendForRoute(route);
const paced = flags.includes('--node-timer');
const pacing = paced ? 'raf' : 'unpaced';
const pace = paced ? createNodeTimerPacer() : undefined;
const allowImplicitGradientDrawRuns = backend === null &&
  (flags.includes('--allow-implicit-gradient-runs') || process.env.REFRAL_ALLOW_IMPLICIT_GRADIENT_RUNS === '1');
const warmup = Number(w), samples = Number(n);
const audit = mode === 'audit';
const input = source(scene);
const { rawWidth, rawHeight } = input;
mkdirSync(dirname(stem), { recursive: true });
if (input.three) {
  const { runNodeThree } = await import('./three-cell.mjs');
  await runNodeThree(scene, input, route, backend, policy, mode, stem, warmup, samples, allowImplicitGradientDrawRuns, { api, pace, pacing });
} else await runExternal();

async function runExternal() {
const rust = backend === null;
const addonPath = process.env.REFRAL_NODE_TEST_ADDON;
const factory = rust ? await api.prepareNodeContextFactory({ runPolicy: policy, allowImplicitGradientDrawRuns,
  audit, autoFlush: false, addonPath }) : null;
const started = performance.now();
const url = new URL(`http://refral.local/upstream/${input.file}${input.query}`);
const assets = {};
function loadResource(src) {
  const path = assetPath(src, url);
  const bytes = sourceAsset(path, input.repo);
  assets[path] ??= hash(bytes);
  return bytes;
}

let gl, hooks, angle, cube;
let contextFailure, imageFailure;
let attributes;
const win = new EventTarget();
const Image = input.indexed ? api.makeNodeImageClass(url, loadResource) : undefined;
const images = [];
const document = new FixtureDocument({ url, width, height, Image, window: globalThis, loadResource,
  observeImage: input.cubemap ? image => images.push(image) : undefined,
  reportImageError(image, event) { imageFailure ??= new Error(`Could not load ${image.src}`, { cause: event.error }); },
  runScript: (code, filename) => runInThisContext(code, { filename }),
  acquireContext(canvas, requested) {
    assert.equal(canvas.id, input.canvasId, 'Unexpected fixture GL context');
    assert(!gl, 'Fixture acquired more than one GL context');
    try {
      if (rust) {
        gl = factory(canvas, requested);
        if (input.cubemap && audit) cube = installCubeAudit(gl);
        return gl;
      }
      attributes = { alpha: requested.alpha ?? true, depth: requested.depth ?? true, antialias: false,
        stencil: false, preserveDrawingBuffer: requested.preserveDrawingBuffer ?? false };
      angle = api.createAngleContext(canvas.width, canvas.height, { backend, audit, ...attributes });
      Object.assign(angle, api.GL);
      if (input.indexed) api.adaptAngleTextureUploads(angle);
      for (const key of ['width', 'height']) {
        const name = key === 'width' ? 'drawingBufferWidth' : 'drawingBufferHeight';
        if (!(name in angle)) Object.defineProperty(angle, name, { get: () => canvas[key] });
      }
      if (!('canvas' in angle)) Object.defineProperty(angle, 'canvas', { value: canvas });
      if (input.cubemap && audit) cube = installCubeAudit(angle);
      return (gl = angle);
    } catch (error) {
      contextFailure = error; // TDL's context negotiation catches the exception.
      throw error;
    }
  },
});

globalThis.window = globalThis;
globalThis.self = globalThis;
globalThis.location = url;
globalThis.document = document;
globalThis.getComputedStyle = fixtureComputedStyle;
globalThis.addEventListener = win.addEventListener.bind(win);
globalThis.removeEventListener = win.removeEventListener.bind(win);
globalThis.dispatchEvent = win.dispatchEvent.bind(win);
globalThis.devicePixelRatio = 1;
globalThis.innerWidth = width;
globalThis.innerHeight = height;
globalThis.Image = Image;
globalThis.HTMLImageElement = Image;
globalThis.XMLHttpRequest = fixtureXMLHttpRequest(loadResource);
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
  userAgent: 'Mozilla/5.0 (Macintosh; Apple Silicon Mac OS X) AppleWebKit/537.36 Chrome/158.0.8127.108 Safari/537.36',
  platform: 'MacIntel', language: 'en-US',
} });
const callbacks = new Map();
let tick = 0, sequence = 0, seed = initialSeed;
const frameTime = () => epoch + tick * tickDuration;
const OriginalDate = Date;
globalThis.Date = class extends OriginalDate {
  constructor(...args) { super(...(args.length ? args : [frameTime()])); }
  static now() { return frameTime(); }
};
Math.random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};
globalThis.requestAnimationFrame = callback => { callbacks.set(++sequence, callback); return sequence; };
globalThis.cancelAnimationFrame = id => callbacks.delete(id);

function frame() {
  const scheduled = [...callbacks.values()];
  if (!scheduled.length) throw new Error(`${scene} stopped at tick ${tick}`);
  callbacks.clear();
  ++tick;
  const timestamp = frameTime();
  for (const callback of scheduled) callback(timestamp);
  gl.flush();
}
function statistics() { return hooks ? { ...hooks.stats } : { logical_draws: angle.drawCount(), ...angle.memory() }; }
function actualRaw() {
  if (!rust) return angle.read(0, 0, rawWidth, rawHeight);
  const raw = new Uint8Array(rawWidth * rawHeight * 4);
  gl.readPixels(0, 0, rawWidth, rawHeight, api.GL.RGBA, api.GL.UNSIGNED_BYTE, raw);
  return raw;
}
function png(path, pixels, w, h) {
  writeFileSync(path, PNG.sync.write({ width: w, height: h, data: Buffer.from(pixels) }));
}
function aquariumReadiness() {
  const scenes = Object.values(globalThis.g_scenes ?? {});
  const readyScenes = scenes.filter(scene => scene.loaded && !scene.bad).length;
  const badScenes = scenes.filter(scene => scene.bad).map(scene => scene.url);
  const loadingImages = gl?.tdl?.textures?.loadingImages?.length ?? 0;
  return { scenes: scenes.length, readyScenes, badScenes, loadingImages,
    groups: Object.keys(globalThis.g_sceneGroups ?? {}).length,
    fish: globalThis.g_numFish?.[globalThis.g?.globals.fishSetting],
    depthTextureExtension: Boolean(gl?.tdl?.depthTexture) };
}
async function ready() {
  const started = performance.now();
  while (performance.now() - started < 45_000) {
    if (contextFailure) throw contextFailure;
    if (imageFailure) throw imageFailure;
    if (gl && callbacks.size > 0) {
      if (input.cubemap) {
        const state = cubeReadiness(gl, globalThis);
        const decoded = Object.fromEntries(images.filter(image => image.complete && image.naturalWidth > 0)
          .map(image => [assetPath(image.currentSrc, url), [image.naturalWidth, image.naturalHeight]]));
        if (state.size === faceSize && !state.loadingImages && lobbyImages.every(path => assets[path] && decoded[path]))
          return { ...state, decoded };
      } else if (!input.aquarium) {
        assert.equal(globalThis.b.complexity(), input.draws);
        return null;
      } else {
        const state = aquariumReadiness();
        if (state.badScenes.length) throw new Error(`Failed ${scene} assets: ${state.badScenes.join(', ')}`);
        if (state.scenes === 28 && state.readyScenes === 28 && state.loadingImages === 0 && state.groups > 0)
          return state;
      }
    }
    await delay(5);
  }
  throw new Error(`Timed out loading ${scene}: ${JSON.stringify(input.cubemap ? cubeReadiness(gl, globalThis) : aquariumReadiness())}`);
}

let wroteReceipt = false;
let startupGlError = 0;
try {
  document.parse(input.html);
  document.readyState = 'interactive';
  document.dispatchEvent(new Event('DOMContentLoaded'));
  win.dispatchEvent(new Event('DOMContentLoaded'));
  const setup = await ready();
  if (input.aquarium) assert.equal(setup.fish, input.fish);
  document.readyState = 'complete';
  win.dispatchEvent(new Event('load'));
  hooks = rust ? api.getNodeTestingHooks(gl) : null;
  assert.deepEqual([gl.drawingBufferWidth, gl.drawingBufferHeight], [rawWidth, rawHeight]);
  startupGlError = gl.getError();
  if (!input.cubemap) assert.equal(startupGlError, 0);
  gl.flush();
  gl.finish();
  const startup = audit ? statistics() : null;
  const readyMs = performance.now() - started;

  const cpu = [], completed = [];
  let timedStart, timedEnd;
  for (let f = 0; f < warmup + samples; f++) {
    if (pace) await pace();
    const start = performance.now();
    frame();
    const flushed = performance.now();
    gl.finish();
    const done = performance.now();
    if (!audit && f >= warmup) {
      timedStart ??= start;
      timedEnd = done;
      cpu.push(flushed - start);
      completed.push(done - start);
    }
  }
  const timerStart = performance.now();
  let timerNext;
  do { timerNext = performance.now(); } while (timerNext === timerStart);
  const result = {
    timerStep: timerNext - timerStart, scene, route: `node-${route}`, policy, allowImplicitGradientDrawRuns, mode,
    revision: input.revision, assets, html: hash(input.html), setup, startup, readyMs,
    node: process.version, v8: process.versions.v8, nodeAbi: process.versions.modules,
    adapter: hooks?.environment.adapter ?? angle.renderer(), warmup, samples, cpu, completed,
    pacingSource: paced ? 'node-timer-60hz' : 'node-loop',
    dimensions: [rawWidth, rawHeight], attributes: gl.getContextAttributes?.() ?? attributes,
    ...frameTiming(pacing, timedStart === undefined ? null : timedEnd - timedStart, completed),
  };
  if (mode === 'profile') {
    const { profileNodeFrames } = await import('./profile-loop.mjs');
    result.profile = profileNodeFrames(stem, frame, () => gl.finish());
  }
  let variedPixels = false;
  if (audit) {
    if (pace) await pace();
    const before = statistics();
    let setters = 0;
    const ranges = [];
    const method = input.indexed ? 'drawElements' : 'drawArrays';
    const submit = gl[method];
    const setter = gl.uniform1f;
    gl[method] = function(...args) {
      ranges.push(args);
      cube?.draw();
      return submit.apply(this, args);
    };
    gl.uniform1f = function(location, value) {
      setters++;
      return setter.call(this, location, value);
    };
    cube?.beginFrame();
    frame();
    const afterFlush = statistics();
    gl.finish();
    const afterFence = statistics();
    const raw = actualRaw();
    variedPixels = new Set(raw).size > 20;
    const topLeft = rust ? (await hooks.capture()).data : api.flipRows(raw, rawWidth, rawHeight);
    const presented = presentCanvas(topLeft, rawWidth, rawHeight);
    const stats = Object.fromEntries(Object.keys(afterFlush).map(k => [k, afterFlush[k] - before[k]]));
    if (!input.indexed) {
      assert.equal(setters, input.setters);
      assert.equal(new Set(ranges.map(range => range.join('/'))).size, input.draws === 256 ? 256 : 1);
      assert.deepEqual(presented, api.flipRows(raw, width, height));
    }
    Object.assign(result, { before, afterFlush, afterFence, stats, setters, ranges, tick, randomState: seed,
      presentation: input.indexed ? 'opaque headless canvas, pixel-center bilinear CSS sizing, without DOM overlays' : 'offscreen canvas, top-left',
      rgba: { raw: hash(raw), presented: hash(presented) } });
    png(stem + '-raw.png', raw, rawWidth, rawHeight);
    png(stem + '-presented.png', presented, width, height);
    result.glError = gl.getError();
    if (cube) {
      result.cubeWork = cube.work();
      result.cubeFaces = cube.readFaces().map(({ data, ...face }) => {
        png(`${stem}-face-${face.name}.png`, data, faceSize, faceSize);
        return { ...face, ...describeFace(data), sha256: hash(data) };
      });
    }
    if (input.indexed && !result.glError && !(rust ? hooks.errors : angle.diagnostics()).length) assertOpaqueRgba(raw);
  }
  result.glError ??= gl.getError();
  result.startupGlError = startupGlError;
  result.errors = rust ? hooks.errors : angle.diagnostics();
  if (angle) {
    result.angle = angle.environment();
    result.extensions = angle.getSupportedExtensions();
  }
  writeFileSync(stem + '.json', JSON.stringify(result, null, 2) + '\n');
  wroteReceipt = true;
  assert.equal(result.startupGlError, 0);
  assert.equal(result.glError, 0);
  assert.equal(result.errors.length, 0, `Backend diagnostics (${result.errors.length}), first: ${result.errors[0]}`);
  if (audit) {
    assert.equal(result.stats.logical_draws, input.draws);
    assert.equal(result.ranges.length, input.draws);
    assert(variedPixels, 'Blank or unexpectedly uniform scene');
  }
  console.log(scene, result.route, policy, mode, result.rgba?.raw ?? `${samples} samples`, result.stats ?? '');
} catch (error) {
  if (!wroteReceipt) {
    let glError;
    try { glError = gl?.getError(); } catch { /* Preserve the original failure. */ }
    writeFileSync(stem + '.json', JSON.stringify({ scene, route, policy, mode, revision: input.revision,
      assets, startupGlError, glError, errors: hooks?.errors ?? angle?.diagnostics() ?? [],
      angle: angle?.environment(), extensions: angle?.getSupportedExtensions(),
      cubeWork: cube?.work(), executionFailure: String(error) }, null, 2) + '\n');
  }
  throw error;
} finally {
  if (factory) await factory.dispose();
  else angle?.dispose();
}
}
