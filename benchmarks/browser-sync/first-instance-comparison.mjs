// Run from the Task 193 checkout under tools/native-gpu-lock.py.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PNG } from 'pngjs';
import { faceNames } from '../../packages/node/cubemap-audit.mjs';
import { aquariumRenderAssets, cubemapRenderAssets, hash } from '../../packages/node/fixture.mjs';
import { frameTiming } from '../../packages/node/src/pacing.ts';

const [baseArg, output, ...rest] = process.argv.slice(2);
const aquariumOnly = rest[0] === '--aquarium-browser-only';
assert(baseArg && output && rest.length === Number(aquariumOnly),
  'Usage: node benchmarks/browser-sync/first-instance-comparison.mjs BASE OUTPUT [--aquarium-browser-only]');
const task = process.cwd(), base = resolve(baseArg);
const out = resolve(output);
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const save = (name, data) => writeFileSync(resolve(out, name + '.json'), JSON.stringify(data, null, 2) + '\n');
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8' }).trim();
const git = (...args) => run('git', args);
const baseRef = '1790264';
const chromeVersion = '158.0.8127.108';
const chromeBinary = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const frozen = read('benchmarks/browser-baseline-v1.json');
const frozenScenes = [...Object.keys(frozen.externalDraws), ...frozen.three];
const scenes = aquariumOnly ? ['aquarium', 'aquarium-20k'] : frozenScenes;
const { rounds, warmup, samples } = frozen;
assert.deepEqual([frozenScenes.length, rounds, warmup, samples], [8, 3, 30, 120]);
const routes = {
  native: 'chrome-webgl', js: 'chrome-refral-js', rust: 'chrome-refral-rust-wasm',
  'node-dawn': 'rust-dawn', 'node-metal': 'angle-metal',
};
const cores = ['native', 'js', 'rust'];
const paces = ['raf', 'unpaced'];
const routeLane = (core, pacing, build = 'task', policy = 'auto') => ({
  name: `${build}-${core}-${pacing}${policy === 'auto' ? '' : '-' + policy}`,
  route: routes[core], core, pacing, build, policy, browser: cores.includes(core),
});
const testedCores = aquariumOnly ? ['js', 'rust'] : ['js', 'rust', 'node-dawn'];
const controls = aquariumOnly ? [] : ['native', 'node-metal'];
const primaryLanes = [
  ...['base', 'task'].flatMap(build => testedCores.flatMap(core => paces.map(pacing => routeLane(core, pacing, build)))),
  ...controls.flatMap(core => paces.map(pacing => routeLane(core, pacing, 'control'))),
];
const lanesFor = scene => scene === 'interactive-cubes' ? [...primaryLanes,
  ...testedCores.flatMap(core => paces.map(pacing => routeLane(core, pacing, 'task', 'auto-two-stage')))] : primaryLanes;
const allowImplicitGradientDrawRuns = false;
const files = ['artifacts/compiler/compiler.mjs', 'artifacts/compiler/compiler.wasm',
  'artifacts/core-wasm/refral_core.wasm', 'artifacts/node-dawn/refral.node',
  'artifacts/node-dawn/refral-node.mjs', 'artifacts/node-dawn/angle.node', 'artifacts/node-dawn/libprobe_angle.dylib'];
const revision = cwd => ({
  head: git('-C', cwd, 'rev-parse', 'HEAD'),
  runtimeDiffSha256: hash(execFileSync('git', ['diff', 'HEAD', '--', 'crates', 'native', 'packages', 'examples',
    ':!*.test.ts'], { cwd })),
  sha256: Object.fromEntries(files.map(path => [path, hash(readFileSync(resolve(cwd, path)))])),
});
const revisions = { base: revision(base), task: revision(task) };
assert(revisions.base.head.startsWith(baseRef));
assert.equal(git('-C', base, 'status', '--porcelain'), '');
for (const path of files.slice(0, 3))
  assert.equal(revisions.base.sha256[path], revisions.task.sha256[path], path);
