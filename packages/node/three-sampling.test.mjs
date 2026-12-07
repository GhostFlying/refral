import { afterEach, expect, it, vi } from 'vitest';
import { sampleThree } from './three-sampling.mjs';

afterEach(() => vi.restoreAllMocks());

function fixture() {
  let time = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => time);
  const positions = [];
  let fences = 0, gaps = 0;
  const gl = { flush: () => { time += 1; }, viewport() {}, scissor() {} };
  const renderer = { info: { reset() {}, render: { calls: 4, triangles: 1, lines: 0, points: 0 } } };
  const scene = { render: seconds => { time += 2; positions.push(seconds); } };
  const finish = () => { time += 2; fences++; };
  const gap = () => { time += 20; gaps++; };
  const sample = (warmup, samples, audit, options, completion = finish) =>
    sampleThree(gl, renderer, scene, warmup, samples, audit, () => ({ fences, gaps }), completion, options);
  return { sample, finish, gap, positions };
}

it.each(['raf', 'unpaced'])('includes only intersample gaps in %s wall time', async pacing => {
  const { sample, gap, finish, positions } = fixture();
  const row = await sample(1, 2, false, { pacing, pace: gap }, async () => { await Promise.resolve(); finish(); });
  expect(positions).toEqual([0, 1 / 60, 2 / 60, 3 / 60]);
  expect(row).toMatchObject({ pacing, cpu: [3, 3], completed: [5, 5], timedWallMs: 30,
    dutyCycle: 1 / 3, effectiveFps: 2000 / 30 });
});

it('records Node wall time with no scheduled gaps and synchronous completion', async () => {
  const { sample } = fixture();
  expect(await sample(1, 2, false)).toMatchObject({
    pacing: 'unpaced', timedWallMs: 10, dutyCycle: 1, effectiveFps: 200, completed: [5, 5],
  });
});

it('paces explicit audit warmup and the repeated pose off the clocks', async () => {
  const { sample, gap, positions } = fixture();
  const row = await sample(1, 0, true, { pacing: 'unpaced', pace: gap, paceAuditFrame: true, capture: () => 'rgba' });
  expect(positions).toEqual([0, 1 / 60, 1 / 60]);
  expect(row).toMatchObject({ pacing: 'unpaced', beforeWarmup: { gaps: 0 }, afterWarmup: { gaps: 2 },
    before: { fences: 2, gaps: 3 }, afterFence: { fences: 3 }, raw: 'rgba',
    cpu: [], completed: [], timedWallMs: null, dutyCycle: null, effectiveFps: null });
});
