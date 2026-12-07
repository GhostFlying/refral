// Run from the task worktree under tools/native-gpu-lock.py.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PNG } from 'pngjs';
import { aquariumRenderAssets, cubemapRenderAssets } from '../../packages/node/fixture.mjs';

const [baseArg, outputArg, strategy] = process.argv.slice(2);
const ipc = strategy === '--ipc-overhaul';
const hotloops = strategy === '--core-hotloops';
const defaultLanes = ipc || hotloops;
const strict = strategy === '--strict-base-parity' || defaultLanes;
assert(strategy === undefined || strict, 'Expected --strict-base-parity, --ipc-overhaul, or --core-hotloops');
assert(baseArg && outputArg, 'Usage: three-backend.mjs BASE_WORKTREE OUTPUT [--strict-base-parity|--ipc-overhaul|--core-hotloops]');
const task = process.cwd(), base = resolve(baseArg), out = resolve(outputArg);
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const frozen = read('benchmarks/browser-baseline-v1.json');
const scenes = [...Object.keys(frozen.externalDraws), ...frozen.three];
const baseLanes = ['base-js', 'base-rust', 'base-dawn', ...(!defaultLanes ? ['base-dawn-guard'] : [])];
const taskLanes = ['task-js', 'task-rust', 'task-dawn', ...(!defaultLanes ? ['task-dawn-guard'] : []), 'native', 'metal'];
const run = (cmd, args, cwd = task) => execFileSync(cmd, args, { cwd, encoding: 'utf8' }).trim();
const hash = data => createHash('sha256').update(data).digest('hex');
const save = (name, obj) => writeFileSync(resolve(out, name + '.json'), JSON.stringify(obj, null, 2) + '\n');
const files = ['artifacts/compiler/compiler.wasm', 'artifacts/core-wasm/refral_core.wasm',
  'artifacts/node-dawn/refral.node', 'artifacts/node-dawn/refral-node.mjs',
  'artifacts/node-dawn/angle.node', 'artifacts/node-dawn/libprobe_angle.dylib'];
