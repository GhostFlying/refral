import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { runInThisContext } from 'node:vm';
import { setTimeout as delay } from 'node:timers/promises';
import { PNG } from 'pngjs';
import * as api from './index.mjs';
import { FixtureDocument, fixtureComputedStyle, fixtureXMLHttpRequest } from './fixture-dom.mjs';
import { assertOpaqueRgba, assetPath, epoch, hash, height, presentCanvas, seed as initialSeed, source,
  sourceAsset, tickDuration, width } from './fixture.mjs';

const [scene, route, policy, mode, stem, w, n] = process.argv.slice(2);
const warmup = Number(w), samples = Number(n);
const audit = mode === 'audit';
const input = source(scene);
const { rawWidth, rawHeight } = input;
mkdirSync(dirname(stem), { recursive: true });
const rust = route === 'rust-dawn';
assert(rust || route === 'angle-dawn');
const factory = rust ? await api.prepareNodeContextFactory({ runPolicy: policy, audit, autoFlush: false }) : null;
const binding = rust ? null : createRequire(import.meta.url)(resolve('artifacts/node-dawn/angle.node'));
const started = performance.now();
const url = new URL(`http://refral.local/upstream/${input.file}${input.query}`);
const assets = {};
function loadResource(src) {
  const path = assetPath(src, url);
  const bytes = sourceAsset(path, input.repo);
  assets[path] ??= hash(bytes);
  return bytes;
}

let gl, hooks, angle;
let contextFailure, imageFailure;
let attributes;
const win = new EventTarget();
const Image = input.aquarium ? api.makeNodeImageClass(url, loadResource) : undefined;
const document = new FixtureDocument({ url, width, height, Image, window: globalThis, loadResource,
  reportImageError(image, event) { imageFailure ??= new Error(`Could not load ${image.src}`, { cause: event.error }); },
  runScript: (code, filename) => runInThisContext(code, { filename }),
  acquireContext(canvas, requested) {
    assert.equal(canvas.id, input.canvasId, 'Unexpected fixture GL context');
    assert(!gl, 'Fixture acquired more than one GL context');
    try {
      if (rust) return (gl = factory(canvas, requested));
      attributes = { alpha: requested.alpha ?? true, depth: requested.depth ?? true, antialias: false,
        stencil: false, preserveDrawingBuffer: requested.preserveDrawingBuffer ?? false };
      angle = binding.create(canvas.width, canvas.height, audit, attributes.alpha, attributes.depth);
      Object.assign(angle, api.GL);
      if (input.aquarium) api.adaptAngleTextureUploads(angle);
      for (const key of ['width', 'height']) {
        const name = key === 'width' ? 'drawingBufferWidth' : 'drawingBufferHeight';
        if (!(name in angle)) Object.defineProperty(angle, name, { get: () => canvas[key] });
      }
      if (!('canvas' in angle)) Object.defineProperty(angle, 'canvas', { value: canvas });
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
      if (!input.aquarium) {
        assert.equal(globalThis.b.complexity(), input.draws);
        return null;
      }
      const state = aquariumReadiness();
      if (state.badScenes.length) throw new Error(`Failed ${scene} assets: ${state.badScenes.join(', ')}`);
      if (state.scenes === 28 && state.readyScenes === 28 && state.loadingImages === 0 && state.groups > 0)
        return state;
    }
    await delay(5);
  }
  throw new Error(`Timed out loading ${scene}: ${JSON.stringify(aquariumReadiness())}`);
}

try {
  document.parse(input.html);
  document.readyState = 'interactive';
  document.dispatchEvent(new Event('DOMContentLoaded'));
  win.dispatchEvent(new Event('DOMContentLoaded'));
  const setup = await ready();
  if (setup) assert.equal(setup.fish, input.fish);
  document.readyState = 'complete';
  win.dispatchEvent(new Event('load'));
  hooks = rust ? api.getNodeTestingHooks(gl) : null;
  assert.deepEqual([gl.drawingBufferWidth, gl.drawingBufferHeight], [rawWidth, rawHeight]);
  assert.equal(gl.getError(), 0);
  gl.flush();
  gl.finish();
  const startup = audit ? statistics() : null;
  const readyMs = performance.now() - started;

  const cpu = [], completed = [];
  for (let f = 0; f < warmup + samples; f++) {
    const start = performance.now();
    frame();
    const flushed = performance.now();
    gl.finish();
    const done = performance.now();
    if (!audit && f >= warmup) { cpu.push(flushed - start); completed.push(done - start); }
  }
  const timerStart = performance.now();
  let timerNext;
  do { timerNext = performance.now(); } while (timerNext === timerStart);
  const result = {
    timerStep: timerNext - timerStart, scene, route: rust ? 'node-rust-dawn' : 'node-angle-dawn', policy, mode,
    revision: input.revision, assets, html: hash(input.html), setup, startup, readyMs,
    node: process.version, v8: process.versions.v8, nodeAbi: process.versions.modules,
    adapter: hooks?.environment.adapter ?? angle.renderer(), warmup, samples, cpu, completed,
    dimensions: [rawWidth, rawHeight], attributes: gl.getContextAttributes?.() ?? attributes,
  };
  if (audit) {
    const before = statistics();
    let setters = 0;
    const ranges = [];
    const method = input.aquarium ? 'drawElements' : 'drawArrays';
    const submit = gl[method];
    const setter = gl.uniform1f;
    gl[method] = function(...args) {
      ranges.push(args);
      return submit.apply(this, args);
    };
    gl.uniform1f = function(location, value) {
      setters++;
      return setter.call(this, location, value);
    };
    frame();
    const afterFlush = statistics();
    gl.finish();
    const afterFence = statistics();
    const raw = actualRaw();
    if (input.aquarium) assertOpaqueRgba(raw);
    const topLeft = rust ? (await hooks.capture()).data : api.flipRows(raw, rawWidth, rawHeight);
    const presented = presentCanvas(topLeft, rawWidth, rawHeight);
    const stats = Object.fromEntries(Object.keys(afterFlush).map(k => [k, afterFlush[k] - before[k]]));
    assert.equal(stats.logical_draws, input.draws);
    assert.equal(ranges.length, input.draws);
    if (!input.aquarium) {
      assert.equal(setters, input.setters);
      assert.equal(new Set(ranges.map(range => range.join('/'))).size, input.draws === 256 ? 256 : 1);
      assert.deepEqual(presented, api.flipRows(raw, width, height));
    }
    assert(new Set(raw).size > 20, 'Blank or unexpectedly uniform scene');
    Object.assign(result, { before, afterFlush, afterFence, stats, setters, ranges, tick, randomState: seed,
      presentation: input.aquarium ? 'opaque headless canvas, pixel-center bilinear CSS sizing, without DOM overlays' : 'offscreen canvas, top-left',
      rgba: { raw: hash(raw), presented: hash(presented) } });
    png(stem + '-raw.png', raw, rawWidth, rawHeight);
    png(stem + '-presented.png', presented, width, height);
  }
  result.glError = gl.getError();
  result.errors = rust ? hooks.errors : angle.diagnostics();
  writeFileSync(stem + '.json', JSON.stringify(result, null, 2) + '\n');
  assert.equal(result.glError, 0);
  assert.equal(result.errors.length, 0, `Backend diagnostics (${result.errors.length}), first: ${result.errors[0]}`);
  console.log(scene, result.route, policy, mode, result.rgba?.raw ?? `${samples} samples`, result.stats ?? '');
} finally {
  if (factory) await factory.dispose();
  else angle?.dispose();
}
