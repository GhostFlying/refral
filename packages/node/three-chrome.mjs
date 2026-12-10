import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { assertOpaqueRgba, hash, threePin } from './fixture.mjs';

export async function runChromeThree(page, origin, version, scene, core, mode, stem, warmup, samples, input,
  combinedUniforms = false, runPolicy = 'auto', allowImplicitGradientDrawRuns = false, pacing = 'raf', explicit = false,
  chunkDrawThreshold) {
  const { rawWidth: width, rawHeight: height } = input;
  const audit = mode === 'audit';
  const pageErrors = [], messages = [], assetResponses = new Map();
  page.on('pageerror', error => pageErrors.push(String(error)));
  page.on('console', message => {
    if (messages.length < 80) messages.push(`${message.type()}: ${message.text()}`);
  });
  page.on('response', response => {
    const path = new URL(response.url()).pathname;
    if (path.endsWith('/suzanne_buffergeometry.json')) assetResponses.set('suzanne', response);
    if (path.endsWith('/uv_grid_opengl.jpg')) assetResponses.set('grid', response);
  });
  await page.setViewportSize({ width, height });
  await page.goto(origin + '/tests/fixtures/runner.html');
  const result = await page.evaluate(async ({ scene, core, width, height, warmup, samples, audit, combinedUniforms,
    runPolicy, allowImplicitGradientDrawRuns, pacing, explicit, chunkDrawThreshold }) => {
    const { createFrozenThreeWork, createThreeRenderer, threeAttributes } = await import('/benchmarks/three-frozen.ts');
    const { createBrowserPacer } = await import('/packages/node/src/pacing.ts');
    const { sampleThree } = await import('/packages/node/three-sampling.mjs');
    const { createThreeContext } = await import('/examples/three-context.ts');
    const canvas = document.createElement('canvas');
    canvas.style.display = 'block';
    document.body.style.margin = '0';
    document.body.replaceChildren(canvas);
    if (combinedUniforms || runPolicy === 'ordinary') {
      const { drawRunTesting } = await import('/packages/browser-host/src/draw-runs.ts');
      drawRunTesting.set(canvas, { combinedUniforms, mode: runPolicy === 'ordinary' ? 'ordinary' : undefined });
    }
    if (core !== 'native' && chunkDrawThreshold !== undefined) {
      const { chunkDrawTesting } = await import('/packages/browser-host/src/draw-runs.ts');
      chunkDrawTesting.set(canvas, chunkDrawThreshold);
    }
    const started = performance.now();
    const { gl, hooks } = await createThreeContext(canvas, core, { width, height }, runPolicy, allowImplicitGradientDrawRuns);
    const renderer = createThreeRenderer(canvas, gl, threeAttributes, width, height);
    const work = await createFrozenThreeWork(scene, renderer);
    window.addEventListener('pagehide', () => {
      work.dispose();
      renderer.dispose();
      void hooks?.dispose();
    }, { once: true });
    const readyMs = performance.now() - started;
    const finish = () => hooks ? hooks.device.queue.onSubmittedWorkDone() : gl.finish();
    // Legacy Three audit callers did not pace warmup or the repeated pose.
    // The comparison campaign explicitly requests pacing in both audit lanes.
    const pace = audit && !explicit ? undefined : createBrowserPacer(pacing);
    const capture = () => {
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return pixels.toBase64();
    };
    const receipt = await sampleThree(gl, renderer, work, warmup, samples, audit,
      () => {
          if (!hooks) return {};
          const batch = hooks.rustCommandBatchStats?.();
          return { ...hooks.stats, batchDrains: batch?.batches ?? 0, batchInputBytes: batch?.inputBytes ?? 0,
            batchOutputBytes: batch?.outputBytes ?? 0, auditSlot0: window.uniformBindAudit.slot0,
            auditSlot3: window.uniformBindAudit.slot3, ...window.webGpuIpc };
        }, finish, { pacing, pace, capture, paceAuditFrame: explicit });
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return { ...receipt, selectedCore: hooks?.core ?? 'native', readyMs, glError: gl.getError(),
      adapter: hooks?.environment.adapter ?? gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER),
      extensions: gl.getSupportedExtensions(), attributes: gl.getContextAttributes(), errors: hooks?.errors.slice() ?? [] };
  }, { scene, core, width, height, warmup, samples, audit, combinedUniforms, runPolicy, allowImplicitGradientDrawRuns,
    pacing, explicit, chunkDrawThreshold });
  assert.equal(result.selectedCore, core);
  const assets = Object.fromEntries(await Promise.all([...assetResponses].map(async ([name, response]) => {
    assert(response.ok(), `Could not load frozen ${name}`);
    return [name, hash(await response.body())];
  })));
  if (scene === 'suzanne-3000') assert.equal(assets.suzanne, threePin.model.sha256);
  if (scene === 'shapes-four') assert(assets.grid);
  const { raw, ...data } = result;
  const receipt = { ...data, scene, runPolicy, allowImplicitGradientDrawRuns, version, revision: input.revision, assets, pageErrors, messages,
    dimensions: [width, height] };
  if (audit) {
    const pixels = Buffer.from(raw, 'base64');
    const path = stem + '-presented.png';
    const presented = PNG.sync.read(await page.locator('canvas').screenshot({ path }));
    receipt.rgba = { raw: hash(pixels), presented: hash(presented.data) };
    await writeFile(stem + '-raw.png', PNG.sync.write({ width, height, data: pixels }));
    assertOpaqueRgba(pixels);
    assert(new Set(pixels).size > 20, 'Blank or unexpectedly uniform Chrome Three scene');
  }
  await writeFile(stem + '.json', JSON.stringify(receipt, null, 2) + '\n');
  assert.equal(result.glError, 0);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(pageErrors, []);
  if (typeof result.adapter === 'string') assert.doesNotMatch(result.adapter, /swiftshader|llvmpipe|software rasterizer/i);
  else assert.equal(result.adapter.isFallbackAdapter, false);
  console.log(scene, core, mode, audit ? result.auditWork : `${samples} samples`);
}
