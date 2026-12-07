import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createCompiler } from '../compiler/src/index.ts';
import { NodeCanvas, getNodeTestingHooks, prepareNodeContextFactory } from './index.mjs';

const compiler = await createCompiler(new URL('../../artifacts/compiler/', import.meta.url).href);
const addonPath = process.env.REFRAL_NODE_TEST_ADDON ?? resolve('artifacts/node-dawn/refral.node');
const guarded = process.argv.includes('--guarded-auto');
const policy = guarded ? 'auto-two-stage' : 'two-stage';
const ordinary = await prepareNodeContextFactory({ addonPath, compiler, runPolicy: 'ordinary', audit: true, autoFlush: false });
const build = async fault => prepareNodeContextFactory({
  compiler: {
    ...compiler,
    link(...args) {
      const linked = compiler.link(...args);
      const certify = linked.buildTwoStageRunVariant;
      if (!certify) return linked;
      return { ...linked, buildTwoStageRunVariant() {
        const pair = certify(linked);
        assert(pair, 'Expected compiler certification for the varying-fragment fixture');
        if (!fault || fault === 'oom') return pair;
        if (fault === 'limit') return { ...pair, locationLimit: 0xffff_ffff };
        // Both modules parse. The non-existent entry point makes Dawn's
        // optional pipeline validation fail without affecting public link.
        return { ...pair, fragment: { ...pair.fragment, entryPoint: 'notAnEntryPoint' } };
      } };
    },
  },
  addonPath, runPolicy: policy, audit: true, autoFlush: false,
});

