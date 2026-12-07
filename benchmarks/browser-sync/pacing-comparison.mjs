// Run from a clean Task 192 checkout under tools/native-gpu-lock.py.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PNG } from 'pngjs';
import { faceNames } from '../../packages/node/cubemap-audit.mjs';
import { aquariumRenderAssets, cubemapRenderAssets, hash } from '../../packages/node/fixture.mjs';
import { frameTiming } from '../../packages/node/src/pacing.ts';

const [output, ...rest] = process.argv.slice(2);
assert(output && !rest.length, 'Usage: node benchmarks/browser-sync/pacing-comparison.mjs OUTPUT');
const out = resolve(output);
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const save = (name, data) => writeFileSync(resolve(out, name + '.json'), JSON.stringify(data, null, 2) + '\n');
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8' }).trim();
const git = (...args) => run('git', args);
const runtime = '211e8e0cecd878964427e15c30675c1ec72c122b';
const chromeVersion = '158.0.8127.108';
const chromeBinary = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const frozen = read('benchmarks/browser-baseline-v1.json');
const scenes = [...Object.keys(frozen.externalDraws), ...frozen.three];
const { rounds, warmup, samples } = frozen;
assert.deepEqual([scenes.length, rounds, warmup, samples], [8, 3, 30, 120]);
const routes = {
  native: 'chrome-webgl', js: 'chrome-refral-js', rust: 'chrome-refral-rust-wasm',
  'node-dawn': 'rust-dawn', 'node-metal': 'angle-metal',
};
const cores = ['native', 'js', 'rust'];
const lanes = [
  ...cores.flatMap(core => ['raf', 'unpaced'].map(pacing => ({
    name: `${core}-${pacing}`, route: routes[core], core, pacing, browser: true,
  }))),
  ...['node-dawn', 'node-metal'].map(name => ({ name, route: routes[name], pacing: 'unpaced', browser: false })),
];
const policy = 'auto';
const allowImplicitGradientDrawRuns = false;
const pins = {
  'artifacts/compiler/compiler.mjs': '3ca109c7d301a3f928ba8504993a26b3cae9211399a01c7e7fd38cffc3a9a969',
  'artifacts/compiler/compiler.wasm': 'd62226acfc67938a6d5cec1e5ee0e9c56d99636e2151ba097eafc73a03bf2a14',
  'artifacts/core-wasm/refral_core.wasm': '9dc718a112cdab1fe99a4d28ec6b91eb8e67db14fbc604dfdd3cdc49b711db84',
  'artifacts/node-dawn/refral.node': '90d734531f1a929a3588bfe15a524d423c3d94b8f39bd336a01cb5de59347af0',
  'artifacts/node-dawn/refral-node.mjs': 'a2d115ab5eabd6165809e683b20f47afe32983dae1bb6ba93112fcafeba0279a',
  'artifacts/node-dawn/angle.node': '1343538e79160844f4e27a07ea0285ee0e887220b7e3d2241ae3e23394b9b493',
  'artifacts/node-dawn/libprobe_angle.dylib': '1f2a464197d4a3b29be0f817810d3b2a86c2a679cf224004f5097bb9363bedb8',
};
function checkCheckout() {
  assert.equal(git('status', '--porcelain'), '', 'Run from a clean checkout');
  git('diff', '--exit-code', runtime, 'HEAD', '--', 'crates', 'native', 'examples',
    'packages/browser-host', 'packages/compiler', 'packages/core-api', 'packages/core-js', 'packages/core-wasm', 'packages/webgl',
    'benchmarks/browser-baseline-v1.json', 'benchmarks/three-frozen.ts', 'benchmarks/three-large.ts', 'fixtures.lock.json');
  return git('rev-parse', 'HEAD');
}
function checkArtifacts() {
  for (const [path, expected] of Object.entries(pins))
    assert.equal(hash(readFileSync(path)), expected, `Unexpected SHA-256 for ${path}; use the Task 192 pinned build`);
}
const head = checkCheckout();
checkArtifacts();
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
save('environment', { startedAt: new Date().toISOString(), head, runtime, frozen, lanes, policy, allowImplicitGradientDrawRuns,
  cpuModel, os: run('sw_vers', []), node: process.version, v8: process.versions.v8, nodeAbi: process.versions.modules,
  rust: run('rustc', ['-Vv']), chromeVersion, chromeBinarySha256: hash(readFileSync(chromeBinary)), chromium, sha256: pins });

