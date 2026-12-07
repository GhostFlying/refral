// Shared frame sequence. As in the frozen benchmark, frame 0 initializes GPU
// state, frames 1..warmup are untimed, and the audit repeats the final pose.
import { threeFrame } from '../../benchmarks/three-frozen.ts';
import { frameTiming } from './src/pacing.ts';

export async function sampleThree(gl, renderer, scene, warmup, samples, audit, statistics, finish,
  { pacing = 'unpaced', pace, capture, paceAuditFrame = false } = {}) {
  const started = performance.now();
  const cpu = [], completed = [], work = [];
  function frame(index) {
    const { seconds, cpuMs, calls, triangles, lines, points } = threeFrame(renderer, gl, scene, index);
    return { work: [seconds, calls, triangles, lines, points], cpuMs };
  }
  const beforeWarmup = audit && pace ? statistics() : undefined;
  let timedStart, timedEnd;
  for (let index = 0; index <= warmup + samples; ++index) {
    if (pace) await pace();
    const begin = performance.now();
    const row = frame(index);
    const pending = finish();
    if (pending) await pending;
    if (index > warmup) {
      const done = performance.now();
      timedStart ??= begin;
      timedEnd = done;
      cpu.push(row.cpuMs);
      completed.push(done - begin);
    }
    work.push(row.work);
  }
  let raw, auditWork, afterWarmup, before, afterFlush, afterFence, stats, views;
  if (audit) {
    if (pace) afterWarmup = statistics();
    if (paceAuditFrame) await pace?.();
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
  return { warmup, samples, work, raw, auditWork, views, beforeWarmup, afterWarmup, before, afterFlush, afterFence, stats, cpu, completed,
    ...frameTiming(pacing, timedStart === undefined ? null : timedEnd - timedStart, completed),
    timerStep: Number.isFinite(timerStep) ? timerStep : null, elapsedMs: performance.now() - started };
}
