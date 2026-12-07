// Run under tools/native-gpu-lock.py. Every cell starts a fresh installed Chrome profile.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { PNG } from 'pngjs';

const [baseArg, outputArg, mode] = process.argv.slice(2);
assert(baseArg && outputArg && [undefined, 'split-only'].includes(mode),
  'Usage: paired.mjs BASE_WORKTREE OUTPUT [split-only]');
const task = process.cwd(), base = resolve(baseArg), out = resolve(outputArg);
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const frozen = read('benchmarks/browser-baseline-v1.json');
const scenes = mode ? ['aquarium', 'aquarium-20k', 'interactive-cubes', 'shapes-four'] :
  [...Object.keys(frozen.externalDraws), ...frozen.three];
const lanes = mode ? ['combined-js', 'task-js', 'combined-rust', 'task-rust'] :
  ['base-js', 'task-rust', 'native', 'task-js', 'base-rust'];
const save = (name, value) => writeFileSync(resolve(out, name + '.json'), JSON.stringify(value, null, 2) + '\n');
const hash = buffer => createHash('sha256').update(buffer).digest('hex');
const run = (command, args, cwd = task) => execFileSync(command, args, { cwd, encoding: 'utf8' }).trim();
const build = cwd => ({
  revision: run('git', ['rev-parse', 'HEAD'], cwd),
  worktree: run('git', ['status', '--porcelain'], cwd),
  compiler: hash(readFileSync(resolve(cwd, 'artifacts/compiler/compiler.wasm'))),
  wasm: read(resolve(cwd, 'artifacts/core-wasm/build.json')),
});
mkdirSync(out, { recursive: true });
const environment = {
  task: build(task), base: build(base), node: process.version, os: run('sw_vers', []),
  cpu: run('sysctl', ['-n', 'machdep.cpu.brand_string']), mode: mode ?? 'paired', lanes, scenes, frozen,
  chromeBinary: hash(readFileSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')),
};
assert.match(environment.base.revision, /^9484a29/);
assert.equal(environment.base.worktree, '');
assert.equal(environment.task.worktree, '', 'Commit candidate before measuring.');
assert.equal(environment.base.compiler, environment.task.compiler);
if (existsSync(resolve(out, 'environment.json'))) assert.deepEqual(environment, read(resolve(out, 'environment.json')));
else save('environment', environment);

function cell(scene, lane, phase, path) {
  const stem = resolve(out, path);
  const route = lane === 'native' ? 'chrome-webgl' : lane.endsWith('-js') ? 'chrome-refral-js' : 'chrome-refral-rust-wasm';
  const cwd = lane.startsWith('base-') ? base : task;
  const combined = lane.startsWith('combined-') ? '1' : '0';
  if (!existsSync(stem + '.json')) execFileSync(process.execPath, [resolve(task, 'packages/node/chrome-cell.mjs'),
    scene, route, phase, stem, String(frozen.warmup), String(phase === 'audit' ? 0 : frozen.samples)],
  { cwd, stdio: 'inherit', env: { ...process.env, REFRAL_BROWSER_COMBINED_UNIFORMS: combined } });
  const result = read(stem + '.json');
  assert.equal(result.version, '158.0.8127.108');
  assert.equal(result.glError, 0);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.pageErrors, []);
  if (typeof result.adapter === 'string') assert.match(result.adapter, /Metal.*Apple M6/i);
  else {
    assert.equal(result.adapter.isFallbackAdapter, false);
    assert.match(JSON.stringify(result.adapter), /apple/i);
  }
  return result;
}

const quantiles = values => {
  assert(values.every(n => Number.isFinite(n) && n >= 0));
  const sorted = values.slice().sort((a, b) => a - b);
  return [0.5, 0.95].map(q => sorted[Math.ceil(q * sorted.length) - 1]);
};
const clocks = ['cpu', 'completed'];
const rows = Object.fromEntries(scenes.map(scene =>
  [scene, Object.fromEntries(lanes.map(lane => [lane, []]))]));
