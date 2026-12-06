import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { PNG } from 'pngjs';
import { hash, height, scenes, width } from './fixture.mjs';

const { values } = parseArgs({ options: {
  scenes: { type: 'string', default: scenes.join(',') },
  routes: { type: 'string', default: 'rust-dawn,angle-dawn' },
  output: { type: 'string', default: 'artifacts/node-dawn/task-175' },
  measure: { type: 'boolean', default: false },
  rounds: { type: 'string', default: '3' },
  warmup: { type: 'string', default: '30' },
  samples: { type: 'string', default: '120' },
  'repeat-audit': { type: 'boolean', default: false },
  'no-correctness': { type: 'boolean', default: false },
}});
const selected = values.scenes.split(','), routes = values.routes.split(',');
const rounds = Number(values.rounds), warmup = Number(values.warmup), samples = Number(values.samples);
assert([rounds, warmup, samples].every(n => Number.isSafeInteger(n) && n > 0));
assert(selected.length && selected.every(s => scenes.includes(s)) && new Set(selected).size === selected.length);
assert(routes.length && routes.every(r => ['rust-dawn', 'angle-dawn'].includes(r)) && new Set(routes).size === routes.length);
const artifactRoot = resolve('artifacts/node-dawn');
const output = resolve(values.output);
assert(output.startsWith(artifactRoot + '/'), 'Keep verification output under artifacts/node-dawn/');
mkdirSync(output, { recursive: true });
const digests = Object.fromEntries(['artifacts/compiler/compiler.wasm', 'artifacts/core-wasm/refral_core.wasm',
  'artifacts/node-dawn/refral.node', 'artifacts/node-dawn/refral-node.mjs',
  ...(routes.includes('angle-dawn') ? ['artifacts/node-dawn/angle.node'] : [])]
  .map(path => [path, hash(readFileSync(path))]));
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
function write(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}
write(join(output, 'environment.json'), {
  head: git('rev-parse', 'HEAD'), dirty: git('status', '--short'),
  chrome: '158.0.8127.108', node: process.version,
  macOS: execFileSync('sw_vers', { encoding: 'utf8' }).trim(),
  hardware: execFileSync('sysctl', ['-n', 'machdep.cpu.brand_string'], { encoding: 'utf8' }).trim(),
  selected, routes, rounds, warmup, samples, digests,
  clock: 'ms, virtual rAF tick, callback and explicit flush, then covering GPU completion in the same frame',
  chromium: '77a6c69fa3d914688d149bfa4f427f9be4bcc1cb',
  dawn: '922930e3193753e58591f14a96ab116e5d630964',
  angle: 'd1c0f87e4626e19a4803cda526afa7eeffbe109a',
});
function run(file, ...args) {
  const cmd = spawnSync(process.execPath, [`packages/node/${file}`, ...args.map(String)], { stdio: 'inherit' });
  if (cmd.error) throw cmd.error;
  assert.equal(cmd.status, 0, `${file} ${args.join(' ')} failed (${cmd.signal || cmd.status})`);
}
const chrome = ['chrome-webgl', 'chrome-refral-js', 'chrome-refral-rust-wasm'];
const node = routes.flatMap(route => (route === 'rust-dawn' ? ['auto', 'ordinary'] : ['auto']).map(policy => ({ route, policy })));
const cells = [...node, ...chrome.map(route => ({ route }))];
const label = ({ route, policy }) => policy ? `${route}-${policy}` : route;
function cell(scene, c, mode, stem) {
  if (c.policy) run('node-cell.mjs', scene, c.route, c.policy, mode, stem, warmup, samples);
  else run('chrome-cell.mjs', scene, c.route, mode, stem, warmup, samples);
  return JSON.parse(readFileSync(stem + '.json'));
}

function compare(a, b, heatmap) {
  const first = PNG.sync.read(readFileSync(a)), second = PNG.sync.read(readFileSync(b));
  assert.deepEqual([first.width, first.height, second.width, second.height], [width, height, width, height]);
  const left = first.data, right = second.data;
  const diff = Buffer.alloc(left.length);
  let pixels = 0, alpha = 0, over2 = 0;
  let xMin = width, yMin = height, xMax = -1, yMax = -1, firstDifference = null;
  const max = [0, 0, 0, 0], sum = [0, 0, 0, 0];
  for (let i = 0; i < left.length; i += 4) {
    let different = false, large = false;
    for (let c = 0; c < 4; c++) {
      const d = Math.abs(left[i + c] - right[i + c]);
      max[c] = Math.max(max[c], d);
      sum[c] += d;
      if (d) different = true;
      if (c === 3 && d) alpha++;
      if (c < 3 && d > 2) large = true;
      diff[i + c] = c === 3 ? 255 : Math.min(255, d * 16);
    }
    if (!different) continue;
    pixels++;
    if (large) over2++;
    const x = (i / 4) % width, y = Math.floor(i / (4 * width));
    xMin = Math.min(xMin, x); xMax = Math.max(xMax, x);
    yMin = Math.min(yMin, y); yMax = Math.max(yMax, y);
    firstDifference ??= { x, y, left: [...left.subarray(i, i + 4)], right: [...right.subarray(i, i + 4)] };
    if (diff[i] + diff[i + 1] + diff[i + 2] === 0) diff[i] = 255;
  }
  if (pixels) {
    mkdirSync(dirname(heatmap), { recursive: true });
    writeFileSync(heatmap, PNG.sync.write({ width, height, data: diff }));
  }
  return { rgbaExact: pixels === 0, pixels, alpha, over2, max, mean: sum.map(x => x / (width * height)),
    boundingBox: pixels ? [xMin, yMin, xMax, yMax] : null, firstDifference,
    leftSha256: hash(left), rightSha256: hash(right) };
}