const env = { ...process.env, REFRAL_BROWSER_RUN_POLICY: policy };
for (const name of ['REFRAL_ALLOW_IMPLICIT_GRADIENT_RUNS', 'REFRAL_BROWSER_COMBINED_UNIFORMS',
  'REFRAL_BROWSER_PACING', 'REFRAL_NODE_TEST_ADDON']) delete env[name];
const clocks = ['cpu', 'completed'];
function cell(scene, lane, phase, name) {
  const { route, browser, pacing } = lane;
  const stem = resolve(out, name);
  const count = phase === 'audit' ? 0 : samples;
  const args = browser ? ['packages/node/chrome-cell.mjs', scene, route] : ['packages/node/node-cell.mjs', scene, route, policy];
  execFileSync(process.execPath, [...args, phase, stem, String(warmup), String(count), ...(browser ? [`--pacing=${pacing}`] : [])],
    { stdio: 'inherit', env });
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
  } else assert.equal(row.route, `node-${route}`);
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
    fused: stats.fusedDraws ?? stats.fused_rows ?? 0, twoStage: stats.twoStageRows ?? stats.two_stage_rows ?? 0 };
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
const exactPairs = [
  ...cores.map(core => [`${core}-raf`, `${core}-unpaced`]),
  ['js-unpaced', 'rust-unpaced'], ['js-unpaced', 'node-dawn'], ['rust-unpaced', 'node-dawn'],
];
for (const scene of scenes) {
  const audit = Object.fromEntries(lanes.map(lane => [lane.name, cell(scene, lane, 'audit', `pixels/${scene}-${lane.name}`)]));
  draws[scene] = Object.fromEntries(Object.entries(audit).map(([lane, row]) => [lane, drawCounts(row)]));
  ipcAudit[scene] = Object.fromEntries(['js', 'rust'].map(core => [
    core, compareIpc(audit[`${core}-raf`], audit[`${core}-unpaced`]),
  ]));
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
if (mismatches.length) console.error(`${mismatches.length} exact comparisons differed. Collecting timings for diagnosis.`);

const rows = {};
for (let round = 0; round < rounds; round++) {
  for (const [index, scene] of scenes.entries()) {
    const group = rows[scene] ??= {};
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
const pairs = [
  ...cores.map(core => [`${core}-unpaced`, `${core}-raf`]),
  ...['js', 'rust'].flatMap(core => ['raf', 'unpaced'].map(pacing => [`${core}-${pacing}`, `native-${pacing}`])),
  ...['js', 'rust'].flatMap(core => ['node-dawn', 'node-metal'].map(node => [`${core}-unpaced`, node])),
  ['node-dawn', 'node-metal'],
];
const timing = {}, ratios = {};
for (const [scene, group] of Object.entries(rows)) {
  const summary = timing[scene] = Object.fromEntries(Object.entries(group).map(([lane, runs]) => [lane, {
    ...Object.fromEntries(clocks.map(clock => [clock, quantiles(runs.flatMap(row => row[clock]))])),
    ...Object.fromEntries(wallMetrics.map(key => [key, quantiles(runs.map(row => row[key]), [0.5])[0]])),
    rounds: runs.map(row => ({ ...Object.fromEntries(clocks.map(clock => [clock, quantiles(row[clock])])),
      ...Object.fromEntries(wallMetrics.map(key => [key, row[key]])), timerStep: row.timerStep })),
  }]));
  ratios[scene] = Object.fromEntries(pairs.map(([a, b]) => [`${a}/${b}`,
    Object.fromEntries(clocks.map(clock => [clock, summary[a][clock].map((value, i) => {
      const ref = summary[b][clock][i];
      return { ratio: ref === 0 ? null : value / ref, deltaMs: value - ref };
    })]))]));
}
save('timing', timing);
save('ratios', ratios);
checkArtifacts();
assert.equal(checkCheckout(), head);
assert.equal(mismatches.length, 0, 'Unexpected exact pixel differences in pixel-comparison.json');
