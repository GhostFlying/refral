import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { PNG } from 'pngjs';
import { aquariumRenderAssets, hash, scenes } from './fixture.mjs';

const { values } = parseArgs({ options: {
  scenes: { type: 'string', default: scenes.join(',') },
  routes: { type: 'string', default: 'rust-dawn,angle-dawn' },
  output: { type: 'string', default: 'artifacts/node-dawn/task-176' },
  measure: { type: 'boolean', default: false },
  rounds: { type: 'string', default: '3' },
  warmup: { type: 'string', default: '30' },
  samples: { type: 'string', default: '120' },
  'repeat-audit': { type: 'boolean', default: false },
  'no-correctness': { type: 'boolean', default: false },
  'strict-pixels': { type: 'boolean', default: false },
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
const binaries = ['artifacts/node-dawn/refral.node',
  ...(routes.includes('angle-dawn') ? ['artifacts/node-dawn/angle.node', 'artifacts/node-dawn/libprobe_angle.dylib'] : [])];
const digests = Object.fromEntries(['artifacts/compiler/compiler.wasm', 'artifacts/core-wasm/refral_core.wasm',
  'artifacts/node-dawn/refral-node.mjs', ...binaries,
  'packages/node/fixture.mjs', 'packages/node/fixture-dom.mjs', 'packages/node/node-cell.mjs',
  'packages/node/chrome-cell.mjs', 'benchmarks/browser-baseline-v1.json',
  'benchmarks/external-page.mjs', 'tools/external-benchmarks.mjs']
  .map(path => [path, hash(readFileSync(path))]));
const dylibs = Object.fromEntries(binaries.map(path => [path,
  execFileSync('otool', ['-L', path], { encoding: 'utf8' }).trimEnd().split('\n').slice(1).map(s => s.trim())]));
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
function write(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}
write(join(output, 'environment.json'), {
  manifestVersion: 'native-dawn-task-176-v1',
  head: git('rev-parse', 'HEAD'), dirty: git('status', '--short'),
  patchSha256: hash(execFileSync('git', ['diff', '--binary'], { maxBuffer: 32 * 1024 * 1024 })),
  chrome: '158.0.8127.108', node: process.version, v8: process.versions.v8, nodeAbi: process.versions.modules,
  macOS: execFileSync('sw_vers', { encoding: 'utf8' }).trim(),
  hardware: execFileSync('sysctl', ['-n', 'machdep.cpu.brand_string'], { encoding: 'utf8' }).trim(),
  selected, routes, rounds, warmup, samples, digests, dylibs,
  clock: 'ms, virtual rAF tick, callback and explicit flush, then covering GPU completion in the same frame',
  timingScope: 'CPU includes callback collection, scene input preparation and submission; presentation and allocation audits are off-clock. Browser cells wait for real rAF before starting each sample.',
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
  const receipt = stem + '.json';
  for (const suffix of ['.json', '-raw.png', '-presented.png', '-canvas-only.png']) rmSync(stem + suffix, { force: true });
  let runnerFailure;
  try {
    if (c.policy) run('node-cell.mjs', scene, c.route, c.policy, mode, stem, warmup, samples);
    else run('chrome-cell.mjs', scene, c.route, mode, stem, warmup, samples);
  } catch (error) {
    if (mode !== 'audit' || !existsSync(receipt)) throw error;
    runnerFailure = String(error);
  }
  return { ...JSON.parse(readFileSync(receipt)), runnerFailure };
}

function compare(a, b, heatmap) {
  const first = PNG.sync.read(readFileSync(a)), second = PNG.sync.read(readFileSync(b));
  const { width, height } = first;
  assert.deepEqual([second.width, second.height], [width, height]);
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
    width, height, over2Ratio: over2 / (width * height),
    boundingBox: pixels ? [xMin, yMin, xMax, yMax] : null, firstDifference,
    leftSha256: hash(left), rightSha256: hash(right) };
}

const failures = [];
function fail(metadata, error) {
  failures.push({ ...metadata, failure: String(error) });
  write(join(output, 'failures.json'), failures);
  console.error(metadata.scene ?? 'native', metadata.route ?? 'correctness', String(error));
}
function attempt(metadata, action) {
  try { return action(); }
  catch (error) {
    fail(metadata, error);
    return null;
  }
}
write(join(output, 'failures.json'), failures);
if (routes.includes('rust-dawn') && !values['no-correctness'])
  attempt({ mode: 'correctness' }, () => run('correctness.mjs'));
const picture = [];
const auditRows = [];
const repeatRows = [];
const unavailable = new Set();
function mismatchStatus(row) {
  if (row.invalidCapture) return 'invalid-control';
  if (row.rgbaExact) return 'exact';
  const nodeVsChrome = row.left.includes('-dawn-') !== row.right.includes('-dawn-');
  const hasControl = [row.left, row.right].some(name => name === 'chrome-webgl' || name.startsWith('angle-dawn'));
  if (row.scene === 'animometer' && row.pixels <= 3 && row.alpha === 0 && Math.max(...row.max) <= 1)
    return 'known-animometer-rounding';
  if (row.scene.startsWith('aquarium')) {
    if (row.kind === 'canvas-only' && nodeVsChrome && row.alpha === 0 && Math.max(...row.max) <= 1)
      return 'compositor-rounding';
    if (row.kind === 'canvas-only' && !hasControl) return 'unexpected';
    if (row.kind !== 'raw' && nodeVsChrome) return 'independent-presentation-delta';
    if (hasControl) return 'independent-renderer-delta';
  }
  return 'unexpected';
}
for (const scene of selected) {
  const aquarium = scene.startsWith('aquarium');
  const additional = routes.includes('rust-dawn') && !aquarium
    ? ['pending', 'rejected', 'ready'].map(policy => ({ route: 'rust-dawn', policy })) : [];
  const work = [];
  let common;
  const assetSets = [];
  for (const c of [...cells, ...additional]) {
    const stem = join(output, 'audit', scene, label(c));
    const metadata = { scene, route: label(c), mode: 'audit' };
    const audit = attempt(metadata, () => cell(scene, c, 'audit', stem));
    if (!audit) { unavailable.add(scene + ':' + label(c)); continue; }
    const invalidCapture = Boolean(audit.runnerFailure || audit.glError || audit.errors?.length || audit.pageErrors?.length);
    if (invalidCapture) {
      unavailable.add(scene + ':' + label(c));
      fail(metadata, audit.errors?.[0] ?? audit.pageErrors?.[0] ?? audit.runnerFailure ?? `GL error ${audit.glError}`);
    }
    if (!invalidCapture && c.route === 'rust-dawn') attempt(metadata, () => {
        const stats = audit.stats;
        if (scene === 'animometer') {
          const fused = c.policy === 'ready' || c.policy === 'auto';
          assert.equal(stats.physical_draws, fused ? 4 : 20000);
          assert.equal(stats.fused_rows, fused ? 20000 : 0);
          assert.equal(stats.storage_upload_bytes, fused ? 640000 : 0);
          if (!fused) assert(stats.uniform_upload_bytes > 5_000_000 && stats.uniform_upload_bytes <= 5_120_000);
          if (c.policy === 'pending') assert(stats.run_pending > 0);
          if (c.policy === 'rejected') assert(stats.run_rejected > 0);
        } else if (!aquarium) {
          assert.deepEqual([stats.physical_draws, stats.fused_rows, stats.vertex_uniform_bytes, stats.slot0_binds, stats.vertex_binds],
            [256, 0, 16, 1, 7]);
        } else if (scene === 'aquarium' || c.policy === 'ordinary') {
          assert.equal(stats.physical_draws, scene === 'aquarium' ? 610 : 20_110);
          assert.equal(stats.fused_rows, 0);
        } else {
          assert(stats.fused_rows >= 19_676, `Only ${stats.fused_rows} rows fused`);
          const ordinaryRows = stats.logical_draws - stats.fused_rows;
          assert(stats.physical_draws > ordinaryRows && stats.physical_draws <= ordinaryRows + 32,
            `Encoded ${stats.physical_draws} physical draws for ${ordinaryRows} unfused rows`);
        }
      return true;
    });
    const signature = [audit.tick, audit.randomState, audit.html, hash(JSON.stringify(audit.ranges)), audit.setters];
    if (common) {
      const sameWork = attempt({ scene, route: label(c), mode: 'work-signature' }, () => {
        assert.deepEqual(signature, common, `Different work in ${scene} ${label(c)}`);
        return true;
      });
      if (!sameWork) unavailable.add(scene + ':' + label(c));
    } else if (!invalidCapture) common = signature;
    if (aquarium) {
      const comparableAssets = attempt({ scene, route: label(c), mode: 'assets' }, () => {
        const payloads = aquariumRenderAssets(audit.assets);
        if (assetSets.length) assert.deepEqual(payloads, assetSets[0], `Different rendering assets in ${scene} ${label(c)}`);
        assetSets.push(payloads);
        return true;
      });
      if (!comparableAssets) unavailable.add(scene + ':' + label(c));
    }
    if (!invalidCapture && values['repeat-audit'] && cells.includes(c)) attempt({ scene, route: label(c), mode: 'repeat-audit' }, () => {
      const duplicate = join(output, 'audit-repeated', scene, label(c));
      const second = cell(scene, c, 'audit', duplicate);
      assert(!second.runnerFailure && !second.glError && !second.errors?.length);
      assert.deepEqual([second.tick, second.randomState, second.html, hash(JSON.stringify(second.ranges)), second.setters], signature);
      for (const kind of ['raw', 'presented']) repeatRows.push({ scene, route: label(c), kind,
        ...compare(stem + `-${kind}.png`, duplicate + `-${kind}.png`, duplicate + `-${kind}-diff.png`) });
      write(join(output, 'repeat-pixels.json'), repeatRows);
    });
    if (audit.rgba?.raw && audit.rgba?.presented) work.push({ ...c, invalidCapture });
    auditRows.push({ scene, route: label(c), invalidCapture, attributes: audit.attributes, setup: audit.setup,
      readyMs: audit.readyMs, startup: audit.startup, stats: audit.stats, before: audit.before,
      afterFlush: audit.afterFlush, afterFence: audit.afterFence, adapter: audit.adapter, rgba: audit.rgba,
      glError: audit.glError, errors: audit.errors, runnerFailure: audit.runnerFailure });
  }
  for (const [i, a] of work.entries()) for (const b of work.slice(i + 1)) {
    const invalidCapture = a.invalidCapture || b.invalidCapture;
    for (const kind of ['raw', 'presented']) {
      const folder = join(output, 'audit', scene);
      const left = label(a), right = label(b);
      const row = { scene, kind, left, right, invalidCapture, ...compare(join(folder, `${left}-${kind}.png`),
        join(folder, `${right}-${kind}.png`), join(folder, 'diff', `${left}-${right}-${kind}.png`)) };
      picture.push({ ...row, status: mismatchStatus(row) });
    }
    if (aquarium && (!a.policy || !b.policy)) {
      const folder = join(output, 'audit', scene);
      const left = label(a), right = label(b), kind = 'canvas-only';
      const leftKind = a.policy ? 'presented' : kind, rightKind = b.policy ? 'presented' : kind;
      const row = { scene, kind, left, right, invalidCapture, ...compare(join(folder, `${left}-${leftKind}.png`),
        join(folder, `${right}-${rightKind}.png`), join(folder, 'diff', `${left}-${right}-${kind}.png`)) };
      picture.push({ ...row, status: mismatchStatus(row) });
    }
  }
  write(join(output, 'pixels.json'), picture);
  write(join(output, 'audit.json'), auditRows);
}
const mismatch = picture.filter(r => !r.rgbaExact);
console.log(`${picture.length - mismatch.length}/${picture.length} pairwise captures byte-exact`);
for (const r of mismatch) console.log(r.scene, r.kind, r.left, r.right, r.pixels, 'different pixels', r.max, r.status);

const timing = [];
const pooled = new Map();
function percentile(values, p) {
  const ordered = values.toSorted((a, b) => a - b);
  return ordered[Math.ceil(ordered.length * p) - 1];
}
if (values.measure) {
  for (let round = 0; round < rounds; round++) {
    for (const scene of selected) {
      for (let i = 0; i < cells.length; i++) {
        const c = cells[(i + round) % cells.length];
        const key = scene + ':' + label(c);
        if (unavailable.has(key)) continue;
        const stem = join(output, 'measure', `round-${round + 1}`, scene, label(c));
        const row = attempt({ scene, route: label(c), mode: 'measure', round: round + 1 }, () => {
          const row = cell(scene, c, 'measure', stem);
          assert.equal(row.cpu.length, samples);
          assert.equal(row.completed.length, samples);
          return row;
        });
        if (!row) continue;
        if (!pooled.has(key)) pooled.set(key, { scene, cell: label(c), cpu: [], completed: [], timerSteps: [] });
        const readings = pooled.get(key);
        readings.cpu.push(...row.cpu);
        readings.completed.push(...row.completed);
        readings.timerSteps.push(row.timerStep);
        timing.push({ round: round + 1, scene, cell: label(c),
          cpu: [percentile(row.cpu, 0.5), percentile(row.cpu, 0.95)],
          completed: [percentile(row.completed, 0.5), percentile(row.completed, 0.95)] });
        write(join(output, 'timing.json'), timing);
        write(join(output, 'pooled-timing.json'), [...pooled.values()].map(row => ({
          scene: row.scene, cell: row.cell, samples: row.cpu.length, timerSteps: row.timerSteps,
          cpu: [percentile(row.cpu, 0.5), percentile(row.cpu, 0.95)],
          completed: [percentile(row.completed, 0.5), percentile(row.completed, 0.95)],
        })));
      }
    }
  }
}
if (repeatRows.length)
  console.log(`${repeatRows.filter(row => row.rgbaExact).length}/${repeatRows.length} A/A captures byte-exact`);
if (failures.length || (values['strict-pixels'] && mismatch.length) ||
    mismatch.some(row => row.status === 'unexpected') || repeatRows.some(row => !row.rgbaExact))
  process.exitCode = 1;
