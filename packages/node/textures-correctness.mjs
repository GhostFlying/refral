import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { PNG } from 'pngjs';
import { createServer } from 'vite';
import { NodeCanvas, getNodeTestingHooks, makeNodeImageClass, prepareNodeContextFactory } from './index.mjs';
import { hash, source, sourceAsset } from './fixture.mjs';
import { attributes, expectedRaster, expectedSamples, probeHeight, probeWidth,
  rasterProbes, scanImage, textureProbes } from './texture-probes.mjs';

const destination = resolve(process.argv[2] ?? 'artifacts/node-dawn/task-176/texture-probes');
await mkdir(destination, { recursive: true });
const aquarium = source('aquarium');
const generated = Uint8Array.from([
  255, 0, 0, 255, 0, 255, 0, 64, 0, 0, 255, 128,
  255, 255, 255, 192, 255, 255, 0, 255, 0, 0, 0, 0,
]);
const expectedDom = {
  base: [...generated],
  unpack: [
    192, 192, 192, 192, 255, 255, 0, 255, 0, 0, 0, 0,
    255, 0, 0, 255, 0, 64, 0, 64, 0, 0, 128, 128,
  ],
};
const paths = {
  'globe-inner-normal': 'GlobeInner_NM.png',
  'small-fish-diffuse': 'SmallFishA_DM.jpg',
};
const files = {
  'synthetic.png': PNG.sync.write({ width: 3, height: 2, data: Buffer.from(generated) }),
  ...Object.fromEntries(Object.values(paths).map(name => [name, sourceAsset(`samples/aquarium/assets/${name}`, aquarium.repo)])),
};
const scans = {
  base: { file: 'synthetic.png', mip: false, flip: false, pma: false },
  unpack: { file: 'synthetic.png', mip: false, flip: true, pma: true },
  ...Object.fromEntries(Object.entries(paths).map(([key, file]) =>
    [key, { file, mip: true, flip: true, pma: false }])),
};
const routes = {};

async function node() {
  const factory = await prepareNodeContextFactory({ audit: true, runPolicy: 'ordinary', autoFlush: false });
  try {
    const gl = (width, height) => new NodeCanvas(factory, width, height).getContext('webgl', attributes);
    const textureGL = gl(probeWidth, probeHeight);
    const hooks = getNodeTestingHooks(textureGL);
    const textures = textureProbes(textureGL, () => ({ ...hooks.stats }));
    const rasterGL = gl(probeWidth, probeHeight);
    const raster = rasterProbes(rasterGL);
    const Image = makeNodeImageClass(new URL('http://refral.local/probes/'), url => files[url.pathname.split('/').at(-1)]);
    const images = {};
    for (const [name, spec] of Object.entries(scans)) {
      const image = new Image();
      image.src = spec.file;
      await new Promise((done, reject) => {
        image.onload = done;
        image.onerror = event => reject(event.error);
      });
      const imageGL = gl(image.naturalWidth, image.naturalHeight);
      images[name] = scanImage(imageGL, image, spec, bytes => Buffer.from(bytes).toString('base64'));
      assert.deepEqual(getNodeTestingHooks(imageGL).errors, []);
    }
    return { textures, raster, images, environment: hooks.environment,
      errors: [...hooks.errors, ...getNodeTestingHooks(rasterGL).errors] };
  } finally {
    await factory.dispose();
  }
}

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
    for (const [label, backend] of [['chrome-webgl', 'native'], ['chrome-refral-js', 'js'],
      ['chrome-refral-rust-wasm', 'rust']]) {
      const page = await browser.newPage();
      try {
        await page.route(`${origin}/probe-assets/**`, route => {
          const name = new URL(route.request().url()).pathname.split('/').at(-1);
          const body = files[name];
          return body ? route.fulfill({ body, contentType: name.endsWith('.png') ? 'image/png' : 'image/jpeg' })
            : route.fulfill({ status: 404 });
        });
        await page.goto(`${origin}/tests/fixtures/runner.html`);
        routes[label] = await page.evaluate(async ({ backend, scans, version }) => {
          const { attributes, probeWidth, probeHeight, rasterProbes, scanImage, textureProbes }
            = await import('/packages/node/texture-probes.mjs');
          const { getTestingHooks, prepareContextFactory } = await import('/packages/webgl/src/index.ts');
          const factory = backend === 'native' ? null : await prepareContextFactory({ core: backend });
          const active = [];
          const context = (w, h) => {
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            document.body.appendChild(canvas);
            const gl = factory ? factory(canvas, attributes) : canvas.getContext('webgl', attributes);
            if (!gl) throw new Error('Chrome could not acquire WebGL for texture probes.');
            active.push(gl);
            return gl;
          };
          try {
            const first = context(probeWidth, probeHeight);
            const textures = textureProbes(first);
            const raster = rasterProbes(context(probeWidth, probeHeight));
            const images = {};
            for (const [name, spec] of Object.entries(scans)) {
              const image = new Image();
              image.src = '/probe-assets/' + spec.file;
              await image.decode();
              images[name] = scanImage(context(image.naturalWidth, image.naturalHeight), image, spec);
            }
            const hooks = factory ? getTestingHooks(first) : null;
            if (hooks && hooks.core !== backend) throw new Error('Incorrect Chrome texture probe core.');
            const ext = !hooks && first.getExtension('WEBGL_debug_renderer_info');
            const adapter = hooks?.environment.adapter ??
              first.getParameter(ext?.UNMASKED_RENDERER_WEBGL ?? first.RENDERER);
            return { textures, raster, images, environment: { version, adapter },
              errors: factory ? active.flatMap(gl => getTestingHooks(gl).errors) : [] };
          } finally {
            await factory?.dispose();
          }
        }, { backend, scans, version });
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser?.close();
    await server.close();
  }
}

