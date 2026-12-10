import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, extname } from 'node:path';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { PNG } from 'pngjs';
import { describeFace, faceSize } from './cubemap-audit.mjs';
import { assertOpaqueRgba, assetPath, epoch, hash, height, seed, source, sourceAsset, tickDuration, width } from './fixture.mjs';

import { parseBrowserPacing } from './src/pacing.ts';

const [scene, route, mode, stem, w, n, ...flags] = process.argv.slice(2);
const warmup = Number(w), samples = Number(n);
const audit = mode === 'audit';
const { pacing, explicit } = parseBrowserPacing(flags, process.env.REFRAL_BROWSER_PACING);
const combinedUniforms = process.env.REFRAL_BROWSER_COMBINED_UNIFORMS === '1';
const chunkDrawSetting = process.env.REFRAL_BROWSER_CHUNK_DRAWS;
const chunkDrawThreshold = chunkDrawSetting === undefined ? undefined : chunkDrawSetting === 'off' ? Infinity : Number(chunkDrawSetting);
assert(chunkDrawThreshold === undefined || chunkDrawSetting === 'off' ||
  (Number.isSafeInteger(chunkDrawThreshold) && chunkDrawThreshold > 0), 'Expected off or a positive chunk draw threshold');
const runPolicy = process.env.REFRAL_BROWSER_RUN_POLICY ?? 'auto';
const input = source(scene);
const core = route === 'chrome-webgl' ? 'native' : route === 'chrome-refral-js' ? 'js' : 'rust';
const allowImplicitGradientDrawRuns = core !== 'native' &&
  (flags.includes('--allow-implicit-gradient-runs') || process.env.REFRAL_ALLOW_IMPLICIT_GRADIENT_RUNS === '1');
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
  assert.equal(version, '158.0.8127.108', 'Task 177 requires a fresh exact Chrome reference');
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  if (audit && core !== 'native') await page.addInitScript(() => {
    // Installed only for off-clock samples. Track swapchain views apart from
    // sampled/attachment views and keep indexed and nonindexed draws separate.
    const uniformLayouts = new WeakSet(), uniformGroups = new WeakSet(), storageLayouts = new WeakSet();
    const counts = window.uniformBindAudit = { slot0: 0, slot3: 0 };
    const ipc = window.webGpuIpc = {
      createTexture: 0, createView: 0, createCubeView: 0, swapchainView: 0, createBindGroup: 0,
      createStorageBindGroup: 0, writeBuffer: 0, submit: 0, beginRenderPass: 0, setViewport: 0, setScissorRect: 0,
      setBlendConstant: 0, draw: 0, drawIndexed: 0, clearLoadColor: 0, clearLoadDepth: 0,
      clearLoadStencil: 0, onSubmittedWorkDone: 0, copyTextureToTexture: 0,
    };
    function wrap(prototype, method, audit) {
      const original = prototype[method];
      prototype[method] = function(...args) {
        const result = original.apply(this, args);
        audit(this, args, result);
        return result;
      };
    }
    function count(prototype, ...methods) {
      for (const method of methods) wrap(prototype, method, () => ipc[method]++);
    }
    const swapchain = new WeakSet();
    wrap(GPUCanvasContext.prototype, 'getCurrentTexture', (_context, _args, texture) => swapchain.add(texture));
    wrap(GPUTexture.prototype, 'createView', (texture, [descriptor]) => {
      ipc.createView++;
      if (descriptor?.dimension === 'cube') ipc.createCubeView++;
      if (swapchain.has(texture)) ipc.swapchainView++;
    });
    wrap(GPUDevice.prototype, 'createBindGroupLayout', (_device, [descriptor], layout) => {
      const entries = Array.from(descriptor.entries);
      if (entries.some(entry => entry.binding === 0 && entry.visibility === GPUShaderStage.VERTEX)) uniformLayouts.add(layout);
      if (entries.some(entry => entry.buffer?.type === 'read-only-storage')) storageLayouts.add(layout);
    });
    wrap(GPUDevice.prototype, 'createBindGroup', (_device, [descriptor], group) => {
      ipc.createBindGroup++;
      if (uniformLayouts.has(descriptor.layout)) uniformGroups.add(group);
      if (storageLayouts.has(descriptor.layout)) ipc.createStorageBindGroup++;
    });
    wrap(GPUCommandEncoder.prototype, 'beginRenderPass', (_encoder, [descriptor]) => {
      ipc.beginRenderPass++;
      for (const attachment of descriptor.colorAttachments) if (attachment?.loadOp === 'clear') ipc.clearLoadColor++;
      if (descriptor.depthStencilAttachment?.depthLoadOp === 'clear') ipc.clearLoadDepth++;
      if (descriptor.depthStencilAttachment?.stencilLoadOp === 'clear') ipc.clearLoadStencil++;
    });
    wrap(GPURenderPassEncoder.prototype, 'setBindGroup', (_encoder, [slot, group]) => {
      if (slot === 0 && uniformGroups.has(group)) counts.slot0++;
      if (slot === 3) counts.slot3++;
    });
    count(GPUDevice.prototype, 'createTexture');
    count(GPUCommandEncoder.prototype, 'copyTextureToTexture');
    count(GPUQueue.prototype, 'writeBuffer', 'submit', 'onSubmittedWorkDone');
    count(GPURenderPassEncoder.prototype, 'setViewport', 'setScissorRect', 'setBlendConstant', 'draw', 'drawIndexed');
  });
  if (input.three) {
    const { runChromeThree } = await import('./three-chrome.mjs');
    await runChromeThree(page, origin, version, scene, core, mode, stem, warmup, samples, input,
      combinedUniforms, runPolicy, allowImplicitGradientDrawRuns, pacing, explicit, chunkDrawThreshold);
  } else await runExternal(page, version);
} finally {
  await browser?.close();
  await server.close();
}

