import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { FixtureDocument, fixtureXMLHttpRequest } from './fixture-dom.mjs';
import { assetPath, cubemapRenderAssets, hash, lobbyImages, presentCanvas, scenes, source, sourceAsset } from './fixture.mjs';

const url = new URL('http://fixture.test/upstream/samples/aquarium/aquarium.html?numFish=20000');

it('runs parser-written scripts in order and leaves shader text unexecuted', () => {
  const trace = [];
  const context = { trace };
  const loadResource = vi.fn(src => {
    expect(new URL(src).origin).toBe(url.origin);
    const name = new URL(src).pathname.split('/').at(-1);
    if (name === 'dep.js') return Buffer.from("trace.push('dependency');");
    return Buffer.alloc(0);
  });
  const document = context.document = new FixtureDocument({ url, width: 800, height: 600,
    runScript: (code, filename) => runInNewContext(code, context, { filename }), loadResource });
  document.parse(`<!doctype html>
    <head><link rel="stylesheet" href="../scene.css">
      <script>
        trace.push(document.getElementsByTagName('script').length);
        document.write('<script src="dep.js"></' + 'script>');
        trace.push('script completes');
      </script>
    </head>
    <body><div id="viewContainer">
      <canvas id="canvas" width="1024" height="1024" style="width:100%;height:100%"></canvas>
      <script id="shader" type="text/x-glsl">if (x < 1.0 && y > 0.0) {}</script>
      <script>trace.push(document.getElementById('shader').text)</script>
    </div></body>`);
  expect(trace).toEqual([1, 'script completes', 'dependency', 'if (x < 1.0 && y > 0.0) {}']);
  expect(loadResource.mock.calls.flat()).toEqual([new URL('../scene.css', url).href, new URL('dep.js', url).href]);
  expect(document.getElementsByTagName('script')).toHaveLength(4);
});

it('keeps layout sizes separate from intrinsic canvas and locks WebGL1 acquisition', () => {
  const gl = { drawingBufferWidth: 1024, drawingBufferHeight: 1024 };
  const acquireContext = vi.fn(() => gl);
  const document = new FixtureDocument({ url, width: 800, height: 600, acquireContext });
  document.parse('<body><div id="viewContainer"><canvas id="canvas" width="1024" height="1024" style="width:100%;height:100%"></canvas></div>');
  const canvas = document.getElementById('canvas');
  expect([canvas.width, canvas.height, canvas.clientWidth, canvas.clientHeight]).toEqual([1024, 1024, 800, 600]);
  expect(canvas.getContext('webgl2')).toBeNull();
  expect(canvas.getContext('experimental-webgl', { alpha: false, antialias: true })).toBe(gl);
  expect(canvas.getContext('webgl')).toBe(gl);
  expect(acquireContext).toHaveBeenCalledExactlyOnceWith(canvas, { alpha: false, antialias: false });
  expect(() => canvas.getContext('2d')).toThrow('Fixture canvas does not support');
  canvas.setAttribute('WIDTH', '512');
  canvas.height = 256;
  expect([canvas.width, canvas.height, canvas.getAttribute('height')]).toEqual([512, 256, '256']);
  canvas.removeAttribute('Height');
  expect([canvas.height, canvas.clientHeight]).toEqual([150, 600]);
});

it('resolves same-origin sibling dependencies but rejects requests outside the fixture', () => {
  expect(assetPath('../tdl/base.js?cache=1', url)).toBe('samples/tdl/base.js');
  expect(() => assetPath('https://other.test/upstream/samples/tdl/base.js', url)).toThrow('Cross-origin');
  expect(() => assetPath('../../../out.js', url)).toThrow('outside fixture');
  expect(() => sourceAsset('samples/aquarium/../../../secret', 'samples')).toThrow('outside pinned');
});

it('loads fixed fixture bytes asynchronously in XHR order and copies only the requested view', async () => {
  const storage = Buffer.from([99, 23, 24, 87]);
  const load = vi.fn(() => storage.subarray(1, 3));
  const XHR = fixtureXMLHttpRequest(load);
  const request = new XHR();
  const observed = [];
  request.onreadystatechange = () => observed.push([request.readyState, request.status]);
  const done = new Promise(resolve => request.addEventListener('load', resolve));
  request.open('GET', '../asset.bin');
  request.responseType = 'arraybuffer';
  request.send(null);
  expect(observed).toEqual([[1, 0]]);
  await done;
  storage.fill(0);
  expect([...new Uint8Array(request.response)]).toEqual([23, 24]);
  expect(observed).toEqual([[1, 0], [2, 200], [3, 200], [4, 200]]);
  expect(load).toHaveBeenCalledExactlyOnceWith('../asset.bin');
  const aborted = new XHR();
  aborted.open('GET', 'should-not-load');
  aborted.send(null);
  aborted.abort();
  await Promise.resolve();
  expect(load).toHaveBeenCalledTimes(1);
});

it('preserves top-left orientation and samples pixel centers in headless presentation', () => {
  const pixels = new Uint8Array([
    0, 0, 0, 255,  20, 0, 0, 255,
    0, 40, 0, 255,  20, 40, 0, 255,
  ]);
  expect(presentCanvas(pixels, 2, 2, 2, 2)).toBe(pixels);
  expect([...presentCanvas(pixels, 2, 2, 1, 2)]).toEqual([10, 0, 0, 255, 10, 40, 0, 255]);
  expect([...presentCanvas(pixels, 2, 2, 1, 1)]).toEqual([10, 20, 0, 255]);
});

it('requires all six independently hashed lobby faces and excludes incidental assets', () => {
  const lobby = Object.fromEntries(lobbyImages.map(path => [path, hash(path)]));
  expect(cubemapRenderAssets({ ...lobby, other: hash('other') })).toEqual(lobby);
  const [face, adjacent] = lobbyImages;
  expect(() => cubemapRenderAssets({ ...lobby, [face]: undefined })).toThrow('Missing lobby face');
  expect(() => cubemapRenderAssets({ ...lobby, [face]: lobby[adjacent] })).toThrow('six distinct lobby JPEGs');
});


it('registers all frozen scenes and their intrinsic Three dimensions without loading an addon', () => {
  expect(scenes).toEqual(['animometer', 'animometer-attrib-256', 'aquarium', 'aquarium-20k', 'cubemap',
    'suzanne-3000', 'interactive-cubes', 'shapes-four']);
  expect(scenes.slice(5).map(name => {
    const { three, rawWidth, rawHeight } = source(name);
    return [three, rawWidth, rawHeight];
  })).toEqual([[true, 1280, 720], [true, 1280, 720], [true, 1600, 1200]]);
});
