import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { NodeCanvas, getNodeTestingHooks, prepareNodeContextFactory } from './index.mjs';
import { hash } from './fixture.mjs';
import { runRttProbes } from './rtt-probes.mjs';

const destination = resolve(process.argv[2] ?? 'artifacts/node-dawn/task-177/rtt-correctness');
await mkdir(destination, { recursive: true });

async function node() {
  const factory = await prepareNodeContextFactory({ audit: true, runPolicy: 'ordinary', autoFlush: false });
  try {
    return await runRttProbes((width, height, attributes) => {
      const gl = new NodeCanvas(factory, width, height).getContext('webgl', attributes);
      const hooks = getNodeTestingHooks(gl);
      return { gl, environment: hooks.environment, stats: () => ({ ...hooks.stats }),
        complete: () => gl.finish(), diagnostics: () => hooks.errors.slice(), dispose: () => hooks.dispose() };
    });
  } finally {
    await factory.dispose();
  }
}

const routes = {};
async function chrome() {
  process.env.REFRAL_TEST = '1';
  const server = await createServer({ server: { host: '127.0.0.1', port: 0, strictPort: true } });
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const version = browser.version();
    assert.equal(version, '158.0.8127.108');
    for (const [label, backend] of [['chrome-webgl', 'native'], ['chrome-refral-js', 'js'], ['chrome-refral-rust-wasm', 'rust']]) {
      const page = await browser.newPage();
      try {
        await page.goto(`${origin}/tests/fixtures/runner.html`);
        routes[label] = await page.evaluate(async ({ backend, version }) => {
          const { runRttProbes } = await import('/packages/node/rtt-probes.mjs');
          const { getTestingHooks, prepareContextFactory } = await import('/packages/webgl/src/index.ts');
          const factory = backend === 'native' ? null : await prepareContextFactory({ core: backend });
          try {
            return await runRttProbes((width, height, attributes) => {
              const canvas = document.createElement('canvas');
              canvas.width = width;
              canvas.height = height;
              document.body.append(canvas);
              const gl = factory ? factory(canvas, attributes) : canvas.getContext('webgl', attributes);
              if (!gl) throw new Error('Chrome could not acquire WebGL for offscreen probes.');
              const hooks = factory ? getTestingHooks(gl) : null;
              if (hooks && hooks.core !== backend) throw new Error('Wrong Chrome core for offscreen probes');
              const ext = !hooks && gl.getExtension('WEBGL_debug_renderer_info');
              const adapter = hooks?.environment.adapter ?? gl.getParameter(ext?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
              return { gl, environment: { adapter, version, attributes: gl.getContextAttributes() },
                complete: () => hooks ? hooks.device.queue.onSubmittedWorkDone() : gl.finish(),
                diagnostics: () => hooks?.errors.slice() ?? [],
                async dispose() {
                  if (hooks) await hooks.dispose();
                  else gl.getExtension('WEBGL_lose_context')?.loseContext();
                  canvas.remove();
                },
              };
            });
          } finally {
            await factory?.dispose();
          }
        }, { backend, version });
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser?.close();
    await server.close();
  }
}

routes['node-rust-dawn'] = await node();
await chrome();
const native = routes['node-rust-dawn'];
const comparisons = [];
const failures = [];
const nativeObservations = [];
function requireCheck(condition, name, evidence) {
  if (!condition) failures.push({ name, evidence });
}
for (const [route, probes] of Object.entries(routes)) {
  for (const [name, result] of Object.entries(probes)) {
    const key = route + '/' + name;
    requireCheck(!result.failure, key + ' completed', result.failure);
    requireCheck(Array.isArray(result.errors) && result.errors.length === 0, key + ' GPU diagnostics', result.errors);
    requireCheck(result.checks.length > 0, key + ' produced assertions');
    const adapter = result.environment?.adapter;
    requireCheck(typeof adapter === 'string' ? !/swiftshader|llvmpipe|software rasterizer/i.test(adapter) :
      adapter?.isFallbackAdapter === false, key + ' uses a hardware GPU', adapter);
    const observed = new Set();
    for (const check of result.checks) {
      if (route === 'chrome-webgl' && !check.passed && check.nativeAlternate !== undefined &&
          JSON.stringify(check.actual) === JSON.stringify(check.nativeAlternate)) {
        nativeObservations.push({ case: name, ...check });
        observed.add(check.name);
      } else requireCheck(check.passed, key + '/' + check.name, check);
    }
    if (route === 'node-rust-dawn') continue;
    const corresponding = new Map(native[name].checks.map(check => [check.name, check.actual]));
    const matching = [], different = [], observedDifferent = [], unique = [];
    for (const check of result.checks) {
      if (!corresponding.has(check.name)) unique.push(check.name);
      else if (JSON.stringify(check.actual) === JSON.stringify(corresponding.get(check.name))) matching.push(check.name);
      else if (observed.has(check.name)) observedDifferent.push(check.name);
      else different.push(check.name);
    }
    const expectedOnlyInNode = native[name].checks.filter(check => !result.checks.some(other => check.name === other.name))
      .map(check => check.name);
    comparisons.push({ route, case: name, matchedChecks: matching.length, different, observedDifferent, unique, expectedOnlyInNode });
    requireCheck(different.length === 0, key + ' exact comparison to Node', different);
  }
}
const snapshots = native['ordered-color-copies-retirement'].snapshots;
requireCheck(snapshots.queued?.submissions === snapshots.begin?.submissions, 'No implicit offscreen submission', {
  begin: snapshots.begin?.submissions, queued: snapshots.queued?.submissions,
});
requireCheck(snapshots.submitted?.submissions === snapshots.queued?.submissions + 1,
  'One explicit submission covers ordered writes, sampling and copies');
requireCheck(snapshots.queued?.framebuffer_copy_ops === 2, 'Two ordered offscreen copies encoded');
requireCheck(snapshots.queued?.retired_texture_bytes > 0 && snapshots.submitted?.retired_texture_bytes > 0,
  'Replaced images survive queued work and submit');
requireCheck(snapshots.fenced?.retired_texture_bytes === 0 && snapshots.fenced?.retired_views === 0,
  'Covering fence releases retired textures and views');
requireCheck(snapshots.fenced?.renderbuffer_retirements > 0, 'Retained renderbuffer retirement completes after final release');
requireCheck(native['cube-face-mip-write-to-sample'].observations?.renderMipmapExtension === true,
  'Native exercises nonzero cube face attachment');
const clearStats = native['masked-scissored-depth-stencil-stream'].snapshots.queued;
requireCheck(clearStats?.clear_quad_draws === 20 && clearStats?.clear_scissored === 20,
  'Twenty masked scissor clears take the clear quad path');
const builds = Object.fromEntries(await Promise.all([
  'artifacts/core-wasm/refral_core.wasm', 'artifacts/compiler/compiler.wasm',
  'artifacts/node-dawn/refral.node', 'artifacts/node-dawn/refral-node.mjs',
  'packages/node/rtt-probes.mjs', 'packages/node/rtt-correctness.mjs',
].map(async path => [path, hash(await readFile(path))])));
await writeFile(resolve(destination, 'results.json'), JSON.stringify({
  pixelTolerance: 0, node: process.version, v8: process.versions.v8,
  builds, routes, comparisons, nativeObservations, failures,
}, null, 2) + '\n');
assert.deepEqual(failures.map(failure => failure.name), [], 'See results.json for exact failures');
console.log(`Offscreen probes passed. ${comparisons.reduce((n, row) => n + row.matchedChecks, 0)} exact cross-route assertions, ` +
  `${nativeObservations.length} recorded Chrome Native observations.`);
