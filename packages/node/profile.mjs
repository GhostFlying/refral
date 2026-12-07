// Run via tools/native-gpu-lock.py. Keep profiles separate from latency runs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const diagnostic = ['aquarium-20k', 'animometer', 'animometer-attrib-256', 'interactive-cubes', 'suzanne-3000'];
const { values } = parseArgs({ options: {
  output: { type: 'string', default: 'artifacts/node-dawn/task-181/profiles' },
  scenes: { type: 'string', default: diagnostic.join(',') },
  micro: { type: 'boolean', default: false },
}});
const output = resolve(values.output);
assert(output.startsWith(resolve('artifacts/node-dawn') + '/'));
const scenes = values.scenes.split(',');
assert(scenes.every(scene => diagnostic.includes(scene)) && new Set(scenes).size === scenes.length);

function start(command, args, log, env = process.env) {
  const fd = openSync(log, 'w');
  try {
    const child = spawn(command, args, { stdio: ['ignore', fd, fd], env });
    const result = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (status, signal) => resolve({ status, signal }));
    });
    return { child, result };
  } finally { closeSync(fd); }
}

async function runCell(scene, route, policy, kind, seconds) {
  const dir = join(output, scene, `${route}-${policy}`);
  mkdirSync(dir, { recursive: true });
  const stem = join(dir, kind);
  const ready = stem + '.ready';
  rmSync(ready, { force: true });
  const flags = kind === 'v8'
    ? ['--cpu-prof', '--cpu-prof-interval=1000', '--cpu-prof-dir=' + dir, '--cpu-prof-name=v8.cpuprofile']
    : [];
  const args = [...flags, 'packages/node/node-cell.mjs', scene, route, policy, 'profile', stem, '30', '120'];
  const { child, result } = start(process.execPath, args, stem + '.log',
    { ...process.env, REFRAL_PROFILE_MS: String((seconds + 2) * 1000) });
  try {
    if (kind !== 'v8') {
      const deadline = performance.now() + 60000;
      while (!existsSync(ready) && child.exitCode === null && child.signalCode === null &&
          performance.now() < deadline) await delay(10);
      assert(existsSync(ready), `Profile child did not warm up: ${stem}.log`);
      // The PID is the child we own. Sampling only the warmed main loop keeps
      // image decoding, compilation, capture and teardown out of the stacks.
      const sampler = start('/usr/bin/sample', [String(child.pid), String(seconds), '1',
        '-file', stem + '.sample.txt'], stem + '.sampler.log');
      assert.deepEqual(await sampler.result, { status: 0, signal: null }, stem + '.sampler.log');
    }
    assert.deepEqual(await result, { status: 0, signal: null }, stem + '.log');
    const receipt = JSON.parse(readFileSync(stem + '.json'));
    assert(receipt.profile.frames > 0 && receipt.glError === 0 && receipt.errors.length === 0);
    return { scene, route, policy, kind, ...receipt.profile };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}

const receipts = [];
for (const scene of scenes) {
  if (values.micro && !['aquarium-20k', 'animometer-attrib-256'].includes(scene)) continue;
  const cells = [['rust-dawn', 'auto'], ['rust-dawn', 'ordinary']];
  if (!values.micro) {
    cells.push(['angle-metal', 'auto']);
    if (scene === 'animometer-attrib-256') cells.push(['angle-dawn', 'auto']);
  }
  for (const [route, policy] of cells) {
    const kinds = values.micro ? [['micro', 10]] : [['v8', 3], ['native', 3]];
    for (const [kind, seconds] of kinds) {
      const row = await runCell(scene, route, policy, kind, seconds);
      receipts.push(row);
      writeFileSync(join(output, values.micro ? 'micro-receipts.json' : 'profile-receipts.json'),
        JSON.stringify(receipts, null, 2) + '\n');
      console.log(scene, route, policy, kind, row.frames);
    }
  }
}