async function runExternal(page, version) {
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
  await page.evaluate(async ({ core, input, seed, epoch, tickDuration, audit, combinedUniforms, runPolicy,
    allowImplicitGradientDrawRuns, pacing, explicit, chunkDrawThreshold }) => {
    const { createBrowserPacer, frameTiming } = await import('/packages/node/src/pacing.ts');
    const api = await import('/packages/webgl/src/index.ts');
    const cubeProbe = input.cubemap ? await import('/packages/node/cubemap-audit.mjs') : null;
    const prepare = api.prepareWebGLOnWebGPU ?? api.prepareContextFactory;
    const factory = core === 'native' ? null : await prepare({ core, runPolicy, allowImplicitGradientDrawRuns });
    // Also support ordinary diagnostics on historical builds without runPolicy.
    const testing = combinedUniforms || runPolicy === 'ordinary'
      ? (await import('/packages/browser-host/src/draw-runs.ts')).drawRunTesting : null;
    const chunkTesting = core !== 'native' && chunkDrawThreshold !== undefined
      ? (await import('/packages/browser-host/src/draw-runs.ts')).chunkDrawTesting : null;
    const original = HTMLCanvasElement.prototype.getContext;
    const contexts = new Map();
    let cube;
    HTMLCanvasElement.prototype.getContext = function(kind, attributes) {
      if (kind === 'webgl2') return null;
      if (kind !== 'webgl' && kind !== 'experimental-webgl') return original.call(this, kind, attributes);
      if (!contexts.has(this)) {
        const requested = { ...attributes, antialias: false };
        testing?.set(this, { combinedUniforms, mode: runPolicy === 'ordinary' ? 'ordinary' : undefined });
        chunkTesting?.set(this, chunkDrawThreshold);
        const gl = factory ? factory(this, requested) : original.call(this, kind, requested);
        contexts.set(this, gl);
        if (gl && audit && cubeProbe) cube = cubeProbe.installCubeAudit(gl);
      }
      return contexts.get(this);
    };
    const pace = createBrowserPacer(pacing, window.requestAnimationFrame.bind(window));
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
    window.nativeScene = {
      ready() {
        if (contexts.size !== 1 || !callbacks.size) return false;
        const gl = contexts.values().next().value;
        if (cubeProbe) {
          const state = cubeProbe.cubeReadiness(gl, window);
          return state.size === cubeProbe.faceSize && state.lobbyUrls.length === 6 && state.loadingImages === 0;
        }
        if (!input.aquarium) return Boolean(window.b);
        const s = aquariumReadiness(gl);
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
        const statistics = () => {
          if (!hooks) return {};
          const batch = hooks.rustCommandBatchStats?.();
          return { ...hooks.stats, batchDrains: batch?.batches ?? 0, batchInputBytes: batch?.inputBytes ?? 0,
            batchOutputBytes: batch?.outputBytes ?? 0, auditSlot0: window.uniformBindAudit.slot0,
            auditSlot3: window.uniformBindAudit.slot3, ...window.webGpuIpc };
        };
        const startup = audit ? { ...hooks?.stats } : null;
        const beforeWarmup = audit ? statistics() : undefined;
        const cpu = [], completed = [];
        let timedStart, timedEnd;
        for (let f = 0; f < warmup + samples; f++) {
          await pace();
          const start = performance.now();
          frame();
          const flushed = performance.now();
          await complete();
          const done = performance.now();
          if (!audit && f >= warmup) {
            timedStart ??= start;
            timedEnd = done;
            cpu.push(flushed - start);
            completed.push(done - start);
          }
        }
        const result = { cpu, completed, ...frameTiming(pacing, timedStart === undefined ? null : timedEnd - timedStart, completed),
          width: gl.drawingBufferWidth, height: gl.drawingBufferHeight,
          attributes: gl.getContextAttributes(), setup: cubeProbe ? cubeProbe.cubeReadiness(gl, window) :
            input.aquarium ? aquariumReadiness(gl) : null, startup };
        if (audit) {
          const afterWarmup = statistics();
          if (explicit) await pace();
          const before = statistics();
          let setters = 0;
          const ranges = [];
          const method = input.indexed ? 'drawElements' : 'drawArrays';
          const otherMethod = input.indexed ? 'drawArrays' : 'drawElements';
          let extraDraws = 0;
          const other = gl[otherMethod];
          gl[otherMethod] = function(...args) { extraDraws++; return other.apply(this, args); };
          const draw = gl[method], uniform = gl.uniform1f;
          gl[method] = function(...args) { ranges.push(args); cube?.draw(); return draw.apply(this, args); };
          gl.uniform1f = function(location, value) { setters++; return uniform.call(this, location, value); };
          cube?.beginFrame();
          frame();
          const afterFlush = statistics();
          const raw = new Uint8Array(result.width * result.height * 4);
          gl.readPixels(0, 0, result.width, result.height, gl.RGBA, gl.UNSIGNED_BYTE, raw);
          await complete();
          Object.assign(result, { beforeWarmup, afterWarmup, before, afterFlush, afterFence: statistics(), setters, ranges, draws: ranges.length, extraDraws,
            tick, randomState: seed, raw: raw.toBase64() });
          result.glError = gl.getError();
          if (cube) {
            result.cubeWork = cube.work();
            result.cubeFaces = cube.readFaces().map(({ data, ...face }) => ({ ...face, raw: data.toBase64() }));
          }
        }
        const debug = !hooks && gl.getExtension('WEBGL_debug_renderer_info');
        const start = performance.now();
        let next;
        do { next = performance.now(); } while (next === start);
        return { ...result, timerStep: next - start, glError: result.glError ?? gl.getError(), errors: hooks?.errors ?? [],
          adapter: hooks?.environment.adapter ?? gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) };
      },
    };
  }, { core, input: { canvasId: input.canvasId, aquarium: input.aquarium, cubemap: input.cubemap,
    indexed: input.indexed }, seed, epoch, tickDuration, audit, combinedUniforms, runPolicy,
    allowImplicitGradientDrawRuns, pacing, explicit, chunkDrawThreshold });
  await page.evaluate(html => { document.open(); document.write(html); document.close(); }, input.html);
  await page.waitForFunction(() => window.nativeScene.ready(), undefined, { polling: 50, timeout: 45000 });
  await page.waitForLoadState('networkidle');
  const result = await page.evaluate(([w, n, a]) => window.nativeScene.run(w, n, a), [warmup, samples, audit]);
  Object.assign(result, { scene, route, mode, runPolicy, allowImplicitGradientDrawRuns, version, revision: input.revision, warmup, samples,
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
    if (input.indexed) {
      assertOpaqueRgba(raw);
      // Record an additional canvas-only screenshot without changing any scene
      // clocks or rendering inputs. Preserve the unmodified capture above.
      await page.addStyleTag({ content: input.cubemap ? '#info, #fpsContainer { visibility: hidden !important }' :
        '#info, .fpsContainer, #uiContainer, #msgContainer { visibility: hidden !important }' });
      const canvasOnly = PNG.sync.read(await canvas.screenshot({ path: stem + '-canvas-only.png' }));
      result.rgba.canvasOnly = hash(canvasOnly.data);
      if (input.cubemap) {
        const pixel = (27 * width + 35) * 4;
        result.chromeAlternateProbe = { x: 35, y: 27, presented: [...image.data.subarray(pixel, pixel + 4)],
          canvasOnly: [...canvasOnly.data.subarray(pixel, pixel + 4)] };
      }
    }
    assert.equal(result.ranges.length, input.draws);
    assert.equal(result.extraDraws, 0);
    if (!input.indexed) assert.equal(result.setters, input.setters);
    if (result.cubeFaces) {
      result.cubeFaces = await Promise.all(result.cubeFaces.map(async ({ raw, ...face }) => {
        const data = Buffer.from(raw, 'base64');
        await writeFile(`${stem}-face-${face.name}.png`, PNG.sync.write({ width: faceSize, height: faceSize, data }));
        return { ...face, ...describeFace(data), sha256: hash(data) };
      }));
    }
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
}
