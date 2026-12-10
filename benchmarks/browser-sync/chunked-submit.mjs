// Run under tools/native-gpu-lock.py from the task worktree.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PNG } from 'pngjs';
import { faceNames } from '../../packages/node/cubemap-audit.mjs';
import { aquariumRenderAssets, cubemapRenderAssets, hash } from '../../packages/node/fixture.mjs';

const [mode, output, baseArg, ...rest] = process.argv.slice(2);
const sweep = mode === 'sweep';
const wasmReply = mode === 'wasm-reply';
const cubeSlices = mode === 'cube-slices';
assert(output && (sweep ? !baseArg : (mode === 'campaign' || wasmReply || cubeSlices) && baseArg) && !rest.length,
  'Usage: chunked-submit.mjs sweep OUT | (campaign|wasm-reply|cube-slices) OUT BASE');
const task = process.cwd(), base = baseArg && resolve(baseArg), out = resolve(output);
const baseRef = cubeSlices ? '2de0f4b' : wasmReply ? '852cada' : '471bef4', chromeVersion = '158.0.8127.108';
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const save = (name, data) => writeFileSync(resolve(out, name + '.json'), JSON.stringify(data, null, 2) + '\n');
const run = (file, args) => execFileSync(file, args, { encoding: 'utf8' }).trim();
const head = path => run('git', ['-C', path, 'rev-parse', 'HEAD']);
const frozen = read('benchmarks/browser-baseline-v1.json');
const { rounds, warmup, samples } = sweep ? { rounds: 2, warmup: 15, samples: 45 } : frozen;
const scenes = sweep ? ['aquarium-20k'] : [...Object.keys(frozen.externalDraws), ...frozen.three];
const thresholds = ['off', '2048', '4096', '5000'];
const routes = { js: 'chrome-refral-js', rust: 'chrome-refral-rust-wasm', webgl: 'chrome-webgl',
  dawn: 'rust-dawn', angle: 'angle-metal' };
const cores = ['js', 'rust'], paces = ['raf', 'unpaced'];
const browserLanes = (build, chunkDraws) => cores.flatMap(core => paces.map(pacing =>
  ({ name: `${build}-${core}-${pacing}`, build, core, pacing, chunkDraws })));
const lanes = sweep ? paces.flatMap(pacing => cores.flatMap(core => thresholds.map(chunkDraws =>
  ({ name: `${chunkDraws}-${core}-${pacing}`, build: 'task', core, pacing, chunkDraws })))) : [
  ...browserLanes('base'), ...browserLanes('task'),
  ...paces.map(pacing => ({ name: `webgl-${pacing}`, core: 'webgl', pacing })),
  ...(cubeSlices ? [
    { name: 'base-dawn-unpaced', build: 'base', core: 'dawn', pacing: 'unpaced' },
    { name: 'dawn-unpaced', build: 'task', core: 'dawn', pacing: 'unpaced' },
    { name: 'angle-unpaced', core: 'angle', pacing: 'unpaced' },
  ] : [{ name: 'dawn-unpaced', core: 'dawn', pacing: 'unpaced' }]),
  ...(wasmReply ? [{ name: 'dawn-raf', core: 'dawn', pacing: 'raf' }] : []),
];
const sceneLanes = scene => wasmReply && scene === 'interactive-cubes'
  ? [...lanes, ...['base', 'task'].flatMap(build => paces.map(pacing => ({
    name: `${build}-rust-${pacing}-two-stage`, build, core: 'rust', pacing, policy: 'auto-two-stage',
  })))] : lanes;
const runtimeDiff = execFileSync('git', ['diff', cubeSlices ? baseRef : 'HEAD',
  '--', 'packages', 'crates', 'native', ':!*.test.ts']);
const files = ['artifacts/compiler/compiler.mjs', 'artifacts/compiler/compiler.wasm',
  'artifacts/core-wasm/refral_core.wasm', 'artifacts/node-dawn/refral.node', 'artifacts/node-dawn/refral-node.mjs'];
