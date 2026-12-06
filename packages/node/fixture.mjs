import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';

import { frozenThreeScenes } from '../../benchmarks/three-frozen.ts';

export const scenes = ['animometer', 'animometer-attrib-256', 'aquarium', 'aquarium-20k', 'cubemap', ...Object.keys(frozenThreeScenes)];
export const isThreeScene = name => Object.hasOwn(frozenThreeScenes, name);
export const threePin = JSON.parse(readFileSync(new URL('../../fixtures.lock.json', import.meta.url))).threeScenes;
const animometerRevision = '86355610e801bceb0b4f4da465c29699690b5b6f';
const samplesRevision = '6d56695888ec72b1ef2674498e307f1ab4310226';
export const width = 800, height = 600;
export const seed = 123456, epoch = 100000, tickDuration = 1000 / 60;
const base = resolve('artifacts/external-benchmarks/sources');
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export function source(scene) {
  assert(scenes.includes(scene), `Unknown scene ${scene}`);
  if (isThreeScene(scene)) {
    const { width: rawWidth, height: rawHeight } = frozenThreeScenes[scene];
    return { three: true, rawWidth, rawHeight, revision: threePin.revision };
  }
  const aquarium = scene.startsWith('aquarium');
  const cubemap = scene === 'cubemap';
  const indexed = aquarium || cubemap;
  const attrib = scene === 'animometer-attrib-256';
  const repo = indexed ? 'samples' : 'animometer';
  const revision = indexed ? samplesRevision : animometerRevision;
  const file = cubemap ? 'samples/dynamic-cubemap/dynamic-cubemap.html' :
    aquarium ? 'samples/aquarium/aquarium.html' : 'animometer/Animometer/tests/3d/webgl.html';
  const git = (...args) => execFileSync('git', args, { cwd: resolve(base, repo), encoding: 'utf8' }).trim();
  assert.equal(git('rev-parse', 'HEAD'), revision);
  assert.equal(git('status', '--porcelain'), '', `Modified pinned ${repo} sources`);
  const original = sourceAsset(file, repo).toString();
  if (attrib) assert(original.includes('b.tune(20000)'));
  return {
    aquarium, cubemap, indexed, revision, repo, file,
    canvasId: indexed ? 'canvas' : 'stage', fish: aquarium ? scene === 'aquarium-20k' ? 20_000 : 500 : null,
    rawWidth: indexed ? 1024 : width, rawHeight: indexed ? 1024 : height,
    html: attrib ? original.replace('b.tune(20000)', 'b.tune(256)') : original,
    query: attrib ? '?use_attributes=1' : scene === 'aquarium-20k' ? '?numFish=20000' : '',
    draws: cubemap ? 176 : aquarium ? scene === 'aquarium-20k' ? 20_110 : 610 : attrib ? 256 : 20_000,
    setters: indexed ? null : attrib ? 1 : 120_000,
  };
}
export function sourceAsset(path, repo) {
  const asset = resolve(base, path);
  assert(asset.startsWith(resolve(base, repo) + sep), `Asset outside pinned ${repo} sources: ${path}`);
  const data = readFileSync(asset);
  // Match the browser external benchmark's response-only adaptation.
  if (path === 'samples/aquarium/aquarium-config.js') {
    assert(data.includes('enableVR: true'));
    return Buffer.from(data.toString().replace('enableVR: true', 'enableVR: false'));
  }
  return data;
}

export function assetPath(url, pageUrl) {
  const resolved = new URL(url, pageUrl);
  assert.equal(resolved.origin, pageUrl.origin, `Cross-origin fixture request: ${resolved}`);
  assert(resolved.pathname.startsWith('/upstream/'), `URL outside fixture: ${resolved}`);
  return decodeURIComponent(resolved.pathname.slice('/upstream/'.length));
}

export function aquariumRenderAssets(assets) {
  const payloads = Object.fromEntries(Object.entries(assets).filter(([key]) =>
    key.startsWith('samples/aquarium/assets/') || key.startsWith('samples/aquarium/static_assets/')));
  const paths = Object.keys(payloads);
  assert.equal(paths.filter(path => path.endsWith('.jpg')).length, 30);
  assert.equal(paths.filter(path => path.endsWith('.png')).length, 25);
  assert.equal(paths.filter(path => path.endsWith('.js')).length, 29);
  for (const file of ['GlobeInner_NM.png', 'PropPlacement.js']) assert(paths.includes('samples/aquarium/assets/' + file));
  for (const axis of ['x', 'y', 'z']) for (const side of ['negative', 'positive'])
    assert(paths.includes(`samples/aquarium/assets/GlobeOuter_EM_${side}_${axis}.jpg`));
  return payloads;
}

export const lobbyImages = ['right', 'left', 'up', 'down', 'front', 'back'].map(name =>
  `samples/fishtank/assets/lobby/${name}.jpg`);

export function cubemapRenderAssets(assets) {
  const payloads = Object.fromEntries(lobbyImages.map(path => {
    assert.match(assets[path] ?? '', /^[0-9a-f]{64}$/, `Missing lobby face ${path}`);
    return [path, assets[path]];
  }));
  assert.equal(new Set(Object.values(payloads)).size, 6, 'Expected six distinct lobby JPEGs');
  return payloads;
}

export function assertOpaqueRgba(data) {
  for (let i = 3; i < data.length; i += 4) assert.equal(data[i], 255, `Non-opaque framebuffer pixel ${i >>> 2}`);
}

// Independent headless presentation. Coordinates are pixel centers in the
// intrinsic canvas; Chrome's screenshot includes compositor and page overlays.
export function presentCanvas(rgba, sourceWidth, sourceHeight, outputWidth = width, outputHeight = height) {
  assert.equal(rgba.byteLength, sourceWidth * sourceHeight * 4);
  if (sourceWidth === outputWidth && sourceHeight === outputHeight) return rgba;
  const data = new Uint8Array(outputWidth * outputHeight * 4);
  for (let y = 0; y < outputHeight; ++y) {
    const sy = Math.max(0, Math.min(sourceHeight - 1, (y + 0.5) * sourceHeight / outputHeight - 0.5));
    const row = Math.floor(sy), ty = sy - row, nextRow = Math.min(row + 1, sourceHeight - 1);
    for (let x = 0; x < outputWidth; ++x) {
      const sx = Math.max(0, Math.min(sourceWidth - 1, (x + 0.5) * sourceWidth / outputWidth - 0.5));
      const col = Math.floor(sx), tx = sx - col, nextCol = Math.min(col + 1, sourceWidth - 1);
      const a = 4 * (row * sourceWidth + col), b = 4 * (row * sourceWidth + nextCol);
      const c = 4 * (nextRow * sourceWidth + col), d = 4 * (nextRow * sourceWidth + nextCol);
      for (let p = 0; p < 4; ++p) {
        const top = rgba[a + p] * (1 - tx) + rgba[b + p] * tx;
        const bottom = rgba[c + p] * (1 - tx) + rgba[d + p] * tx;
        data[4 * (y * outputWidth + x) + p] = Math.round(top * (1 - ty) + bottom * ty);
      }
    }
  }
  return data;
}
