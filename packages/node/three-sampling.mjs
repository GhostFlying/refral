// Shared frame sequence. As in the frozen benchmark, frame 0 initializes GPU
// state, frames 1..warmup are untimed, and the audit repeats the final pose.
import { threeFrame } from '../../benchmarks/three-frozen.ts';

export async function sampleThree(gl, renderer, scene, warmup, samples, audit, statistics, finish, pace, capture) {
  const started = performance.now();
  const cpu = [], completed = [], work = [];
  function frame(index) {
    const { seconds, cpuMs, calls, triangles, lines, points } = threeFrame(renderer, gl, scene, index);
    return { work: [seconds, calls, triangles, lines, points], cpuMs };
  }
  for (let index = 0; index <= warmup + samples; ++index) {
    if (pace) await pace();
    const begin = performance.now();
    const row = frame(index);
    const pending = finish();
    if (pending) await pending;
    if (index > warmup) {
      cpu.push(row.cpuMs);
      completed.push(performance.now() - begin);
    }
    work.push(row.work);
  }
  let raw, auditWork, before, afterFlush, afterFence, stats, views;
  if (audit) {
    before = statistics();
    views = { viewport: [], scissor: [] };
    const viewport = gl.viewport, scissor = gl.scissor;
    gl.viewport = function(...args) { views.viewport.push(args); return viewport.apply(this, args); };
    gl.scissor = function(...args) { views.scissor.push(args); return scissor.apply(this, args); };
    try { auditWork = frame(warmup + samples).work; }
    finally { gl.viewport = viewport; gl.scissor = scissor; }
    afterFlush = statistics();
    raw = capture?.();
    const pending = finish();
    if (pending) await pending;
    afterFence = statistics();
    stats = Object.fromEntries(Object.keys(afterFlush)
      .map(key => [key, afterFlush[key] - before[key]]));
  }
  let timerStep = Infinity;
  let previous = performance.now();
  for (let i = 0; i < 5000; ++i) {
    const next = performance.now();
    if (next > previous) timerStep = Math.min(timerStep, next - previous);
    previous = next;
  }
  return { warmup, samples, work, raw, auditWork, views, before, afterFlush, afterFence, stats, cpu, completed,
    timerStep: Number.isFinite(timerStep) ? timerStep : null, elapsedMs: performance.now() - started };
}
