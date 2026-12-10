import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { BufferGeometryLoader, REVISION, Texture } from 'three';
import { PNG } from 'pngjs';
import { createFrozenThreeWork, createThreeRenderer, gridUrl, threeAttributes, threeFrame } from '../../benchmarks/three-frozen.ts';
import { assertOpaqueRgba, hash, threePin } from './fixture.mjs';
import { sampleThree } from './three-sampling.mjs';
import * as localApi from './index.mjs';

const modelPath = 'artifacts/three-scene-assets/suzanne_buffergeometry.json';

export async function runNodeThree(scene, input, route, backend, policy, mode, stem, warmup, samples,
  allowImplicitGradientDrawRuns = false, { api = localApi, pace, pacing = 'unpaced' } = {}) {
  assert.equal(REVISION, '162');
  const audit = mode === 'audit';
  const rust = backend === null;
  const { rawWidth: width, rawHeight: height } = input;
  const addonPath = process.env.REFRAL_NODE_TEST_ADDON;
  const factory = rust ? await api.prepareNodeContextFactory({ runPolicy: policy, allowImplicitGradientDrawRuns,
    audit, autoFlush: false, addonPath }) : null;
  const canvas = rust ? new api.NodeCanvas(factory, width, height) :
    Object.assign(new EventTarget(), { width, height });
  const started = performance.now();
  const assets = {};
  let angle, gl, hooks, renderer, work;
  let wroteReceipt = false;
  try {
    if (rust) {
      gl = canvas.getContext('webgl', threeAttributes);
      hooks = api.getNodeTestingHooks(gl);
    } else {
      gl = angle = api.createAngleContext(width, height, { backend, audit, alpha: false, depth: true });
      Object.assign(gl, api.GL, { canvas, drawingBufferWidth: width, drawingBufferHeight: height });
      api.adaptAngleTextureUploads(gl);
      gl.getContextAttributes = () => ({ ...threeAttributes });
      // The raw control takes normalized spans. Preserve typed-view offsets.
      for (const name of ['uniform3fv', 'uniform4fv', 'uniformMatrix3fv', 'uniformMatrix4fv',
        'vertexAttrib1fv', 'vertexAttrib2fv', 'vertexAttrib3fv', 'vertexAttrib4fv']) {
        const original = gl[name].bind(gl);
        if (name.startsWith('uniformMatrix')) {
          gl[name] = (location, transpose, values) => original(location, Boolean(transpose),
            values instanceof Float32Array ? values : Float32Array.from(values));
        } else {
          gl[name] = (location, values) => original(location,
            values instanceof Float32Array ? values : Float32Array.from(values));
        }
      }
    }
    const extensions = gl.getSupportedExtensions();
    if (!rust && scene === 'shapes-four' && !extensions.includes('EXT_sRGB'))
      throw new Error(`Pinned ANGLE/${backend} does not expose EXT_sRGB for the Shapes texture.`);
    // Three's animation driver is never started in this adapter. It does
    // call cancelAnimationFrame when the renderer is disposed.
    globalThis.self = { cancelAnimationFrame() {} };
    renderer = createThreeRenderer(canvas, gl, threeAttributes, width, height);
    work = await createFrozenThreeWork(scene, renderer, {
      async geometry() {
        const model = readFileSync(modelPath);
        assert.equal(assets.suzanne = hash(model), threePin.model.sha256);
        return new BufferGeometryLoader().parse(JSON.parse(model));
      },
      async texture() {
        const bytes = readFileSync(gridUrl);
        assets.grid = hash(bytes);
        const Image = api.makeNodeImageClass(gridUrl, () => bytes);
        const image = new Image();
        await new Promise((resolve, reject) => {
          image.addEventListener('load', resolve, { once: true });
          image.addEventListener('error', event => reject(event.error), { once: true });
          image.src = gridUrl.href;
        });
        const texture = new Texture(image);
        texture.needsUpdate = true;
        return texture;
      },
    });
    const stats = () => hooks ? { ...hooks.stats } : { logical_draws: angle.drawCount(), ...angle.memory() };
    const result = await sampleThree(gl, renderer, work, warmup, samples, audit, stats, () => gl.finish(), { pace, pacing, paceAuditFrame: Boolean(pace) });
    if (mode === 'profile') {
      const { profileNodeFrames } = await import('./profile-loop.mjs');
      result.profile = profileNodeFrames(stem,
        frame => threeFrame(renderer, gl, work, warmup + 1 + frame % samples), () => gl.finish());
    }
    const errors = hooks?.errors ?? angle.diagnostics();
    const receipt = { ...result, scene, route: `node-${route}`, policy, allowImplicitGradientDrawRuns,
      pacingSource: pace ? 'node-timer-60hz' : 'node-loop',
      revision: input.revision, three: REVISION, extensions, assets, errors, glError: gl.getError(),
      angle: angle?.environment(),
      dimensions: [width, height], attributes: gl.getContextAttributes?.() ?? threeAttributes,
      readyMs: performance.now() - started - result.elapsedMs, adapter: hooks?.environment.adapter ?? angle.renderer(),
      node: process.version, v8: process.versions.v8, nodeAbi: process.versions.modules };
    if (audit) {
      const raw = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, raw);
      const presented = api.flipRows(raw, width, height);
      receipt.rgba = { raw: hash(raw), presented: hash(presented) };
      for (const [kind, data] of [['raw', raw], ['presented', presented]])
        writeFileSync(stem + `-${kind}.png`, PNG.sync.write({ width, height, data }));
      if (!errors.length && !receipt.glError) {
        assertOpaqueRgba(raw);
        assert(new Set(raw).size > 20, 'Blank or unexpectedly uniform Three scene');
      }
    }
    writeFileSync(stem + '.json', JSON.stringify(receipt, null, 2) + '\n');
    wroteReceipt = true;
    assert.equal(receipt.glError, 0);
    assert.equal(errors.length, 0, errors[0]);
    console.log(scene, receipt.route, policy, audit ? receipt.auditWork : `${samples} samples`);
  } catch (error) {
    if (!wroteReceipt) {
      writeFileSync(stem + '.json', JSON.stringify({ scene, route, policy, assets, executionFailure: String(error),
        glError: gl?.getError(), errors: hooks?.errors ?? angle?.diagnostics() ?? [],
        angle: angle?.environment(), extensions: gl?.getSupportedExtensions() }, null, 2) + '\n');
    }
    throw error;
  } finally {
    try { work?.dispose(); renderer?.dispose(); }
    finally { if (factory) await factory.dispose(); else angle?.dispose(); }
  }
}
