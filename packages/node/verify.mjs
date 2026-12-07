import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { PNG } from 'pngjs';
import { faceNames, faceSize } from './cubemap-audit.mjs';
import { aquariumRenderAssets, cubemapRenderAssets, hash, isThreeScene, scenes } from './fixture.mjs';
import { angleBackendForRoute, parseVerificationRoutes } from './src/angle.ts';

const { values } = parseArgs({ options: {
  scenes: { type: 'string', default: scenes.join(',') },
  routes: { type: 'string', default: 'rust-dawn,angle-dawn' },
  output: { type: 'string', default: 'artifacts/node-dawn/delivery' },
  measure: { type: 'boolean', default: false },
  rounds: { type: 'string', default: '3' },
  warmup: { type: 'string', default: '30' },
  samples: { type: 'string', default: '120' },
  'repeat-audit': { type: 'boolean', default: false },
  'no-correctness': { type: 'boolean', default: false },
  'strict-pixels': { type: 'boolean', default: false },
  'allow-implicit-gradient-runs': { type: 'boolean', default: false },
  'implicit-gradient-crossover': { type: 'boolean', default: false },
}});
const selected = values.scenes.split(','), routes = parseVerificationRoutes(values.routes);
const rounds = Number(values.rounds), warmup = Number(values.warmup), samples = Number(values.samples);
assert([rounds, warmup, samples].every(n => Number.isSafeInteger(n) && n > 0));
assert(selected.length && selected.every(s => scenes.includes(s)) && new Set(selected).size === selected.length);
const nativeComparison = routes.includes('angle-metal');
const crossover = values['implicit-gradient-crossover'];
const allowImplicitGradientDrawRuns = values['allow-implicit-gradient-runs'] ||
  process.env.REFRAL_ALLOW_IMPLICIT_GRADIENT_RUNS === '1';
if (crossover) {
  assert.deepEqual(selected, ['aquarium-20k'], 'The switch crossover uses the frozen Aquarium 20K workload.');
  assert(routes.includes('rust-dawn') && nativeComparison, 'The crossover needs rust-dawn and angle-metal.');
}
const artifactRoot = resolve('artifacts');
const output = resolve(values.output);
assert(output.startsWith(artifactRoot + '/'), 'Keep verification output under artifacts/');
mkdirSync(output, { recursive: true });
const binaries = ['artifacts/node-dawn/refral.node',
  ...(routes.some(angleBackendForRoute) ? ['artifacts/node-dawn/angle.node', 'artifacts/node-dawn/libprobe_angle.dylib'] : [])];
const digests = Object.fromEntries(['artifacts/compiler/compiler.wasm', 'artifacts/core-wasm/refral_core.wasm',
  'artifacts/node-dawn/refral-node.mjs', ...binaries,
  'packages/node/fixture.mjs', 'packages/node/fixture-dom.mjs', 'packages/node/node-cell.mjs',
  'packages/node/verify.mjs', 'packages/node/src/angle.ts',
  'packages/node/chrome-cell.mjs', 'packages/node/cubemap-audit.mjs', 'benchmarks/browser-baseline-v1.json',
  'benchmarks/three-frozen.ts', 'benchmarks/three-large.ts', 'benchmarks/three-heavy.ts', 'pnpm-lock.yaml',
  'packages/node/three-cell.mjs', 'packages/node/three-chrome.mjs', 'packages/node/three-sampling.mjs',
  'benchmarks/external-page.mjs', 'tools/external-benchmarks.mjs']
  .map(path => [path, hash(readFileSync(path))]));
