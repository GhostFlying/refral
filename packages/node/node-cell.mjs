import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { runInThisContext } from 'node:vm';
import { PNG } from 'pngjs';
import { GL, NodeCanvas, flipRows, getNodeTestingHooks, prepareNodeContextFactory } from './index.mjs';
import { base, file, hash, height, revision, source, sourceAsset, width } from './fixture.mjs';

const [scene, route, policy, mode, stem, w, n] = process.argv.slice(2);
const warmup = Number(w), samples = Number(n);
const audit = mode === 'audit';
const input = source(scene);
mkdirSync(dirname(stem), { recursive: true });
const rust = route === 'rust-dawn';
const factory = rust ? await prepareNodeContextFactory({ runPolicy: policy, audit, autoFlush: false }) : null;
let gl, hooks, angle;
const canvas = rust ? new NodeCanvas(factory, width, height) : { width, height };
if (!rust) {
  assert.equal(route, 'angle-dawn');
  const binding = createRequire(import.meta.url)(resolve('artifacts/node-dawn/angle.node'));
  canvas.getContext = kind => {
    if (kind === 'webgl2') return null;
    assert.equal(kind, 'webgl');
    if (!angle) {
      angle = binding.create(canvas.width, canvas.height, audit);
      Object.assign(angle, GL);
    }
    return angle;
  };
}
Object.assign(canvas, {
  clientWidth: width, clientHeight: height,
  getBoundingClientRect: () => ({ width, height, x: 0, y: 0, left: 0, top: 0, right: width, bottom: height }),
  setAttribute(key, value) {
    assert(key === 'width' || key === 'height', `Unsupported canvas attribute ${key}`);
    this[key] = Number(value);
  },
});
const scripts = [...input.html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
const shaderText = new Map(scripts.flatMap(([, attrs, code]) => {
  const id = attrs.match(/\bid="([^"]+)"/)?.[1];
  return id ? [[id, { text: code }]] : [];
}));
globalThis.window = globalThis;
globalThis.self = globalThis;
globalThis.location = new URL(`http://refral.local/${file}${input.query}`);
globalThis.getComputedStyle = element => {
  assert.equal(element, canvas);
  return { 'background-color': 'rgb(241, 241, 241)' };
};
globalThis.document = {
  body: { offsetWidth: width, offsetHeight: height },
  getElementById(id) {
    if (id === 'stage') return canvas;
    assert(shaderText.has(id), `Unknown Animometer DOM id ${id}`);
    return shaderText.get(id);
  },
};
const callbacks = new Map();
let tick = 0, sequence = 0, seed = 123456;
const frameTime = () => 100000 + tick * (1000 / 60);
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
  if (!scheduled.length) throw new Error(`Animometer stopped at tick ${tick}`);
  callbacks.clear();
  ++tick;
  const timestamp = frameTime();
  for (const callback of scheduled) callback(timestamp);
  gl.flush();
}
function statistics() { return hooks ? { ...hooks.stats } : { logical_draws: angle.drawCount(), ...angle.memory() }; }
function actualRaw() {
  if (!rust) return angle.read(0, 0, width, height);
  const raw = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, GL.RGBA, GL.UNSIGNED_BYTE, raw);
  return raw;
}
function png(path, pixels) {
  writeFileSync(path, PNG.sync.write({ width, height, data: Buffer.from(pixels) }));
}

try {
  const assets = {};
  for (const [, attrs, code] of scripts) {
    if (/\bid=/.test(attrs)) continue;
    const src = attrs.match(/\bsrc="([^"]+)"/)?.[1];
    if (src) {
      const path = resolve(base, dirname(file), src).slice(base.length + 1);
      const bytes = sourceAsset(path);
      assets[path] = hash(bytes);
      runInThisContext(bytes.toString(), { filename: path });
    } else runInThisContext(code, { filename: `${scene}/bootstrap` });
  }
  gl = canvas.getContext('webgl');
  hooks = rust ? getNodeTestingHooks(gl) : null;
  assert.equal(globalThis.b.complexity(), input.draws);
  assert.equal(gl.getError(), 0);
  gl.flush();
  gl.finish();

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
    timerStep: timerNext - timerStart, scene, route: rust ? 'node-rust-dawn' : 'node-angle-dawn', policy, mode, revision, assets,
    node: process.version, v8: process.versions.v8, nodeAbi: process.versions.modules,
    adapter: hooks?.environment.adapter ?? angle.renderer(), warmup, samples, cpu, completed,
    dimensions: [width, height], attributes: rust ? gl.getContextAttributes() : { alpha: true, depth: true, antialias: false },
  };
  if (audit) {
    const before = statistics();
    let setters = 0;
    const ranges = [];
    const submit = gl.drawArrays;
    const setter = gl.uniform1f;
    gl.drawArrays = function(mode, first, count) {
      ranges.push([mode, first, count]);
      return submit.call(this, mode, first, count);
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
    const presented = rust ? (await hooks.capture()).data : flipRows(angle.read(0, 0, width, height), width, height);
    const stats = Object.fromEntries(Object.keys(afterFlush).map(k => [k, afterFlush[k] - before[k]]));
    assert.equal(stats.logical_draws, input.draws);
    assert.equal(setters, input.setters);
    assert.equal(new Set(ranges.map(range => range.join('/'))).size, input.draws === 256 ? 256 : 1);
    assert(new Set(raw).size > 20, 'Blank or unexpectedly uniform scene');
    assert.deepEqual(presented, flipRows(raw, width, height));
    Object.assign(result, { before, afterFlush, afterFence, stats, setters, ranges, tick, randomState: seed,
      html: hash(input.html), rgba: { raw: hash(raw), presented: hash(presented) } });
    png(stem + '-raw.png', raw);
    png(stem + '-presented.png', presented);
  }
  result.glError = gl.getError();
  result.errors = rust ? hooks.errors : angle.diagnostics();
  writeFileSync(stem + '.json', JSON.stringify(result, null, 2) + '\n');
  assert.equal(result.glError, 0);
  assert.deepEqual(result.errors, []);
  console.log(scene, result.route, policy, mode, result.rgba?.raw ?? `${samples} samples`, result.stats ?? '');
} finally {
  if (factory) await factory.dispose();
  else angle?.dispose();
}