const fingerprints = dir => Object.fromEntries(files.map(file => [file, hash(readFileSync(resolve(dir, file)))]));
const taskHashes = fingerprints(task);
let baseArtifacts;
if (base) {
  assert(head(base).startsWith(baseRef));
  assert.equal(run('git', ['-C', base, 'status', '--porcelain']), '');
  const baseHashes = fingerprints(base);
  if (wasmReply) {
    const wasm = 'artifacts/core-wasm/refral_core.wasm';
    assert.notEqual(baseHashes[wasm], taskHashes[wasm]);
    assert.deepEqual({ ...baseHashes, [wasm]: taskHashes[wasm] }, taskHashes);
    baseArtifacts = baseHashes;
  } else if (cubeSlices) {
    const shared = files.slice(0, 3);
    for (const file of shared) assert.equal(baseHashes[file], taskHashes[file]);
    assert.notEqual(baseHashes['artifacts/node-dawn/refral.node'], taskHashes['artifacts/node-dawn/refral.node']);
    baseArtifacts = baseHashes;
  } else assert.deepEqual(baseHashes, taskHashes);
}
const cpu = run('sysctl', ['-n', 'machdep.cpu.brand_string']);
assert.equal(cpu, 'Apple M6');
assert.equal(process.version, 'v24.14.0');
assert(!existsSync(resolve(out, 'environment.json')), 'Use a fresh output directory');
mkdirSync(out, { recursive: true });
const chromium = process.env.CHROMIUM_SRC ?? resolve(process.env.HOME, 'WORKSPACE/chromium/src');
save('environment', { startedAt: new Date().toISOString(), mode, base: base && head(base), head: head(task),
  runtimeDiffSha256: hash(runtimeDiff), artifacts: taskHashes, baseArtifacts, scenarios: scenes,
  lanes, extraInteractiveCubesLanes: sceneLanes('interactive-cubes').slice(lanes.length), warmup, samples, rounds,
  ...(cubeSlices ? { angleArtifacts: Object.fromEntries(['angle.node', 'libprobe_angle.dylib'].map(file =>
    [file, hash(readFileSync(resolve(task, 'artifacts/node-dawn', file)))])) } : {}),
  cpu, os: run('sw_vers', []), node: process.version, v8: process.versions.v8, rust: run('rustc', ['-Vv']),
  chromeVersion, chromeSha256: hash(readFileSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')),
  chromium: Object.fromEntries(['.', 'third_party/dawn', 'third_party/angle'].map(path => [path, head(resolve(chromium, path))])) });
writeFileSync(resolve(out, 'runtime.patch'), runtimeDiff);

const env = { ...process.env };
for (const key of ['REFRAL_BROWSER_CHUNK_DRAWS', 'REFRAL_BROWSER_PACING', 'REFRAL_ALLOW_IMPLICIT_GRADIENT_RUNS',
  'REFRAL_BROWSER_COMBINED_UNIFORMS', 'REFRAL_NODE_TEST_ADDON']) delete env[key];
env.REFRAL_BROWSER_RUN_POLICY = 'auto';
const clocks = ['cpu', 'completed'];
function cell(scene, lane, phase, name) {
  const { core, pacing, build, chunkDraws, policy = 'auto' } = lane;
  const browser = core !== 'dawn' && core !== 'angle';
  const stem = resolve(out, name);
  const count = phase === 'audit' ? 0 : samples;
  const runner = resolve(task, browser ? 'packages/node/chrome-cell.mjs' : 'packages/node/node-cell.mjs');
  const args = [runner, scene, routes[core], ...(!browser ? ['auto'] : []),
    phase, stem, String(warmup), String(count), ...(browser ? [`--pacing=${pacing}`] : pacing === 'raf' ? ['--node-timer'] : [])];
  execFileSync(process.execPath, args, { cwd: build === 'base' ? base : task, stdio: 'inherit',
    env: { ...env, REFRAL_BROWSER_RUN_POLICY: policy,
      ...(chunkDraws === undefined ? {} : { REFRAL_BROWSER_CHUNK_DRAWS: chunkDraws }) } });
  const row = read(stem + '.json');
  assert.equal(row.scene, scene);
  assert.equal(row.glError, 0);
  assert.equal(row.startupGlError ?? 0, 0);
  assert.deepEqual(row.errors, []);
  assert.equal(row.pacing, pacing);
  assert.equal(row.runPolicy ?? row.policy, policy);
  assert.equal(row.allowImplicitGradientDrawRuns, false);
  if (browser) {
    assert.equal(row.version, chromeVersion);
    assert.deepEqual(row.pageErrors, []);
    if (frozen.three.includes(scene)) assert.equal(row.selectedCore, core === 'webgl' ? 'native' : core);
    else assert.equal(row.route, routes[core]);
  }
  if (cores.includes(core)) {
    assert.equal(row.adapter.vendor, 'apple');
    assert.equal(row.adapter.architecture, 'metal-3');
    assert.equal(row.adapter.isFallbackAdapter, false);
  } else assert.match(row.adapter, /Apple M6.*Metal|Metal.*Apple M6/i);
  for (const clock of clocks) {
    assert.equal(row[clock].length, count);
    assert(row[clock].every(ms => Number.isFinite(ms) && ms >= 0));
  }
  return row;
}

const auditKeys = ['draws', 'physicalDraws', 'ordinaryDraws', 'submits', 'chunkSubmits', 'submit', 'beginRenderPass',
  'createTexture', 'createView', 'createCubeView', 'swapchainView', 'createBindGroup', 'createStorageBindGroup',
  'writeBuffer', 'setViewport', 'setScissorRect', 'setBlendConstant', 'draw', 'drawIndexed', 'clearLoadColor',
  'clearLoadDepth', 'clearLoadStencil', 'onSubmittedWorkDone', 'auditSlot0', 'auditSlot3', 'batchDrains', 'batchInputBytes',
  'batchOutputBytes', 'twoStageRows', 'copies', 'copyTextureToTexture'];
const ipc = {}, pixels = [], nativePixels = [];
if (!sweep) for (const scene of scenes) {
  const active = sceneLanes(scene);
  const rows = Object.fromEntries(active.map(lane => [lane.name, cell(scene, lane, 'audit', `pixels/${scene}-${lane.name}`)]));
  const intervals = { warmup: ['beforeWarmup', 'afterWarmup'], flush: ['before', 'afterFlush'], fence: ['before', 'afterFence'] };
  ipc[scene] = Object.fromEntries(active.filter(lane => cores.includes(lane.core)).map(({ name }) => [name,
    Object.fromEntries(Object.entries(intervals).map(([interval, [from, to]]) => [interval,
      Object.fromEntries(auditKeys.map(key => [key, (rows[name][to][key] ?? 0) - (rows[name][from][key] ?? 0)]))]))]));
  if (scene === 'cubemap') for (const row of Object.values(rows)) {
    assert.deepEqual(row.cubeFaces.map(face => face.name).sort(), [...faceNames].sort());
    assert(row.cubeFaces.every(face => face.glError === 0));
  }
  if (cubeSlices && scene === 'cubemap') {
    for (const core of cores) for (const pace of paces) {
      const before = ipc[scene][`base-${core}-${pace}`].flush;
      const after = ipc[scene][`task-${core}-${pace}`].flush;
      assert.deepEqual([before.copies, before.copyTextureToTexture], [6, 6]);
      assert.deepEqual([after.copies, after.copyTextureToTexture, after.createTexture,
        after.createCubeView, after.createView - after.swapchainView, after.createBindGroup], [0, 0, 0, 0, 0, 0]);
    }
    const before = rows['base-dawn-unpaced'].stats, after = rows['dawn-unpaced'].stats;
    assert.equal(before.copies, 6);
    assert.deepEqual([after.copies, after.texture_to_texture_copies, after.texture_allocations, after.texture_views,
      after.sampled_group_allocations], [0, 0, 0, 0, 0]);
    save('cubemap-copy-audit', { browser: ipc[scene], dawn: { before, after } });
  }
  const kinds = ['raw', ...(scene === 'cubemap' ? faceNames.map(name => 'face-' + name) : [])];
  const images = new Map();
  function image(lane, kind) {
    const name = `${scene}-${lane}-${kind}`;
    if (!images.has(name)) {
      const png = PNG.sync.read(readFileSync(resolve(out, 'pixels', name + '.png')));
      const expected = kind === 'raw' ? rows[lane].rgba.raw :
        rows[lane].cubeFaces.find(face => face.name === kind.slice(5)).sha256;
      assert.equal(hash(png.data), expected);
      images.set(name, png);
    }
    return images.get(name);
  }
  for (const core of cores) for (const pacing of paces) {
    const baseLane = `base-${core}-${pacing}`, taskLane = `task-${core}-${pacing}`;
    const a = rows[baseLane], b = rows[taskLane], aCalls = ipc[scene][baseLane].flush, bCalls = ipc[scene][taskLane].flush;
    const assets = scene.startsWith('aquarium') ? aquariumRenderAssets : scene === 'cubemap' ? cubemapRenderAssets : x => x;
    assert.deepEqual(assets(a.assets), assets(b.assets));
    for (const key of ['revision', 'html', 'auditWork', 'ranges', 'views', 'setters', 'tick', 'randomState'])
      assert.deepEqual(a[key], b[key], key);
    assert.equal(bCalls.draws, frozen.externalDraws[scene] ?? b.auditWork[1]);
    if (cubeSlices) {
      for (const key of ['physicalDraws', 'chunkSubmits', 'submits', 'submit', 'swapchainView'])
        assert.equal(bCalls[key], aCalls[key], key);
    } else if (!wasmReply) {
      assert.equal(aCalls.physicalDraws, bCalls.physicalDraws);
      assert(scene === 'aquarium-20k' ? bCalls.chunkSubmits > 0 : bCalls.chunkSubmits === 0);
      assert.equal(bCalls.submits - aCalls.submits, bCalls.chunkSubmits);
      assert.equal(bCalls.submit - aCalls.submit, bCalls.chunkSubmits);
      assert.equal(bCalls.swapchainView, aCalls.swapchainView);
      // Retirement behavior can vary with how many transient buffers a frame
      // uses, but splitting must not increase fence calls.
      assert(bCalls.onSubmittedWorkDone <= aCalls.onSubmittedWorkDone);
    }
    for (const kind of kinds) pixels.push({ scene, baseLane, taskLane, kind,
      ...compare(image(baseLane, kind), image(taskLane, kind)) });
  }
  for (const [a, b] of [['task-js-unpaced', 'task-rust-unpaced'],
    ['task-js-unpaced', 'dawn-unpaced'], ['task-rust-unpaced', 'dawn-unpaced'],
    ...(cubeSlices ? [['base-dawn-unpaced', 'dawn-unpaced'], ['task-js-raf', 'task-rust-raf'],
      ['task-js-raf', 'dawn-unpaced'], ['task-rust-raf', 'dawn-unpaced']] : []),
    ...(wasmReply ? [['task-js-raf', 'task-rust-raf'], ['task-js-raf', 'dawn-raf'], ['task-rust-raf', 'dawn-raf']] : []),
    ...(wasmReply && scene === 'interactive-cubes' ? paces.flatMap(pace => [
      [`base-rust-${pace}-two-stage`, `task-rust-${pace}-two-stage`],
      [`task-rust-${pace}`, `task-rust-${pace}-two-stage`],
    ]) : [])]) {
    for (const kind of kinds) pixels.push({ scene, baseLane: a, taskLane: b, kind,
      ...compare(image(a, kind), image(b, kind)) });
  }
  if (wasmReply) {
    for (const pace of paces) for (const kind of kinds) {
      nativePixels.push({ scene, pace, kind,
        ...compare(image(`webgl-${pace}`, kind), image(`task-rust-${pace}`, kind)) });
    }
    save('native-webgl-pixel-comparison', nativePixels);
  }
  save('ipc-audit', ipc);
  save('pixel-comparison', pixels);
}
assert.equal(pixels.filter(row => row.maxDelta !== 0).length, 0, 'See pixel-comparison.json for raw RGBA mismatch');

function compare(a, b) {
  assert.deepEqual([a.width, a.height], [b.width, b.height]);
  let changedPixels = 0, pixelsOverRgb2 = 0, maxDelta = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const rgb = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]),
      Math.abs(a.data[i + 2] - b.data[i + 2]));
    const max = Math.max(rgb, Math.abs(a.data[i + 3] - b.data[i + 3]));
    changedPixels += Number(max > 0);
    pixelsOverRgb2 += Number(rgb > 2);
    maxDelta = Math.max(maxDelta, max);
  }
  return { changedPixels, pixelsOverRgb2, maxDelta, width: a.width, height: a.height, before: hash(a.data), after: hash(b.data) };
}