const dylibs = Object.fromEntries(binaries.map(path => [path,
  execFileSync('otool', ['-L', path], { encoding: 'utf8' }).trimEnd().split('\n').slice(1).map(s => s.trim())]));
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
function write(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}
const environment = {
  manifestVersion: 'native-comparison-v2',
  head: git('rev-parse', 'HEAD'), dirty: git('status', '--short'),
  patchSha256: hash(execFileSync('git', ['diff', '--binary'], { maxBuffer: 32 * 1024 * 1024 })),
  chrome: '158.0.8127.108', node: process.version, v8: process.versions.v8, nodeAbi: process.versions.modules,
  macOS: execFileSync('sw_vers', { encoding: 'utf8' }).trim(),
  hardware: execFileSync('sysctl', ['-n', 'machdep.cpu.brand_string'], { encoding: 'utf8' }).trim(),
  selected, routes, rounds, warmup, samples, digests, dylibs,
  allowImplicitGradientDrawRuns, implicitGradientCrossover: crossover,
  clock: 'ms, frozen virtual frame time, render and explicit flush, then covering GPU completion in the same frame',
  timingScope: 'CPU includes callback collection, scene input preparation and submission; presentation and allocation audits are off-clock. Browser cells wait for real rAF before starting each sample.',
  chromium: '77a6c69fa3d914688d149bfa4f427f9be4bcc1cb',
  dawn: '922930e3193753e58591f14a96ab116e5d630964',
  angle: 'd1c0f87e4626e19a4803cda526afa7eeffbe109a',
};
write(join(output, 'environment.json'), environment);
function run(file, args = [], env = process.env) {
  const cmd = spawnSync(process.execPath, [`packages/node/${file}`, ...args.map(String)], { stdio: 'inherit', env });
  if (cmd.error) throw cmd.error;
  assert.equal(cmd.status, 0, `${file} ${args.join(' ')} failed (${cmd.signal || cmd.status})`);
}
const browserRefral = ['chrome-refral-js', 'chrome-refral-rust-wasm'];
const isBrowser = route => route.startsWith('chrome-');
const isRefral = route => route === 'rust-dawn' || browserRefral.includes(route);
const chrome = nativeComparison && !crossover ? ['chrome-webgl'] : ['chrome-webgl', ...browserRefral];
const node = routes.flatMap(route => (route === 'rust-dawn' ? ['auto', 'ordinary'] : ['auto']).map(policy => ({ route, policy })));
const defaultCells = [...node, ...chrome.map(route => ({ route }))];
const pairedCells = defaultCells.filter(c => c.policy !== 'ordinary').flatMap(c =>
  isRefral(c.route) ? [c, { ...c, implicitGradients: true }] : [c]);
const cells = crossover ? [...pairedCells, ...['rust-dawn', ...browserRefral].map(route => ({ route, policy: 'ordinary' }))]
  : defaultCells.map(c => ({ ...c, implicitGradients: isRefral(c.route) && allowImplicitGradientDrawRuns }));
const measureCells = crossover ? pairedCells : nativeComparison ? cells.filter(c => c.policy) : cells;
const label = ({ route, policy, implicitGradients }) =>
  route + (policy ? `-${policy}` : '') + (implicitGradients ? '-implicit-gradients' : '');