assert.equal(process.arch, 'arm64');
assert.equal(process.version, 'v24.14.0');
assert.equal(process.versions.v8, '13.6.233.17-node.41');
const cpuModel = run('sysctl', ['-n', 'machdep.cpu.brand_string']);
assert.equal(cpuModel, 'Apple M6');
const chromiumRoot = process.env.CHROMIUM_SRC ?? resolve(process.env.HOME, 'WORKSPACE/chromium/src');
const chromium = {
  '.': '77a6c69fa3d914688d149bfa4f427f9be4bcc1cb',
  'third_party/dawn': '922930e3193753e58591f14a96ab116e5d630964',
  'third_party/angle': 'd1c0f87e4626e19a4803cda526afa7eeffbe109a',
};
for (const [path, revision] of Object.entries(chromium))
  assert.equal(git('-C', resolve(chromiumRoot, path), 'rev-parse', 'HEAD'), revision, `Unpinned native dependency ${path}`);
assert(!existsSync(resolve(out, 'environment.json')), 'Use a fresh campaign output directory');
mkdirSync(out, { recursive: true });
save('environment', { startedAt: new Date().toISOString(), revisions, frozen, aquariumOnly, lanes: Object.fromEntries(scenes.map(scene => [scene, lanesFor(scene)])), allowImplicitGradientDrawRuns,
  cpuModel, os: run('sw_vers', []), node: process.version, v8: process.versions.v8, nodeAbi: process.versions.modules,
  rust: run('rustc', ['-Vv']), chromeVersion, chromeBinarySha256: hash(readFileSync(chromeBinary)), chromium });

const env = { ...process.env };
for (const name of ['REFRAL_ALLOW_IMPLICIT_GRADIENT_RUNS', 'REFRAL_BROWSER_COMBINED_UNIFORMS',
  'REFRAL_BROWSER_PACING', 'REFRAL_NODE_TEST_ADDON']) delete env[name];
const clocks = ['cpu', 'completed'];
function cell(scene, lane, phase, name) {
  const { route, browser, pacing, policy, build } = lane;
  const stem = resolve(out, name);
  const count = phase === 'audit' ? 0 : samples;
  const args = browser ? ['packages/node/chrome-cell.mjs', scene, route] : ['packages/node/node-cell.mjs', scene, route, policy];
  args[0] = resolve(task, args[0]);
  execFileSync(process.execPath, [...args, phase, stem, String(warmup), String(count), ...(browser ? [`--pacing=${pacing}`] : pacing === 'raf' ? ['--node-timer'] : [])],
    { cwd: build === 'base' ? base : task, stdio: 'inherit', env: { ...env, REFRAL_BROWSER_RUN_POLICY: policy } });
  const row = read(stem + '.json');
  assert.equal(row.scene, scene);
  assert.equal(row.glError, 0);
  assert.equal(row.startupGlError ?? 0, 0);
  assert.deepEqual(row.errors, []);
  assert.equal(row.warmup, warmup);
  assert.equal(row.samples, count);
  assert.equal(row.pacing, pacing);
  assert.equal(row.runPolicy ?? row.policy, policy);
  assert.equal(row.allowImplicitGradientDrawRuns, allowImplicitGradientDrawRuns);
  if (browser) {
    assert.equal(row.version, chromeVersion);
    assert.deepEqual(row.pageErrors, []);
    if (frozen.three.includes(scene)) assert.equal(row.selectedCore, lane.core);
    else assert.equal(row.route, route);
  } else {
    assert.equal(row.route, `node-${route}`);
    assert.equal(row.pacingSource, pacing === 'raf' ? 'node-timer-60hz' : 'node-loop');
  }
  if (browser && route !== 'chrome-webgl') {
    assert.equal(row.adapter.vendor, 'apple');
    assert.equal(row.adapter.architecture, 'metal-3');
    assert.equal(row.adapter.isFallbackAdapter, false);
  } else assert.match(row.adapter, /Apple M6.*Metal|Metal.*Apple M6/i);
  for (const clock of clocks) {
    assert.equal(row[clock].length, count);
    assert(row[clock].every(value => Number.isFinite(value) && value >= 0));
  }
  if (count) {
    assert(row.timedWallMs > 0 && Number.isFinite(row.timedWallMs));
    const metrics = frameTiming(pacing, row.timedWallMs, row.completed);
    assert.equal(row.effectiveFps, metrics.effectiveFps);
    assert.equal(row.dutyCycle, metrics.dutyCycle);
    assert(row.dutyCycle >= 0 && row.dutyCycle <= 1 + 1e-12);
  } else assert.deepEqual([row.timedWallMs, row.dutyCycle, row.effectiveFps], [null, null, null]);
  return row;
}