const rows = {};
for (let round = 0; round < rounds; round++) {
  for (const [index, scene] of scenes.entries()) {
    const group = rows[scene] ??= {};
    const order = sweep && round % 2 ? lanes.toReversed() : sceneLanes(scene);
    for (let i = 0; i < order.length; i++) {
      const lane = order[(i + round + index) % order.length];
      (group[lane.name] ??= []).push(cell(scene, lane, 'measure', `frames/${round + 1}-${scene}-${lane.name}`));
    }
  }
}
const quantile = (values, p) => values.slice().sort((a, b) => a - b)[Math.ceil(p * values.length) - 1];
const summary = runs => ({
  ...Object.fromEntries(clocks.map(k => [k, [0.5, 0.95].map(p => quantile(runs.flatMap(row => row[k]), p))])),
  ...Object.fromEntries(['timedWallMs', 'dutyCycle', 'effectiveFps'].map(k => [k, quantile(runs.map(row => row[k]), 0.5)])),
});
const timing = Object.fromEntries(Object.entries(rows).map(([scene, group]) => [scene, Object.fromEntries(
  Object.entries(group).map(([lane, runs]) => [lane, { ...summary(runs),
    rounds: runs.map(row => ({ ...summary([row]), timerStep: row.timerStep })) }]))]));
save('timing', timing);
if (!sweep) save('ratios', Object.fromEntries(scenes.map(scene => [scene, Object.fromEntries(
  browserLanes('task').map(({ name, core, pacing }) => {
    const group = timing[scene], before = group[`base-${core}-${pacing}`], after = group[name];
    return [name, Object.fromEntries(clocks.map(clock => [clock, after[clock].map((ms, i) => ms / before[clock][i])]))];
  }))])));

if (wasmReply) save('wasm-js-ratios', Object.fromEntries(scenes.map(scene => [scene, Object.fromEntries(
  ['base', 'task'].flatMap(build => paces.map(pacing => {
    const group = timing[scene], js = group[`${build}-js-${pacing}`], wasm = group[`${build}-rust-${pacing}`];
    return [`${build}-${pacing}`, Object.fromEntries(clocks.map(clock =>
      [clock, wasm[clock].map((ms, i) => ms / js[clock][i])]))];
  })))])));