for (let round = 0; round < frozen.rounds; round++) {
  for (const [index, scene] of scenes.entries()) {
    for (let i = 0; i < lanes.length; i++) {
      const lane = lanes[(i + round + index) % lanes.length];
      const row = cell(scene, lane, 'measure', `frames/${round + 1}-${scene}-${lane}`);
      for (const clock of clocks) assert.equal(row[clock].length, frozen.samples);
      rows[scene][lane].push(row);
    }
  }
}
const timing = {}, ratios = {};
for (const [scene, group] of Object.entries(rows)) {
  const summary = timing[scene] = Object.fromEntries(Object.entries(group).map(([lane, runs]) => [lane, {
    ...Object.fromEntries(clocks.map(clock => [clock, quantiles(runs.flatMap(row => row[clock]))])),
    rounds: runs.map(row => ({ ...Object.fromEntries(clocks.map(clock => [clock, quantiles(row[clock])])),
      timerStep: row.timerStep })),
  }]));
  ratios[scene] = Object.fromEntries(['js', 'rust'].map(core => [core,
    Object.fromEntries((mode ? [`combined-${core}`] : [`base-${core}`, 'native']).map(ref => [ref,
      Object.fromEntries(clocks.map(clock => [clock, summary[ref][clock].map((value, i) => ({
        deltaMs: summary[`task-${core}`][clock][i] - value, ratio: summary[`task-${core}`][clock][i] / value,
      }))]))]))]));
}
save('timing', timing);
save('ratios', ratios);

const pixels = [], efficiency = {};
for (const scene of scenes) {
  const audit = Object.fromEntries(lanes.map(lane => [lane, cell(scene, lane, 'audit', `pixels/${scene}-${lane}`)]));
  const work = row => row.auditWork ?? row.ranges;
  for (const row of Object.values(audit)) {
    assert.deepEqual(row.assets, audit['task-js'].assets);
    assert.deepEqual(work(row), work(audit['task-js']));
  }
  efficiency[scene] = Object.fromEntries(lanes.filter(lane => lane !== 'native').map(lane => {
    const row = audit[lane];
    const stats = key => (row.afterFlush[key] ?? 0) - (row.before[key] ?? 0);
    const auditSlot0 = stats('auditSlot0'), auditSlot3 = stats('auditSlot3');
    if (lane.startsWith('task-') || lane.startsWith('combined-')) {
      assert.equal(stats('slot0Binds'), auditSlot0);
      assert.equal(stats('slot3Binds'), auditSlot3);
    }
    return [lane, { slot0: auditSlot0, slot3: auditSlot3, draws: stats('draws'), physicalDraws: stats('physicalDraws'),
      rangeRepeats: stats('rangeRepeats'), cleanRangeRepeats: stats('cleanRangeRepeats'),
      rangePrefixMisses: stats('rangePrefixMisses'), bindGroups: stats('bindGroups') }];
  }));
  for (const core of ['js', 'rust']) {
    const reference = `${mode ? 'combined' : 'base'}-${core}`;
    const candidate = `task-${core}`;
    for (const kind of ['raw', audit[candidate].rgba.canvasOnly ? 'canvas-only' : 'presented',
      ...(audit[candidate].cubeFaces ?? []).map(face => 'face-' + face.name)]) {
      const compare = (a, b) => {
        const [before, after] = [a, b].map(lane =>
          PNG.sync.read(readFileSync(resolve(out, `pixels/${scene}-${lane}-${kind}.png`))));
        assert.deepEqual([before.width, before.height], [after.width, after.height]);
        let changedPixels = 0, changedChannels = 0, maxDelta = 0, pixelsOverRgb2 = 0;
        for (let i = 0; i < before.data.length; i += 4) {
          let changed = false, above = false;
          for (let c = 0; c < 4; c++) {
            const delta = Math.abs(after.data[i + c] - before.data[i + c]);
            changed ||= delta !== 0;
            above ||= c < 3 && delta > 2;
            changedChannels += Number(delta !== 0);
            maxDelta = Math.max(maxDelta, delta);
          }
          changedPixels += Number(changed);
          pixelsOverRgb2 += Number(above);
        }
        pixels.push({ scene, a, b, kind, changedPixels, changedChannels, maxDelta, pixelsOverRgb2,
          totalPixels: before.width * before.height, before: hash(before.data), after: hash(after.data) });
      };
      compare(reference, candidate);
      if (!mode) compare('native', candidate);
    }
  }
  save('pixel-comparison', pixels);
  save('efficiency', efficiency);
}
assert(pixels.filter(row => row.a !== 'native').every(row => row.changedPixels === 0), 'Same-route pixel differences');