function drawCounts(row) {
  const stats = row.stats ?? Object.fromEntries(Object.entries(row.afterFlush)
    .map(([key, value]) => [key, value - (row.before[key] ?? 0)]));
  const logical = stats.draws ?? stats.logical_draws ?? row.auditWork?.[1] ?? row.ranges.length;
  assert.equal(logical, frozen.externalDraws[row.scene] ?? row.auditWork[1]);
  return { logical, physical: stats.physicalDraws ?? stats.physical_draws ?? logical,
    fused: stats.fusedDraws ?? stats.fused_rows ?? 0, twoStage: stats.twoStageRows ?? stats.two_stage_rows ?? 0,
    firstInstance: stats.firstInstanceDraws ?? stats.first_instance_draws ?? 0 };
}

const ipcKeys = ['createTexture', 'createView', 'createCubeView', 'swapchainView', 'createBindGroup', 'createStorageBindGroup',
  'writeBuffer', 'setViewport', 'setScissorRect', 'setBlendConstant', 'draw', 'drawIndexed', 'clearLoadColor',
  'clearLoadDepth', 'clearLoadStencil', 'onSubmittedWorkDone'];
function ipcDelta(before, after) {
  return Object.fromEntries(ipcKeys.map(key => {
    assert(Number.isSafeInteger(before[key]) && Number.isSafeInteger(after[key]), `Missing IPC counter ${key}`);
    return [key, after[key] - before[key]];
  }));
}
function compareIpc(raf, unpaced) {
  const intervals = { warmup: ['beforeWarmup', 'afterWarmup'], auditFlush: ['before', 'afterFlush'],
    auditFence: ['before', 'afterFence'] };
  return Object.fromEntries(Object.entries(intervals).map(([name, [from, to]]) => {
    const a = ipcDelta(raf[from], raf[to]), b = ipcDelta(unpaced[from], unpaced[to]);
    return [name, { raf: a, unpaced: b, delta: ipcDelta(a, b) }];
  }));
}

function samePose(scene, a, b) {
  const assets = scene.startsWith('aquarium') ? aquariumRenderAssets :
    scene === 'cubemap' ? cubemapRenderAssets : value => value;
  assert.deepEqual(assets(a.assets), assets(b.assets));
  assert.equal(a.revision, b.revision);
  assert.equal(a.html, b.html);
  assert.deepEqual(a.auditWork ?? a.ranges, b.auditWork ?? b.ranges);
  for (const key of ['views', 'setters', 'tick', 'randomState']) assert.deepEqual(a[key], b[key]);
}
function comparePixels(a, b) {
  assert.deepEqual([a.width, a.height], [b.width, b.height]);
  let changedPixels = 0, changedChannels = 0, pixelsOverRgb2 = 0, maxDelta = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    let changed = false, above = false;
    for (let c = 0; c < 4; c++) {
      const delta = Math.abs(a.data[i + c] - b.data[i + c]);
      changed ||= delta !== 0;
      above ||= c < 3 && delta > 2;
      changedChannels += Number(delta !== 0);
      maxDelta = Math.max(maxDelta, delta);
    }
    changedPixels += Number(changed);
    pixelsOverRgb2 += Number(above);
  }
  return { changedPixels, changedChannels, pixelsOverRgb2, maxDelta, width: a.width, height: a.height,
    before: hash(a.data), after: hash(b.data) };
}

