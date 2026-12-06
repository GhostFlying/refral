import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, extname } from 'node:path';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { PNG } from 'pngjs';
import { assertOpaqueRgba, assetPath, epoch, hash, height, seed, source, sourceAsset, tickDuration, width } from './fixture.mjs';

const [scene, route, mode, stem, w, n] = process.argv.slice(2);
const warmup = Number(w), samples = Number(n);
const audit = mode === 'audit';
const input = source(scene);
const core = route === 'chrome-webgl' ? 'native' : route === 'chrome-refral-js' ? 'js' : 'rust';
assert(['chrome-webgl', 'chrome-refral-js', 'chrome-refral-rust-wasm'].includes(route));
await mkdir(dirname(stem), { recursive: true });
process.env.REFRAL_TEST = '1';
process.env.REFRAL_BENCHMARK = '1';
const server = await createServer({ server: { host: '127.0.0.1', port: 0, strictPort: true } });
await server.listen();
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const url = new URL(`${origin}/upstream/${input.file}${input.query}`);
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const version = browser.version();
  assert.equal(version, '158.0.8127.108', 'Task 176 requires a fresh exact Chrome reference');
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  const errors = [], messages = [], assets = {};
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => {
    if (messages.length < 80) messages.push(`${message.type()}: ${message.text()}`);
  });
  await page.route('**/*', async request => {
    const u = new URL(request.request().url());
    if (u.origin !== origin) return request.abort();
    if (!u.pathname.startsWith('/upstream/')) return request.continue();
    if (request.request().isNavigationRequest()) return request.fulfill({
      contentType: 'text/html', body: '<!doctype html>',
      headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
    });
    try {
      const path = assetPath(u, url);
      const body = sourceAsset(path, input.repo);
      assets[path] = hash(body);
      const contentType = { '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png',
        '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' }[extname(path)];
      assert(contentType);
      await request.fulfill({ body, contentType });
    } catch (error) {
      errors.push(String(error));
      await request.fulfill({ status: 404, body: '' });
    }
  });
  await page.goto(url.href);
  await page.evaluate(async ({ core, input, seed, epoch, tickDuration }) => {
    const api = await import('/packages/webgl/src/index.ts');
    const factory = core === 'native' ? null : await api.prepareContextFactory({ core });
    const original = HTMLCanvasElement.prototype.getContext;
    const contexts = new Map();
    HTMLCanvasElement.prototype.getContext = function(kind, attributes) {
      if (kind === 'webgl2') return null;
      if (kind !== 'webgl' && kind !== 'experimental-webgl') return original.call(this, kind, attributes);
      if (!contexts.has(this)) {
        const requested = { ...attributes, antialias: false };
        contexts.set(this, factory ? factory(this, requested) : original.call(this, kind, requested));
      }
      return contexts.get(this);
    };
    const raf = window.requestAnimationFrame.bind(window);
    const callbacks = new Map();
    let tick = 0, sequence = 0;
    const frameTime = () => epoch + tick * tickDuration;
    const OriginalDate = Date;
    window.Date = class extends OriginalDate {
      constructor(...args) { super(...(args.length ? args : [frameTime()])); }
      static now() { return frameTime(); }
    };
    Math.random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    window.requestAnimationFrame = callback => { callbacks.set(++sequence, callback); return sequence; };
    window.cancelAnimationFrame = id => callbacks.delete(id);

    function aquariumReadiness(gl) {
      const scenes = Object.values(window.g_scenes ?? {});
      return { scenes: scenes.length, readyScenes: scenes.filter(scene => scene.loaded && !scene.bad).length,
        badScenes: scenes.filter(scene => scene.bad).map(scene => scene.url),
        loadingImages: gl?.tdl?.textures?.loadingImages?.length ?? 0,
        groups: Object.keys(window.g_sceneGroups ?? {}).length, fish: window.g_numFish?.[window.g?.globals.fishSetting],
        depthTextureExtension: Boolean(gl?.tdl?.depthTexture) };
    }
    window.nativeTask176 = {
      ready() {
        if (contexts.size !== 1 || !callbacks.size) return false;
        if (!input.aquarium) return Boolean(window.b);
        const s = aquariumReadiness(contexts.values().next().value);
        if (s.badScenes.length) throw new Error(`Failed assets: ${s.badScenes.join(', ')}`);
        return s.scenes === 28 && s.readyScenes === 28 && !s.loadingImages && s.groups > 0;
      },
      async run(warmup, samples, audit) {
        const gl = contexts.get(document.getElementById(input.canvasId));
        if (!gl) throw new Error('Missing real Chrome context.');
        const hooks = factory ? api.getTestingHooks(gl) : null;
        if (hooks && hooks.core !== core) throw new Error('Wrong Chrome core.');
        const complete = hooks ? () => hooks.device.queue.onSubmittedWorkDone() : () => gl.finish();
        const frame = () => {
          const scheduled = [...callbacks.values()];
          callbacks.clear();
          ++tick;
          const t = frameTime();
          for (const f of scheduled) f(t);
          gl.flush();
        };
        gl.flush();
        await complete();
        const startup = audit ? { ...hooks?.stats } : null;
        const cpu = [], completed = [];
        for (let f = 0; f < warmup + samples; f++) {
          await new Promise(resolve => raf(resolve));
          const start = performance.now();
          frame();
          const flushed = performance.now();
          await complete();
          const done = performance.now();
          if (!audit && f >= warmup) { cpu.push(flushed - start); completed.push(done - start); }
        }
        const result = { cpu, completed, width: gl.drawingBufferWidth, height: gl.drawingBufferHeight,
          attributes: gl.getContextAttributes(), setup: input.aquarium ? aquariumReadiness(gl) : null, startup };
        if (audit) {
          const before = { ...hooks?.stats };
          let setters = 0;
          const ranges = [];
          const method = input.aquarium ? 'drawElements' : 'drawArrays';
          const otherMethod = input.aquarium ? 'drawArrays' : 'drawElements';
          let extraDraws = 0;
          const other = gl[otherMethod];
          gl[otherMethod] = function(...args) { extraDraws++; return other.apply(this, args); };
          const draw = gl[method], uniform = gl.uniform1f;
          gl[method] = function(...args) { ranges.push(args); return draw.apply(this, args); };
          gl.uniform1f = function(location, value) { setters++; return uniform.call(this, location, value); };
          frame();
          const afterFlush = { ...hooks?.stats };
          const raw = new Uint8Array(result.width * result.height * 4);
          gl.readPixels(0, 0, result.width, result.height, gl.RGBA, gl.UNSIGNED_BYTE, raw);
          await complete();
          Object.assign(result, { before, afterFlush, afterFence: { ...hooks?.stats }, setters, ranges, draws: ranges.length, extraDraws,
            tick, randomState: seed, raw: raw.toBase64() });
        }
        const debug = !hooks && gl.getExtension('WEBGL_debug_renderer_info');
        const start = performance.now();
        let next;
        do { next = performance.now(); } while (next === start);
        return { ...result, timerStep: next - start, glError: gl.getError(), errors: hooks?.errors ?? [],
          adapter: hooks?.environment.adapter ?? gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) };
      },
    };
  }, { core, input: { canvasId: input.canvasId, aquarium: input.aquarium }, seed, epoch, tickDuration });
  await page.evaluate(html => { document.open(); document.write(html); document.close(); }, input.html);
  await page.waitForFunction(() => window.nativeTask176.ready(), undefined, { polling: 50, timeout: 45000 });
  await page.waitForLoadState('networkidle');
  const result = await page.evaluate(([w, n, a]) => window.nativeTask176.run(w, n, a), [warmup, samples, audit]);
  Object.assign(result, { scene, route, mode, version, revision: input.revision, warmup, samples,
    html: hash(input.html), assets, messages, pageErrors: errors });
  const { rawWidth, rawHeight } = input;
  if (audit) {
    const raw = Buffer.from(result.raw, 'base64');
    delete result.raw;
    const canvas = page.locator(`canvas#${input.canvasId}`);
    const presented = await canvas.screenshot({ path: stem + '-presented.png' });
    const image = PNG.sync.read(presented);
    assert.deepEqual([image.width, image.height], [width, height]);
    await writeFile(stem + '-raw.png', PNG.sync.write({ width: rawWidth, height: rawHeight, data: raw }));
    result.rgba = { raw: hash(raw), presented: hash(image.data) };
    result.presentation = 'Chrome compositor canvas screenshot, including page overlays';
    if (input.aquarium) {
      assertOpaqueRgba(raw);
      // Record an additional canvas-only screenshot without changing any scene
      // clocks or rendering inputs. Preserve the unmodified capture above.
      await page.addStyleTag({ content: '#info, .fpsContainer, #uiContainer, #msgContainer { visibility: hidden !important }' });
      const canvasOnly = PNG.sync.read(await canvas.screenshot({ path: stem + '-canvas-only.png' }));
      result.rgba.canvasOnly = hash(canvasOnly.data);
    }
    assert.equal(result.ranges.length, input.draws);
    assert.equal(result.extraDraws, 0);
    if (!input.aquarium) assert.equal(result.setters, input.setters);
    assert(new Set(raw).size > 20, 'Blank or unexpectedly uniform Chrome raw scene');
  }
  await writeFile(stem + '.json', JSON.stringify(result, null, 2) + '\n');
  assert.deepEqual([result.width, result.height, result.glError], [rawWidth, rawHeight, 0]);
  if (input.aquarium) assert.equal(result.setup.fish, input.fish);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(errors, []);
  if (typeof result.adapter === 'string') assert.doesNotMatch(result.adapter, /swiftshader|llvmpipe|software rasterizer/i);
  else assert.equal(result.adapter.isFallbackAdapter, false);
  console.log(scene, route, mode, result.rgba ?? `${samples} samples`);
} finally {
  await browser?.close();
  await server.close();
}
