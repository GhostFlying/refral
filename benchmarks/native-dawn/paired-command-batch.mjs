// Run through tools/native-gpu-lock.py so the entire rotated campaign has
// exclusive access to the Mini GPU.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PNG } from 'pngjs';

const [baseArg, outputArg] = process.argv.slice(2);
assert(baseArg && outputArg, 'Usage: paired-command-batch.mjs BASE_WORKTREE OUTPUT');
const task = process.cwd(), base = resolve(baseArg), out = resolve(outputArg);
const scenes = ['animometer', 'animometer-attrib-256', 'aquarium', 'aquarium-20k',
  'cubemap', 'suzanne-3000', 'interactive-cubes', 'shapes-four'];
const routes = { base: 'rust-dawn', task: 'rust-dawn', metal: 'angle-metal', dawn: 'angle-dawn' };
const cwd = lane => lane === 'base' ? base : task;
const run = (cmd, args, dir = task) => execFileSync(cmd, args, { cwd: dir, encoding: 'utf8' }).trim();
const save = (name, value) => writeFileSync(resolve(out, name + '.json'), JSON.stringify(value, null, 2) + '\n');
const read = name => JSON.parse(readFileSync(name + '.json', 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const files = ['artifacts/compiler/compiler.wasm', 'artifacts/node-dawn/refral.node',
  'artifacts/node-dawn/refral-node.mjs', 'artifacts/node-dawn/angle.node',
  'artifacts/node-dawn/libprobe_angle.dylib', 'packages/node/node-cell.mjs', 'packages/node/three-cell.mjs'];
const build = dir => ({
  revision: run('git', ['rev-parse', 'HEAD'], dir),
  worktree: run('git', ['status', '--porcelain'], dir),
  hashes: Object.fromEntries(files.map(path => [path, hash(readFileSync(resolve(dir, path)))])),
});
const source = process.env.CHROMIUM_SRC ?? resolve(process.env.HOME, 'WORKSPACE/chromium/src');
mkdirSync(out, { recursive: true });
save('environment', {
  base: build(base), task: build(task), node: process.version, v8: process.versions.v8,
  nodeAbi: process.versions.modules, rust: run('rustc', ['-Vv']), os: run('sw_vers', []),
  cpu: run('sysctl', ['-n', 'machdep.cpu.brand_string']),
  chromium: Object.fromEntries(['.', 'third_party/angle', 'third_party/dawn'].map(path =>
    [path, run('git', ['rev-parse', 'HEAD'], resolve(source, path))])),
  fastApi: process.env.REFRAL_V8_FAST_API ?? '0',
});
assert.match(run('git', ['rev-parse', 'HEAD'], base), /^a1f1b86/);

function cell(scene, lane, policy, mode, name) {
  const stem = resolve(out, name);
  execFileSync(process.execPath, ['packages/node/node-cell.mjs', scene, routes[lane],
    policy, mode, stem, '30', '120'], { cwd: cwd(lane), stdio: 'inherit' });
  const row = read(stem);
  assert.match(row.adapter, /Apple/i);
  return row;
}

const timing = {}, ratios = {}, frames = {};
const quantiles = values => {
  assert.equal(values.length, 360);
  const sorted = values.slice().sort((a, b) => a - b);
  return [0.5, 0.95].map(q => sorted[Math.ceil(q * sorted.length) - 1]);
};
for (let round = 0; round < 3; round++) {
  for (const [index, scene] of scenes.entries()) {
    const lanes = index === 1 ? ['base', 'task', 'metal', 'dawn'] : ['base', 'task', 'metal'];
    for (let i = 0; i < lanes.length; i++) {
      const lane = lanes[(i + round + index) % lanes.length];
      const row = cell(scene, lane, 'auto', 'measure', `native/${round + 1}-${scene}-${lane}`);
      const group = (frames[scene] ??= {});
      (group[lane] ??= []).push(row);
    }
  }
}
for (const [scene, group] of Object.entries(frames)) {
  timing[scene] = Object.fromEntries(Object.entries(group).map(([lane, runs]) => [lane, {
    cpu: quantiles(runs.flatMap(row => row.cpu)),
    completed: quantiles(runs.flatMap(row => row.completed)),
    timerStep: runs.map(row => row.timerStep),
  }]));
  const row = timing[scene];
  ratios[scene] = Object.fromEntries(Object.entries(row).filter(([lane]) => lane !== 'task').map(([lane, reference]) =>
    [lane, Object.fromEntries(['cpu', 'completed'].map(clock => [clock, reference[clock].map((value, i) =>
      ({ deltaMs: row.task[clock][i] - value, ratio: row.task[clock][i] / value }))]))]));
}
save('timing', timing);
save('ratios', ratios);

const pixels = [], efficiency = {};
function compare(scene, policy, kind) {
  const paths = ['base', 'task'].map(lane => resolve(out, `pixels/${scene}-${policy}-${lane}-${kind}.png`));
  const [before, after] = paths.map(path => PNG.sync.read(readFileSync(path)));
  assert.deepEqual([before.width, before.height], [after.width, after.height]);
  let changedPixels = 0, changedChannels = 0, maxDelta = 0;
  for (let i = 0; i < before.data.length; i += 4) {
    let changed = false;
    for (let c = 0; c < 4; c++) {
      const delta = Math.abs(after.data[i + c] - before.data[i + c]);
      changed ||= delta !== 0;
      changedChannels += Number(delta !== 0);
      maxDelta = Math.max(maxDelta, delta);
    }
    changedPixels += Number(changed);
  }
  pixels.push({ scene, policy, kind, changedPixels, changedChannels, maxDelta,
    width: before.width, height: before.height, base: hash(before.data), task: hash(after.data) });
}

for (const scene of scenes) {
  for (const policy of ['auto', 'ordinary']) {
    const [a, b] = ['base', 'task'].map(lane => cell(scene, lane, policy, 'audit', `pixels/${scene}-${policy}-${lane}`));
    assert.deepEqual(a.assets, b.assets);
    assert.deepEqual(a.work ?? a.ranges, b.work ?? b.ranges);
    assert.equal(a.stats.logical_draws, b.stats.logical_draws);
    if (policy === 'auto') efficiency[scene] = Object.fromEntries(
      ['batch_commands', 'batch_drains', 'batch_bytes', 'batch_fallbacks'].map(key => [key, b.stats[key]]));
    for (const kind of ['raw', 'presented', ...(b.cubeFaces ?? []).map(face => 'face-' + face.name)])
      compare(scene, policy, kind);
  }
}
save('efficiency', efficiency);
save('pixel-comparison', pixels);
assert.equal(pixels.length, 44);
assert(pixels.every(row => row.changedPixels === 0), 'Pixel differences in pixel-comparison.json');