const draws = {}, ipcAudit = {}, pixels = [];
for (const scene of scenes) {
  const exactPairs = [
    ...testedCores.flatMap(core => paces.map(pacing => [`base-${core}-${pacing}`, `task-${core}-${pacing}`])),
    ...['base', 'task'].flatMap(build => testedCores.map(core => [`${build}-${core}-raf`, `${build}-${core}-unpaced`])),
    ...(scene === 'interactive-cubes' ? testedCores.flatMap(core =>
      paces.map(pacing => [`task-${core}-${pacing}`, `task-${core}-${pacing}-auto-two-stage`])) : []),
  ];
  const audit = Object.fromEntries(lanesFor(scene).map(lane => [lane.name, cell(scene, lane, 'audit', `pixels/${scene}-${lane.name}`)]));
  draws[scene] = Object.fromEntries(Object.entries(audit).map(([lane, row]) => [lane, drawCounts(row)]));
  ipcAudit[scene] = Object.fromEntries(['base', 'task'].flatMap(build => ['js', 'rust'].map(core => [
    `${build}-${core}`, compareIpc(audit[`${build}-${core}-raf`], audit[`${build}-${core}-unpaced`]),
  ])));
  if (scene === 'cubemap') for (const row of Object.values(audit)) {
    assert.deepEqual(row.cubeFaces.map(face => face.name).sort(), [...faceNames].sort());
    assert(row.cubeFaces.every(face => face.glError === 0));
  }
  const kinds = ['raw', ...(scene === 'cubemap' ? faceNames.map(name => 'face-' + name) : [])];
  const images = new Map();
  const decode = (lane, kind) => {
    const key = `${lane}-${kind}`;
    if (!images.has(key)) {
      const image = PNG.sync.read(readFileSync(resolve(out, `pixels/${scene}-${key}.png`)));
      const expected = kind === 'raw' ? audit[lane].rgba.raw :
        audit[lane].cubeFaces.find(face => face.name === kind.slice(5)).sha256;
      assert.equal(hash(image.data), expected);
      images.set(key, image);
    }
    return images.get(key);
  };
  for (const [a, b] of exactPairs) {
    samePose(scene, audit[a], audit[b]);
    for (const kind of kinds) pixels.push({ scene, a, b, kind, expectation: 'exact',
      ...comparePixels(decode(a, kind), decode(b, kind)) });
  }
  save('draw-counts', draws);
  save('ipc-audit', ipcAudit);
  save('pixel-comparison', pixels);
}
const mismatches = pixels.filter(row => row.maxDelta !== 0);
assert.equal(mismatches.length, 0, 'Unexpected exact pixel differences in pixel-comparison.json');

const rows = {};
for (let round = 0; round < rounds; round++) {
  for (const [index, scene] of scenes.entries()) {
    const group = rows[scene] ??= {};
    const lanes = lanesFor(scene);
    for (let i = 0; i < lanes.length; i++) {
      const lane = lanes[(i + round + index) % lanes.length];
      const row = cell(scene, lane, 'measure', `frames/${round + 1}-${scene}-${lane.name}`);
      (group[lane.name] ??= []).push(row);
    }
  }
}
const quantiles = (values, ps = [0.5, 0.95]) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return ps.map(p => sorted[Math.ceil(p * sorted.length) - 1]);
};
const wallMetrics = ['timedWallMs', 'dutyCycle', 'effectiveFps'];
const pairsFor = scene => [
  ...testedCores.flatMap(core => paces.map(pacing => [`task-${core}-${pacing}`, `base-${core}-${pacing}`])),
  ...testedCores.map(core => [`task-${core}-unpaced`, `task-${core}-raf`]),
  ...testedCores.flatMap(core => controls.flatMap(control => paces.map(pacing =>
    [`task-${core}-${pacing}`, `control-${control}-${pacing}`]))),
  ...(scene === 'interactive-cubes' ? testedCores.flatMap(core => paces.map(pacing =>
    [`task-${core}-${pacing}-auto-two-stage`, `task-${core}-${pacing}`])) : []),
];
const timing = {}, ratios = {};
for (const [scene, group] of Object.entries(rows)) {
  const summary = timing[scene] = Object.fromEntries(Object.entries(group).map(([lane, runs]) => [lane, {
    ...Object.fromEntries(clocks.map(clock => [clock, quantiles(runs.flatMap(row => row[clock]))])),
    ...Object.fromEntries(wallMetrics.map(key => [key, quantiles(runs.map(row => row[key]), [0.5])[0]])),
    rounds: runs.map(row => ({ ...Object.fromEntries(clocks.map(clock => [clock, quantiles(row[clock])])),
      ...Object.fromEntries(wallMetrics.map(key => [key, row[key]])), timerStep: row.timerStep })),
  }]));
  ratios[scene] = Object.fromEntries(pairsFor(scene).map(([a, b]) => [`${a}/${b}`,
    Object.fromEntries(clocks.map(clock => [clock, summary[a][clock].map((value, i) => {
      const ref = summary[b][clock][i];
      return { ratio: ref === 0 ? null : value / ref, deltaMs: value - ref };
    })]))]));
}
save('timing', timing);
save('ratios', ratios);
assert.deepEqual({ base: revision(base), task: revision(task) }, revisions);