if (routes.includes('rust-dawn') && !values['no-correctness']) run('correctness.mjs');
const picture = [];
const auditRows = [];
const repeatRows = [];
for (const scene of selected) {
  const additional = routes.includes('rust-dawn') ? ['pending', 'rejected', 'ready'].map(policy => ({ route: 'rust-dawn', policy })) : [];
  const work = [...cells, ...additional];
  let common;
  for (const c of work) {
    const stem = join(output, 'audit', scene, label(c));
    const audit = cell(scene, c, 'audit', stem);
    const signature = [audit.tick, audit.randomState, audit.html, audit.ranges, audit.setters];
    if (common) assert.deepEqual(signature, common, `Different work in ${scene} ${label(c)}`);
    else common = signature;
    if (c.route === 'rust-dawn') {
      const stats = audit.stats;
      if (scene === 'animometer') {
        const fused = c.policy === 'ready' || c.policy === 'auto';
        assert.equal(stats.physical_draws, fused ? 4 : 20000);
        assert.equal(stats.fused_rows, fused ? 20000 : 0);
        assert.equal(stats.storage_upload_bytes, fused ? 640000 : 0);
        if (!fused) assert(stats.uniform_upload_bytes > 5_000_000 && stats.uniform_upload_bytes <= 5_120_000);
        if (c.policy === 'pending') assert(stats.run_pending > 0);
        if (c.policy === 'rejected') assert(stats.run_rejected > 0);
      } else {
        assert.deepEqual([stats.physical_draws, stats.fused_rows, stats.vertex_uniform_bytes, stats.slot0_binds, stats.vertex_binds],
          [256, 0, 16, 1, 7]);
      }
    }
    if (values['repeat-audit'] && cells.includes(c)) {
      const duplicate = join(output, 'audit-repeated', scene, label(c));
      const second = cell(scene, c, 'audit', duplicate);
      assert.deepEqual([second.tick, second.randomState, second.html, second.ranges, second.setters], signature);
      for (const kind of ['raw', 'presented']) repeatRows.push({ scene, route: label(c), kind,
        ...compare(stem + `-${kind}.png`, duplicate + `-${kind}.png`, duplicate + `-${kind}-diff.png`) });
      write(join(output, 'repeat-pixels.json'), repeatRows);
    }
    auditRows.push({ scene, route: label(c), stats: audit.stats, before: audit.before, afterFlush: audit.afterFlush, afterFence: audit.afterFence, adapter: audit.adapter, rgba: audit.rgba });
  }
  for (const [i, a] of work.entries()) for (const b of work.slice(i + 1)) {
    for (const kind of ['raw', 'presented']) {
      const folder = join(output, 'audit', scene);
      const left = label(a), right = label(b);
      picture.push({ scene, kind, left, right, ...compare(join(folder, `${left}-${kind}.png`),
        join(folder, `${right}-${kind}.png`), join(folder, 'diff', `${left}-${right}-${kind}.png`)) });
    }
  }
  write(join(output, 'pixels.json'), picture);
  write(join(output, 'audit.json'), auditRows);
}
const mismatch = picture.filter(r => !r.rgbaExact);
console.log(`${picture.length - mismatch.length}/${picture.length} pairwise captures byte-exact`);
for (const r of mismatch) console.log(r.scene, r.kind, r.left, r.right, r.pixels, 'different pixels', r.max);

const timing = [];
function percentile(values, p) {
  const ordered = values.toSorted((a, b) => a - b);
  return ordered[Math.ceil(ordered.length * p) - 1];
}
if (values.measure) {
  for (let round = 0; round < rounds; round++) {
    for (const scene of selected) {
      for (let i = 0; i < cells.length; i++) {
        const c = cells[(i + round) % cells.length];
        const stem = join(output, 'measure', `round-${round + 1}`, scene, label(c));
        const row = cell(scene, c, 'measure', stem);
        assert.equal(row.cpu.length, samples);
        assert.equal(row.completed.length, samples);
        timing.push({ round: round + 1, scene, cell: label(c),
          cpu: [percentile(row.cpu, 0.5), percentile(row.cpu, 0.95)],
          completed: [percentile(row.completed, 0.5), percentile(row.completed, 0.95)] });
        write(join(output, 'timing.json'), timing);
      }
    }
  }
}
if (repeatRows.length)
  console.log(`${repeatRows.filter(row => row.rgbaExact).length}/${repeatRows.length} A/A captures byte-exact`);
if (mismatch.length || repeatRows.some(row => !row.rgbaExact)) process.exitCode = 1;
