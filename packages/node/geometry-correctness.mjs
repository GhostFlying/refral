import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { GL, NodeCanvas, getNodeTestingHooks, prepareNodeContextFactory } from './index.mjs';
import { hash } from './fixture.mjs';
import { runGeometryProbes, winding } from './geometry-probes.mjs';

const destination = resolve(process.argv[2] ?? 'artifacts/node-dawn/task-178/geometry');
await mkdir(destination, { recursive: true });

const routes = {};
for (const policy of ['ordinary', 'ready']) {
  const factory = await prepareNodeContextFactory({ runPolicy: policy, audit: true, autoFlush: false });
  try {
    // Forced-ready can select a certified instanced template before a
    // varying range is seen. It must decline and keep exact pixels.
    routes[`node-rust-dawn-${policy}`] = await runGeometryProbes((width, height, attributes) => {
      const gl = new NodeCanvas(factory, width, height).getContext('webgl', attributes);
      const hooks = getNodeTestingHooks(gl);
      return { gl, environment: hooks.environment, stats: () => ({ ...hooks.stats }),
        complete: () => gl.finish(), diagnostics: () => hooks.errors.slice(), dispose: () => hooks.dispose() };
    }, { contiguousDraws: policy === 'ready' ? 3 : 1 });
  } finally {
    await factory.dispose();
  }
}
process.env.REFRAL_TEST = '1';
const server = await createServer({ server: { host: '127.0.0.1', port: 0, strictPort: true } });
await server.listen();
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const version = browser.version();
  for (const [route, core] of [['chrome-webgl', 'native'], ['chrome-refral-js', 'js'], ['chrome-refral-rust-wasm', 'rust']]) {
    const page = await browser.newPage();
    try {
      await page.goto(origin + '/tests/fixtures/runner.html');
      routes[route] = await page.evaluate(async ({ core, version }) => {
        const { runGeometryProbes } = await import('/packages/node/geometry-probes.mjs');
        const { getTestingHooks, prepareContextFactory } = await import('/packages/webgl/src/index.ts');
        const factory = core === 'native' ? null : await prepareContextFactory({ core });
        try {
          return await runGeometryProbes((width, height, attributes) => {
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            document.body.append(canvas);
            const gl = factory ? factory(canvas, attributes) : canvas.getContext('webgl', attributes);
            if (!gl) throw new Error('Could not acquire Chrome context.');
            const hooks = factory ? getTestingHooks(gl) : null;
            if (hooks && hooks.core !== core) throw new Error('Wrong Chrome core.');
            const ext = !hooks && gl.getExtension('WEBGL_debug_renderer_info');
            const adapter = hooks?.environment.adapter ?? gl.getParameter(ext?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
            return { gl, environment: { version, adapter }, stats: () => undefined,
              complete: () => hooks ? hooks.device.queue.onSubmittedWorkDone() : gl.finish(),
              diagnostics: () => hooks?.errors.slice() ?? [],
              async dispose() {
                if (hooks) await hooks.dispose();
                else gl.getExtension('WEBGL_lose_context')?.loseContext();
                canvas.remove();
              },
            };
          });
        } finally { await factory?.dispose(); }
      }, { core, version });
    } finally { await page.close(); }
  }
} finally {
  await browser?.close();
  await server.close();
}
let angleControl;
const anglePath = resolve('artifacts/node-dawn/angle.node');
try {
  const binding = createRequire(import.meta.url)(anglePath);
  const angle = binding.create(64, 64, true, false, true);
  try {
    Object.assign(angle, GL);
    angleControl = { winding: winding(angle), adapter: angle.renderer(),
      glError: angle.getError(), errors: angle.diagnostics() };
  } finally { angle.dispose(); }
} catch (error) {
  angleControl = { unavailable: String(error) };
}
const builds = Object.fromEntries(await Promise.all([
  'artifacts/core-wasm/refral_core.wasm', 'artifacts/compiler/compiler.wasm',
  'artifacts/node-dawn/refral.node', 'artifacts/node-dawn/refral-node.mjs',
  'packages/node/geometry-probes.mjs', 'packages/node/geometry-correctness.mjs',
].map(async path => [path, hash(await readFile(path))])));
const rejected = [];
let assertions = 0;
for (const [route, cases] of Object.entries(routes)) {
  for (const [name, row] of Object.entries(cases)) {
    const key = route + '/' + name;
    const adapter = row.environment.adapter;
    if (typeof adapter === 'string' ? /swiftshader|llvmpipe|software rasterizer/i.test(adapter) : adapter?.isFallbackAdapter !== false)
      rejected.push({ key, adapter });
    if (row.failure || row.errors.length) rejected.push({ key, failure: row.failure, errors: row.errors });
    for (const check of row.checks) {
      ++assertions;
      if (!check.passed) rejected.push({ key, ...check });
    }
    if (!route.startsWith('node-')) continue;
    if (row.fenced.retired_bytes || row.fenced.retired_views || row.fenced.retired_texture_bytes)
      rejected.push({ key, reason: 'Outstanding retirement after finish' });
    if (name === 'prefix' && String(row.observations?.uploads) !== '48,96,0,96,96,176')
      rejected.push({ key, uploads: row.observations?.uploads });
    if (name === 'geometryEviction' && !row.fenced.peak_retired_bytes)
      rejected.push({ key, reason: 'Did not exercise cache retirement' });
    if (name === 'rangeRepeat' && route.endsWith('ordinary')) {
      const expected = { misses: 1, repeats: 2, clean: 1, logical: 4, physical: 4,
        fused: 0, bytes: 32, slot0: 2 };
      if (JSON.stringify(row.observations) !== JSON.stringify(expected))
        rejected.push({ key, actual: row.observations, expected });
    }
    if (name === 'rangeCoalescing' &&
        JSON.stringify(row.observations) !== JSON.stringify({ contiguous: route.endsWith('ready') ? 3 : 1, gap: 2,
          overlap: 2, 'trailing vertex': 2, 'dirty V': 2, lines: 2 }))
      rejected.push({ key, reason: 'Unexpected range coalescing counts', observed: row.observations });
    if (name === 'primitives' && row.observations?.fanPhysicalDraws !== 2)
      rejected.push({ key, fanPhysicalDraws: row.observations?.fanPhysicalDraws });
    if (name === 'fusion') {
      const expected = route.endsWith('ready') ? { logical: 40, physical: 2, fused: 40 } :
        { logical: 40, physical: 40, fused: 0 };
      if (JSON.stringify(row.observations) !== JSON.stringify(expected))
        rejected.push({ key, actual: row.observations, expected });
    }
  }
}
await writeFile(resolve(destination, 'results.json'), JSON.stringify({ assertions, routes, angleControl, builds, rejected }, null, 2) + '\n');
assert.deepEqual(rejected, [], 'See geometry/results.json for exact failures');
console.log(`Geometry, VAOs, raster and V-only fusion passed ${assertions} assertions across five routes/policies.`);