const width = 64, height = 8;
function init(factory) {
  const canvas = new NodeCanvas(factory, width, height);
  const gl = canvas.getContext('webgl', { antialias: false, depth: false });
  const shader = (stage, source) => {
    const s = gl.createShader(stage);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    assert(gl.getShaderParameter(s, gl.COMPILE_STATUS), gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram();
  const vs = shader(gl.VERTEX_SHADER, `attribute vec2 p; uniform vec4 offsetV;
    void main() { gl_Position = vec4(p + offsetV.xy, 0.0, 1.0); }`);
  const fs = shader(gl.FRAGMENT_SHADER, `precision highp float; uniform vec4 colorF;
    void main() { gl_FragColor = colorF; }`);
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  assert(gl.getProgramParameter(p, gl.LINK_STATUS), gl.getProgramInfoLog(p));
  gl.useProgram(p);
  const offset = gl.getUniformLocation(p, 'offsetV'), color = gl.getUniformLocation(p, 'colorF');
  assert(offset && color);
  const b = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
    0, 0, 2 / width, 0, 0, 2 / height,
    2 / width, 0, 2 / width, 2 / height, 0, 2 / height,
  ]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(p, 'p');
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  gl.enableVertexAttribArray(loc);
  const hooks = getNodeTestingHooks(gl);
  function draw(count, seed = 0, varying = true) {
    for (let n = 0; n < count; ++n) {
      const pixel = n % (width * height);
      gl.uniform4f(offset, (pixel % width) * 2 / width - 1, Math.floor(pixel / width) * 2 / height - 1, 0, 0);
      if (varying || n === 0) gl.uniform4f(color, (n + seed) % 5 / 4, (n + seed) % 7 / 6, 0, 1);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }
  }
  function read() {
    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.finish();
    assert.equal(gl.getError(), 0);
    assert.deepEqual(hooks.errors, []);
    assert.deepEqual(['retired_bytes', 'retired_texture_bytes', 'retired_views'].map(k => hooks.stats[k]), [0, 0, 0]);
    return pixels;
  }
  return { canvas, gl, hooks, draw, read };
}

const report = { policy };
const memory = init(ordinary);
const live = () => ['live_dawn_buffers', 'live_dawn_buffer_bytes', 'live_dawn_textures', 'live_dawn_texture_bytes']
  .map(key => memory.hooks.stats[key]);
const initial = live();
async function warm(candidate, fault = '') {
  for (let i = 0; i < 40; ++i) {
    candidate.draw(guarded ? 1030 : 34);
    candidate.gl.finish();
    if (candidate.hooks.stats.two_stage_rows || candidate.hooks.stats.run_rejected ||
        (fault === 'limit' && (!guarded || i > 0))) return;
    await delay(2);
  }
  assert.fail('Optional Dawn pipeline did not resolve');
}
let afterStress;
const injectOom = process.argv.includes('--injected-oom');
if (!injectOom) {
  const fallback = await prepareNodeContextFactory({
    addonPath, audit: true, autoFlush: false, runPolicy: 'ordinary',
    compiler: {
      ...compiler,
      link(...args) {
        const linked = compiler.link(...args);
        const declaration = '@group(0) @binding(1) var<uniform>';
        assert(linked.fragmentWGSL.includes(declaration));
        return { ...linked, fragmentWGSL: linked.fragmentWGSL.replace(declaration, declaration.replace(' var', '  var')) };
      },
    },
  });
  const split = init(ordinary), combined = init(fallback);
  try {
    split.draw(51);
    combined.draw(51);
    assert.deepEqual(split.read(), combined.read());
    assert.equal(split.hooks.stats.slot3_binds, 51);
    assert.equal(combined.hooks.stats.slot3_binds, 0);
    report.bindingFallback = { split: split.hooks.stats.slot3_binds, combined: combined.hooks.stats.slot3_binds };
  } finally {
    await split.hooks.dispose();
    await combined.hooks.dispose();
    await fallback.dispose();
  }
}
for (const fault of injectOom ? ['oom'] : ['', '', 'limit', 'pipeline']) {
  const control = init(ordinary);
  const candidate = init(await build(fault));
  try {
    // Warm the real asynchronous pipeline. V and F both change per row.
    await warm(candidate, fault);
    const before = candidate.hooks.stats;
    for (const r of [control, candidate]) {
      r.gl.clear(r.gl.COLOR_BUFFER_BIT);
      r.draw(37, 1);
      // A barrier splits the chunk. Both stage bindings in the next chunk
      // must have nonzero aligned offsets in the same frame/page.
      r.gl.scissor(0, 0, width, height);
      r.draw(51, 2);
    }
    const pixels = candidate.read();
    assert.deepEqual(pixels, control.read());
    assert.deepEqual([...pixels.subarray(0, 4)], [128, 85, 0, 255]);
    const after = candidate.hooks.stats;
    const rows = after.two_stage_rows - before.two_stage_rows;
    assert.equal(rows, !fault ? guarded ? 86 : 88 : fault === 'oom' ? 37 : 0);
    if (fault === 'oom') assert.equal(after.two_stage_fallback_rows - before.two_stage_fallback_rows, 51);
    if (!fault) {
      assert.equal(after.physical_draws - before.physical_draws, guarded ? 4 : 2);
      if (guarded) {
        // The short offset probe closed the prior-draw window.
        candidate.draw(1024, 3, false);
        candidate.gl.finish();
      }
      const old = candidate.hooks.stats;
      // More than the entire 16-page storage pool. The tail must replay
      // ordinary with both saved rows after earlier chunks were committed.
      control.draw(132_000, 3);
      candidate.draw(132_000, 3);
      assert.deepEqual(candidate.read(), control.read());
      assert(candidate.hooks.stats.two_stage_fallback_rows > old.two_stage_fallback_rows);
      report['page-limit'] = {
        fused: candidate.hooks.stats.two_stage_rows - old.two_stage_rows,
        replayed: candidate.hooks.stats.two_stage_fallback_rows - old.two_stage_fallback_rows,
      };
    }
    if (fault === 'pipeline') assert(after.run_rejected > before.run_rejected);
    report[fault || 'offsets'] = { rows, draws: after.physical_draws - before.physical_draws,
      replayed: after.two_stage_fallback_rows - before.two_stage_fallback_rows };
  } finally {
    await candidate.hooks.dispose();
    await control.hooks.dispose();
  }
  // The first large upload primes Dawn's device-wide upload ring (the
  // monitor runs on the same device). New hosts must return to that same
  // device working set after disposal, not grow it on each replay.
  afterStress ??= live();
  assert.deepEqual(live(), afterStress);
}
report.deviceMemory = { cold: initial, afterEachStressDisposal: afterStress };

if (guarded && !injectOom) {
  const gateFactory = await build();
  const gate = init(gateFactory);
  try {
    for (const size of [176, 1024]) {
      gate.draw(size);
      gate.gl.finish();
    }
    const cold = gate.hooks.stats;
    assert.equal(cold.two_stage_fallback_rows, 0);
    assert.equal(cold.two_stage_rows, 0);
    async function ready() {
      for (let i = 0; i < 40; i++) {
        gate.draw(1030);
        gate.gl.finish();
        if (gate.hooks.stats.two_stage_rows > 0) return;
        await delay(2);
      }
      assert.fail('Guarded pipeline did not warm after the prior draw window opened');
    }
    await ready();
    const before = gate.hooks.stats;
    for (let i = 0; i < 40; i++) {
      gate.draw(3, i);
      gate.gl.scissor(0, 0, width, height);
    }
    gate.draw(40);
    gate.gl.finish();
    const after = gate.hooks.stats;
    const replayed = after.two_stage_fallback_rows - before.two_stage_fallback_rows;
    assert(replayed > 0 && replayed <= 32, `short-burst cooldown replayed ${replayed} rows`);
    assert.equal(after.two_stage_rows, before.two_stage_rows);
    report.admission = { coldRows: cold.two_stage_rows, coldFallbackRows: cold.two_stage_fallback_rows,
      shortBursts: 40, replayed, fusedDuringBackoff: 0 };
  } finally {
    await gate.hooks.dispose();
    await gateFactory.dispose();
  }
  const controlFactory = await prepareNodeContextFactory({ addonPath, compiler, audit: true, autoFlush: false });
  const guardFactory = await build();
  const control = init(controlFactory), constant = init(guardFactory);
  try {
    for (let i = 0; i < 12; ++i) {
      for (const fixture of [control, constant]) {
        fixture.draw(1600, 3, false);
        fixture.gl.finish();
      }
      if (constant.hooks.stats.fused_rows && control.hooks.stats.fused_rows) break;
      await delay(2);
    }
    assert.deepEqual(constant.read(), control.read());
    assert(constant.hooks.stats.fused_rows > 0);
    assert.equal(constant.hooks.stats.pipelines, control.hooks.stats.pipelines);
    assert.equal(constant.hooks.stats.two_stage_rows, 0);
    report.constantFragment = { vOnlyRows: constant.hooks.stats.fused_rows, bothRows: 0 };
  } finally {
    await constant.hooks.dispose();
    await control.hooks.dispose();
    await guardFactory.dispose();
    await controlFactory.dispose();
  }
}

const losing = init(await build());
await warm(losing);
const emitted = losing.hooks.stats.physical_draws;
losing.draw(50);
assert.equal(losing.hooks.stats.physical_draws, emitted + Number(guarded));
const addon = createRequire(import.meta.url)(addonPath);
const deadline = new AbortController();
const timeout = setTimeout(() => deadline.abort(), 10_000);
const lost = once(losing.canvas, 'webglcontextlost', { signal: deadline.signal });
addon.forceDeviceLossForTesting();
const [event] = await lost.finally(() => clearTimeout(timeout));
assert.match(event.statusMessage, /Refral loss probe/);
assert(losing.gl.isContextLost());
assert.equal(losing.gl.getError(), losing.gl.CONTEXT_LOST_WEBGL);
await losing.hooks.dispose();
await memory.hooks.dispose();
report.loss = 'queued then lost without submission or replay on the dead device';
console.log(JSON.stringify(report, null, 2));