environment.auditCells = cells.map(label);
environment.measureCells = measureCells.map(label);
const enabledAutoCells = new Set(cells.filter(c => c.implicitGradients && c.policy !== 'ordinary').map(label));
function cell(scene, c, mode, stem) {
  const receipt = stem + '.json';
  for (const suffix of ['.json', '-raw.png', '-presented.png', '-canvas-only.png', ...faceNames.map(face => `-face-${face}.png`)])
    rmSync(stem + suffix, { force: true });
  let runnerFailure;
  try {
    const browser = isBrowser(c.route);
    const env = { ...process.env, REFRAL_ALLOW_IMPLICIT_GRADIENT_RUNS: c.implicitGradients ? '1' : '0' };
    if (crossover && browser) env.REFRAL_BROWSER_RUN_POLICY = c.policy ?? 'auto';
    const routeArgs = browser ? [scene, c.route] : [scene, c.route, c.policy];
    run(browser ? 'chrome-cell.mjs' : 'node-cell.mjs', [...routeArgs, mode, stem, warmup, samples], env);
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

function drawCounts(row) {
  const stats = row.stats ?? Object.fromEntries(Object.entries(row.afterFlush ?? {})
    .map(([key, value]) => [key, value - (row.before[key] ?? 0)]));
  const logical = stats.draws ?? stats.logical_draws ?? row.auditWork?.[1] ??
    (row.ranges ? row.ranges.length + (row.extraDraws ?? 0) : null);
  // Native reference lanes have one API draw per command and no Refral fusion counters.
  return { logical, physical: stats.physicalDraws ?? stats.physical_draws ?? logical,
    fused: stats.fusedDraws ?? stats.fused_rows ?? 0 };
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
const facePicture = [];
const auditRows = [];
const repeatRows = [];
const unavailable = new Set();
const unavailableControls = [];
const threeWork = new Map();
function mismatchStatus(row) {
  if (row.invalidCapture) return 'invalid-control';
  if (row.rgbaExact) return 'exact';
  const nodeVsChrome = row.left.startsWith('chrome-') !== row.right.startsWith('chrome-');
  const hasControl = [row.left, row.right].some(name => name === 'chrome-webgl' || name.startsWith('angle-'));
  if (isThreeScene(row.scene)) {
    if ([row.left, row.right].some(name => name.startsWith('angle-dawn')))
      return 'independent-renderer-delta';
    if (row.nativeTolerance?.passed) return 'within-existing-native-tolerance';
  }
  if (row.scene === 'animometer' && row.pixels <= 3 && row.alpha === 0 && Math.max(...row.max) <= 1)
    return 'known-animometer-rounding';
  if (row.scene.startsWith('aquarium')) {
    if (!hasControl && [row.left, row.right].some(name => enabledAutoCells.has(name)))
      return 'implicit-gradient-opt-in-delta';
    if (row.kind === 'canvas-only' && nodeVsChrome && row.alpha === 0 && Math.max(...row.max) <= 1)
      return 'compositor-rounding';
    if (row.kind === 'canvas-only' && !hasControl) return 'unexpected';
    if (row.kind !== 'raw' && nodeVsChrome) return 'independent-presentation-delta';
    if (hasControl) return 'independent-renderer-delta';
  }
  if (row.scene === 'cubemap') {
    const alternates = [[38, 40, 39, 255], [45, 46, 45, 255]].map(v => v.join(','));
    const p = row.firstDifference;
    if (row.left.startsWith('chrome-refral-') && row.right.startsWith('chrome-refral-') &&
        !row.kind.startsWith('face-') && row.width === 800 && row.height === 600 && row.pixels === 1 &&
        p.x === 35 && p.y === 27 && alternates.includes(p.left.join(',')) && alternates.includes(p.right.join(',')))
      return 'known-chrome-cubemap-alternate';
    if (row.kind === 'presented' && nodeVsChrome) return 'independent-presentation-delta';
    if (row.kind === 'canvas-only' && nodeVsChrome && row.alpha === 0 && Math.max(...row.max) <= 1)
      return 'compositor-rounding';
    if (hasControl && (row.kind === 'raw' || row.kind.startsWith('face-'))) return 'independent-renderer-delta';
    if (hasControl && row.nativeTolerance?.passed) return 'within-existing-native-tolerance';
  }
  return 'unexpected';
}

function nativeTolerance(row) {
  const references = [row.left, row.right];
  if (isThreeScene(row.scene) && !row.invalidCapture &&
      references.some(name => name === 'chrome-webgl' || name.startsWith('angle-metal')) &&
      !references.some(name => name.startsWith('angle-dawn')))
    return { rgbDeltaGreaterThan: 2, ratioMustBeBelow: 0.002,
      passed: row.alpha === 0 && row.over2Ratio < 0.002 };
  if (row.scene !== 'cubemap' || row.invalidCapture || ![row.left, row.right].includes('chrome-webgl')) return null;
  const bothChrome = [row.left, row.right].every(name => name.startsWith('chrome-'));
  if (row.kind !== 'canvas-only' && !(bothChrome && row.kind === 'presented')) return null;
  // Reuse the frozen browser baseline's native ratio. Keep RGBA exactness and
  // the independent compositor deltas as separate, decoded observations.
  return { rgbDeltaGreaterThan: 2, ratioMustBeBelow: 0.002, passed: row.over2Ratio < 0.002 };
}

function checkCube(audit) {
  assert.deepEqual([audit.setup.size, audit.setup.lobbyUrls.length, audit.setup.loadingImages], [faceSize, 6, 0]);
  const { draws, clears, statuses } = audit.cubeWork;
  assert.deepEqual(Object.keys(draws), [...faceNames, 'default']);
  assert.deepEqual(draws.default, { count: 26, viewports: [[0, 0, 1024, 1024]] });
  for (const face of faceNames) assert.deepEqual(draws[face], { count: 25, viewports: [[0, 0, faceSize, faceSize]] });
  assert.deepEqual(clears.map(({ face, mask, colorMask }) => [face, mask, colorMask]),
    ['default', ...faceNames].map(face => [face, 0x4500, [true, true, true, true]])
      .concat([['default', 0x4000, [false, false, false, true]]]));
  assert.deepEqual(statuses, faceNames.map(face => ({ face, status: 0x8cd5 })));
  assert.deepEqual(audit.cubeFaces.map(face => face.name), faceNames);
  assert.equal(new Set(audit.cubeFaces.map(face => face.sha256)).size, 6);
  for (const [i, face] of audit.cubeFaces.entries()) {
    assert.deepEqual([face.target, face.level, face.status, face.glError], [0x8515 + i, 0, 0x8cd5, 0]);
    assert.deepEqual(face.query, { objectMatches: true, face: 0x8515 + i, level: 0 });
    assert.deepEqual(face.dimensions, [faceSize, faceSize]);
    assert(face.distinctPixels > 20 && face.horizontalAsymmetry && face.verticalAsymmetry, `Blank or symmetric ${face.name}`);
  }
}

for (const scene of selected) {
  const aquarium = scene.startsWith('aquarium');
  const cubemap = scene === 'cubemap';
  const three = isThreeScene(scene);
  const additional = routes.includes('rust-dawn') && (scene.startsWith('animometer'))
    ? ['pending', 'rejected', 'ready'].map(policy => ({ route: 'rust-dawn', policy })) : [];
  const work = [];
  let common;
  const assetSets = [];
  for (const c of [...cells, ...additional]) {
    const stem = join(output, 'audit', scene, label(c));
    const metadata = { scene, route: label(c), mode: 'audit' };
    const audit = attempt(metadata, () => cell(scene, c, 'audit', stem));
    if (!audit) { unavailable.add(scene + ':' + label(c)); continue; }
    if (scene === 'shapes-four' && c.route === 'angle-dawn' &&
        audit.executionFailure?.includes('does not expose EXT_sRGB') &&
        !audit.extensions?.includes('EXT_sRGB') && !audit.glError && !audit.errors?.length) {
      unavailable.add(scene + ':' + label(c));
      unavailableControls.push({ scene, route: label(c), reason: audit.executionFailure, extensions: audit.extensions,
        angle: audit.angle });
      write(join(output, 'unavailable-controls.json'), unavailableControls);
      continue;
    }
    const invalidCapture = Boolean(audit.runnerFailure || audit.glError || audit.startupGlError || audit.errors?.length || audit.pageErrors?.length);
    if (invalidCapture) {
      unavailable.add(scene + ':' + label(c));
      const reason = audit.errors?.[0] ?? audit.pageErrors?.[0] ?? audit.executionFailure ?? audit.runnerFailure ??
        `GL error ${audit.glError || audit.startupGlError}`;
      if (c.route === 'angle-dawn') {
        unavailableControls.push({ scene, route: label(c), reason, angle: audit.angle, extensions: audit.extensions });
        write(join(output, 'unavailable-controls.json'), unavailableControls);
      }
      fail(metadata, reason);
    }
    if (!invalidCapture && c.route === 'angle-metal') attempt(metadata, () => {
      assert.equal(audit.angle.backend, 'metal');
      assert.match(audit.angle.glRenderer, /ANGLE Metal Renderer/);
    });
    if (!invalidCapture && nativeComparison && c.route === 'chrome-webgl') attempt(metadata, () => {
      assert.match(audit.adapter, /ANGLE Metal Renderer/);
    });
    if (!invalidCapture && cubemap) attempt(metadata, () => checkCube(audit));
    if (!invalidCapture && three) attempt(metadata, () => {
      assert.equal(audit.work.length, 1 + warmup + samples);
      assert.deepEqual(audit.auditWork, audit.work.at(-1));
      const [seconds, calls, triangles, lines, points] = audit.auditWork;
      if (c.route === 'angle-metal') assert.equal(audit.stats.logical_draws, calls);
      assert.equal(seconds, (warmup + samples) / 60);
      if (scene === 'suzanne-3000') {
        assert(calls > 2500 && calls <= 3000);
        assert.deepEqual([triangles, lines, points], [calls * 967, 0, 0]);
      } else if (scene === 'interactive-cubes') {
        assert.deepEqual([calls, triangles, lines, points], [2000, 24000, 0, 0]);
      } else {
        const views = [[0, 0, 800, 600], [800, 0, 800, 600], [0, 600, 800, 600], [800, 600, 800, 600]];
        assert.deepEqual(audit.views, { viewport: views, scissor: views });
        assert(triangles > 0 && lines === 5236 && points === 5200);
        if (warmup + samples === 150) assert.deepEqual([calls, triangles], [369, 34592]);
      }
      if (!threeWork.has(scene)) threeWork.set(scene, audit.work);
      assert.deepEqual(audit.work, threeWork.get(scene));
    });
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
        } else if (three) {
          const calls = audit.auditWork[1];
          assert.equal(stats.logical_draws, calls);
          if (scene === 'suzanne-3000' && c.policy === 'auto') {
            assert.equal(stats.fused_rows, calls);
            assert(stats.physical_draws <= 4);
          } else {
            assert.deepEqual([stats.fused_rows, stats.physical_draws], [0, calls]);
          }
          if (scene === 'shapes-four') assert.equal(stats.clear_scissored, 4);
          for (const key of ['buffers', 'groups', 'pipelines', 'texture_allocations', 'geometry_upload_bytes'])
            assert.equal(stats[key], 0, `Warm ${scene} ${key}`);
          for (const key of ['retired_bytes', 'retired_texture_bytes', 'retired_views'])
            assert.equal(audit.afterFence[key], 0, `After fence ${scene} ${key}`);
        } else if (cubemap) {
          assert.deepEqual([stats.logical_draws, stats.physical_draws, stats.fused_rows], [176, 176, 0]);
          assert.equal(stats.offscreen_draws, 150);
          assert.equal(stats.offscreen_passes, 6);
          assert.equal(stats.clear_alpha_only, 1);
          assert.equal(stats.clear_quad_draws, 0, 'Opaque default alpha-only clear must not encode a quad');
          assert.equal(stats.clear_load_ops, 7);
          assert.equal(stats.submissions, 1, 'Six offscreen faces and subsequent sampling share one submission');
          assert(stats.offscreen_target_hits > 0);
          assert.equal(audit.afterFence.retired_texture_bytes, 0);
          assert.equal(audit.afterFence.retired_views, 0);
        } else if (!aquarium) {
          assert.deepEqual([stats.physical_draws, stats.fused_rows, stats.vertex_uniform_bytes, stats.slot0_binds, stats.vertex_binds],
            [256, 0, 16, 1, 7]);
        } else if (scene === 'aquarium' || c.policy === 'ordinary') {
          assert.equal(stats.physical_draws, scene === 'aquarium' ? 610 : 20_110);
          assert.equal(stats.fused_rows, 0);
        } else if (!c.implicitGradients) {
          // The frozen Aquarium fragment programs sample with implicit LOD.
          // Their physical draw boundaries are correctness-critical on Metal.
          assert(stats.run_derivative_denied > 0);
          assert.deepEqual([stats.logical_draws, stats.physical_draws, stats.fused_rows], [20_110, 20_110, 0]);
        }
      return true;
    });
    if (!invalidCapture && crossover) attempt(metadata, () => {
      assert.equal(audit.allowImplicitGradientDrawRuns, c.implicitGradients === true);
      assert.equal(audit.policy ?? audit.runPolicy, c.policy ?? 'auto');
      if (typeof audit.adapter === 'string') assert.match(audit.adapter, /Apple M6.*Metal|Metal.*Apple M6/i);
      else {
        assert.equal(audit.adapter.isFallbackAdapter, false);
        assert.match(JSON.stringify(audit.adapter), /apple/i);
      }
      const { logical, physical, fused } = drawCounts(audit);
      assert.equal(logical, 20_110);
      if (c.implicitGradients) assert(physical < logical && fused > 0);
      else assert.deepEqual([physical, fused], [logical, 0]);
    });
    const workSignature = row => three ? [row.revision, row.work, row.views, row.assets] : [row.tick, row.randomState, row.html, hash(JSON.stringify(row.ranges ?? [])), row.setters,
      row.cubeWork?.draws, row.cubeWork?.clears];
    const signature = workSignature(audit);
    if (common) {
      const sameWork = attempt({ scene, route: label(c), mode: 'work-signature' }, () => {
        assert.deepEqual(signature, common, `Different work in ${scene} ${label(c)}`);
        return true;
      });
      if (!sameWork) unavailable.add(scene + ':' + label(c));
    } else if (!invalidCapture) common = signature;
    if (aquarium || cubemap) {
      const comparableAssets = attempt({ scene, route: label(c), mode: 'assets' }, () => {
        const payloads = cubemap ? cubemapRenderAssets(audit.assets) : aquariumRenderAssets(audit.assets);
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
      assert.deepEqual(workSignature(second), signature);
      for (const kind of ['raw', 'presented']) repeatRows.push({ scene, route: label(c), kind,
        ...compare(stem + `-${kind}.png`, duplicate + `-${kind}.png`, duplicate + `-${kind}-diff.png`) });
      write(join(output, 'repeat-pixels.json'), repeatRows);
    });
    if (audit.rgba?.raw && audit.rgba?.presented) work.push({ ...c, invalidCapture, cubeFaces: audit.cubeFaces });
    auditRows.push({ scene, route: label(c), invalidCapture, attributes: audit.attributes, setup: audit.setup,
      allowImplicitGradientDrawRuns: audit.allowImplicitGradientDrawRuns, drawCounts: drawCounts(audit),
      angle: audit.angle, extensions: audit.extensions,
      readyMs: audit.readyMs, startup: audit.startup, stats: audit.stats, before: audit.before,
      afterFlush: audit.afterFlush, afterFence: audit.afterFence, adapter: audit.adapter, rgba: audit.rgba,
      glError: audit.glError, startupGlError: audit.startupGlError, errors: audit.errors, runnerFailure: audit.runnerFailure,
      chromeVersion: audit.version, chromeAlternateProbe: audit.chromeAlternateProbe,
      cubeWork: audit.cubeWork, cubeFaces: audit.cubeFaces, work: audit.auditWork, views: audit.views });
  }
  for (const [i, a] of work.entries()) for (const b of work.slice(i + 1)) {
    const invalidCapture = a.invalidCapture || b.invalidCapture;
    for (const kind of ['raw', 'presented']) {
      const folder = join(output, 'audit', scene);
      const left = label(a), right = label(b);
      const row = { scene, kind, left, right, invalidCapture, ...compare(join(folder, `${left}-${kind}.png`),
        join(folder, `${right}-${kind}.png`), join(folder, 'diff', `${left}-${right}-${kind}.png`)) };
      if (scene === 'aquarium-20k' && kind === 'raw' &&
          (left === 'rust-dawn-auto' && right === 'rust-dawn-ordinary' ||
           crossover && [a, b].every(c => isRefral(c.route) && !c.implicitGradients)))
        attempt({ scene, route: left, mode: 'pixel-parity' }, () => assert(row.rgbaExact));
      row.nativeTolerance = nativeTolerance(row);
      picture.push({ ...row, status: mismatchStatus(row) });
    }
    if ((aquarium || cubemap) && (isBrowser(a.route) || isBrowser(b.route))) {
      const folder = join(output, 'audit', scene);
      const left = label(a), right = label(b), kind = 'canvas-only';
      const leftKind = isBrowser(a.route) ? kind : 'presented', rightKind = isBrowser(b.route) ? kind : 'presented';
      const row = { scene, kind, left, right, invalidCapture, ...compare(join(folder, `${left}-${leftKind}.png`),
        join(folder, `${right}-${rightKind}.png`), join(folder, 'diff', `${left}-${right}-${kind}.png`)) };
      row.nativeTolerance = nativeTolerance(row);
      picture.push({ ...row, status: mismatchStatus(row) });
    }
    if (cubemap) for (const face of faceNames.filter(name =>
      [a, b].every(c => c.cubeFaces?.some(face => face.name === name)))) {
      const folder = join(output, 'audit', scene);
      const left = label(a), right = label(b), kind = `face-${face}`;
      const row = { scene, kind, left, right, invalidCapture, ...compare(join(folder, `${left}-${kind}.png`),
        join(folder, `${right}-${kind}.png`), join(folder, 'diff', `${left}-${right}-${kind}.png`)) };
      facePicture.push({ ...row, status: mismatchStatus(row) });
    }
  }
  write(join(output, 'pixels.json'), picture);
  if (facePicture.length) write(join(output, 'face-pixels.json'), facePicture);
  write(join(output, 'audit.json'), auditRows);
  environment.angleContexts = auditRows.filter(row => row.angle)
    .map(({ scene, route, angle }) => ({ scene, route, ...angle }));
  write(join(output, 'environment.json'), environment);
}
const mismatch = picture.filter(r => !r.rgbaExact);
const faceMismatch = facePicture.filter(r => !r.rgbaExact);
console.log(`${picture.length - mismatch.length}/${picture.length} pairwise captures byte-exact`);
for (const r of mismatch) console.log(r.scene, r.kind, r.left, r.right, r.pixels, 'different pixels', r.max, r.status);
if (facePicture.length) console.log(`${facePicture.length - faceMismatch.length}/${facePicture.length} pairwise faces byte-exact`);

const timing = [];
const pooled = new Map();
function percentile(values, p) {
  const ordered = values.toSorted((a, b) => a - b);
  return ordered[Math.ceil(ordered.length * p) - 1];
}
if (values.measure) {
  for (let round = 0; round < rounds; round++) {
    for (const scene of selected) {
      for (let i = 0; i < measureCells.length; i++) {
        const c = measureCells[(i + round) % measureCells.length];
        const key = scene + ':' + label(c);
        if (unavailable.has(key)) continue;
        const stem = join(output, 'measure', `round-${round + 1}`, scene, label(c));
        const row = attempt({ scene, route: label(c), mode: 'measure', round: round + 1 }, () => {
          const row = cell(scene, c, 'measure', stem);
          assert.equal(row.cpu.length, samples);
          assert.equal(row.completed.length, samples);
          assert.equal(row.allowImplicitGradientDrawRuns, c.implicitGradients === true);
          if (isThreeScene(scene)) assert.deepEqual(row.work, threeWork.get(scene));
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
if (failures.length || (values['strict-pixels'] && (mismatch.length || faceMismatch.length)) ||
    [...mismatch, ...faceMismatch].some(row => row.status === 'unexpected' || row.nativeTolerance?.passed === false) ||
    repeatRows.some(row => !row.rgbaExact))
  process.exitCode = 1;