function delta(a, b) {
  let unequal = 0, over2 = 0, max = 0, alpha = 0;
  const mean = [0, 0, 0, 0];
  for (let i = 0; i < a.length; i += 4) {
    const d = mean.map((_, j) => Math.abs(a[i + j] - b[i + j]));
    d.forEach((v, j) => { mean[j] += v; });
    const pixel = Math.max(...d);
    if (pixel) unequal++;
    if (Math.max(d[0], d[1], d[2]) > 2) over2++;
    if (d[3]) alpha++;
    max = Math.max(max, pixel);
  }
  return { unequal, over2, max, alpha, mean: mean.map(v => v / (a.length / 4)) };
}

routes['node-rust-dawn'] = await node();
await chrome();
const differences = {};
const native = routes['node-rust-dawn'];
for (const [route, probe] of Object.entries(routes)) {
  for (const [name, levels] of Object.entries(probe.images)) {
    for (const [level, image] of levels.entries()) {
      const bytes = Buffer.from(image.rgba, 'base64');
      await writeFile(resolve(destination, `${route}-${name}-level-${level}.png`),
        PNG.sync.write({ width: image.width, height: image.height, data: bytes }));
      const ref = native.images[name][level];
      assert.deepEqual([image.width, image.height], [ref.width, ref.height]);
      differences[`${route}/${name}/${level}`] = delta(bytes, Buffer.from(ref.rgba, 'base64'));
    }
  }
}
const report = {
  fixtureRevision: aquarium.revision,
  encodedImages: Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, hash(bytes)])),
  comparison: 'Bottom-left readPixels rows in PNG storage order (row 0 is GL y=0).',
  differences,
  routes: Object.fromEntries(Object.entries(routes).map(([key, value]) => [key, { ...value,
    images: Object.fromEntries(Object.entries(value.images).map(([name, levels]) =>
      [name, levels.map(({ rgba, ...meta }) => ({ ...meta, sha256: hash(Buffer.from(rgba, 'base64')) }))])),
  }])),
};
await writeFile(resolve(destination, 'results.json'), JSON.stringify(report, null, 2) + '\n');
for (const [route, probe] of Object.entries(routes)) {
  assert.deepEqual(probe.errors, [], route);
  assert.deepEqual(probe.textures.samples, expectedSamples, `${route} ordered sampled bytes`);
  assert.deepEqual(probe.textures.cachedPixels, [0, 1, 2, 255, 65, 1, 2, 255], `${route} cache bytes`);
  assert.deepEqual(probe.raster, expectedRaster, `${route} indexed raster bytes`);
  for (const [name, expected] of Object.entries(expectedDom))
    assert.deepEqual([...Buffer.from(probe.images[name][0].rgba, 'base64')], expected, `${route} DOM ${name}`);
}
for (const [name, result] of Object.entries(differences)) {
  if (name.startsWith('chrome-refral-') || /chrome-webgl\/.+\/0$/.test(name))
    assert.equal(result.unequal, 0, name);
}
const counts = native.textures;
assert(counts.beforeFence.retired_texture_bytes > 0, 'Expected earlier sampled versions alive before submit');
assert.equal(counts.afterRead.retired_texture_bytes, 0);
assert(counts.beforeReuse.sampled_group_evictions > 0);
assert(counts.afterReuse.sampled_group_lru_hits > counts.beforeReuse.sampled_group_lru_hits);
assert.equal(counts.afterReuse.sampled_2d_views, counts.beforeReuse.sampled_2d_views);
assert(counts.afterReuse.sampled_group_last_hits > counts.beforeReuse.sampled_group_last_hits);
console.log('Dawn texture probes passed on all four routes. Real-image mip differences vs native Chrome are recorded separately.');