const runtimeChanges = ['examples/three-context.ts', 'native', 'crates', 'packages/*/src/*.ts', ':!*.test.ts'];
const revision = cwd => ({
  head: run('git', ['rev-parse', 'HEAD'], cwd),
  runtimeDiff: hash(run('git', ['diff', 'HEAD', '--', ...runtimeChanges], cwd)),
  hashes: Object.fromEntries(files.map(path => [path, hash(readFileSync(resolve(cwd, path)))])),
});
const chromium = process.env.CHROMIUM_SRC ?? resolve(process.env.HOME, 'WORKSPACE/chromium/src');
const environment = {
  base: revision(base), task: revision(task), frozen, strict, ipc, ...(hotloops ? { hotloops } : {}), node: process.version, v8: process.versions.v8,
  os: run('sw_vers', []), cpu: run('sysctl', ['-n', 'machdep.cpu.brand_string']), rust: run('rustc', ['-Vv']),
  chromium: Object.fromEntries(['.', 'third_party/dawn', 'third_party/angle'].map(path =>
    [path, run('git', ['rev-parse', 'HEAD'], resolve(chromium, path))])),
  chromeBinary: hash(readFileSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')),
};
if (!strict) assert.match(environment.base.head, /^5f8f038/);
if (ipc) assert.match(environment.base.head, /^7d29b50/);
if (hotloops) assert.match(environment.base.head, /^4df86ec/);
assert.equal(environment.base.runtimeDiff, hash(''));
mkdirSync(out, { recursive: true });
const environmentPath = resolve(out, 'environment.json');
if (existsSync(environmentPath)) assert.deepEqual(read(environmentPath), environment);
else save('environment', environment);

function cell(scene, lane, phase, name) {
  const stem = resolve(out, name);
  const cwd = lane.startsWith('base-') ? base : task;
  const route = lane === 'native' ? 'chrome-webgl' : lane === 'metal' ? 'angle-metal' :
    lane.includes('-js') ? 'chrome-refral-js' : lane.includes('-rust') ? 'chrome-refral-rust-wasm' : 'rust-dawn';
  const policy = lane.endsWith('-guard') ? 'auto-two-stage' : lane.endsWith('-ordinary') ? 'ordinary' :
    lane.endsWith('-forced') ? 'two-stage' : 'auto';
  const browser = route.startsWith('chrome-');
  const args = browser ? [resolve(task, 'packages/node/chrome-cell.mjs'), scene, route] :
    ['packages/node/node-cell.mjs', scene, route, policy];
  const samples = phase === 'audit' ? 0 : frozen.samples;
  if (!existsSync(stem + '.json')) execFileSync(process.execPath,
    [...args, phase, stem, String(frozen.warmup), String(samples)],
    { cwd, stdio: 'inherit', env: { ...process.env, REFRAL_BROWSER_RUN_POLICY: policy } });
  const row = read(stem + '.json');
  assert.equal(row.glError, 0);
  assert.deepEqual(row.errors, []);
  assert.equal(row.warmup, frozen.warmup);
  assert.equal(row.samples, samples);
  if (browser) {
    assert.equal(row.version, '158.0.8127.108');
    assert.deepEqual(row.pageErrors, []);
  }
  if (typeof row.adapter === 'string') assert.match(row.adapter, /Apple M6.*Metal|Metal.*Apple M6/i);
  else {
    assert.equal(row.adapter.isFallbackAdapter, false);
    assert.match(JSON.stringify(row.adapter), /apple/i);
  }
  return row;
}

const samePose = (scene, a, b) => {
  const assets = scene.startsWith('aquarium') ? aquariumRenderAssets :
    scene === 'cubemap' ? cubemapRenderAssets : value => value;
  assert.deepEqual(assets(a.assets), assets(b.assets));
  assert.deepEqual(a.auditWork ?? a.ranges, b.auditWork ?? b.ranges);
  assert.deepEqual(a.views, b.views);
  assert.equal(a.setters, b.setters);
  assert.equal(a.tick, b.tick);
  assert.equal(a.randomState, b.randomState);
};
function compare(a, b) {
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
const drawCounts = row => {
  const stats = row.stats ?? Object.fromEntries(Object.entries(row.afterFlush)
    .map(([key, value]) => [key, value - (row.before[key] ?? 0)]));
  const logical = stats.draws ?? stats.logical_draws ?? row.auditWork?.[1] ?? row.ranges.length;
  return { logical, physical: stats.physicalDraws ?? stats.physical_draws ?? logical,
    fused: stats.fusedDraws ?? stats.fused_rows ?? 0, twoStage: stats.twoStageRows ?? stats.two_stage_rows ?? 0,
    ...(strict && stats.batch_commands !== undefined ? { batchCommands: stats.batch_commands,
      batchBytes: stats.batch_bytes, batchDrains: stats.batch_drains,
      batchFallbacks: stats.batch_fallbacks, twoStageReplay: stats.two_stage_fallback_rows } : {}) };
};
const audits = {}, ipcAudit = {}, pixels = [];
const auditedScenes = ['cubemap', 'animometer-attrib-256', 'shapes-four', 'aquarium', 'interactive-cubes'];
const guardLanes = ['base-js-guard', 'base-rust-guard', 'task-js-guard', 'task-rust-guard'];
const ipcKeys = ['createTexture', 'createView', 'createCubeView', 'swapchainView', 'createBindGroup',
  'createStorageBindGroup', 'writeBuffer', 'setViewport', 'setScissorRect', 'setBlendConstant', 'draw', 'drawIndexed',
  'clearLoadColor', 'clearLoadDepth', 'clearLoadStencil', 'onSubmittedWorkDone'];
for (const scene of scenes) {
  const lanes = [...baseLanes, ...taskLanes];
  const cube = scene === 'interactive-cubes';
  const aquarium = scene === 'aquarium-20k';
  if (ipc && auditedScenes.includes(scene)) lanes.push(...guardLanes);
  if (!strict && cube) lanes.push('task-js-guard', 'task-rust-guard');
  if (!strict && (cube || aquarium)) for (const core of ['js', 'rust', 'dawn']) {
    lanes.push('task-' + core + '-ordinary', 'task-' + core + '-forced');
    if (aquarium && core !== 'dawn') lanes.push('base-' + core + '-ordinary', 'task-' + core + '-guard');
  }
  const audit = Object.fromEntries(lanes.map(lane => [lane, cell(scene, lane, 'audit', `pixels/${scene}-${lane}`)]));
  audits[scene] = Object.fromEntries(lanes.map(lane => [lane, drawCounts(audit[lane])]));
  if (defaultLanes) ipcAudit[scene] = Object.fromEntries(lanes.filter(lane => /-(js|rust)(-guard)?$/.test(lane)).map(lane => {
    const row = audit[lane];
    return [lane, Object.fromEntries(ipcKeys.map(key => [key, row.afterFlush[key] - row.before[key]]))];
  }));
  const pair = (a, b, expectation) => {
    samePose(scene, audit[a], audit[b]);
    const presentation = audit[a].rgba.canvasOnly && audit[b].rgba.canvasOnly ? 'canvas-only' : 'presented';
    const kinds = ['raw'];
    if (a !== 'metal' && b !== 'metal' && (a.includes('dawn') === b.includes('dawn'))) kinds.push(presentation);
    if (audit[a].cubeFaces && audit[b].cubeFaces) kinds.push(...audit[a].cubeFaces.map(face => 'face-' + face.name));
    for (const kind of kinds) {
      const decode = lane => PNG.sync.read(readFileSync(resolve(out, `pixels/${scene}-${lane}-${kind}.png`)));
      pixels.push({ scene, a, b, kind, expectation, ...compare(decode(a), decode(b)) });
    }
  };
  for (const core of ['js', 'rust', 'dawn']) {
    const differsAtBase = !strict && aquarium && core !== 'dawn';
    pair('base-' + core, 'task-' + core, differsAtBase ? 'intentional-guard-change' : 'exact');
    if (differsAtBase) pair('base-' + core + '-ordinary', 'task-' + core, 'exact');
    if (!strict && (cube || aquarium)) {
      for (const policy of ['ordinary', 'forced', 'guard']) pair('task-' + core, 'task-' + core + '-' + policy, 'exact');
    }
    pair('native', 'task-' + core, cube ? 'exact' : 'differential');
  }
  pair('native', 'metal', 'differential');
  pair('task-js', 'task-rust', 'differential');
  pair('task-js', 'task-dawn', 'differential');
  if (ipc) {
    if (auditedScenes.includes(scene)) for (const core of ['js', 'rust'])
      pair('base-' + core + '-guard', 'task-' + core + '-guard', 'exact');
  }
  if (defaultLanes) save('ipc-audit', ipcAudit);
  else {
    pair('base-dawn-guard', 'task-dawn-guard', 'exact');
    pair('task-dawn', 'task-dawn-guard', 'exact');
  }
  save('draw-counts', audits);
  save('pixel-comparison', pixels);
}

const quantiles = values => {
  const sorted = values.slice().sort((a, b) => a - b);
  assert(sorted.every(n => Number.isFinite(n) && n >= 0));
  return [0.5, 0.95].map(q => sorted[Math.ceil(q * sorted.length) - 1]);
};
const clocks = ['cpu', 'completed'];
const rows = {};
for (let round = 0; round < frozen.rounds; round++) {
  for (const [index, scene] of scenes.entries()) {
    const lanes = [...baseLanes, ...taskLanes];
    if (ipc && scene === 'interactive-cubes') lanes.push(...guardLanes);
    if (strict && !defaultLanes) lanes.push('task-dawn-aa');
    else if (!strict && scene === 'interactive-cubes') lanes.push('task-js-guard', 'task-rust-guard');
    for (let i = 0; i < lanes.length; i++) {
      const lane = lanes[(i + round + index) % lanes.length];
      const row = cell(scene, lane, 'measure', `frames/${round + 1}-${scene}-${lane}`);
      for (const clock of clocks) assert.equal(row[clock].length, frozen.samples);
      const group = rows[scene] ??= {};
      (group[lane] ??= []).push(row);
    }
  }
}
const timing = {}, ratios = {}, guardNoise = {};
for (const [scene, group] of Object.entries(rows)) {
  const summary = timing[scene] = Object.fromEntries(Object.entries(group).map(([lane, runs]) => [lane, {
    ...Object.fromEntries(clocks.map(clock => [clock, quantiles(runs.flatMap(row => row[clock]))])),
    rounds: runs.map(row => ({ ...Object.fromEntries(clocks.map(clock => [clock, quantiles(row[clock])])),
      timerStep: row.timerStep })),
  }]));
  ratios[scene] = Object.fromEntries(Object.entries(summary).filter(([lane]) => lane !== 'native').map(([lane, values]) =>
    [lane, Object.fromEntries(['native', 'metal', lane.replace(/^task-/, 'base-')]
      .filter((ref, i, refs) => ref !== lane && summary[ref] && refs.indexOf(ref) === i)
      .map(ref => [ref, Object.fromEntries(clocks.map(clock => [clock, values[clock].map((value, i) => ({
        deltaMs: value - summary[ref][clock][i], ratio: value / summary[ref][clock][i],
      }))]))]))]));
  if (strict && !defaultLanes) {
    const auto = summary['task-dawn'], aa = summary['task-dawn-aa'], guard = summary['task-dawn-guard'];
    guardNoise[scene] = Object.fromEntries(clocks.map(clock => [clock, [0, 1].map(i => {
      const delta = (left, right) => left[clock][i] - right[clock][i];
      const pooled = delta(guard, auto);
      const perRound = guard.rounds.map((row, r) => delta(row, auto.rounds[r]));
      const control = aa.rounds.map((row, r) => delta(row, auto.rounds[r]));
      const envelope = Math.max(...[delta(aa, auto), ...control].map(Math.abs));
      return { pooled, perRound, control, envelope,
        slowdown: pooled > envelope && perRound.filter(d => d > 0).length >= 2 };
    })]));
  }
}
save('timing', timing);
save('ratios', ratios);
if (strict && !defaultLanes) save('guard-noise', guardNoise);
assert(pixels.filter(row => row.expectation === 'exact').every(row => row.maxDelta === 0),
  'Unexpected pixel difference in pixel-comparison.json');
