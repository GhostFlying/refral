import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { hash, scenes } from './fixture.mjs';

const { values } = parseArgs({ options: {
  baseline: { type: 'string' }, candidate: { type: 'string' },
  output: { type: 'string' }, scenes: { type: 'string', default: scenes.join(',') },
  rounds: { type: 'string', default: '2' },
  warmup: { type: 'string', default: '30' }, samples: { type: 'string', default: '120' },
} });
const selected = values.scenes.split(',');
const rounds = Number(values.rounds), warmup = Number(values.warmup), samples = Number(values.samples);
assert([rounds, warmup, samples].every(value => Number.isSafeInteger(value) && value > 0));
assert(selected.every(scene => scenes.includes(scene)));
const output = resolve(values.output);
assert(output.startsWith(resolve('artifacts/node-dawn') + '/'));
const baseline = resolve(values.baseline), candidate = resolve(values.candidate);
const cells = [
  ['a1', baseline, []], ['fast', candidate, []],
  ['forced-slow', candidate, ['--no-turbo-fast-api-calls']], ['a2', baseline, []],
];
mkdirSync(output, { recursive: true });
function save(name, value) { writeFileSync(join(output, name + '.json'), JSON.stringify(value, null, 2) + '\n'); }
save('environment', { node: process.version, v8: process.versions.v8, abi: process.versions.modules,
  rounds, warmup, samples, selected, baseline: hash(readFileSync(baseline)), candidate: hash(readFileSync(candidate)),
  runtime: hash(readFileSync('artifacts/node-dawn/refral-node.mjs')) });
function percentiles(values) {
  const ordered = values.toSorted((a, b) => a - b);
  return [0.5, 0.95].map(p => ordered[Math.ceil(ordered.length * p) - 1]);
}
function cell(scene, arm, mode, round) {
  const [name, addon, flags] = arm;
  const stem = join(output, mode, String(round), scene, name);
  mkdirSync(dirname(stem), { recursive: true });
  const result = spawnSync(process.execPath, [...flags, 'packages/node/node-cell.mjs', scene,
    'rust-dawn', 'auto', mode, stem, String(warmup), String(samples)], {
    env: { ...process.env, REFRAL_NODE_TEST_ADDON: addon }, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  writeFileSync(stem + '.log', result.stdout + result.stderr);
  assert.equal(result.status, 0, `${scene}/${name} failed (${result.signal ?? result.status})`);
  return JSON.parse(readFileSync(stem + '.json'));
}
const audit = [], timing = [], bySceneArm = new Map();
for (const scene of selected) {
  const results = cells.map(arm => cell(scene, arm, 'audit', 0));
  for (const [index, row] of results.entries()) {
    const counts = Object.fromEntries(Object.entries(row.stats).filter(([key]) => /^(fast|slow)_/.test(key)));
    assert.deepEqual([row.glError, row.errors], [0, []]);
    if (index === 2) assert(Object.entries(counts).every(([key, value]) => !key.startsWith('fast_') || value === 0));
    audit.push({ scene, arm: cells[index][0], rgba: row.rgba, counts,
      physicalDraws: row.stats.physical_draws, fusedRows: row.stats.fused_rows });
  }
  assert.deepEqual(results[1].rgba, results[2].rgba, `V8 fallback changed ${scene}`);
  save('audit', audit);
  for (let round = 0; round < rounds; round++) {
    const order = round % 2 ? cells.toReversed() : cells;
    for (const arm of order) {
      const name = arm[0];
      const row = cell(scene, arm, 'measure', round + 1);
      assert.deepEqual([row.cpu.length, row.completed.length], [samples, samples]);
      const key = `${scene}/${name}`;
      if (!bySceneArm.has(key)) bySceneArm.set(key, { scene, arm: name, cpu: [], completed: [] });
      const pooled = bySceneArm.get(key);
      pooled.cpu.push(...row.cpu);
      pooled.completed.push(...row.completed);
      timing.push({ scene, arm: name, round: round + 1, timerStep: row.timerStep,
        cpu: percentiles(row.cpu), completed: percentiles(row.completed) });
      save('timing', timing);
      save('pooled', [...bySceneArm.values()].map(({ cpu, completed, ...id }) =>
        ({ ...id, samples: cpu.length, cpu: percentiles(cpu), completed: percentiles(completed) })));
    }
  }
}
